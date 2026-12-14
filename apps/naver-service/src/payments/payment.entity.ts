import type { Currency, PaymentStatus, ProviderName } from '@payments/core';
import { Check, Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';

/** Postgres returns bigint as a string; amounts are always within the safe integer range. */
const bigintAsNumber = {
  to: (value: number) => value,
  from: (value: string | null) => (value === null ? null : Number(value)),
};

/**
 * One row per payment, for every provider. Shared by both teams: change it in
 * a small PR with a migration, like `@payments/core`.
 */
@Entity('payments')
@Unique('UQ_payments_provider_order', ['provider', 'orderId'])
@Unique('UQ_payments_provider_payment', ['provider', 'providerPaymentId'])
@Check('CHK_payments_provider', `"provider" IN ('google', 'naver')`)
@Check('CHK_payments_status', `"status" IN ('pending', 'paid', 'failed', 'cancelled', 'refunded')`)
export class PaymentEntity {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_payments' })
  id: string;

  @Column({ type: 'varchar', length: 16 })
  provider: ProviderName;

  /** The caller's order ID; unique per provider, which makes create idempotent. */
  @Column({ name: 'order_id', type: 'varchar', length: 64 })
  orderId: string;

  /** The provider's own payment / transaction ID. */
  @Column({ name: 'provider_payment_id', type: 'varchar', length: 128 })
  providerPaymentId: string;

  @Column({ type: 'varchar', length: 16 })
  status: PaymentStatus;

  /** When `status` took effect. An event older than this never overwrites it. */
  @Column({ name: 'status_changed_at', type: 'timestamptz', default: () => 'now()' })
  statusChangedAt: Date;

  /** Smallest currency unit (KRW: won, USD: cents). */
  @Column({ type: 'bigint', transformer: bigintAsNumber })
  amount: number;

  @Column({ type: 'char', length: 3 })
  currency: Currency;

  @Column({ name: 'product_name', type: 'varchar', length: 255 })
  productName: string;

  @Column({ name: 'customer_id', type: 'varchar', length: 128, nullable: true })
  customerId: string | null;

  @Column({ name: 'redirect_url', type: 'text', nullable: true })
  redirectUrl: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, string> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
