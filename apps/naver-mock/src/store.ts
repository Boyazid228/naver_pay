/**
 * In-memory state of the mock Naver Pay and the API logic.
 *
 * Shapes, field names and result codes follow the Naver Pay partner API docs
 * (One-time payment v2/v2.2/v2.3/v1 and Recurrent payment v1/v3). Restart the
 * mock (or POST /__mock/reset) to start from scratch.
 */

export interface ApiResult {
  /** HTTP status. Naver answers business errors with 200 and a non-Success `code`. */
  status: number;
  body: { code: string; message: string; body?: unknown };
}

export const ok = (body: unknown): ApiResult => ({ status: 200, body: { code: 'Success', message: 'Success', body } });
export const fail = (code: string, message: string, status = 200): ApiResult => ({ status, body: { code, message } });

/** One approval or cancel record, as returned by apply/payment and list/history. */
export interface PaymentDetail {
  paymentId: string;
  payHistId: string;
  merchantId: string;
  merchantName: string;
  merchantPayKey: string;
  merchantPayTransactionKey: string;
  merchantUserKey: string;
  productName: string;
  admissionTypeCode: '01' | '03' | '04';
  admissionState: 'SUCCESS' | 'FAIL';
  admissionYmdt: string;
  tradeConfirmYmdt: string;
  totalPayAmount: number;
  applyPayAmount: number;
  primaryPayAmount: number;
  npointPayAmount: number;
  giftCardAmount: number;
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
  settleExpected: boolean;
  settleExpectAmount: number;
  payCommissionAmount: number;
  merchantExtraParameter: string;
  extraDeduction: boolean;
  useCfmYmdt: string;
  userIdentifier: string;
  cancelRequester?: string;
}

/** What the buyer chose on the fake payment page. */
export type PayChoice = 'pay' | 'decline_at_approval' | 'tamper_amount';

export interface Reservation {
  reserveId: string;
  createdAt: number;
  merchantPayKey: string;
  merchantUserKey: string;
  productName: string;
  totalPayAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  returnUrl: string;
  merchantExtraParameter: string;
  /** reserved → (buyer acts on the page) → paid / cancelled / failed */
  state: 'reserved' | 'authorized' | 'cancelled' | 'failed';
  paymentId?: string;
  resultCode?: string;
}

export interface Payment {
  paymentId: string;
  kind: 'one-time' | 'recurrent';
  reserveId?: string;
  recurrentId?: string;
  merchantPayKey: string;
  merchantUserKey: string;
  productName: string;
  totalPayAmount: number;
  taxScopeAmount: number;
  taxExScopeAmount: number;
  merchantExtraParameter: string;
  /** When the buyer confirmed on the page (one-time) or the charge was reserved (recurrent). */
  authorizedAt: number;
  choice: PayChoice;
  /** Approval and cancel records, oldest first. */
  history: PaymentDetail[];
}

export interface RecurrentReservation {
  reserveId: string;
  createdAt: number;
  productCode: string;
  productName: string;
  totalPayAmount: number;
  returnUrl: string;
  merchantUserId: string;
  tempReceiptId?: string;
  recurrentId?: string;
  state: 'reserved' | 'confirmed' | 'approved' | 'cancelled' | 'failed';
}

export interface Recurrent {
  recurrentId: string;
  productCode: string;
  merchantUserId: string;
  recurrentState: 'VALID' | 'EXPIRED';
  registYmdt: string;
  expireYmdt: string;
  expireRequester?: string;
  expireReason?: string;
  /** Demo: the next N charges are declined with this code. */
  declineNext: number;
  declineCode: string;
}

/** A one-shot fault for the next API call whose path contains `match`. */
export interface Fault {
  id: number;
  type: 'timeout' | 'http503' | 'maintenance';
  match: string;
}

export interface LogEntry {
  at: string;
  path: string;
  idempotencyKey?: string;
  status: number;
  code: string;
  note?: string;
}

