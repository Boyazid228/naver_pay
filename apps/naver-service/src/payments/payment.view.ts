import type { Money, PaymentStatus, ProviderName } from '@payments/core';
import type { PaymentEntity } from './payment.entity.js';

/** What the API returns for a payment. */
export interface PaymentView {
  id: string;
  provider: ProviderName;
  orderId: string;
  providerPaymentId: string;
  status: PaymentStatus;
  amount: Money;
  redirectUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toView(payment: PaymentEntity): PaymentView {
  return {
    id: payment.id,
    provider: payment.provider,
    orderId: payment.orderId,
    providerPaymentId: payment.providerPaymentId,
    status: payment.status,
    amount: { amount: payment.amount, currency: payment.currency },
    redirectUrl: payment.redirectUrl,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}
