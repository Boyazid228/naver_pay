import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, isPaymentError, type PaymentErrorCode } from '@payments/core';
import { NaverApiError, NaverSubscriptions } from '@payments/naver';
import { DataSource, type FindOptionsWhere, type Repository } from 'typeorm';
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
  /** Declined charges in a row before a subscription becomes `past_due`. */
  maxAttempts: number;
  /** Wait between declined attempts for the same period. */
  retryDelayMs: number;
  /** How long the scheduler holds one subscription while charging it. Must exceed reserve + approve timeouts. */
  leaseMs: number;
  /** Subscriptions charged per scheduler tick (claimed one at a time). */
  batchSize: number;
  /**
   * After this long with an unknown approval outcome (counted from the `payments` row,
   * written right after reserve), ask Naver's history instead of approving again.
   */
  unknownOutcomeLimitMs: number;
  /**
   * A reserve that keeps failing with a per-subscription error (not a decline, not
   * Naver down, not our credentials) is retried this long, then the subscription
   * becomes `past_due` so someone looks at it.
   */
  reserveRetryLimitMs: number;
  /** `registering` rows older than this become `failed` (the user left the Naver page). */
  registrationTtlMs: number;
}

export const DEFAULT_SUBSCRIPTION_OPTIONS: NaverSubscriptionOptions = {
  maxAttempts: 3,
  retryDelayMs: 24 * 60 * 60 * 1000,
  leaseMs: 10 * 60 * 1000,
  batchSize: 20,
  unknownOutcomeLimitMs: 24 * 60 * 60 * 1000,
  reserveRetryLimitMs: 24 * 60 * 60 * 1000,
  registrationTtlMs: 60 * 60 * 1000,
};

/** Naver's minimum charge, in KRW. */
export const MIN_SUBSCRIPTION_AMOUNT = 10;
/** Naver `merchantUserId` limit, in UTF-8 bytes. */
const MAX_CUSTOMER_ID_BYTES = 50;
/** Naver `productName` limit, in UTF-8 bytes. */
const MAX_PRODUCT_NAME_BYTES = 512;

