import { PaymentError, type PaymentErrorCode } from '@payments/core';
import type { NaverConfig } from './config.js';

/**
 * Raw Naver Pay One-time Payment API shapes (per https://docs.pay.naver.com/en/llms.txt).
 * These stay inside `@payments/naver` and are never exported from the package root —
 * `NaverPaymentProvider` maps them to `@payments/core` types.
 */

/** Every Naver Pay response: `{ code, message, body }`; `code` is `Success` on success. */
export interface NaverApiResponse<TBody> {
  code: string;
  message: string;
  body: TBody;
}

export interface NaverProductItem {
  categoryType: string;
  categoryId: string;
  uid: string;
  name: string;
  count: number;
  payReferrer?: string;
  startDate?: string;
  endDate?: string;
  sellerId?: string;
}

/** Request body for `POST /naverpay-partner/naverpay/payments/v2/reserve`. */
export interface NaverReserveRequest {
  modelVersion?: string;
  merchantPayKey: string;
  merchantPayTransactionKey?: string;
  merchantUserKey?: string;
  productName: string;
  productCount: number;
  totalPayAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  environmentDepositAmount?: number;
  returnUrl: string;
  merchantExtraParameter?: string;
  productItems?: NaverProductItem[];
  purchaserName?: string;
  purchaserBirthday?: string;
}

export interface NaverReserveResponseBody {
  reserveId: string;
}

/** Request parameters for `POST /naverpay-partner/naverpay/payments/v2.2/apply/payment`. */
export interface NaverApplyPaymentRequest {
  paymentId: string;
}

export interface NaverSettleInfo {
  settleCreated: boolean;
  totalSettleAmount: number;
  totalCommissionAmount: number;
  primarySettleAmount: number;
  primaryCommissionAmount: number;
  npointSettleAmount: number;
  npointCommissionAmount: number;
  giftCardSettleAmount: number;
  giftCardCommissionAmount: number;
  discountSettleAmount: number;
  discountCommissionAmount: number;
}

/** `admissionTypeCode`: 01 payment, 03 full cancel, 04 partial cancel. */
export type NaverAdmissionTypeCode = '01' | '03' | '04' | (string & {});

/** One approval or cancel record: the approve `detail` and each history list entry. */
export interface NaverPaymentDetail {
  paymentId: string;
  payHistId: string;
  merchantId: string;
  merchantName: string;
  masterMerchantId?: string;
  masterMerchantName?: string;
  merchantPayKey: string;
  merchantPayTransactionKey?: string;
  merchantUserKey: string;
  productName: string;
  admissionTypeCode: NaverAdmissionTypeCode;
  /** SUCCESS or FAIL. */
  admissionState: 'SUCCESS' | 'FAIL' | (string & {});
  /** yyyyMMddHHmmss, KST. */
  admissionYmdt: string;
  tradeConfirmYmdt: string;
  totalPayAmount: number;
  applyPayAmount: number;
  primaryPayAmount: number;
  npointPayAmount: number;
  giftCardAmount?: number;
  giftCardPayAmount?: number;
  discountPayAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  environmentDepositAmount: number;
  primaryPayMeans: string;
  cardCorpCode: string;
  cardNo: string;
  cardAuthNo: string;
  cardInstCount: number;
  usedCardPoint: boolean;
  bankCorpCode: string;
  bankAccountNo: string;
  settleExpected?: boolean;
  settleExpectAmount?: number;
  payCommissionAmount?: number;
  settleInfo?: NaverSettleInfo;
  merchantExtraParameter: string;
  userIdentifier?: string;
  extraDeduction: boolean;
  useCfmYmdt: string;
  cancelRequester?: string;
}

export interface NaverApplyPaymentResponseBody {
  paymentId: string;
  detail: NaverPaymentDetail;
}

/** Request parameters for `POST /naverpay-partner/naverpay/payments/v2.3/list/history/{paymentId}`. */
export interface NaverHistoryByPaymentIdRequest {
  paymentId: string;
  approvalType?: 'ALL' | 'APPROVAL' | 'CANCEL';
  pageNumber?: number;
  rowsPerPage?: number;
  collectChainGroup?: number;
}

/** Request body for `POST /naverpay-partner/naverpay/payments/v2.3/list/history`. */
export interface NaverHistoryByTimeRequest {
  /** yyyyMMddHHmmss, KST. The window may be at most 31 days. */
  startTime: string;
  endTime: string;
  approvalType?: 'ALL' | 'APPROVAL' | 'CANCEL';
  pageNumber?: number;
  rowsPerPage?: number;
  collectChainGroup?: number;
}