const MERCHANT = { merchantId: 'np_mock_merchant', merchantName: 'Mock Shop (테스트 가맹점)' };

/** `yyyyMMddHHmmss` in KST, like every Naver timestamp. */
export function kst(date = new Date()): string {
  const d = new Date(date.getTime() + 9 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export class MockStore {
  reservations = new Map<string, Reservation>();
  payments = new Map<string, Payment>();
  recurrentReservations = new Map<string, RecurrentReservation>();
  recurrents = new Map<string, Recurrent>();
  /** `clientId:key` → the first response, replayed with HTTP 409. */
  idempotency = new Map<string, { path: string; result: ApiResult }>();
  faults: Fault[] = [];
  log: LogEntry[] = [];
  private seq = 0;

  reset(): void {
    this.reservations.clear();
    this.payments.clear();
    this.recurrentReservations.clear();
    this.recurrents.clear();
    this.idempotency.clear();
    this.faults = [];
    this.log = [];
  }

  private id(prefix: string): string {
    this.seq += 1;
    return `${kst().slice(0, 8)}${prefix}${String(Date.now() % 1e6).padStart(6, '0')}${String(this.seq).padStart(4, '0')}`;
  }

  addLog(entry: Omit<LogEntry, 'at'>): void {
    this.log.unshift({ at: new Date().toISOString(), ...entry });
    this.log.length = Math.min(this.log.length, 200);
  }

  takeFault(path: string): Fault | undefined {
    const i = this.faults.findIndex((f) => path.includes(f.match));
    return i >= 0 ? this.faults.splice(i, 1)[0] : undefined;
  }

  /* ---------------- One-time payment ---------------- */

  reserve(req: Record<string, unknown>): ApiResult {
    const missing = ['merchantPayKey', 'productName', 'productCount', 'totalPayAmount', 'taxScopeAmount', 'taxExScopeAmount', 'returnUrl'].filter(
      (k) => req[k] === undefined || req[k] === '',
    );
    if (missing.length) return fail('RequireParameter', `필수 파라미터 누락: ${missing.join(', ')}`);
    const total = Number(req.totalPayAmount);
    const taxScope = Number(req.taxScopeAmount);
    const taxEx = Number(req.taxExScopeAmount);
    if (!Number.isInteger(total) || total < 10) return fail('InvalidParameter', 'totalPayAmount는 10원 이상의 정수여야 합니다.');
    if (taxScope + taxEx !== total) return fail('TaxScopeAmountError', '과세/면세 금액의 합이 총 결제 금액과 다릅니다.');
    if (!isUrl(String(req.returnUrl))) return fail('InvalidParameter', 'returnUrl 형식이 올바르지 않습니다.');

    const reserveId = this.id('NPR');
    this.reservations.set(reserveId, {
      reserveId,
      createdAt: Date.now(),
      merchantPayKey: String(req.merchantPayKey),
      merchantUserKey: String(req.merchantUserKey ?? ''),
      productName: String(req.productName),
      totalPayAmount: total,
      taxScopeAmount: taxScope,
      taxExScopeAmount: taxEx,
      returnUrl: String(req.returnUrl),
      merchantExtraParameter: String(req.merchantExtraParameter ?? ''),
      state: 'reserved',
    });
    return ok({ reserveId });
  }

  /** The buyer pressed a button on the payment page. Returns where the browser goes next. */
  completePaymentPage(reserveId: string, action: string): string | undefined {
    const r = this.reservations.get(reserveId);
    if (!r) return undefined;
    if (r.state !== 'reserved') return redirect(r.returnUrl, { resultCode: 'Fail', resultMessage: '이미 처리된 결제입니다.', reserveId });

    if (Date.now() - r.createdAt > 30 * 60_000 || action === 'time_expired') {
      r.state = 'failed';
      r.resultCode = 'TimeExpired';
      return redirect(r.returnUrl, { resultCode: 'TimeExpired', resultMessage: '결제 시간이 초과되었습니다.', reserveId });
    }
    if (action === 'user_cancel') {
      r.state = 'cancelled';
      r.resultCode = 'UserCancel';
      return redirect(r.returnUrl, { resultCode: 'UserCancel', resultMessage: '구매자가 결제를 취소했습니다.', reserveId });
    }
    if (action === 'under_age') {
      r.state = 'failed';
      r.resultCode = 'UnderAgeAmountLimit';
      return redirect(r.returnUrl, { resultCode: 'UnderAgeAmountLimit', resultMessage: '미성년자 결제 한도를 초과했습니다.', reserveId });
    }

    const choice: PayChoice = action === 'decline_at_approval' || action === 'tamper_amount' ? action : 'pay';
    const paymentId = this.id('NP');
    r.state = 'authorized';
    r.paymentId = paymentId;
    r.resultCode = 'Success';
    this.payments.set(paymentId, {
      paymentId,
      kind: 'one-time',
      reserveId,
      merchantPayKey: r.merchantPayKey,
      merchantUserKey: r.merchantUserKey,
      productName: r.productName,
      totalPayAmount: r.totalPayAmount,
      taxScopeAmount: r.taxScopeAmount,
      taxExScopeAmount: r.taxExScopeAmount,
      merchantExtraParameter: r.merchantExtraParameter,
      authorizedAt: Date.now(),
      choice,
      history: [],
    });
    return redirect(r.returnUrl, { resultCode: 'Success', paymentId });
  }

  applyPayment(form: Record<string, string>): ApiResult {
    if (!form.paymentId) return fail('RequireParameter', 'paymentId가 없습니다.');
    const p = this.payments.get(form.paymentId);
    if (!p || p.kind !== 'one-time') return fail('InvalidPaymentId', '유효하지 않은 결제번호입니다.');
    return this.approve(p);
  }

  cancel(form: Record<string, string>): ApiResult {
    const missing = ['paymentId', 'cancelAmount', 'cancelReason', 'cancelRequester', 'taxScopeAmount', 'taxExScopeAmount'].filter((k) => !form[k]);
    if (missing.length) return fail('RequireParameter', `필수 파라미터 누락: ${missing.join(', ')}`);
    const p = this.payments.get(form.paymentId!);
    if (!p) return fail('InvalidPaymentId', '유효하지 않은 결제번호입니다.');
    const approval = p.history.find((h) => h.admissionTypeCode === '01' && h.admissionState === 'SUCCESS');
    if (!approval) return fail('InvalidPaymentId', '승인되지 않은 결제입니다.');

    const cancelled = p.history.filter((h) => h.admissionTypeCode !== '01').reduce((s, h) => s + h.totalPayAmount, 0);
    const rest = approval.totalPayAmount - cancelled;
    const amount = Number(form.cancelAmount);
    const taxScope = Number(form.taxScopeAmount);
    const taxEx = Number(form.taxExScopeAmount);
    if (rest <= 0) return fail('AlreadyCanceled', '이미 전체 취소된 결제입니다.');
    if (!Number.isInteger(amount) || amount <= 0) return fail('InvalidParameter', 'cancelAmount가 올바르지 않습니다.');
    if (amount > rest) return fail('OverRemainAmount', `취소 가능 금액(${rest}원)을 초과했습니다.`);
    if (taxScope + taxEx !== amount) return fail('TaxScopeAmountError', '과세/면세 금액의 합이 취소 금액과 다릅니다.');
    if (form.doCompareRest === '1' && Number(form.expectedRestAmount) !== rest - amount) {
      return fail('RestAmountDiff', `취소 후 남은 금액이 다릅니다. (실제: ${rest - amount}원)`);
    }

    const restAfter = rest - amount;
    const detail = this.detail(p, {
      admissionTypeCode: restAfter === 0 ? '03' : '04',
      totalPayAmount: amount,
      taxScopeAmount: taxScope,
      taxExScopeAmount: taxEx,
      cancelRequester: form.cancelRequester,
    });
    p.history.push(detail);
    const taxScopeRest = approval.taxScopeAmount - p.history.filter((h) => h.admissionTypeCode !== '01').reduce((s, h) => s + h.taxScopeAmount, 0);
    return ok({
      paymentId: p.paymentId,
      payHistId: detail.payHistId,
      primaryPayMeans: 'CARD',
      primaryPayCancelAmount: amount,
      primaryPayRestAmount: restAfter,
      npointCancelAmount: 0,
      npointRestAmount: 0,
      giftCardCancelAmount: 0,
      giftCardRestAmount: 0,
      discountCancelAmount: 0,
      discountRestAmount: 0,
      taxScopeAmount: taxScope,
      taxExScopeAmount: taxEx,
      taxScopeRestAmount: taxScopeRest,
      taxExScopeRestAmount: restAfter - taxScopeRest,
      environmentDepositAmount: 0,
      environmentDepositRestAmount: 0,
      cancelYmdt: detail.admissionYmdt,
      totalRestAmount: restAfter,
      applyRestAmount: restAfter,
    });
  }

  history(paymentId: string, req: Record<string, unknown>): ApiResult {
    const p = this.payments.get(paymentId);
    if (!p) return fail('InvalidPaymentId', '유효하지 않은 결제번호입니다.');
    const type = String(req.approvalType ?? 'ALL');
    const all = [...p.history]
      .reverse()
      .filter((h) => type === 'ALL' || (type === 'APPROVAL' ? h.admissionTypeCode === '01' : h.admissionTypeCode !== '01'));
    const rows = Math.min(Math.max(Number(req.rowsPerPage ?? 20), 1), 100);
    const page = Math.max(Number(req.pageNumber ?? 1), 1);
    const list = all.slice((page - 1) * rows, page * rows);
    return ok({
      list,
      totalCount: all.length,
      responseCount: list.length,
      totalPageCount: Math.max(1, Math.ceil(all.length / rows)),
      currentPageNumber: page,
    });
  }

  /**
   * `v2.3/list/history` without a paymentId: every record whose admissionYmdt is in
   * [startTime, endTime] (yyyyMMddHHmmss, KST; Naver allows at most 31 days).
   */
  historyByTime(req: Record<string, unknown>): ApiResult {
    const start = String(req.startTime ?? '');
    const end = String(req.endTime ?? '');
    if (!/^\d{14}$/.test(start) || !/^\d{14}$/.test(end) || start > end) {
      return fail('InvalidParameter', 'startTime / endTime 형식이 올바르지 않습니다.');
    }
    const type = String(req.approvalType ?? 'ALL');
    const all = [...this.payments.values()]
      .flatMap((p) => p.history)
      .filter((h) => h.admissionYmdt >= start && h.admissionYmdt <= end)
      .filter((h) => type === 'ALL' || (type === 'APPROVAL' ? h.admissionTypeCode === '01' : h.admissionTypeCode !== '01'))
      .sort((a, b) => b.admissionYmdt.localeCompare(a.admissionYmdt));
    const rows = Math.min(Math.max(Number(req.rowsPerPage ?? 20), 1), 100);
    const page = Math.max(Number(req.pageNumber ?? 1), 1);
    const list = all.slice((page - 1) * rows, page * rows);
    return ok({
      list,
      totalCount: all.length,
      responseCount: list.length,
      totalPageCount: Math.max(1, Math.ceil(all.length / rows)),
      currentPageNumber: page,
    });
  }

  /* ---------------- Recurrent payment (자동결제) ---------------- */

  recurrentRegisterReserve(form: Record<string, string>): ApiResult {
    const missing = ['productCode', 'productName', 'totalPayAmount', 'returnUrl', 'merchantUserId'].filter((k) => form[k] === undefined || form[k] === '');
    if (missing.length) return fail('RequireParameter', `필수 파라미터 누락: ${missing.join(', ')}`);
    if (!isUrl(form.returnUrl!)) return fail('InvalidParameter', 'returnUrl 형식이 올바르지 않습니다.');
    const amount = Number(form.totalPayAmount);
    if (!Number.isInteger(amount) || amount < 0) return fail('InvalidParameter', 'totalPayAmount가 올바르지 않습니다.');
    const reserveId = this.id('NRR');
    this.recurrentReservations.set(reserveId, {
      reserveId,
      createdAt: Date.now(),
      productCode: form.productCode!,
      productName: form.productName!,
      totalPayAmount: amount,
      returnUrl: form.returnUrl!,
      merchantUserId: form.merchantUserId!,
      state: 'reserved',
    });
    return ok({ reserveId });
  }

  completeRecurrentPage(reserveId: string, action: string): string | undefined {
    const r = this.recurrentReservations.get(reserveId);
    if (!r) return undefined;
    if (r.state !== 'reserved') return redirect(r.returnUrl, { resultCode: 'Fail', resultMessage: '이미 처리된 등록입니다.', reserveId });
    if (action === 'user_cancel') {
      r.state = 'cancelled';
      return redirect(r.returnUrl, { resultCode: 'UserCancel', resultMessage: '구매자가 등록을 취소했습니다.', reserveId });
    }
    const existing = [...this.recurrents.values()].find(
      (x) => x.recurrentState === 'VALID' && x.merchantUserId === r.merchantUserId && x.productCode === r.productCode,
    );
    if (existing) {
      r.state = 'failed';
      return redirect(r.returnUrl, {
        resultCode: 'DataExist',
        resultMessage: '이미 등록된 자동결제가 있습니다.',
        reserveId,
        recurrentId: existing.recurrentId,
      });
    }
    r.state = 'confirmed';
    r.tempReceiptId = this.id('TMP');
    return redirect(r.returnUrl, { resultCode: 'Success', reserveId, tempReceiptId: r.tempReceiptId });
  }

  recurrentRegisterApprove(form: Record<string, string>): ApiResult {
    if (!form.reserveId || !form.tempReceiptId) return fail('RequireParameter', 'reserveId, tempReceiptId가 필요합니다.');
    const r = this.recurrentReservations.get(form.reserveId);
    if (!r || r.tempReceiptId !== form.tempReceiptId) return fail('InvalidParameter', '등록 예약 정보가 올바르지 않습니다.');
    if (r.state === 'approved' && r.recurrentId) return this.registrationBody(r);
    if (r.state !== 'confirmed') return fail('InvalidParameter', '등록이 완료되지 않은 예약입니다.');
    const recurrentId = this.id('RC');
    r.recurrentId = recurrentId;
    r.state = 'approved';
    this.recurrents.set(recurrentId, {
      recurrentId,
      productCode: r.productCode,
      merchantUserId: r.merchantUserId,
      recurrentState: 'VALID',
      registYmdt: kst(),
      expireYmdt: '',
      declineNext: 0,
      declineCode: 'NotEnoughAccountBalance',
    });
    return this.registrationBody(r);
  }

  private registrationBody(r: RecurrentReservation): ApiResult {
    return ok({
      reserveId: r.reserveId,
      tempReceiptId: r.tempReceiptId,
      recurrentId: r.recurrentId,
      userEmail: 'nav***@naver.com',
      userIdentifier: `mock-user-${r.merchantUserId.length}${r.merchantUserId.slice(-4)}`,
    });
  }

  recurrentPayReserve(form: Record<string, string>): ApiResult {
    const missing = ['recurrentId', 'totalPayAmount', 'taxScopeAmount', 'taxExScopeAmount', 'productName', 'merchantPayId', 'merchantUserId'].filter(
      (k) => form[k] === undefined || form[k] === '',
    );
    if (missing.length) return fail('RequireParameter', `필수 파라미터 누락: ${missing.join(', ')}`);
    const rec = this.recurrents.get(form.recurrentId!);
    if (!rec || rec.recurrentState !== 'VALID') return fail('InvalidRecurrentId', '유효하지 않은 자동결제 등록 번호입니다.');
    const total = Number(form.totalPayAmount);
    if (!Number.isInteger(total) || total < 10) return fail('InvalidParameter', 'totalPayAmount는 10원 이상이어야 합니다.');
    if (Number(form.taxScopeAmount) + Number(form.taxExScopeAmount) !== total) {
      return fail('TaxScopeAmountError', '과세/면세 금액의 합이 총 결제 금액과 다릅니다.');
    }
    const paymentId = this.id('NP');
    this.payments.set(paymentId, {
      paymentId,
      kind: 'recurrent',
      recurrentId: rec.recurrentId,
      merchantPayKey: form.merchantPayId!,
      merchantUserKey: form.merchantUserId!,
      productName: form.productName!,
      totalPayAmount: total,
      taxScopeAmount: Number(form.taxScopeAmount),
      taxExScopeAmount: Number(form.taxExScopeAmount),
      merchantExtraParameter: form.merchantExtraParameter ?? '',
      authorizedAt: Date.now(),
      choice: 'pay',
      history: [],
    });
    return ok({ recurrentId: rec.recurrentId, paymentId });
  }

  recurrentPayApprove(form: Record<string, string>): ApiResult {
    if (!form.paymentId) return fail('RequireParameter', 'paymentId가 없습니다.');
    const p = this.payments.get(form.paymentId);
    if (!p || p.kind !== 'recurrent') return fail('InvalidPaymentId', '유효하지 않은 결제번호입니다.');
    const rec = this.recurrents.get(p.recurrentId!);
    if (!rec || rec.recurrentState !== 'VALID') return fail('InvalidRecurrentId', '유효하지 않은 자동결제 등록 번호입니다.');
    if (rec.declineNext > 0 && !p.history.length) {
      rec.declineNext -= 1;
      p.history.push(this.detail(p, { admissionTypeCode: '01', admissionState: 'FAIL', totalPayAmount: p.totalPayAmount }));
      return fail(rec.declineCode, rec.declineCode === 'NotEnoughAccountBalance' ? '잔액이 부족합니다.' : '결제가 거절되었습니다.');
    }
    const result = this.approve(p);
    if (result.body.code === 'Success') {
      const body = result.body.body as { paymentId: string; detail: PaymentDetail };
      return ok({ recurrentId: rec.recurrentId, paymentId: body.paymentId, detail: body.detail });
    }
    return result;
  }

  recurrentExpire(form: Record<string, string>): ApiResult {
    if (!form.recurrentId || !form.expireRequester || !form.expireReason) {
      return fail('RequireParameter', 'recurrentId, expireRequester, expireReason이 필요합니다.');
    }
    const rec = this.recurrents.get(form.recurrentId);
    if (!rec) return fail('InvalidRecurrentId', '유효하지 않은 자동결제 등록 번호입니다.');
    if (rec.recurrentState === 'EXPIRED') return fail('Expired', '이미 해지된 자동결제입니다.');
    this.expireRecurrent(rec, form.expireRequester, form.expireReason);
    return ok({ recurrentId: rec.recurrentId });
  }

  expireRecurrent(rec: Recurrent, requester: string, reason: string): void {
    rec.recurrentState = 'EXPIRED';
    rec.expireYmdt = kst();
    rec.expireRequester = requester;
    rec.expireReason = reason;
  }

  recurrentList(req: Record<string, unknown>): ApiResult {
    const state = String(req.state ?? 'ALL');
    const all = [...this.recurrents.values()]
      .filter((r) => !req.recurrentId || r.recurrentId === req.recurrentId)
      .filter((r) => state === 'ALL' || r.recurrentState === state)
      .map(({ declineNext: _d, declineCode: _c, merchantUserId: _u, ...r }) => ({
        ...r,
        naverPointUse: 'N',
        primaryPayMeans: 'CARD',
        primaryPayMeansCorpCd: 'C0',
        primaryPayMeansNo: '1234-****-****-5678',
        subPayMeans: '',
        subPayMeansCorpCd: '',
        subPayMeansNo: '',
      }));
    const rows = Math.min(Math.max(Number(req.rowsPerPage ?? 20), 1), 100);
    const page = Math.max(Number(req.pageNumber ?? 1), 1);
    const list = all.slice((page - 1) * rows, page * rows);
    return ok({ list, totalCount: all.length, responseCount: list.length, totalPageCount: Math.max(1, Math.ceil(all.length / rows)), currentPageNumber: page });
  }

  /* ---------------- shared ---------------- */

  /** Approve a one-time payment or a reserved recurrent charge. */
  private approve(p: Payment): ApiResult {
    const done = p.history.find((h) => h.admissionTypeCode === '01' && h.admissionState === 'SUCCESS');
    if (done) return fail('AlreadyComplete', '이미 승인된 결제입니다.');
    if (p.kind === 'one-time' && Date.now() - p.authorizedAt > 10 * 60_000) {
      return fail('TimeExpired', '결제 승인 가능 시간(10분)이 지났습니다.');
    }
    if (p.choice === 'decline_at_approval') {
      p.history.push(this.detail(p, { admissionTypeCode: '01', admissionState: 'FAIL', totalPayAmount: p.totalPayAmount }));
      return fail('Fail', '카드사 승인이 거절되었습니다.');
    }
    // "Amount tampering": what Naver approves differs from what the shop stored for the order.
    const amount = p.choice === 'tamper_amount' ? Math.max(10, Math.floor(p.totalPayAmount / 2)) : p.totalPayAmount;
    const detail = this.detail(p, {
      admissionTypeCode: '01',
      totalPayAmount: amount,
      taxScopeAmount: p.choice === 'tamper_amount' ? amount : p.taxScopeAmount,
      taxExScopeAmount: p.choice === 'tamper_amount' ? 0 : p.taxExScopeAmount,
    });
    p.history.push(detail);
    return ok({ paymentId: p.paymentId, detail });
  }

  private detail(p: Payment, over: Partial<PaymentDetail> & Pick<PaymentDetail, 'admissionTypeCode' | 'totalPayAmount'>): PaymentDetail {
    const now = kst();
    const amount = over.totalPayAmount;
    return {
      paymentId: p.paymentId,
      payHistId: this.id('PH'),
      ...MERCHANT,
      merchantPayKey: p.merchantPayKey,
      merchantPayTransactionKey: '',
      merchantUserKey: p.merchantUserKey,
      productName: p.productName,
      admissionState: 'SUCCESS',
      admissionYmdt: now,
      tradeConfirmYmdt: '',
      applyPayAmount: amount,
      primaryPayAmount: amount,
      npointPayAmount: 0,
      giftCardAmount: 0,
      discountPayAmount: 0,
      taxScopeAmount: amount,
      taxExScopeAmount: 0,
      environmentDepositAmount: 0,
      primaryPayMeans: 'CARD',
      cardCorpCode: 'C0',
      cardNo: '1234-****-****-5678',
      cardAuthNo: String(10_000_000 + Math.floor(Math.random() * 89_999_999)),
      cardInstCount: 0,
      usedCardPoint: false,
      bankCorpCode: '',
      bankAccountNo: '',
      settleExpected: false,
      settleExpectAmount: Math.round(amount * 0.97),
      payCommissionAmount: Math.round(amount * 0.03),
      merchantExtraParameter: p.merchantExtraParameter,
      extraDeduction: false,
      useCfmYmdt: '',
      userIdentifier: `mock-user-${p.merchantUserKey.slice(-4)}`,
      ...over,
    };
  }
}

function isUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Add Naver's result parameters to the merchant's returnUrl, keeping its own query. */
function redirect(returnUrl: string, params: Record<string, string>): string {
  const u = new URL(returnUrl);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}
