import type { Money } from '@payments/core';
import type { IntervalUnit } from './billing-period.js';
import type { NaverSubscriptionEntity, NaverSubscriptionStatus } from './naver-subscription.entity.js';

export interface NaverSubscriptionView {
  id: string;
  subscriptionId: string;
  customerId: string;
  productName: string;
  amount: Money;
  interval: IntervalUnit;
  intervalCount: number;
  status: NaverSubscriptionStatus;
  /** Send the user here to register (while `registering`). */
  redirectUrl: string | null;
  recurrentId: string | null;
  periodsPaid: number;
  nextChargeAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toSubscriptionView(sub: NaverSubscriptionEntity): NaverSubscriptionView {
  return {
    id: sub.id,
    subscriptionId: sub.externalId,
    customerId: sub.customerId,
    productName: sub.productName,
    amount: { amount: sub.amount, currency: sub.currency },
    interval: sub.intervalUnit,
    intervalCount: sub.intervalCount,
    status: sub.status,
    redirectUrl: sub.status === 'registering' ? sub.redirectUrl : null,
    recurrentId: sub.recurrentId,
    periodsPaid: sub.periodsPaid,
    nextChargeAt: sub.nextChargeAt,
    lastError: sub.lastError,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt,
  };
}