export interface NaverHistoryListResponseBody {
  list: NaverPaymentDetail[];
  totalCount: number;
  responseCount: number;
  totalPageCount: number;
  currentPageNumber: number;
}

/** Request parameters for `POST /naverpay-partner/naverpay/payments/v1/cancel`. */
export interface NaverCancelRequest {
  paymentId: string;
  merchantPayTransactionKey?: string;
  cancelAmount: number;
  cancelReason: string;
  /** 1: buyer, 2: merchant admin. Naver says use 2 when unsure. */
  cancelRequester: '1' | '2';
  taxScopeAmount: number;
  taxExScopeAmount: number;
  environmentDepositAmount?: number;
  /** 1: Naver checks that `expectedRestAmount` matches its own remaining amount. */
  doCompareRest?: 0 | 1;
  expectedRestAmount?: number;
}

export interface NaverCancelResponseBody {
  paymentId: string;
  payHistId: string;
  primaryPayMeans: string;
  primaryPayCancelAmount: number;
  primaryPayRestAmount: number;
  npointCancelAmount: number;
  npointRestAmount: number;
  giftCardCancelAmount: number;
  giftCardRestAmount: number;
  discountCancelAmount: number;
  discountRestAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  taxScopeRestAmount: number;
  taxExScopeRestAmount: number;
  environmentDepositAmount: number;
  environmentDepositRestAmount: number;
  cancelYmdt: string;
  totalRestAmount: number;
  applyRestAmount: number;
}

/* ---------- Recurrent payments (자동결제) ---------- */

/** Request parameters for `POST .../recurrent/regist/v1/reserve` (form). */
export interface NaverRecurrentRegisterReserveRequest {
  /** Blocks duplicate registrations per user: one VALID registration per productCode. */
  productCode: string;
  productName: string;
  productCount?: number;
  /** Shown to the user as the expected first charge; nothing is charged. May be 0. */
  totalPayAmount: number;
  returnUrl: string;
  /** Our non-identifying user key (no personal data). */
  merchantUserId: string;
  purchaserName?: string;
  purchaserBirthday?: string;
  subMerchantName?: string;
  subMerchantId?: string;
}

export interface NaverRecurrentRegisterReserveResponseBody {
  reserveId: string;
}

/** Request parameters for `POST .../recurrent/regist/v1/approval` (form). */
export interface NaverRecurrentRegisterApprovalRequest {
  reserveId: string;
  /** From the returnUrl redirect. */
  tempReceiptId: string;
}

export interface NaverRecurrentRegisterApprovalResponseBody {
  reserveId: string;
  tempReceiptId: string;
  /** The registration number used for every later charge. */
  recurrentId: string;
  /** Masked. */
  userEmail: string;
  userIdentifier: string;
}

/** Request parameters for `POST .../recurrent/pay/v3/reserve` (form). */
export interface NaverRecurrentPayReserveRequest {
  recurrentId: string;
  /** At least 10 KRW. */
  totalPayAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  productName: string;
  productCount?: number;
  /** Our payment / order number for this charge (≤64 bytes). */
  merchantPayId: string;
  merchantPayTransactionKey?: string;
  merchantUserId: string;
  merchantExtraParameter?: string;
  /** yyyyMMdd; only for merchants settled on usage-completion date. */
  useCfmYmdt?: string;
}

export interface NaverRecurrentPayReserveResponseBody {
  recurrentId: string;
  paymentId: string;
}

export interface NaverRecurrentPayApprovalResponseBody {
  recurrentId: string;
  paymentId: string;
  detail: NaverPaymentDetail;
}

/** Request parameters for `POST .../recurrent/expire/v1/request` (form). */
export interface NaverRecurrentExpireRequest {
  recurrentId: string;
  /** 1: buyer, 2: merchant admin. Naver says use 2 when unsure. */
  expireRequester: '1' | '2';
  expireReason: string;
}

export interface NaverRecurrentExpireResponseBody {
  recurrentId: string;
}

/** Request body for `POST .../recurrent/v1/list` (JSON). */
export interface NaverRecurrentListRequest {
  recurrentId?: string;
  searchDateType?: 'CREATED_DATE' | 'EXPIRED_DATE';
  startTime?: string;
  endTime?: string;
  state?: 'VALID' | 'EXPIRED' | 'ALL';
  pageNumber?: number;
  rowsPerPage?: number;
  collectChainGroup?: number;
}