/** Only these mean the customer's payment was refused: the charge failed and a later attempt is due. */
const DECLINE_CODES: readonly PaymentErrorCode[] = ['PAYMENT_DECLINED', 'INSUFFICIENT_FUNDS'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENDED: readonly NaverSubscriptionStatus[] = ['cancelled', 'expired', 'failed'];

export interface RegistrationReturnResult {
  subscription: NaverSubscriptionEntity;
  /** Why registration did not complete (Naver resultCode, or the error code). */
  reason?: string;
}

/**
 * What one charge attempt ended in.
 * - `retry_later`: nothing decided (Naver down, unknown outcome, or our own config/request error);
 *   the same attempt runs again after the lease. Does not count as a decline.
 */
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
 *   resumes with the same payment instead of charging twice;
 * - a payment is only marked `failed` on a definite decline. Anything else
 *   keeps it `pending` and approves the same paymentId again, so a new attempt
 *   (a new chargeId) is never started while the previous one might have been paid.
 *
 * Status changes are compare-and-set (`WHERE status = <expected>`), so a
 * concurrent cancel is never overwritten by a registration or a charge.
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
    validateForNaver(dto);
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
            anchorPeriod: 0,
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
    let start: Awaited<ReturnType<NaverSubscriptions['startRegistration']>>;
    try {
      start = await this.naver.startRegistration({
        subscriptionId: sub.id,
        customerId: sub.customerId,
        productCode: sub.productCode,
        productName: sub.productName,
        firstAmount: { amount: sub.amount, currency: 'KRW' },
        returnUrl: dto.returnUrl,
      });
    } catch (err) {
      // Naver refused the request: nothing exists at Naver yet. Drop the row so the caller
      // can fix the request and retry with the same subscriptionId (new row → new idempotency key).
      if (!(isPaymentError(err) && err.retryable)) await this.subscriptions.delete({ id: sub.id, status: 'registering' });
      throw err;
    }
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
   * unsigned, so it only counts if it carries the reserveId we stored. Failure
   * redirects without one are ignored; `expireStaleRegistrations` cleans those up.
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
    // A reload of the return page, or already cancelled/expired: nothing more to do.
    if (sub.status !== 'registering') return { subscription: sub };

    if (!ret.ok) {
      const lastError = ret.existingRecurrentId ? `${ret.resultCode} (existing recurrentId ${ret.existingRecurrentId})` : ret.resultCode;
      return this.failRegistration(sub, lastError, ret.resultCode);
    }

    let recurrentId: string;
    try {
      ({ recurrentId } = await this.naver.completeRegistration(ret.reserveId, ret.tempReceiptId));
    } catch (err) {
      // Naver down: a reload of the return page retries with the same idempotency key.
      if (isPaymentError(err) && err.retryable) throw err;
      return this.failRegistration(sub, naverCode(err), naverCode(err));
    }

    const now = new Date();
    const anchor = sub.startAt && sub.startAt > now ? sub.startAt : now;
    const patch = { status: 'active' as const, recurrentId, anchorAt: anchor, anchorPeriod: 0, nextChargeAt: anchor, lastError: null };
    if (await this.transition(sub.id, 'registering', patch)) return { subscription: { ...sub, ...patch } };

    // Cancelled or expired while the user was on the Naver page: the registration
    // we just completed must not stay alive at Naver.
    const fresh = await this.subscriptions.findOneByOrFail({ id: sub.id });
    if (fresh.recurrentId !== recurrentId) {
      await this.expireQuietly(recurrentId, `subscription ${fresh.status} before registration completed`);
    }
    return { subscription: fresh };
  }

  /** Stop billing and expire the registration at Naver. Repeating it is harmless. */
  async cancel(id: string, reason = 'merchant request'): Promise<NaverSubscriptionEntity> {
    // Compare-and-set; re-read when a registration or charge changed the row meanwhile.
    for (let i = 0; i < 3; i++) {
      const sub = await this.findOne(id);
      if (ENDED.includes(sub.status)) return sub;
      if (sub.recurrentId) await this.naver.expire(sub.recurrentId, reason);
      const patch = { status: 'cancelled' as const, nextChargeAt: null, endedAt: new Date() };
      if (await this.transition(sub.id, sub.status, patch)) return { ...sub, ...patch };
    }
    throw new PaymentError('PROVIDER_UNAVAILABLE', `Naver subscription ${id} kept changing; retry the cancel`, 'naver');
  }

  /** `registering` rows older than `registrationTtlMs` become `failed` (user never finished on Naver). */
  async expireStaleRegistrations(): Promise<number> {
    const rows: { id: string }[] = await this.dataSource.query(
      `WITH expired AS (
         UPDATE "naver_subscriptions"
         SET "status" = 'failed', "last_error" = 'RegistrationExpired', "ended_at" = now(), "updated_at" = now()
         WHERE "status" = 'registering' AND "created_at" < now() - ($1::int * interval '1 millisecond')
         RETURNING "id"
       )
       SELECT "id" FROM expired`,
      [this.options.registrationTtlMs],
    );
    return rows.length;
  }

  /**
   * One scheduler tick: claim due subscriptions one at a time and charge each.
   * Claiming per row means every lease starts when its charge starts, so a slow
   * Naver can't let a lease run out before the row is reached.
   */
  async chargeDue(): Promise<Record<string, ChargeOutcome>> {
    const outcomes: Record<string, ChargeOutcome> = {};
    for (let i = 0; i < this.options.batchSize; i++) {
      const [id] = await this.claimDue(1);
      if (!id || id in outcomes) break;
      try {
        outcomes[id] = await this.chargeSubscription(id);
      } catch (err) {
        // Unexpected (DB down, bug). The lease runs out and a later tick retries the same attempt.
        this.logger.error(`Charging Naver subscription ${id} failed`, err as Error);
        outcomes[id] = 'retry_later';
        continue;
      }
      // `retry_later` keeps the lease, so it is retried every `leaseMs`, not every tick.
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
        // A reserve moves no money, so a decline here is safe to count and anything else is retried.
        return this.onChargeError(sub, err, charge);
      }
      payment = await this.recordPayment(sub, charge, naverPaymentId);
    }

    // Resuming after a crash: the payment already has its final status.
    if (payment.status === 'paid') return this.onPaid(sub, period);
    if (payment.status !== 'pending') return this.onDeclined(sub, 'Fail');

    try {
      const result = await this.naver.approveCharge(payment.providerPaymentId);
      await this.recordApproval(sub, payment, period, result.status, result.approval);
      return result.status === 'paid' ? this.onPaid(sub, period) : this.onDeclined(sub, 'Fail');
    } catch (err) {
      if (isDecline(err) || naverCode(err) === 'InvalidRecurrentId') {
        // Definite: Naver refused this payment, so a new attempt can't double-charge.
        await this.events.applyStatusEvent({
          paymentId: payment.id,
          toStatus: 'failed',
          source: 'api',
          raw: { error: naverCode(err), subscriptionId: sub.id, period },
        });
        return this.onChargeError(sub, err);
      }
      return this.onUnknownOutcome(sub, payment, charge, period, err);
    }
  }

  /**
   * Approve failed without a definite answer (timeout, unknown Naver code, our own
   * auth/request error). Keep the payment pending and approve the same paymentId
   * again later. After `unknownOutcomeLimitMs`, settle it from Naver's history.
   */
  private async onUnknownOutcome(
    sub: NaverSubscriptionEntity,
    payment: PaymentEntity,
    charge: NaverSubscriptionChargeEntity,
    period: number,
    err: unknown,
  ): Promise<ChargeOutcome> {
    const code = naverCode(err);
    // Counted from the payments row (written right after reserve), not the charge row (written
    // before it), so time spent retrying the reserve never shortens the approve grace period.
    if (Date.now() - payment.createdAt.getTime() < this.options.unknownOutcomeLimitMs) {
      this.logRetry(sub, code, err);
      await this.subscriptions.update({ id: sub.id }, { lastError: code });
      return 'retry_later';
    }

    let status: Awaited<ReturnType<NaverSubscriptions['chargeStatus']>>;
    try {
      status = await this.naver.chargeStatus(payment.providerPaymentId);
    } catch (historyErr) {
      // Neither approve nor history answers for a day: stop and leave it to a person.
      this.logger.error(
        `Naver subscription ${sub.id}: outcome of payment ${payment.providerPaymentId} still unknown ` +
          `(${code}, history: ${naverCode(historyErr)}). Marked past_due; check it by hand.`,
      );
      await this.transition(sub.id, 'active', { status: 'past_due', nextChargeAt: null, lastError: `UnknownOutcome: ${code}` });
      return 'past_due';
    }

    if (status.status === 'paid') {
      await this.recordApproval(sub, payment, period, 'paid', status.approval);
      return this.onPaid(sub, period);
    }
    this.logger.warn(`Naver subscription ${sub.id}: payment ${payment.providerPaymentId} was never approved (${code})`);
    await this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: 'failed',
      source: 'reconcile',
      raw: { error: code, history: 'no approval', subscriptionId: sub.id, period },
    });
    return this.onDeclined(sub, `NotApproved: ${code}`);
  }

  private async recordApproval(
    sub: NaverSubscriptionEntity,
    payment: PaymentEntity,
    period: number,
    status: 'paid' | 'failed',
    approval: { payHistId?: string } | undefined,
  ): Promise<void> {
    await this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: status,
      source: 'api',
      providerEventId: `rapply:${approval?.payHistId ?? payment.providerPaymentId}`,
      // Our clock, not Naver's second-precision admissionYmdt, which can be older than the row we just wrote.
      occurredAt: new Date(),
      raw: { approval, subscriptionId: sub.id, period },
    });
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

  /**
   * Period `period` is paid. `anchorAt` is the start of period `anchorPeriod + 1`,
   * so the next charge (period + 1) starts `period - anchorPeriod` intervals after it.
   * If that is not in the future (the period was paid late after declines), missed
   * periods are **not** charged: the paid period is treated as starting now
   * (`anchorAt = now`, `anchorPeriod = period - 1`) and the next one is one interval
   * later. The customer is never charged several periods back to back, and later
   * on-time payments keep the new dates without drifting.
   */
  private async onPaid(sub: NaverSubscriptionEntity, period: number): Promise<ChargeOutcome> {
    const fresh = await this.subscriptions.findOneByOrFail({ id: sub.id });
    const now = new Date();
    let anchorAt = fresh.anchorAt ?? now;
    let anchorPeriod = fresh.anchorPeriod;
    let next = periodStart(anchorAt, fresh.intervalUnit, fresh.intervalCount, period - anchorPeriod);
    if (next <= now) {
      anchorAt = now;
      anchorPeriod = period - 1;
      next = periodStart(anchorAt, fresh.intervalUnit, fresh.intervalCount, period - anchorPeriod);
      this.logger.log(`Naver subscription ${sub.id}: period ${period} paid late, next charge moved to ${next.toISOString()}`);
    }
    const paid = { periodsPaid: period, failedAttempts: 0, lastError: null };
    const scheduled = await this.transition(sub.id, 'active', { ...paid, anchorAt, anchorPeriod, nextChargeAt: next });
    // Cancelled while we were charging: keep it cancelled, just record the paid period.
    if (!scheduled) await this.subscriptions.update({ id: sub.id }, paid);
    return 'paid';
  }

  private async onDeclined(sub: NaverSubscriptionEntity, code: string): Promise<ChargeOutcome> {
    const attempts = sub.failedAttempts + 1;
    if (attempts >= this.options.maxAttempts) {
      this.logger.warn(`Naver subscription ${sub.id} is past due after ${attempts} declined charges (${code})`);
      await this.transition(sub.id, 'active', { status: 'past_due', failedAttempts: attempts, nextChargeAt: null, lastError: code });
      return 'past_due';
    }
    await this.transition(sub.id, 'active', {
      failedAttempts: attempts,
      nextChargeAt: new Date(Date.now() + this.options.retryDelayMs),
      lastError: code,
    });
    return 'declined';
  }

  /**
   * Classify a reserve or definite-approve error:
   * - customer decline → counts as a failed attempt;
   * - `InvalidRecurrentId` → the registration is gone at Naver (user cancelled in the Naver app);
   * - Naver down or our credentials rejected → affects every subscription, so retry the same
   *   attempt later with no cap (fixing the outage or the secret resumes billing on its own);
   * - anything else on reserve (`InvalidParameter`, `DUPLICATE_ORDER`, 404, unknown) is specific
   *   to this subscription: retried for `reserveRetryLimitMs` (from the charge row), then
   *   `past_due` with `lastError`, logged once at error level so someone looks at it.
   * Never counts against the customer unless it is a decline.
   */
  private async onChargeError(sub: NaverSubscriptionEntity, err: unknown, charge?: NaverSubscriptionChargeEntity): Promise<ChargeOutcome> {
    const code = naverCode(err);
    if (code === 'InvalidRecurrentId') {
      await this.transition(sub.id, 'active', { status: 'expired', nextChargeAt: null, lastError: code, endedAt: new Date() });
      return 'expired';
    }
    if (isDecline(err)) return this.onDeclined(sub, code);

    const systemic = isPaymentError(err) && (err.retryable || err.code === 'AUTHENTICATION_FAILED');
    if (charge && !systemic && Date.now() - charge.createdAt.getTime() >= this.options.reserveRetryLimitMs) {
      this.logger.error(
        `Naver subscription ${sub.id}: reserve kept failing with ${code} since ${charge.createdAt.toISOString()}. ` +
          'Marked past_due; check it by hand.',
        err as Error,
      );
      await this.transition(sub.id, 'active', { status: 'past_due', nextChargeAt: null, lastError: `ReserveFailed: ${code}`.slice(0, 255) });
      return 'past_due';
    }
    this.logRetry(sub, code, err);
    await this.subscriptions.update({ id: sub.id }, { lastError: code });
    return 'retry_later';
  }

  private async failRegistration(sub: NaverSubscriptionEntity, lastError: string, reason: string): Promise<RegistrationReturnResult> {
    const patch = { status: 'failed' as const, lastError: lastError.slice(0, 255), endedAt: new Date() };
    if (await this.transition(sub.id, 'registering', patch)) return { subscription: { ...sub, ...patch }, reason };
    return { subscription: await this.subscriptions.findOneByOrFail({ id: sub.id }) };
  }

  /** Compare-and-set on status. False when the row no longer has `from` (changed concurrently). */
  private async transition(id: string, from: NaverSubscriptionStatus, patch: Partial<NaverSubscriptionEntity>): Promise<boolean> {
    const where: FindOptionsWhere<NaverSubscriptionEntity> = { id, status: from };
    const result = await this.subscriptions.update(where, patch);
    return (result.affected ?? 0) > 0;
  }

  private async expireQuietly(recurrentId: string, reason: string): Promise<void> {
    try {
      await this.naver.expire(recurrentId, reason);
    } catch (err) {
      this.logger.error(`Could not expire Naver registration ${recurrentId} (${reason}); expire it by hand`, err as Error);
    }
  }

  /** Each retry logs a warning; the one-off error log comes when a cap moves the subscription to `past_due`. */
  private logRetry(sub: NaverSubscriptionEntity, code: string, err: unknown): void {
    if (isPaymentError(err) && err.code === 'AUTHENTICATION_FAILED') {
      // Our credentials: every subscription is blocked until the config is fixed.
      this.logger.error(`Naver subscription ${sub.id}: charge postponed, Naver rejected our credentials (${code})`);
    } else {
      this.logger.warn(`Naver subscription ${sub.id}: charge postponed (${code})`);
    }
  }
}

