import type { PaymentStatus, ProviderName } from '@payments/core';
import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import type { StatusDecision } from './payment-status.js';
import { PaymentEntity } from './payment.entity.js';

/** Where a status event came from. */
export type PaymentEventSource = 'api' | 'webhook' | 'reconcile';

/**
 * Append-only history of every status event for a payment, shared by both teams.
 *
 * Rows are only ever inserted, never updated. A webhook is recorded at most once:
 * `(provider, provider_event_id)` is unique, so a retried webhook is detected and
 * skipped instead of being applied twice.
 */
@Entity('payment_events')
@Index('UQ_payment_events_provider_event', ['provider', 'providerEventId'], {
  unique: true,
  where: '"provider_event_id" IS NOT NULL',
})
@Index('IDX_payment_events_payment', ['paymentId', 'occurredAt'])
@Check('CHK_payment_events_source', `"source" IN ('api', 'webhook', 'reconcile')`)
@Check('CHK_payment_events_outcome', `"outcome" IN ('applied', 'unchanged', 'stale', 'rejected')`)
export class PaymentEventEntity {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_payment_events' })
  id: string;

  @Column({ name: 'payment_id', type: 'uuid' })
  paymentId: string;

  @ManyToOne(() => PaymentEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'payment_id', foreignKeyConstraintName: 'FK_payment_events_payment' })
  payment?: PaymentEntity;

  @Column({ type: 'varchar', length: 16 })
  provider: ProviderName;

  @Column({ type: 'varchar', length: 16 })
  source: PaymentEventSource;

  /** The provider's own event ID (webhooks). Null for `api` and `reconcile` events. */
  @Column({ name: 'provider_event_id', type: 'varchar', length: 128, nullable: true })
  providerEventId: string | null;

  /** Status before the event; null for the event that created the payment. */
  @Column({ name: 'from_status', type: 'varchar', length: 16, nullable: true })
  fromStatus: PaymentStatus | null;

  @Column({ name: 'to_status', type: 'varchar', length: 16 })
  toStatus: PaymentStatus;

  /** Whether the event changed the payment, or why it didn't. */
  @Column({ type: 'varchar', length: 16 })
  outcome: StatusDecision;

  /** When the event happened at the source. Used to spot out-of-order events. */
  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;

  /** Untouched provider payload, for debugging only. */
  @Column({ type: 'jsonb', nullable: true })
  raw: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
