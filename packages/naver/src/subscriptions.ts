import { PaymentError, type Money } from '@payments/core';
import { NaverApiError, NaverClient, type NaverPaymentDetail, type NaverRecurrentRegistration } from './client.js';
import type { NaverConfig } from './config.js';
import { assertKrw, idempotencyKey, parseKst, parseReturnParams, withQueryParam } from './util.js';

/** Query parameter added to the registration `returnUrl` so the redirect can be tied to a subscription. */
export const NAVER_SUBSCRIPTION_ID_PARAM = 'subscriptionId';

/** Naver's minimum recurrent charge, in KRW. */
const MIN_CHARGE_AMOUNT = 10;

export interface NaverRegistrationRequest {
  /** Our subscription ID. Makes the call idempotent and comes back on the returnUrl. */
  subscriptionId: string;
  /** Our non-identifying user key (Naver `merchantUserId`, ≤50 bytes, no personal data). */
  customerId: string;
  /**
   * Naver blocks a second VALID registration with the same productCode for the
   * same user (`DataExist`). Use one code per plan, or per subscription if a
   * user may hold several of the same plan.
   */
  productCode: string;
  productName: string;
  /** Shown on the registration page as the expected first charge. Nothing is charged. */
  firstAmount: Money;
  /** Where Naver sends the user afterwards. `subscriptionId` is added to it. */
  returnUrl: string;
}

export interface NaverRegistrationStart {
  reserveId: string;
  /** Send the user here (never inside an iframe: Naver login uses X-Frame-Options SAMEORIGIN). */
  redirectUrl: string;
}

/** What the registration returnUrl carried. Unsigned: verify `reserveId` against the stored one. */
export type NaverRegistrationReturn =
  | { ok: true; subscriptionId?: string; reserveId: string; tempReceiptId: string }
  | {
      ok: false;
      subscriptionId?: string;
      reserveId?: string;
      resultCode: string;
      resultMessage?: string;
      /** Only with `DataExist`: the user's existing registration for this productCode. */
      existingRecurrentId?: string;
    };

export interface NaverRegistration {
  recurrentId: string;
  /** Masked e-mail of the Naver user. */
  userEmail: string;
  /** Encrypted per-user value from Naver. */
  userIdentifier: string;
}

export interface NaverChargeRequest {
  recurrentId: string;
  /** Our payment/order number for this charge (`merchantPayId`, ≤64 bytes). One per attempt. */
  chargeId: string;
  customerId: string;
  productName: string;
  amount: Money;
}

export interface NaverChargeResult {
  paymentId: string;
  /** `paid` or `failed`, from Naver's approval record. */
  status: 'paid' | 'failed';
  occurredAt: Date;
  approval: NaverPaymentDetail;
}

export type NaverRegistrationState = 'valid' | 'expired' | 'not_found';

/**
 * Naver Pay recurrent payments (자동결제).
 *
 * `@payments/core` has no subscription contract yet, so this is a Naver-only API
 * next to `NaverPaymentProvider`. The flow:
 * 1. `startRegistration` → send the user to `redirectUrl`.
 * 2. Naver redirects to `returnUrl`; `parseRegistrationReturn` reads it and
 *    `completeRegistration` exchanges it for a `recurrentId`.
 * 3. Whenever a charge is due: `reserveCharge` (store the paymentId!) then `approveCharge`.
 * 4. `expire` ends the registration.
 *
 * Charges are ordinary Naver payments: `NaverPaymentProvider.getPayment`,
 * `refundPayment` and `cancelPayment` work on their paymentId.
 * Every call here sends a deterministic idempotency key, so retrying after a
 * timeout never registers or charges twice.
 */
export class NaverSubscriptions {
  private readonly client: NaverClient;

  constructor(config: NaverConfig, client?: NaverClient) {
    this.client = client ?? new NaverClient(config);
  }

  async startRegistration(request: NaverRegistrationRequest): Promise<NaverRegistrationStart> {
    assertKrw(request.firstAmount);
    if (!request.customerId) {
      throw new PaymentError('INVALID_REQUEST', 'Naver recurrent registration needs a customerId', 'naver');
    }
    const { reserveId } = await this.client.recurrentRegisterReserve(
      {
        productCode: request.productCode,
        productName: request.productName,
        totalPayAmount: request.firstAmount.amount,
        returnUrl: withQueryParam(request.returnUrl, NAVER_SUBSCRIPTION_ID_PARAM, request.subscriptionId),
        merchantUserId: request.customerId,
      },
      idempotencyKey('rreg', request.subscriptionId),
    );
    return { reserveId, redirectUrl: this.client.recurrentRegisterPageUrl(reserveId) };
  }

  /** Read the registration returnUrl query string. Makes no network call. */
  parseRegistrationReturn(query: string): NaverRegistrationReturn {
    const params = parseReturnParams(query);
    const resultCode = params.get('resultCode');
    if (!resultCode) {
      throw new PaymentError('INVALID_REQUEST', 'Naver recurrent return is missing resultCode', 'naver');
    }
    const subscriptionId = params.get(NAVER_SUBSCRIPTION_ID_PARAM) ?? undefined;
    const reserveId = params.get('reserveId') ?? undefined;

    if (resultCode === 'Success') {
      const tempReceiptId = params.get('tempReceiptId');
      if (!reserveId || !tempReceiptId) {
        throw new PaymentError('INVALID_REQUEST', 'Naver recurrent return is missing reserveId or tempReceiptId', 'naver');
      }
      return { ok: true, ...(subscriptionId ? { subscriptionId } : {}), reserveId, tempReceiptId };
    }

    const resultMessage = params.get('resultMessage') ?? undefined;
    const existingRecurrentId = params.get('recurrentId') ?? undefined;
    return {
      ok: false,
      resultCode,
      ...(subscriptionId ? { subscriptionId } : {}),
      ...(reserveId ? { reserveId } : {}),
      ...(resultMessage ? { resultMessage } : {}),
      ...(existingRecurrentId ? { existingRecurrentId } : {}),
    };
  }

