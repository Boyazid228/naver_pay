import {
  PaymentError,
  type PaymentEvent,
  type PaymentProvider,
  type PaymentRequest,
  type PaymentResult,
  type RefundRequest,
  type WebhookInput,
} from '@payments/core';
import { NaverApiError, NaverClient, type NaverPaymentDetail } from './client.js';
import type { NaverConfig } from './config.js';
import {
  assertKrw,
  idempotencyKey,
  krw,
  parseKst,
  parseReturnParams,
  sanitizeUid,
  withQueryParam,
} from './util.js';
import { mapReturnResultCode, summarizeNaverHistory, type NaverPaymentSummary } from './status-map.js';

/** Query parameter the provider adds to `returnUrl` so failed redirects can be tied to an order. */
export const NAVER_ORDER_ID_PARAM = 'orderId';

/** Naver's minimum payment amount, in KRW. */
const MIN_AMOUNT = 10;

/** `PaymentRequest.metadata` keys this provider reads. All optional. */
export const NAVER_METADATA = {
  /** productItems[].categoryType, default `ETC`. See Naver "상품 상세 정보". */
  categoryType: 'naverCategoryType',
  /** productItems[].categoryId, default `ETC`. */
  categoryId: 'naverCategoryId',
  /** productItems[].uid (Naver shopping PID or your product code), default: orderId. */
  productUid: 'naverProductUid',
} as const;

/**
 * Naver Pay one-time payments.
 *
 * Flow (there are no server webhooks):
 * 1. `createPayment` reserves the payment and returns `pending` + `redirectUrl`
 *    (the Naver Pay page). `paymentId` here is Naver's reserveId.
 * 2. Naver redirects the user to `returnUrl?resultCode=…&paymentId=…`.
 * 3. The host passes that query string to `parseWebhook`, which approves the
 *    payment with Naver (within 10 minutes) and returns the final status.
 *    From then on Naver's real `paymentId` is the one to use.
 */
export class NaverPaymentProvider implements PaymentProvider {
  readonly name = 'naver' as const;
  private readonly client: NaverClient;

  constructor(config: NaverConfig, client?: NaverClient) {
    this.client = client ?? new NaverClient(config);
  }

  async createPayment(request: PaymentRequest): Promise<PaymentResult> {
    assertKrw(request.amount);
    if (request.amount.amount < MIN_AMOUNT) {
      throw new PaymentError('INVALID_REQUEST', `Naver Pay minimum amount is ${MIN_AMOUNT} KRW`, 'naver');
    }
    if (!request.returnUrl) {
      throw new PaymentError('INVALID_REQUEST', 'Naver Pay needs a returnUrl', 'naver');
    }

    const meta = request.metadata ?? {};
    const amount = request.amount.amount;
    const { reserveId } = await this.client.reserve(
      {
        merchantPayKey: request.orderId,
        ...(request.customerId ? { merchantUserKey: request.customerId } : {}),
        productName: request.productName,
        productCount: 1,
        totalPayAmount: amount,
        // Everything is taxable unless the host needs tax-exempt support later.
        taxScopeAmount: amount,
        taxExScopeAmount: 0,
        returnUrl: withQueryParam(request.returnUrl, NAVER_ORDER_ID_PARAM, request.orderId),
        productItems: [
          {
            categoryType: meta[NAVER_METADATA.categoryType] ?? 'ETC',
            categoryId: meta[NAVER_METADATA.categoryId] ?? 'ETC',
            uid: sanitizeUid(meta[NAVER_METADATA.productUid] ?? request.orderId),
            name: request.productName,
            count: 1,
          },
        ],
      },
      idempotencyKey('reserve', request.orderId),
    );

    return {
      provider: 'naver',
      paymentId: reserveId,
      orderId: request.orderId,
      status: 'pending',
      amount: request.amount,
      redirectUrl: this.client.paymentPageUrl(reserveId),
      raw: { reserveId },
    };
  }

  async getPayment(paymentId: string): Promise<PaymentResult> {
    const { summary, records } = await this.load(paymentId);
    return {
      provider: 'naver',
      paymentId,
      orderId: summary.merchantPayKey ?? '',
      status: summary.status,
      amount: krw(summary.paidAmount),
      raw: records,
    };
  }

  /** Naver payments are captured on approval, so cancelling = refunding the rest in full. */
  async cancelPayment(paymentId: string, reason?: string): Promise<PaymentResult> {
    return this.cancel(paymentId, undefined, reason);
  }

  async refundPayment(request: RefundRequest): Promise<PaymentResult> {
    if (request.amount) assertKrw(request.amount);
    return this.cancel(request.paymentId, request.amount?.amount, request.reason);
  }

