import { createHash } from 'node:crypto';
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

/**
 * How long after `reserve` a reservation can still turn into a payment: the payment page
 * expires 30 minutes after `reserve` (TimeExpired), approval must follow within 10 minutes,
 * plus 5 minutes for clock differences. After this a reservation without an approval is dead.
 */
export const NAVER_RESERVATION_FINAL_AFTER_MS = 45 * 60_000;

/** Approval error codes that mean Naver definitely did not take the money. */
const DECLINE_CODES: ReadonlySet<string> = new Set(['Fail', 'TimeExpired', 'OwnerAuthFail', 'NotEnoughAccountBalance']);

/**
 * `refundPayment` input. `idempotencyKey` is the host's refund idempotency key (one per
 * refund the caller asked for). It is required for a partial refund (`amount` set); a refund
 * of the whole remaining amount may leave it out, since that can only happen once.
 */
export interface NaverRefundRequest extends RefundRequest {
  idempotencyKey?: string;
}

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
 *    (the Naver Pay page). `paymentId` here is a reservation ID
 *    (`naver-rsv:<reservedAtMs>:<orderHash>:<reserveId>`, see `parseNaverReservationId`),
 *    because Naver has no API that looks up a reservation.
 * 2. Naver redirects the user to `returnUrl?resultCode=…&paymentId=…`.
 * 3. The host passes that query string to `parseWebhook`, which approves the
 *    payment with Naver (within 10 minutes) and returns the final status.
 *    From then on Naver's real `paymentId` is the one to use.
 *
 * `getPayment` / `cancelPayment` also accept the reservation ID, so an order the
 * user abandoned can be checked and cancelled (see `getPayment`).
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
    const reservedAt = new Date();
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
      paymentId: naverReservationId(reserveId, request.orderId, reservedAt),
      orderId: request.orderId,
      status: 'pending',
      amount: request.amount,
      redirectUrl: this.client.paymentPageUrl(reserveId),
      raw: { reserveId, reservedAt: reservedAt.toISOString() },
    };
  }

  /**
   * Status of a payment, by Naver paymentId or by the reservation ID from `createPayment`.
   *
   * For a reservation: `pending` while it can still be paid, then `cancelled` if Naver has
   * no approval for the order in that window. If Naver did approve it (for example the
   * returnUrl request failed after approval), the result carries Naver's real `paymentId`,
   * which the host should store in place of the reservation ID.
   */
  async getPayment(paymentId: string): Promise<PaymentResult> {
    const reservation = parseNaverReservationId(paymentId);
    if (reservation) {
      const state = await this.resolveReservation(reservation);
      if (state.kind !== 'paid') return reservationResult(paymentId, state.kind === 'open' ? 'pending' : 'cancelled');
      return this.toResult(state.paymentId, state.summary, state.records);
    }
    const { summary, records } = await this.load(paymentId);
    return this.toResult(paymentId, summary, records);
  }

  /**
   * Naver payments are captured on approval, so cancelling a paid payment = refunding the
   * rest in full. A reservation that was never approved is cancelled locally: nothing was
   * charged and Naver has no API to void a reservation. If the buyer still pays it, the
   * returnUrl handler must cancel that payment at Naver.
   */
  async cancelPayment(paymentId: string, reason?: string): Promise<PaymentResult> {
    const reservation = parseNaverReservationId(paymentId);
    if (reservation) {
      const state = await this.resolveReservation(reservation);
      if (state.kind !== 'paid') return reservationResult(paymentId, 'cancelled', { localCancel: true });
      return this.cancel(state.paymentId, undefined, reason, 'full');
    }
    return this.cancel(paymentId, undefined, reason, 'full');
  }

  /**
   * Full or partial refund. Pass `idempotencyKey` (see `NaverRefundRequest`): a retry with the
   * same key replays Naver's earlier answer instead of refunding again.
   */
  async refundPayment(request: NaverRefundRequest): Promise<PaymentResult> {
    if (request.amount) assertKrw(request.amount);
    const amount = request.amount?.amount;
    // A partial refund needs the caller's key: an amount-based key would merge two separate
    // refunds of the same amount into one. A refund of the whole rest can only happen once.
    if (amount !== undefined && !request.idempotencyKey) {
      throw new PaymentError('INVALID_REQUEST', 'A partial Naver refund needs an idempotencyKey', 'naver');
    }
    const requestKey = request.idempotencyKey ?? 'rest';

    let paymentId = request.paymentId;
    const reservation = parseNaverReservationId(paymentId);
    if (reservation) {
      const state = await this.resolveReservation(reservation);
      if (state.kind !== 'paid') {
        throw new PaymentError('REFUND_NOT_ALLOWED', `Naver reservation ${reservation.reserveId} was never paid`, 'naver');
      }
      paymentId = state.paymentId;
    }
    return this.cancel(paymentId, amount, request.reason, requestKey);
  }

  /**
   * Handle the user's return from the Naver Pay page.
   *
   * `input.body` is the query string of the request that hit `returnUrl`
   * (a leading `?` or a full URL is fine; a JSON object of the same fields
   * works too). Naver does not sign it, so nothing in it is trusted:
   *
   * - `resultCode=Success`: the payment is approved server-to-server and the event
   *   is built from Naver's answer (`raw.approval`), for the order Naver names
   *   (`merchantPayKey`), even if the URL claims another one (`raw.claimedOrderId`).
   *   The host must still compare the approved amount (`raw.approval.totalPayAmount`)
   *   with the amount it stored for the order.
   * - Naver declines the approval: a `failed` event with `raw.declined`. Its `orderId`
   *   comes from Naver's history when `raw.orderVerified` is true; otherwise it is only
   *   the order the URL claims, and the host must not act on it.
   * - Any other `resultCode`: a `cancelled` / `failed` event built from the URL alone
   *   (`raw.redirect`, `paymentId` = the reserveId in the URL). The host **must** check
   *   that this reserveId belongs to the order (`naverReservationMatches`) before
   *   changing anything, or anyone could cancel any order.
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
        // Nested, so a crafted query parameter can never look like a field this provider sets.
        raw: { redirect: Object.fromEntries(params) },
      };
    }

    const paymentId = params.get('paymentId');
    if (!paymentId) {
      throw new PaymentError('INVALID_REQUEST', 'Naver return is missing paymentId', 'naver');
    }

    let approval: NaverPaymentDetail;
    try {
      approval = await this.approve(paymentId);
    } catch (err) {
      if (err instanceof NaverApiError && DECLINE_CODES.has(err.naverCode)) {
        return this.declinedEvent(paymentId, claimedOrderId, err);
      }
      throw err;
    }

    // The money is taken at this point, so always report it for the order Naver names.
    // A different orderId in the URL means tampering or a bug; the host should log it.
    const orderIdMismatch = claimedOrderId !== undefined && approval.merchantPayKey !== claimedOrderId;
    return {
      provider: 'naver',
      type: 'payment.updated',
      paymentId,
      orderId: approval.merchantPayKey,
      status: approval.admissionState === 'SUCCESS' ? 'paid' : 'failed',
      occurredAt: parseKst(approval.admissionYmdt) ?? new Date(),
      raw: { approval, ...(orderIdMismatch ? { claimedOrderId } : {}) },
    };
  }

  /** A `failed` event for an approval Naver declined; the order is confirmed from history when possible. */
  private async declinedEvent(
    paymentId: string,
    claimedOrderId: string | undefined,
    err: NaverApiError,
  ): Promise<PaymentEvent> {
    let verifiedOrderId: string | undefined;
    try {
      const records = await this.client.history(paymentId);
      verifiedOrderId = records.find((r) => r.merchantPayKey)?.merchantPayKey;
    } catch {
      // Best effort: without history the claimed orderId stays unverified.
    }
    return {
      provider: 'naver',
      type: 'payment.updated',
      paymentId,
      orderId: verifiedOrderId ?? claimedOrderId ?? '',
      status: 'failed',
      occurredAt: new Date(),
      raw: {
        declined: { naverCode: err.naverCode, message: err.message },
        orderVerified: verifiedOrderId !== undefined,
        ...(claimedOrderId !== undefined && claimedOrderId !== verifiedOrderId ? { claimedOrderId } : {}),
      },
    };
  }

  /**
   * Where a reservation stands. Before the approval window ends it is `open`. After that,
   * look for an approval of the same order in Naver's history around the reservation time:
   * found → `paid` (with Naver's real paymentId), not found → `expired`.
   */
  private async resolveReservation(reservation: NaverReservation): Promise<ReservationState> {
    const reservedAt = reservation.reservedAt.getTime();
    if (Date.now() < reservedAt + NAVER_RESERVATION_FINAL_AFTER_MS) return { kind: 'open' };

    const records = await this.client.historyByTime(
      formatKst(new Date(reservedAt - 60_000)),
      formatKst(new Date(reservedAt + NAVER_RESERVATION_FINAL_AFTER_MS)),
      'APPROVAL',
    );
    const approval = records.find(
      (r) =>
        r.admissionTypeCode === '01' &&
        r.admissionState === 'SUCCESS' &&
        orderHash(r.merchantPayKey) === reservation.orderHash,
    );
    if (!approval) return { kind: 'expired' };
    const { summary, records: paymentRecords } = await this.load(approval.paymentId);
    return { kind: 'paid', paymentId: approval.paymentId, summary, records: paymentRecords };
  }

  private toResult(paymentId: string, summary: NaverPaymentSummary, records: NaverPaymentDetail[]): PaymentResult {
    return {
      provider: 'naver',
      paymentId,
      orderId: summary.merchantPayKey ?? '',
      status: summary.status,
      amount: krw(summary.paidAmount),
      raw: records,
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

  /**
   * `requestKey` identifies the caller's request (its refund idempotency key, or `full`).
   * It must not depend on the payment's current state: after a timeout the retry would
   * see the updated state, get a new key and refund a second time.
   */
  private async cancel(
    paymentId: string,
    amount: number | undefined,
    reason: string | undefined,
    requestKey: string,
  ): Promise<PaymentResult> {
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
      // Same caller request → same key, so a retry after a timeout replays Naver's first answer.
      idempotencyKey('cancel', `${paymentId}:${requestKey}`),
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

/** `parseNaverReservationId` result. */
export interface NaverReservation {
  reserveId: string;
  reservedAt: Date;
  /** Short hash of the orderId, to find the order's approval in Naver's history. */
  orderHash: string;
}

type ReservationState =
  | { kind: 'open' }
  | { kind: 'expired' }
  | { kind: 'paid'; paymentId: string; summary: NaverPaymentSummary; records: NaverPaymentDetail[] };

const RESERVATION_ID = /^naver-rsv:(\d{1,15}):([A-Za-z0-9_-]{11}):(.+)$/;

/** The `paymentId` that `createPayment` returns: `naver-rsv:<reservedAtMs>:<orderHash>:<reserveId>`. */
export function naverReservationId(reserveId: string, orderId: string, reservedAt: Date): string {
  return `naver-rsv:${reservedAt.getTime()}:${orderHash(orderId)}:${reserveId}`;
}

/** Splits a reservation ID from `createPayment`; `undefined` for a Naver paymentId. */
export function parseNaverReservationId(paymentId: string): NaverReservation | undefined {
  const m = RESERVATION_ID.exec(paymentId);
  if (!m) return undefined;
  return { reservedAt: new Date(Number(m[1])), orderHash: m[2]!, reserveId: m[3]! };
}

/** True when `reserveId` (from a failure redirect) is the reservation stored as `storedPaymentId`. */
export function naverReservationMatches(storedPaymentId: string, reserveId: string | undefined): boolean {
  return Boolean(reserveId) && parseNaverReservationId(storedPaymentId)?.reserveId === reserveId;
}

function orderHash(orderId: string): string {
  return createHash('sha256').update(orderId).digest('base64url').slice(0, 11);
}

function reservationResult(paymentId: string, status: 'pending' | 'cancelled', extra: object = {}): PaymentResult {
  const reservation = parseNaverReservationId(paymentId)!;
  return {
    provider: 'naver',
    paymentId,
    // Not recoverable from the reservation ID; the host already has it.
    orderId: '',
    status,
    // Nothing has been charged.
    amount: krw(0),
    raw: { reserveId: reservation.reserveId, reservedAt: reservation.reservedAt.toISOString(), ...extra },
  };
}

/** Date → `yyyyMMddHHmmss` in KST (GMT+9). */
function formatKst(date: Date): string {
  return new Date(date.getTime() + 9 * 3_600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export { idempotencyKey };