export interface NaverRecurrentRegistration {
  recurrentId: string;
  productCode: string;
  naverPointUse: string;
  primaryPayMeans: string;
  primaryPayMeansCorpCd: string;
  primaryPayMeansNo: string;
  subPayMeans: string;
  subPayMeansCorpCd: string;
  subPayMeansNo: string;
  /** VALID or EXPIRED. */
  recurrentState: 'VALID' | 'EXPIRED' | (string & {});
  registYmdt: string;
  expireYmdt: string;
  /** 1 buyer, 2 merchant admin, 3 Naver Pay admin, 4 Naver Pay center. */
  expireRequester?: string;
  expireReason?: string;
  expireRequesterId?: string;
  subMerchantName?: string;
  subMerchantId?: string;
}

export interface NaverRecurrentListResponseBody {
  list: NaverRecurrentRegistration[];
  totalCount: number;
  responseCount: number;
  totalPageCount: number;
  currentPageNumber: number;
}

/** A Naver API call that came back with a non-Success `code`. */
export class NaverApiError extends PaymentError {
  constructor(
    code: PaymentErrorCode,
    readonly naverCode: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, 'naver', options);
  }
}

/** Naver result codes → shared error codes. Unknown codes become UNKNOWN. */
const ERROR_CODES: Record<string, PaymentErrorCode> = {
  RequireParameter: 'INVALID_REQUEST',
  InvalidParameter: 'INVALID_REQUEST',
  RequireCondition: 'INVALID_REQUEST',
  TimeConditionError: 'INVALID_REQUEST',
  TaxScopeAmountError: 'INVALID_REQUEST',
  TaxScopeAmtGreaterThanRemainError: 'INVALID_REQUEST',
  InvalidMerchant: 'AUTHENTICATION_FAILED',
  InvalidPaymentId: 'NOT_FOUND',
  InvalidRecurrentId: 'NOT_FOUND',
  Fail: 'PAYMENT_DECLINED',
  TimeExpired: 'PAYMENT_DECLINED',
  OwnerAuthFail: 'PAYMENT_DECLINED',
  UnderAgeAmountLimit: 'PAYMENT_DECLINED',
  FailUnderAgeAmountLimitValidation: 'PAYMENT_DECLINED',
  PaymentBlocked: 'PAYMENT_DECLINED',
  NotEnoughAccountBalance: 'INSUFFICIENT_FUNDS',
  AlreadyComplete: 'DUPLICATE_ORDER',
  AlreadyCanceled: 'ALREADY_CANCELLED',
  /** Recurrent registration already expired. */
  Expired: 'ALREADY_CANCELLED',
  /** The user already has a VALID registration for this productCode. */
  DataExist: 'DUPLICATE_ORDER',
  OverRemainAmount: 'REFUND_NOT_ALLOWED',
  CancelDeadlineExpired: 'REFUND_NOT_ALLOWED',
  RestAmountDiff: 'REFUND_NOT_ALLOWED',
  InvalidDiscountCancelCondition: 'REFUND_NOT_ALLOWED',
  // Temporary states: retrying the same request later can succeed.
  AlreadyOnGoing: 'PROVIDER_UNAVAILABLE',
  PreCancelNotComplete: 'PROVIDER_UNAVAILABLE',
  MaintenanceOngoing: 'PROVIDER_UNAVAILABLE',
  FaultCheckOngoing: 'PROVIDER_UNAVAILABLE',
  BankMaintenance: 'PROVIDER_UNAVAILABLE',
  /** Bank check time, 23:45–00:10 KST. */
  BankCheckTime: 'PROVIDER_UNAVAILABLE',
};

const API_HOSTS = {
  sandbox: 'https://dev-pay.paygate.naver.com',
  production: 'https://pay.paygate.naver.com',
} as const;

const PAYMENT_PAGE_HOSTS = {
  sandbox: 'https://test-m.pay.naver.com',
  production: 'https://m.pay.naver.com',
} as const;

/**
 * Fixed for every merchant: Naver's docs give the URL format as
 * `https://{API 도메인}/naverpay-partner/naverpay/payments/{API 버전}/{API명}`.
 * The merchant is identified by the client ID / chain ID headers, not by the path.
 */
const API_PREFIX = '/naverpay-partner/naverpay/payments';
const DEFAULT_TIMEOUT_MS = 60_000;

type Fetch = typeof fetch;

