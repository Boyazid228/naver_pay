import type { ProviderName } from './types.js';

/**
 * Unified error codes. Each provider maps its own error responses onto these,
 * so the host app can handle errors without knowing which provider failed.
 */
export type PaymentErrorCode =
  | 'INVALID_REQUEST'
  | 'AUTHENTICATION_FAILED'
  | 'PAYMENT_DECLINED'
  | 'INSUFFICIENT_FUNDS'
  | 'DUPLICATE_ORDER'
  | 'NOT_FOUND'
  | 'ALREADY_CANCELLED'
  | 'REFUND_NOT_ALLOWED'
  | 'INVALID_SIGNATURE'
  | 'PROVIDER_UNAVAILABLE'
  | 'NOT_IMPLEMENTED'
  | 'UNKNOWN';

export class PaymentError extends Error {
  override readonly name = 'PaymentError';

  constructor(
    readonly code: PaymentErrorCode,
    message: string,
    readonly provider?: ProviderName,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }

  /** True for errors where retrying the same request later may succeed. */
  get retryable(): boolean {
    return this.code === 'PROVIDER_UNAVAILABLE';
  }
}

export function isPaymentError(err: unknown): err is PaymentError {
  return err instanceof PaymentError;
}