  /** 등록 완료. Idempotent per reserveId. */
  async completeRegistration(reserveId: string, tempReceiptId: string): Promise<NaverRegistration> {
    const body = await this.client.recurrentRegisterApprove(
      { reserveId, tempReceiptId },
      idempotencyKey('rregok', `${reserveId}:${tempReceiptId}`),
    );
    return { recurrentId: body.recurrentId, userEmail: body.userEmail, userIdentifier: body.userIdentifier };
  }

  /**
   * Reserve one charge and return Naver's paymentId. Store it before calling
   * `approveCharge`: if the process dies in between, the same `chargeId`
   * returns the same paymentId.
   */
  async reserveCharge(request: NaverChargeRequest): Promise<string> {
    assertKrw(request.amount);
    const amount = request.amount.amount;
    if (amount < MIN_CHARGE_AMOUNT) {
      throw new PaymentError('INVALID_REQUEST', `Naver Pay minimum amount is ${MIN_CHARGE_AMOUNT} KRW`, 'naver');
    }
    const { paymentId } = await this.client.recurrentPayReserve(
      {
        recurrentId: request.recurrentId,
        totalPayAmount: amount,
        // Everything is taxable, same as one-time payments.
        taxScopeAmount: amount,
        taxExScopeAmount: 0,
        productName: request.productName,
        productCount: 1,
        merchantPayId: request.chargeId,
        merchantUserId: request.customerId,
      },
      idempotencyKey('rpay', request.chargeId),
    );
    return paymentId;
  }

  /**
   * Charge a reserved payment. Throws `NaverApiError` when Naver declines
   * (`PAYMENT_DECLINED`, `INSUFFICIENT_FUNDS`, …) or is down (`PROVIDER_UNAVAILABLE`:
   * retry later with the same paymentId).
   */
  async approveCharge(paymentId: string): Promise<NaverChargeResult> {
    let approval: NaverPaymentDetail;
    try {
      approval = (await this.client.recurrentPayApprove(paymentId, idempotencyKey('rapply', paymentId))).detail;
    } catch (err) {
      if (!(err instanceof NaverApiError) || err.naverCode !== 'AlreadyComplete') throw err;
      const original = await this.findApproval(paymentId);
      if (!original) {
        // Naver says the charge went through but history doesn't show it yet:
        // retry later rather than treating it as a decline.
        throw new PaymentError(
          'PROVIDER_UNAVAILABLE',
          `Naver payment ${paymentId} is AlreadyComplete but its approval is not in history yet`,
          'naver',
          { cause: err },
        );
      }
      approval = original;
    }
    return {
      paymentId,
      status: approval.admissionState === 'SUCCESS' ? 'paid' : 'failed',
      occurredAt: parseKst(approval.admissionYmdt) ?? new Date(),
      approval,
    };
  }

  /** 등록 해지. An already expired registration counts as success. */
  async expire(recurrentId: string, reason: string, requester: 'buyer' | 'merchant' = 'merchant'): Promise<void> {
    try {
      await this.client.recurrentExpire(
        {
          recurrentId,
          expireRequester: requester === 'buyer' ? '1' : '2',
          expireReason: reason.slice(0, 256) || 'merchant request',
        },
        idempotencyKey('rexp', recurrentId),
      );
    } catch (err) {
      if (err instanceof NaverApiError && err.naverCode === 'Expired') return;
      throw err;
    }
  }

  /** Whether Naver still allows charges on this registration (users can cancel on Naver's side). */
  async getRegistration(recurrentId: string): Promise<{ state: NaverRegistrationState; raw?: NaverRecurrentRegistration }> {
    let raw: NaverRecurrentRegistration | undefined;
    try {
      raw = await this.client.recurrentRegistration(recurrentId);
    } catch (err) {
      if (err instanceof NaverApiError && err.naverCode === 'InvalidRecurrentId') return { state: 'not_found' };
      throw err;
    }
    if (!raw) return { state: 'not_found' };
    return { state: raw.recurrentState === 'VALID' ? 'valid' : 'expired', raw };
  }

  /**
   * What Naver's history says about a charge whose approval outcome is unknown:
   * `paid` (approved), `not_paid` (history has no successful approval, so a new
   * attempt cannot double-charge), with the approval when there is one.
   */
  async chargeStatus(paymentId: string): Promise<{ status: 'paid' | 'not_paid'; approval?: NaverPaymentDetail }> {
    let approval: NaverPaymentDetail | undefined;
    try {
      approval = await this.findApproval(paymentId);
    } catch (err) {
      // Naver has no record of a payment that was reserved but never approved.
      if (err instanceof NaverApiError && err.naverCode === 'InvalidPaymentId') return { status: 'not_paid' };
      throw err;
    }
    return approval ? { status: 'paid', approval } : { status: 'not_paid' };
  }

  private async findApproval(paymentId: string): Promise<NaverPaymentDetail | undefined> {
    const records = await this.client.history(paymentId);
    return records.find((r) => r.admissionTypeCode === '01' && r.admissionState === 'SUCCESS');
  }
}
