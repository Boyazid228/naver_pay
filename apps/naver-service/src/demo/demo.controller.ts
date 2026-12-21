import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Logger, NotFoundException, Param, ParseUUIDPipe, Post, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, ProviderRegistry, isPaymentError, type PaymentResult } from '@payments/core';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsPositive, IsString, MaxLength } from 'class-validator';
import { DataSource, IsNull, Not, type Repository } from 'typeorm';
import { naverConfigFromEnv, type NaverRefundRequest } from '@payments/naver';
import { PaymentEventEntity } from '../payments/payment-event.entity.js';
import { PaymentEventsService } from '../payments/payment-events.service.js';
import { PaymentEntity } from '../payments/payment.entity.js';
import { toView } from '../payments/payment.view.js';
import { NaverSubscriptionChargeEntity } from '../providers/naver/subscriptions/naver-subscription-charge.entity.js';
import { NaverSubscriptionEntity } from '../providers/naver/subscriptions/naver-subscription.entity.js';
import { toSubscriptionView } from '../providers/naver/subscriptions/naver-subscription.view.js';
import { NaverSubscriptionsService } from '../providers/naver/subscriptions/naver-subscriptions.service.js';

export class RefundDto {
  /** Omit for a full refund. KRW. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  reason?: string;

  /**
   * One key per refund the user asked for; send the same key again to retry it.
   * Required by the adapter for a partial refund. Generated when missing.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  idempotencyKey?: string;
}

/**
 * Helper routes for the demo page (`public/index.html`). Not part of the
 * payments monorepo API: they list what is in the database, refund a payment
 * and fast-forward a subscription to its next billing date.
 * Turned off with `DEMO_MODE=false`.
 */
@Controller('demo')
export class DemoController implements OnApplicationBootstrap {
  private readonly logger = new Logger(DemoController.name);

  constructor(
    @InjectRepository(PaymentEntity) private readonly payments: Repository<PaymentEntity>,
    @InjectRepository(PaymentEventEntity) private readonly paymentEvents: Repository<PaymentEventEntity>,
    @InjectRepository(NaverSubscriptionEntity) private readonly subscriptions: Repository<NaverSubscriptionEntity>,
    @InjectRepository(NaverSubscriptionChargeEntity) private readonly charges: Repository<NaverSubscriptionChargeEntity>,
    @Inject(ProviderRegistry) private readonly registry: ProviderRegistry,
    private readonly events: PaymentEventsService,
    private readonly subscriptionsService: NaverSubscriptionsService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * The mock keeps its data in memory, so after a restart it no longer knows the
   * payments in our database (refund → InvalidPaymentId). In mock mode start empty
   * too, unless DEMO_RESET_ON_START=false.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.isMock() || this.config.get<string>('DEMO_RESET_ON_START') === 'false') return;
    await this.truncate();
    this.logger.log('Mock mode: demo tables cleared on start (the mock starts empty too)');
  }