interface CallOptions {
  json?: unknown;
  form?: Record<string, string | number | undefined>;
  idempotencyKey?: string;
  /** Result codes other than `Success` that still carry a usable body. */
  acceptCodes?: readonly string[];
}

/** Thin HTTP layer over the Naver Pay API. All network calls live here. */
export class NaverClient {
  private readonly fetchFn: Fetch;

  constructor(
    private readonly config: NaverConfig,
    fetchFn?: Fetch,
  ) {
    this.fetchFn = fetchFn ?? ((...args) => fetch(...args));
  }

  /** The Naver Pay page the user is redirected to after `reserve`. */
  paymentPageUrl(reserveId: string): string {
    return `${this.pageHost()}/payments/${encodeURIComponent(reserveId)}`;
  }

  /** Reserve a one-time payment. Returns the reserveId for the payment page. */
  async reserve(request: NaverReserveRequest, idempotencyKey?: string): Promise<NaverReserveResponseBody> {
    return this.call<NaverReserveResponseBody>('/v2/reserve', {
      json: { modelVersion: '2', ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /**
   * Approve (capture) a payment after the user came back to `returnUrl` with
   * `resultCode=Success`. Must be called within 10 minutes.
   */
  async approve(paymentId: string, idempotencyKey?: string): Promise<NaverApplyPaymentResponseBody> {
    return this.call<NaverApplyPaymentResponseBody>('/v2.2/apply/payment', {
      form: { paymentId },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** Cancel a paid payment, fully or partially. Naver has no separate refund API. */
  async cancel(request: NaverCancelRequest, idempotencyKey?: string): Promise<NaverCancelResponseBody> {
    return this.call<NaverCancelResponseBody>('/v1/cancel', {
      form: { ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
      // Naver: "cancel not finished yet but will be re-processed automatically;
      // treat it as cancelled and do not retry".
      acceptCodes: ['CancelNotComplete'],
    });
  }

  /** All approval and cancel records for one payment, following every page. */
  async history(paymentId: string): Promise<NaverPaymentDetail[]> {
    const records: NaverPaymentDetail[] = [];
    for (let page = 1; ; page++) {
      const body = await this.call<NaverHistoryListResponseBody>(`/v2.3/list/history/${encodeURIComponent(paymentId)}`, {
        json: { pageNumber: page, rowsPerPage: 100 } satisfies Omit<NaverHistoryByPaymentIdRequest, 'paymentId'>,
      });
      records.push(...(body.list ?? []));
      if (page >= (body.totalPageCount ?? 1)) return records;
    }
  }

  /** The Naver Pay page where the user registers a recurrent payment method. */
  recurrentRegisterPageUrl(reserveId: string): string {
    return `${this.pageHost()}/payments/recurrent/${encodeURIComponent(reserveId)}`;
  }

  /** 자동결제 등록 예약: returns the reserveId for the registration page. */
  async recurrentRegisterReserve(
    request: NaverRecurrentRegisterReserveRequest,
    idempotencyKey?: string,
  ): Promise<NaverRecurrentRegisterReserveResponseBody> {
    return this.call<NaverRecurrentRegisterReserveResponseBody>('/recurrent/regist/v1/reserve', {
      form: { ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** 자동결제 등록 완료: turns the returnUrl's tempReceiptId into a recurrentId. */
  async recurrentRegisterApprove(
    request: NaverRecurrentRegisterApprovalRequest,
    idempotencyKey?: string,
  ): Promise<NaverRecurrentRegisterApprovalResponseBody> {
    return this.call<NaverRecurrentRegisterApprovalResponseBody>('/recurrent/regist/v1/approval', {
      form: { ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** 자동결제 예약: creates the paymentId for one charge. */
  async recurrentPayReserve(
    request: NaverRecurrentPayReserveRequest,
    idempotencyKey?: string,
  ): Promise<NaverRecurrentPayReserveResponseBody> {
    return this.call<NaverRecurrentPayReserveResponseBody>('/recurrent/pay/v3/reserve', {
      form: { ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** 자동결제 승인: charges the reserved payment. Naver asks for a 60s timeout. */
  async recurrentPayApprove(paymentId: string, idempotencyKey?: string): Promise<NaverRecurrentPayApprovalResponseBody> {
    return this.call<NaverRecurrentPayApprovalResponseBody>('/recurrent/pay/v3/approval', {
      form: { paymentId },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** 자동결제 등록 해지: no further charges are possible on this recurrentId. */
  async recurrentExpire(
    request: NaverRecurrentExpireRequest,
    idempotencyKey?: string,
  ): Promise<NaverRecurrentExpireResponseBody> {
    return this.call<NaverRecurrentExpireResponseBody>('/recurrent/expire/v1/request', {
      form: { ...request },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  /** 자동결제 등록 내역 조회 for one recurrentId. Undefined if Naver has no such registration. */
  async recurrentRegistration(recurrentId: string): Promise<NaverRecurrentRegistration | undefined> {
    const body = await this.call<NaverRecurrentListResponseBody>('/recurrent/v1/list', {
      json: { recurrentId } satisfies NaverRecurrentListRequest,
    });
    return (body.list ?? []).find((r) => r.recurrentId === recurrentId);
  }

  /**
   * Approval and cancel records of all payments in a time window (`yyyyMMddHHmmss`, KST,
   * at most 31 days), following every page.
   */
  async historyByTime(
    startTime: string,
    endTime: string,
    approvalType: NaverHistoryByTimeRequest['approvalType'] = 'ALL',
  ): Promise<NaverPaymentDetail[]> {
    const records: NaverPaymentDetail[] = [];
    for (let page = 1; ; page++) {
      const body = await this.call<NaverHistoryListResponseBody>('/v2.3/list/history', {
        json: { startTime, endTime, approvalType, pageNumber: page, rowsPerPage: 100 } satisfies NaverHistoryByTimeRequest,
      });
      records.push(...(body.list ?? []));
      if (page >= (body.totalPageCount ?? 1)) return records;
    }
  }

  private pageHost(): string {
    return this.config.paymentPageBaseUrl ?? PAYMENT_PAGE_HOSTS[this.config.environment];
  }

  private async call<T>(path: string, options: CallOptions): Promise<T> {
    const headers: Record<string, string> = {
      'X-Naver-Client-Id': this.config.clientId,
      'X-Naver-Client-Secret': this.config.clientSecret,
      'X-NaverPay-Chain-Id': this.config.chainId,
    };
    if (options.idempotencyKey) headers['X-NaverPay-Idempotency-Key'] = options.idempotencyKey;

    let body: string | undefined;
    if (options.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options.form)) {
        if (value !== undefined) params.set(key, String(value));
      }
      body = params.toString();
    } else if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.json);
    }

    const url = `${this.config.apiBaseUrl ?? API_HOSTS[this.config.environment]}${API_PREFIX}${path}`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      // Timeout or network error: the outcome is unknown, so retry with the same idempotency key.
      throw new PaymentError('PROVIDER_UNAVAILABLE', `Naver Pay request to ${path} failed: ${String(err)}`, 'naver', {
        cause: err,
      });
    }

    if (res.status === 401) {
      throw new NaverApiError('AUTHENTICATION_FAILED', 'Unauthorized', 'Naver Pay rejected the API credentials');
    }
    if (res.status === 503 || res.status >= 500) {
      throw new PaymentError('PROVIDER_UNAVAILABLE', `Naver Pay returned HTTP ${res.status} for ${path}`, 'naver');
    }

    let envelope: Partial<NaverApiResponse<T>> & { code: string };
    try {
      envelope = (await res.json()) as Partial<NaverApiResponse<T>> & { code: string };
    } catch (err) {
      // The timeout also covers reading the body. An abort or a dropped connection here means
      // Naver may already have acted on the request, so it is retryable with the same key.
      if (!(err instanceof SyntaxError)) {
        throw new PaymentError(
          'PROVIDER_UNAVAILABLE',
          `Naver Pay response from ${path} could not be read: ${String(err)}`,
          'naver',
          { cause: err },
        );
      }
      if (res.status === 404) throw new PaymentError('NOT_FOUND', `Naver Pay returned 404 for ${path}`, 'naver');
      throw new PaymentError('UNKNOWN', `Naver Pay returned a non-JSON response (HTTP ${res.status})`, 'naver', {
        cause: err,
      });
    }

    // HTTP 409 = idempotent replay: Naver resends the earlier response, handled like any other.
    const accepted = envelope.code === 'Success' || options.acceptCodes?.includes(envelope.code);
    if (!accepted || envelope.body === undefined) {
      const code = ERROR_CODES[envelope.code] ?? (res.status === 404 ? 'NOT_FOUND' : 'UNKNOWN');
      throw new NaverApiError(code, envelope.code, `Naver Pay ${path}: ${envelope.code} ${envelope.message ?? ''}`.trim());
    }
    return envelope.body;
  }
}
