import type { PaymentStatus } from '@payments/core';

/**
 * Allowed status changes, following the lifecycle in `packages/core/src/types.ts`:
 *
 *   pending ──► paid ──► refunded
 *      │
 *      ├──► failed
 *      └──► cancelled
 *
 * `failed`, `cancelled` and `refunded` are final: nothing moves out of them.
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  pending: ['paid', 'failed', 'cancelled'],
  paid: ['refunded'],
  failed: [],
  cancelled: [],
  refunded: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * What to do with an incoming status event:
 * - `applied`   change the payment's status
 * - `unchanged` the payment already has this status (e.g. a reconcile that found nothing new)
 * - `stale`     the event happened before the current status was set, so it must not overwrite it
 * - `rejected`  the lifecycle does not allow this change (e.g. `paid → pending`, `refunded → paid`)
 */
export type StatusDecision = 'applied' | 'unchanged' | 'stale' | 'rejected';

export interface CurrentStatus {
  status: PaymentStatus;
  /** When the current status took effect. */
  statusChangedAt: Date;
}

export interface IncomingStatus {
  toStatus: PaymentStatus;
  /** When the event happened at the source (provider timestamp for webhooks). */
  occurredAt: Date;
}

export function decideStatusChange(current: CurrentStatus, incoming: IncomingStatus): StatusDecision {
  if (incoming.toStatus === current.status) {
    return 'unchanged';
  }

  // An older event never overwrites a newer status. `pending` is the starting
  // state, so nothing can be "older" than it; skipping the check there also
  // avoids clock differences between our server and the provider.
  if (current.status !== 'pending' && incoming.occurredAt.getTime() < current.statusChangedAt.getTime()) {
    return 'stale';
  }

  return canTransition(current.status, incoming.toStatus) ? 'applied' : 'rejected';
}
