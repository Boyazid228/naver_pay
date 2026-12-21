import type { Currency } from '@payments/core';
import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { IntervalUnit } from './billing-period.js';

/** Postgres returns bigint as a string; amounts are always within the safe integer range. */
const bigintAsNumber = {
  to: (value: number) => value,
  from: (value: string | null) => (value === null ? null : Number(value)),
};

/**
 * - `registering`: waiting for the user on the Naver registration page.
 * - `active`: has a recurrentId; charged when `next_charge_at` comes.
 * - `past_due`: too many failed charges in a row; no more automatic attempts.
 * - `cancelled`: we expired it at Naver (our API).
 * - `expired`: Naver says the registration is gone (the user cancelled it on Naver's side).
 * - `failed`: registration never completed (user cancelled, DataExist, …).
 */
export const SUBSCRIPTION_STATUSES = ['registering', 'active', 'past_due', 'cancelled', 'expired', 'failed'] as const;
export type NaverSubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A Naver Pay recurrent payment (자동결제) registration and its billing schedule. Team Naver only. */
@Entity('naver_subscriptions')
@Unique('UQ_naver_subscriptions_external', ['externalId'])
@Unique('UQ_naver_subscriptions_recurrent', ['recurrentId'])
@Index('IDX_naver_subscriptions_due', ['status', 'nextChargeAt'])
@Check('CHK_naver_subscriptions_status', `"status" IN (${SUBSCRIPTION_STATUSES.map((s) => `'${s}'`).join(', ')})`)
@Check('CHK_naver_subscriptions_interval', `"interval_unit" IN ('day', 'week', 'month') AND "interval_count" > 0`)
export class NaverSubscriptionEntity {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_naver_subscriptions' })
  id: string;

  /** The caller's subscription ID; unique, which makes create idempotent. */
  @Column({ name: 'external_id', type: 'varchar', length: 64 })
  externalId: string;

  /** Naver `merchantUserId`: a non-identifying user key. */
  @Column({ name: 'customer_id', type: 'varchar', length: 50 })
  customerId: string;

  @Column({ name: 'product_code', type: 'varchar', length: 100 })
  productCode: string;

  @Column({ name: 'product_name', type: 'varchar', length: 255 })
  productName: string;

  /** Charged every period, in won. */
  @Column({ type: 'bigint', transformer: bigintAsNumber })
  amount: number;

  @Column({ type: 'char', length: 3, default: 'KRW' })
  currency: Currency;

  @Column({ name: 'interval_unit', type: 'varchar', length: 8 })
  intervalUnit: IntervalUnit;

  @Column({ name: 'interval_count', type: 'int', default: 1 })
  intervalCount: number;

  @Column({ type: 'varchar', length: 16 })
  status: NaverSubscriptionStatus;

  /** Registration reserveId; the unsigned returnUrl must carry this one. */
  @Column({ name: 'reserve_id', type: 'varchar', length: 64, nullable: true })
  reserveId: string | null;

  @Column({ name: 'redirect_url', type: 'text', nullable: true })
  redirectUrl: string | null;

  /** Naver's registration number, set once registration completes. */
  @Column({ name: 'recurrent_id', type: 'varchar', length: 64, nullable: true })
  recurrentId: string | null;

  /** Requested first charge time. Null: charge as soon as registration completes. */
  @Column({ name: 'start_at', type: 'timestamptz', nullable: true })
  startAt: Date | null;

  /** Billing dates are counted from here: period `anchor_period + n` starts n intervals after it. */
  @Column({ name: 'anchor_at', type: 'timestamptz', nullable: true })
  anchorAt: Date | null;

  /** Periods already paid when `anchor_at` was set. Moves forward when a late payment restarts the cycle. */
  @Column({ name: 'anchor_period', type: 'int', default: 0 })
  anchorPeriod: number;

  /** Periods paid so far. The next charge is for period `periods_paid + 1`. */
  @Column({ name: 'periods_paid', type: 'int', default: 0 })
  periodsPaid: number;

  /** Failed attempts for the current period. Reset after a successful charge. */
  @Column({ name: 'failed_attempts', type: 'int', default: 0 })
  failedAttempts: number;

  @Column({ name: 'next_charge_at', type: 'timestamptz', nullable: true })
  nextChargeAt: Date | null;

  /** Lease taken by the scheduler while charging, so two instances never charge the same row. */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  /** Naver result code or our reason for the last failure. */
  @Column({ name: 'last_error', type: 'varchar', length: 255, nullable: true })
  lastError: string | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
