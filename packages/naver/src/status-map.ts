import type { PaymentStatus } from '@payments/core';
import type { NaverPaymentDetail } from './client.js';

/** Naver `admissionTypeCode` values. */
export const ADMISSION_TYPE = {
  PAYMENT: '01',
  FULL_CANCEL: '03',
  PARTIAL_CANCEL: '04',
} as const;

export interface NaverPaymentSummary {
  status: PaymentStatus;
  /** The original approved amount (0 if never approved). */
  paidAmount: number;
  /** Sum of all successful cancels. */
  cancelledAmount: number;
  /** What can still be cancelled. */
  restAmount: number;
  /** Taxable / tax-exempt parts of `restAmount`, needed by the cancel API. */
  taxScopeRestAmount: number;
  taxExScopeRestAmount: number;
  merchantPayKey?: string;
}

/**
 * Fold a payment's history records into the shared status.
 *
 * Naver payments are captured on approval, so a Naver "cancel" is a refund in
 * the shared lifecycle: fully cancelled → `refunded`, partly cancelled → still
 * `paid`. Only successful records count. A payment without a successful
 * approval is `failed`, so it can never count as paid by mistake.
 */
export function summarizeNaverHistory(records: readonly NaverPaymentDetail[]): NaverPaymentSummary {
  const ok = records.filter((r) => r.admissionState === 'SUCCESS');
  const payment = ok.find((r) => r.admissionTypeCode === ADMISSION_TYPE.PAYMENT);
  const cancels = ok.filter(
    (r) => r.admissionTypeCode === ADMISSION_TYPE.FULL_CANCEL || r.admissionTypeCode === ADMISSION_TYPE.PARTIAL_CANCEL,
  );

  if (!payment) {
    return {
      status: 'failed',
      paidAmount: 0,
      cancelledAmount: 0,
      restAmount: 0,
      taxScopeRestAmount: 0,
      taxExScopeRestAmount: 0,
      ...(records[0]?.merchantPayKey ? { merchantPayKey: records[0].merchantPayKey } : {}),
    };
  }

  const sum = (pick: (r: NaverPaymentDetail) => number | undefined) =>
    cancels.reduce((total, r) => total + Math.abs(pick(r) ?? 0), 0);

  const paidAmount = payment.totalPayAmount;
  const cancelledAmount = sum((r) => r.totalPayAmount);
  const restAmount = Math.max(0, paidAmount - cancelledAmount);
  const fullyCancelled =
    restAmount === 0 || cancels.some((r) => r.admissionTypeCode === ADMISSION_TYPE.FULL_CANCEL);

  return {
    status: fullyCancelled ? 'refunded' : 'paid',
    paidAmount,
    cancelledAmount,
    restAmount: fullyCancelled ? 0 : restAmount,
    taxScopeRestAmount: fullyCancelled ? 0 : Math.max(0, (payment.taxScopeAmount ?? paidAmount) - sum((r) => r.taxScopeAmount)),
    taxExScopeRestAmount: fullyCancelled ? 0 : Math.max(0, (payment.taxExScopeAmount ?? 0) - sum((r) => r.taxExScopeAmount)),
    merchantPayKey: payment.merchantPayKey,
  };
}

/**
 * `resultCode` on the returnUrl redirect when the user did not finish paying.
 * `UserCancel` means the buyer closed the window; everything else is a failure.
 */
export function mapReturnResultCode(resultCode: string): PaymentStatus {
  if (resultCode === 'Success') return 'pending'; // still has to be approved
  if (resultCode === 'UserCancel') return 'cancelled';
  return 'failed';
}
