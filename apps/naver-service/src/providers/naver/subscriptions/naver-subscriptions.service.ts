import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, isPaymentError } from '@payments/core';
import { NaverApiError, NaverSubscriptions } from '@payments/naver';
import { DataSource, type Repository } from 'typeorm';
import { PaymentEventEntity } from '../../../payments/payment-event.entity.js';
import { PaymentEventsService, isUniqueViolation } from '../../../payments/payment-events.service.js';
import { PaymentEntity } from '../../../payments/payment.entity.js';
import { periodStart } from './billing-period.js';
import type { CreateNaverSubscriptionDto } from './create-naver-subscription.dto.js';
import { NaverSubscriptionChargeEntity } from './naver-subscription-charge.entity.js';
import { NaverSubscriptionEntity, type NaverSubscriptionStatus } from './naver-subscription.entity.js';

export const NAVER_SUBSCRIPTIONS = Symbol('NAVER_SUBSCRIPTIONS');
export const NAVER_SUBSCRIPTION_OPTIONS = Symbol('NAVER_SUBSCRIPTION_OPTIONS');

export interface NaverSubscriptionOptions {
  /** Failed charges in a row before a subscription becomes `past_due`. */
  maxAttempts: number;
  /** Wait between failed attempts for the same period. */
  retryDelayMs: number;
  /** How long the scheduler holds a subscription while charging it. Must exceed reserve + approve timeouts. */
  leaseMs: number;
  /** Subscriptions charged per scheduler tick. */
  batchSize: number;
}

