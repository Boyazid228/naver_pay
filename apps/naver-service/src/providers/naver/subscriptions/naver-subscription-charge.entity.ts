import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { PaymentEntity } from '../../../payments/payment.entity.js';
import { NaverSubscriptionEntity } from './naver-subscription.entity.js';

/**
 * One charge attempt of a Naver subscription. The money side lives in the shared
 * `payments` row (`payment_id`), so lookups and refunds go through `/payments`
 * like any other Naver payment.
 */
@Entity('naver_subscription_charges')
@Unique('UQ_naver_subscription_charges_attempt', ['subscriptionId', 'period', 'attempt'])
@Unique('UQ_naver_subscription_charges_charge', ['chargeId'])
@Index('IDX_naver_subscription_charges_payment', ['paymentId'])
export class NaverSubscriptionChargeEntity {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_naver_subscription_charges' })
  id: string;

  @Column({ name: 'subscription_id', type: 'uuid' })
  subscriptionId: string;

  @ManyToOne(() => NaverSubscriptionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'subscription_id', foreignKeyConstraintName: 'FK_naver_subscription_charges_subscription' })
  subscription?: NaverSubscriptionEntity;

  /** 1-based billing period. */
  @Column({ type: 'int' })
  period: number;

  /** 1-based attempt within the period. */
  @Column({ type: 'int' })
  attempt: number;

  /** Naver `merchantPayId`, also the `payments.order_id`. */
  @Column({ name: 'charge_id', type: 'varchar', length: 64 })
  chargeId: string;

  /** Set once Naver reserved the charge and the `payments` row exists. */
  @Column({ name: 'payment_id', type: 'uuid', nullable: true })
  paymentId: string | null;

  @ManyToOne(() => PaymentEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'payment_id', foreignKeyConstraintName: 'FK_naver_subscription_charges_payment' })
  payment?: PaymentEntity;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
