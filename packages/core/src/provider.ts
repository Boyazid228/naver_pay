import type {
  PaymentEvent,
  PaymentRequest,
  PaymentResult,
  ProviderName,
  RefundRequest,
  WebhookInput,
} from './types.js';

/**
 * The contract every payment provider implements.
 *
 * Rules for implementers:
 * - Never leak provider-specific types through this interface; keep them inside
 *   your package and map to the shared types.
 * - Throw `PaymentError` (never raw HTTP/SDK errors) so the host app can handle
 *   errors the same way for every provider.
 * - `createPayment` must be idempotent per `orderId`.
 */
export interface PaymentProvider {
  readonly name: ProviderName;

  /** Start a payment. May return `pending` with a `redirectUrl`. */
  createPayment(request: PaymentRequest): Promise<PaymentResult>;

  /** Fetch the current state from the provider (source of truth). */
  getPayment(paymentId: string): Promise<PaymentResult>;

  /** Cancel a payment that has not been captured / completed yet. */
  cancelPayment(paymentId: string, reason?: string): Promise<PaymentResult>;

  /** Refund a completed payment, fully or partially. */
  refundPayment(request: RefundRequest): Promise<PaymentResult>;

  /** Verify the signature and translate a provider webhook into a unified event. */
  parseWebhook(input: WebhookInput): Promise<PaymentEvent>;
}