export const DEFAULT_SUBSCRIPTION_OPTIONS: NaverSubscriptionOptions = {
  maxAttempts: 3,
  retryDelayMs: 24 * 60 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  batchSize: 20,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENDED: readonly NaverSubscriptionStatus[] = ['cancelled', 'expired', 'failed'];

export interface RegistrationReturnResult {
  subscription: NaverSubscriptionEntity;
  /** Naver's resultCode when registration did not complete (UserCancel, DataExist, …). */
  reason?: string;
}

/** What one charge attempt ended in. */
export type ChargeOutcome = 'paid' | 'declined' | 'past_due' | 'expired' | 'retry_later' | 'skipped';

/**
 * Naver Pay subscriptions (자동결제): registration, scheduled charges and cancellation.
 *
 * Each charge is recorded as a normal `payments` row (provider `naver`), so the
 * shared API can look it up and refund it; `naver_subscription_charges` links it
 * to its subscription and period. Every step is safe to repeat:
 * - the charge row for (subscription, period, attempt) is created once;
 * - Naver reserve/approve get deterministic idempotency keys;
 * - the Naver paymentId is stored before approval, so a crash in between
 *   resumes with the same payment instead of charging twice.
 */
@Injectable()
export class NaverSubscriptionsService {
  private readonly logger = new Logger(NaverSubscriptionsService.name);

  constructor(
    @InjectRepository(NaverSubscriptionEntity) private readonly subscriptions: Repository<NaverSubscriptionEntity>,
    @InjectRepository(NaverSubscriptionChargeEntity) private readonly charges: Repository<NaverSubscriptionChargeEntity>,
    @InjectRepository(PaymentEntity) private readonly payments: Repository<PaymentEntity>,
    @Inject(NAVER_SUBSCRIPTIONS) private readonly naver: NaverSubscriptions,
    @Inject(NAVER_SUBSCRIPTION_OPTIONS) private readonly options: NaverSubscriptionOptions,
    private readonly events: PaymentEventsService,
    private readonly dataSource: DataSource,
  ) {}

  /** Idempotent per `subscriptionId`: a repeated request returns the stored subscription. */
  async create(dto: CreateNaverSubscriptionDto): Promise<NaverSubscriptionEntity> {
    if (dto.amount.currency !== 'KRW') {
      throw new PaymentError('INVALID_REQUEST', 'Naver Pay subscriptions are KRW only', 'naver');
    }
    let sub = await this.subscriptions.findOneBy({ externalId: dto.subscriptionId });
    if (!sub) {
      try {
        sub = await this.subscriptions.save(
          this.subscriptions.create({
            externalId: dto.subscriptionId,
            customerId: dto.customerId,
            productCode: dto.productCode ?? dto.subscriptionId,
            productName: dto.productName,
            amount: dto.amount.amount,
            currency: 'KRW',
            intervalUnit: dto.interval,
            intervalCount: dto.intervalCount ?? 1,
            status: 'registering',
            startAt: dto.startAt ? new Date(dto.startAt) : null,
            periodsPaid: 0,
            failedAttempts: 0,
          }),
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        sub = await this.subscriptions.findOneByOrFail({ externalId: dto.subscriptionId });
      }
    }
    if (sub.status !== 'registering' || sub.reserveId) return sub;

    // New, or a previous request died before saving the reserveId (same key → same reserveId).
    const start = await this.naver.startRegistration({
      subscriptionId: sub.id,
      customerId: sub.customerId,
      productCode: sub.productCode,
      productName: sub.productName,
      firstAmount: { amount: sub.amount, currency: 'KRW' },
      returnUrl: dto.returnUrl,
    });
    await this.subscriptions.update({ id: sub.id }, { reserveId: start.reserveId, redirectUrl: start.redirectUrl });
    return { ...sub, reserveId: start.reserveId, redirectUrl: start.redirectUrl };
  }

  async findOne(id: string): Promise<NaverSubscriptionEntity> {
    const sub = await this.subscriptions.findOneBy({ id });
    if (!sub) throw new NotFoundException(`Naver subscription ${id} not found`);
    return sub;
  }

  /**
   * The user came back from the Naver registration page. The redirect is
   * unsigned, so it only counts if it carries the reserveId we stored.
   */
  async handleRegistrationReturn(query: string): Promise<RegistrationReturnResult> {
    const ret = this.naver.parseRegistrationReturn(query);
    const sub =
      ret.subscriptionId && UUID.test(ret.subscriptionId)
        ? await this.subscriptions.findOneBy({ id: ret.subscriptionId })
        : ret.reserveId
          ? await this.subscriptions.findOneBy({ reserveId: ret.reserveId })
          : null;
    if (!sub) throw new NotFoundException('Naver subscription not found');
    if (!ret.reserveId || ret.reserveId !== sub.reserveId) {
      throw new PaymentError('INVALID_SIGNATURE', 'Naver return does not match the registration for this subscription', 'naver');
    }
    // A reload of the return page: nothing more to do.
    if (sub.status !== 'registering') return { subscription: sub };

    if (!ret.ok) {
      const lastError = ret.existingRecurrentId ? `${ret.resultCode} (existing recurrentId ${ret.existingRecurrentId})` : ret.resultCode;
      const patch = { status: 'failed' as const, lastError: lastError.slice(0, 255), endedAt: new Date() };
      await this.subscriptions.update({ id: sub.id }, patch);
      return { subscription: { ...sub, ...patch }, reason: ret.resultCode };
    }

    const registration = await this.naver.completeRegistration(ret.reserveId, ret.tempReceiptId);
    const now = new Date();
    const anchor = sub.startAt && sub.startAt > now ? sub.startAt : now;
    const patch = {
      status: 'active' as const,
      recurrentId: registration.recurrentId,
      anchorAt: anchor,
      nextChargeAt: anchor,
      lastError: null,
    };
    await this.subscriptions.update({ id: sub.id }, patch);
    return { subscription: { ...sub, ...patch } };
  }

  /** Stop billing and expire the registration at Naver. Repeating it is harmless. */
  async cancel(id: string, reason = 'merchant request'): Promise<NaverSubscriptionEntity> {
    const sub = await this.findOne(id);
    if (ENDED.includes(sub.status)) return sub;
    if (sub.recurrentId) await this.naver.expire(sub.recurrentId, reason);
    const patch = { status: 'cancelled' as const, nextChargeAt: null, endedAt: new Date() };
    await this.subscriptions.update({ id: sub.id }, patch);
    return { ...sub, ...patch };
  }

  /** One scheduler tick: claim due subscriptions and charge them one by one. */
  async chargeDue(): Promise<Record<string, ChargeOutcome>> {
    const ids = await this.claimDue(this.options.batchSize);
    const outcomes: Record<string, ChargeOutcome> = {};
    for (const id of ids) {
      try {
        outcomes[id] = await this.chargeSubscription(id);
      } catch (err) {
        // Unexpected (DB down, bug). The lease runs out and the next tick retries the same period.
        this.logger.error(`Charging Naver subscription ${id} failed`, err as Error);
        outcomes[id] = 'retry_later';
        continue;
      }
      // `retry_later` keeps the lease, so a Naver outage is retried every `leaseMs`, not every tick.
      if (outcomes[id] !== 'retry_later') await this.subscriptions.update({ id }, { lockedUntil: null });
    }
    return outcomes;
  }

  /**
   * Take a lease on up to `limit` due subscriptions. `SKIP LOCKED` plus the lease
   * means several service instances never charge the same subscription at once.
   */
  async claimDue(limit: number): Promise<string[]> {
    const rows: { id: string }[] = await this.dataSource.query(
      `WITH claimed AS (
         UPDATE "naver_subscriptions" SET "locked_until" = now() + ($2::int * interval '1 millisecond')
         WHERE "id" IN (
           SELECT "id" FROM "naver_subscriptions"
           WHERE "status" = 'active' AND "next_charge_at" <= now()
             AND ("locked_until" IS NULL OR "locked_until" < now())
           ORDER BY "next_charge_at"
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         )
         RETURNING "id"
       )
       SELECT "id" FROM claimed`,
      [limit, this.options.leaseMs],
    );
    return rows.map((r) => r.id);
  }

  /** Charge the current period of one subscription. Call only while holding its lease. */
  async chargeSubscription(id: string): Promise<ChargeOutcome> {
    const sub = await this.subscriptions.findOneBy({ id });
    if (!sub || sub.status !== 'active' || !sub.recurrentId) return 'skipped';

    const period = sub.periodsPaid + 1;
    const attempt = sub.failedAttempts + 1;
    const charge = await this.chargeRow(sub, period, attempt);

    let payment: PaymentEntity;
    if (charge.paymentId) {
      payment = await this.payments.findOneByOrFail({ id: charge.paymentId });
    } else {
      let naverPaymentId: string;
      try {
        naverPaymentId = await this.naver.reserveCharge({
          recurrentId: sub.recurrentId,
          chargeId: charge.chargeId,
          customerId: sub.customerId,
          productName: sub.productName,
          amount: { amount: sub.amount, currency: 'KRW' },
        });
      } catch (err) {
        return this.onChargeError(sub, err);
      }
      payment = await this.recordPayment(sub, charge, naverPaymentId);
    }

    // Resuming after a crash: the payment already has its final status.
    if (payment.status === 'paid') return this.onPaid(sub, period);
    if (payment.status !== 'pending') return this.onDeclined(sub, 'Fail');

    try {
      const result = await this.naver.approveCharge(payment.providerPaymentId);
      await this.events.applyStatusEvent({
        paymentId: payment.id,
        toStatus: result.status,
        source: 'api',
        providerEventId: `rapply:${result.approval.payHistId ?? result.paymentId}`,
        // Our clock, not Naver's second-precision admissionYmdt, which can be older than the row we just wrote.
        occurredAt: new Date(),
        raw: { approval: result.approval, subscriptionId: sub.id, period },
      });
      return result.status === 'paid' ? this.onPaid(sub, period) : this.onDeclined(sub, 'Fail');
    } catch (err) {
      // Only a definite answer from Naver fails the payment. A timeout, network error or
      // unreadable response means the charge may have gone through: keep it pending and
      // approve again later (same idempotency key, or AlreadyComplete → history).
      if (!(err instanceof NaverApiError) || err.retryable) {
        if (!isPaymentError(err)) throw err;
        return this.onChargeError(sub, new PaymentError('PROVIDER_UNAVAILABLE', err.message, 'naver', { cause: err }));
      }
      await this.events.applyStatusEvent({
        paymentId: payment.id,
        toStatus: 'failed',
        source: 'api',
        raw: { error: naverCode(err), subscriptionId: sub.id, period },
      });
      return this.onChargeError(sub, err);
    }
  }

  private async chargeRow(sub: NaverSubscriptionEntity, period: number, attempt: number): Promise<NaverSubscriptionChargeEntity> {
    const where = { subscriptionId: sub.id, period, attempt };
    const existing = await this.charges.findOneBy(where);
    if (existing) return existing;
    try {
      return await this.charges.save(
        this.charges.create({ ...where, chargeId: chargeId(sub.id, period, attempt), paymentId: null }),
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return this.charges.findOneByOrFail(where);
    }
  }

  /** The `payments` row and its first event, plus the link from the charge row, in one transaction. */
  private async recordPayment(
    sub: NaverSubscriptionEntity,
    charge: NaverSubscriptionChargeEntity,
    naverPaymentId: string,
  ): Promise<PaymentEntity> {
    const now = new Date();
    try {
      return await this.dataSource.transaction(async (manager) => {
        const payments = manager.getRepository(PaymentEntity);
        const payment = await payments.save(
          payments.create({
            provider: 'naver',
            orderId: charge.chargeId,
            providerPaymentId: naverPaymentId,
            status: 'pending',
            statusChangedAt: now,
            amount: sub.amount,
            currency: 'KRW',
            productName: sub.productName,
            customerId: sub.customerId,
            redirectUrl: null,
            metadata: { naverSubscriptionId: sub.id, naverSubscriptionPeriod: String(charge.period) },
          }),
        );
        await manager.getRepository(PaymentEventEntity).insert({
          paymentId: payment.id,
          provider: 'naver',
          source: 'api',
          providerEventId: null,
          fromStatus: null,
          toStatus: 'pending',
          outcome: 'applied',
          occurredAt: now,
        });
        await manager.getRepository(NaverSubscriptionChargeEntity).update({ id: charge.id }, { paymentId: payment.id });
        return payment;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const payment = await this.payments.findOneByOrFail({ provider: 'naver', orderId: charge.chargeId });
      await this.charges.update({ id: charge.id }, { paymentId: payment.id });
      return payment;
    }
  }

  private async onPaid(sub: NaverSubscriptionEntity, period: number): Promise<ChargeOutcome> {
    const fresh = await this.subscriptions.findOneByOrFail({ id: sub.id });
    const anchor = fresh.anchorAt ?? new Date();
    await this.subscriptions.update(
      { id: sub.id },
      {
        periodsPaid: period,
        failedAttempts: 0,
        lastError: null,
        // Cancelled while we were charging: keep it cancelled, just record the paid period.
        ...(fresh.status === 'active' ? { nextChargeAt: periodStart(anchor, fresh.intervalUnit, fresh.intervalCount, period) } : {}),
      },
    );
    return 'paid';
  }

  private async onDeclined(sub: NaverSubscriptionEntity, code: string): Promise<ChargeOutcome> {
    const attempts = sub.failedAttempts + 1;
    if (attempts >= this.options.maxAttempts) {
      this.logger.warn(`Naver subscription ${sub.id} is past due after ${attempts} failed charges (${code})`);
      await this.subscriptions.update(
        { id: sub.id },
        { status: 'past_due', failedAttempts: attempts, nextChargeAt: null, lastError: code },
      );
      return 'past_due';
    }
    await this.subscriptions.update(
      { id: sub.id },
      { failedAttempts: attempts, nextChargeAt: new Date(Date.now() + this.options.retryDelayMs), lastError: code },
    );
    return 'declined';
  }

  private async onChargeError(sub: NaverSubscriptionEntity, err: unknown): Promise<ChargeOutcome> {
    const code = naverCode(err);
    if (isPaymentError(err) && err.retryable) {
      // Naver or the bank is down: same period, same attempt, after the lease runs out.
      this.logger.warn(`Naver subscription ${sub.id}: charge postponed (${code})`);
      await this.subscriptions.update({ id: sub.id }, { lastError: code });
      return 'retry_later';
    }
    if (code === 'InvalidRecurrentId') {
      // The registration is gone at Naver, most likely the user cancelled it in the Naver app.
      await this.subscriptions.update(
        { id: sub.id },
        { status: 'expired', nextChargeAt: null, lastError: code, endedAt: new Date() },
      );
      return 'expired';
    }
    return this.onDeclined(sub, code);
  }
}

/** Naver `merchantPayId` / `payments.order_id` for one attempt: ≤64 chars. */
export function chargeId(subscriptionId: string, period: number, attempt: number): string {
  return `nsub_${subscriptionId.replace(/-/g, '')}_${period}_${attempt}`;
}

function naverCode(err: unknown): string {
  if (err instanceof NaverApiError) return err.naverCode;
  if (isPaymentError(err)) return err.code;
  return 'UNKNOWN';
}
