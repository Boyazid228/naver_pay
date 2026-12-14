/**
 * Shared payment types.
 *
 * Changing anything in this file affects BOTH providers and the host app.
 * Make such changes in a small, dedicated PR that both teams review.
 */

export type ProviderName = 'google' | 'naver';

export type Environment = 'sandbox' | 'production';

/** ISO 4217 code. Known codes are listed for autocomplete; any string is accepted. */
export type Currency = 'KRW' | 'USD' | (string & {});

export interface Money {
  /** Integer amount in the currency's smallest unit (KRW: won, USD: cents). */
  amount: number;
  currency: Currency;
}

/**
 * The unified lifecycle every provider maps its own statuses onto.
 *
 *   pending ──► paid ──► refunded
 *      │         │
 *      ├──► failed
 *      └──► cancelled
 */
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';

export interface PaymentRequest {
  /** Your own order ID. Used as the idempotency key towards the provider. */
  orderId: string;
  amount: Money;
  productName: string;
  customerId?: string;
  /** Where the provider should send the user after an off-site payment step. */
  returnUrl?: string;
  metadata?: Record<string, string>;
}

export interface PaymentResult {
  provider: ProviderName;
  /** The provider's own payment / transaction ID. */
  paymentId: string;
  orderId: string;
  status: PaymentStatus;
  amount: Money;
  /** Set when the user must be redirected to the provider to finish paying. */
  redirectUrl?: string;
  /** The untouched provider response, for logging and debugging only. */
  raw?: unknown;
}

export interface RefundRequest {
  paymentId: string;
  /** Omit for a full refund. */
  amount?: Money;
  reason?: string;
}

export interface PaymentEvent {
  provider: ProviderName;
  type: 'payment.updated';
  paymentId: string;
  orderId: string;
  status: PaymentStatus;
  occurredAt: Date;
  raw?: unknown;
}

export interface WebhookInput {
  /** Raw request body exactly as received — needed for signature checks. */
  body: string;
  headers: Record<string, string | undefined>;
}