  /**
   * Handle the user's return from the Naver Pay page.
   *
   * `input.body` is the query string of the request that hit `returnUrl`
   * (a leading `?` or a full URL is fine; a JSON object of the same fields
   * works too). Naver does not sign it, so nothing in it is trusted:
   * on success the payment is approved server-to-server and the event is built
   * from Naver's answer. The host must still compare the approved amount
   * (`raw.approval.totalPayAmount`) with the amount it stored for the order.
   */
  async parseWebhook(input: WebhookInput): Promise<PaymentEvent> {
    const params = parseReturnParams(input.body);
    const resultCode = params.get('resultCode');
    if (!resultCode) {
      throw new PaymentError('INVALID_REQUEST', 'Naver return is missing resultCode', 'naver');
    }
    const claimedOrderId = params.get(NAVER_ORDER_ID_PARAM) ?? undefined;

    if (resultCode !== 'Success') {
      const reserveId = params.get('reserveId') ?? '';
      if (!claimedOrderId && !reserveId) {
        throw new PaymentError('INVALID_REQUEST', 'Naver return has neither orderId nor reserveId', 'naver');
      }
      return {
        provider: 'naver',
        type: 'payment.updated',
        paymentId: reserveId,
        orderId: claimedOrderId ?? '',
        status: mapReturnResultCode(resultCode),
        occurredAt: new Date(),
        raw: Object.fromEntries(params),
      };
    }

    const paymentId = params.get('paymentId');
    if (!paymentId) {
      throw new PaymentError('INVALID_REQUEST', 'Naver return is missing paymentId', 'naver');
    }

    const approval = await this.approve(paymentId);
    if (claimedOrderId && approval.merchantPayKey !== claimedOrderId) {
      throw new PaymentError(
        'INVALID_SIGNATURE',
        `Naver payment ${paymentId} belongs to another order than the returnUrl says`,
        'naver',
      );
    }

    return {
      provider: 'naver',
      type: 'payment.updated',
      paymentId,
      orderId: approval.merchantPayKey,
      status: approval.admissionState === 'SUCCESS' ? 'paid' : 'failed',
      occurredAt: parseKst(approval.admissionYmdt) ?? new Date(),
      raw: { approval },
    };
  }

  /** Approve; if Naver says it is already approved, read the approval from history instead. */
  private async approve(paymentId: string): Promise<NaverPaymentDetail> {
    try {
      const body = await this.client.approve(paymentId, idempotencyKey('apply', paymentId));
      return body.detail;
    } catch (err) {
      if (err instanceof NaverApiError && err.naverCode === 'AlreadyComplete') {
        const records = await this.client.history(paymentId);
        const original = records.find((r) => r.admissionTypeCode === '01' && r.admissionState === 'SUCCESS');
        if (original) return original;
      }
      throw err;
    }
  }

  private async cancel(paymentId: string, amount: number | undefined, reason?: string): Promise<PaymentResult> {
    const { summary } = await this.load(paymentId);
    if (summary.status === 'refunded') {
      throw new PaymentError('ALREADY_CANCELLED', `Naver payment ${paymentId} is already fully cancelled`, 'naver');
    }
    if (summary.status !== 'paid') {
      throw new PaymentError('REFUND_NOT_ALLOWED', `Naver payment ${paymentId} was never approved`, 'naver');
    }

    const cancelAmount = amount ?? summary.restAmount;
    if (!Number.isInteger(cancelAmount) || cancelAmount <= 0 || cancelAmount > summary.restAmount) {
      throw new PaymentError(
        'REFUND_NOT_ALLOWED',
        `Cannot cancel ${cancelAmount} KRW; ${summary.restAmount} KRW is left on Naver payment ${paymentId}`,
        'naver',
      );
    }

    // Take the taxable part first; we only ever reserve taxable amounts.
    const taxScopeAmount = Math.min(cancelAmount, summary.taxScopeRestAmount);
    const restAfter = summary.restAmount - cancelAmount;

    const raw = await this.client.cancel(
      {
        paymentId,
        cancelAmount,
        cancelReason: (reason ?? 'merchant request').slice(0, 256),
        cancelRequester: '2',
        taxScopeAmount,
        taxExScopeAmount: cancelAmount - taxScopeAmount,
        // Guards against double refunds: Naver rejects if its remaining amount differs.
        doCompareRest: 1,
        expectedRestAmount: restAfter,
      },
      // Same payment state + same amount → same key, so a retry after a timeout is safe.
      idempotencyKey('cancel', `${paymentId}:${summary.cancelledAmount}:${cancelAmount}`),
    );

    return {
      provider: 'naver',
      paymentId,
      orderId: summary.merchantPayKey ?? '',
      status: restAfter === 0 ? 'refunded' : 'paid',
      amount: krw(summary.paidAmount),
      raw,
    };
  }

  private async load(paymentId: string): Promise<{ summary: NaverPaymentSummary; records: NaverPaymentDetail[] }> {
    const records = await this.client.history(paymentId);
    if (records.length === 0) {
      throw new PaymentError('NOT_FOUND', `Naver payment ${paymentId} not found`, 'naver');
    }
    return { summary: summarizeNaverHistory(records), records };
  }
}

export { idempotencyKey };