  /**
   * Start the demo from scratch: empty our tables and, in mock mode, the mock's
   * in-memory state too. Never available with DEMO_MODE=false (the module isn't loaded).
   */
  @Post('reset')
  @HttpCode(200)
  async reset() {
    await this.truncate();
    let mock: 'reset' | 'skipped' | 'failed' = 'skipped';
    const naver = naverConfigFromEnv();
    if (this.config.get<string>('NAVER_MOCK') === 'true' && naver.apiBaseUrl) {
      try {
        const res = await fetch(`${naver.apiBaseUrl}/__mock/reset`, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        mock = res.ok ? 'reset' : 'failed';
      } catch {
        mock = 'failed';
      }
    }
    return { database: 'cleared', mock };
  }

  /** Everything the demo page shows. */
  @Get('state')
  async state() {
    const [payments, subscriptions] = await Promise.all([
      this.payments.find({ order: { createdAt: 'DESC' }, take: 30 }),
      this.subscriptions.find({ order: { createdAt: 'DESC' }, take: 30 }),
    ]);
    const mock = this.config.get<string>('NAVER_MOCK') === 'true' || Boolean(this.config.get<string>('NAVER_API_BASE_URL'));
    return {
      mode: mock ? 'mock' : 'naver',
      naverApi: this.config.get<string>('NAVER_API_BASE_URL') || (mock ? 'http://localhost:4010' : 'Naver dev/prod host'),
      mockDashboard: mock
        ? `${this.config.get<string>('NAVER_PAYMENT_PAGE_BASE_URL') || 'http://localhost:4010'}/__mock`
        : null,
      payments: payments.map((p) => ({ ...toView(p), productName: p.productName, metadata: p.metadata })),
      subscriptions: subscriptions.map(toSubscriptionView),
    };
  }

  /** Status history of one payment (our `payment_events` table). */
  @Get('payments/:id/events')
  async paymentEventsList(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.paymentEvents.find({ where: { paymentId: id }, order: { createdAt: 'ASC' } });
  }

  /** What Naver itself says about the payment (v2.3/list/history), via the adapter. */
  @Get('payments/:id/naver')
  async naverView(@Param('id', new ParseUUIDPipe()) id: string) {
    const payment = await this.findPayment(id);
    return this.registry.get('naver').getPayment(payment.providerPaymentId).catch((err) => this.explainMockReset(err));
  }

  /** Full or partial refund (Naver v1/cancel) through the adapter, then record the new status. */
  @Post('payments/:id/refund')
  @HttpCode(200)
  async refund(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RefundDto) {
    const payment = await this.findPayment(id);
    if (payment.status !== 'paid') {
      throw new PaymentError('REFUND_NOT_ALLOWED', `Payment is ${payment.status}, only paid payments can be refunded`, 'naver');
    }
    const naver = this.registry.get('naver');
    let result: PaymentResult;
    let source: 'api' | 'reconcile' = 'api';
    try {
      const request: NaverRefundRequest = {
        paymentId: payment.providerPaymentId,
        ...(dto.amount ? { amount: { amount: dto.amount, currency: 'KRW' } } : {}),
        reason: dto.reason ?? 'demo refund',
        idempotencyKey: dto.idempotencyKey ?? randomUUID(),
      };
      result = await naver.refundPayment(request);
    } catch (err) {
      // E.g. the first refund timed out but Naver did it: take Naver's state as the truth.
      if (!isPaymentError(err) || err.code !== 'ALREADY_CANCELLED') this.explainMockReset(err);
      result = await naver.getPayment(payment.providerPaymentId);
      source = 'reconcile';
    }
    const { outcome, payment: updated } = await this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: result.status,
      source,
      raw: result.raw,
    });
    return { outcome, naverStatus: result.status, payment: toView(updated), naver: result.raw };
  }

  /**
   * Pretend the next billing date has come: move `next_charge_at` to now and run
   * one scheduler tick right away (same code path as the real scheduler).
   */
  @Post('subscriptions/:id/charge-now')
  @HttpCode(200)
  async chargeNow(@Param('id', new ParseUUIDPipe()) id: string) {
    const sub = await this.subscriptions.findOneBy({ id });
    if (!sub) throw new NotFoundException(`Naver subscription ${id} not found`);
    if (sub.status !== 'active') {
      return { outcome: 'skipped', reason: `subscription is ${sub.status}`, subscription: toSubscriptionView(sub) };
    }
    await this.subscriptions.update({ id }, { nextChargeAt: new Date(Date.now() - 1000), lockedUntil: null });
    const outcomes = await this.subscriptionsService.chargeDue();
    const fresh = await this.subscriptions.findOneByOrFail({ id });
    return { outcome: outcomes[id] ?? 'skipped', subscription: toSubscriptionView(fresh) };
  }

  /** Charges of one subscription with their payment rows. */
  @Get('subscriptions/:id/charges')
  async subscriptionCharges(@Param('id', new ParseUUIDPipe()) id: string) {
    const charges = await this.charges.find({ where: { subscriptionId: id }, order: { createdAt: 'ASC' } });
    const payments = await Promise.all(charges.map((c) => (c.paymentId ? this.payments.findOneBy({ id: c.paymentId }) : null)));
    return charges.map((c, i) => ({
      period: c.period,
      attempt: c.attempt,
      chargeId: c.chargeId,
      payment: payments[i] ? toView(payments[i]!) : null,
      createdAt: c.createdAt,
    }));
  }

  /** Remove subscription leases left by a timed-out charge, so the demo can retry at once. */
  @Post('subscriptions/release-locks')
  @HttpCode(200)
  async releaseLocks() {
    const res = await this.subscriptions.update({ lockedUntil: Not(IsNull()) }, { lockedUntil: null });
    return { released: res.affected ?? 0 };
  }

  private isMock(): boolean {
    return this.config.get<string>('NAVER_MOCK') === 'true';
  }

  private truncate(): Promise<unknown> {
    return this.dataSource.query(
      'TRUNCATE "naver_subscription_charges", "naver_subscriptions", "payment_events", "payments" RESTART IDENTITY CASCADE',
    );
  }

  /** In mock mode a Naver NOT_FOUND almost always means the mock was reset or restarted. */
  private explainMockReset(err: unknown): never {
    if (this.isMock() && isPaymentError(err) && err.code === 'NOT_FOUND') {
      throw new PaymentError(
        'NOT_FOUND',
        'Mock Naver Pay에 이 결제가 없습니다 (mock 데이터가 초기화/재시작됨). 상단의 🗑 데모 초기화를 눌러 다시 시작하세요. ' +
          `(${err.message})`,
        'naver',
        { cause: err },
      );
    }
    throw err;
  }

  private async findPayment(id: string): Promise<PaymentEntity> {
    const payment = await this.payments.findOneBy({ id });
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);
    return payment;
  }
}