/** Naver `merchantPayId` / `payments.order_id` for one attempt: ≤64 chars. */
export function chargeId(subscriptionId: string, period: number, attempt: number): string {
  return `nsub_${subscriptionId.replace(/-/g, '')}_${period}_${attempt}`;
}

function validateForNaver(dto: CreateNaverSubscriptionDto): void {
  const invalid = (message: string) => new PaymentError('INVALID_REQUEST', message, 'naver');
  if (dto.amount.currency !== 'KRW') throw invalid('Naver Pay subscriptions are KRW only');
  if (!Number.isInteger(dto.amount.amount) || dto.amount.amount < MIN_SUBSCRIPTION_AMOUNT) {
    throw invalid(`Naver Pay subscriptions must charge at least ${MIN_SUBSCRIPTION_AMOUNT} KRW`);
  }
  if (Buffer.byteLength(dto.customerId, 'utf8') > MAX_CUSTOMER_ID_BYTES) {
    throw invalid(`customerId must be at most ${MAX_CUSTOMER_ID_BYTES} bytes in UTF-8`);
  }
  if (Buffer.byteLength(dto.productName, 'utf8') > MAX_PRODUCT_NAME_BYTES) {
    throw invalid(`productName must be at most ${MAX_PRODUCT_NAME_BYTES} bytes in UTF-8`);
  }
}

function isDecline(err: unknown): boolean {
  return err instanceof NaverApiError && DECLINE_CODES.includes(err.code);
}

function naverCode(err: unknown): string {
  if (err instanceof NaverApiError) return err.naverCode;
  if (isPaymentError(err)) return err.code;
  return 'UNKNOWN';
}
