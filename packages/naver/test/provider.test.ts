import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PaymentError } from '@payments/core';
import {
  NaverPaymentProvider,
  naverConfigFromEnv,
  naverReservationMatches,
  parseNaverReservationId,
  type NaverConfig,
} from '@payments/naver';
import { NaverClient, type NaverPaymentDetail } from '../src/client.js';
import { mapReturnResultCode, summarizeNaverHistory } from '../src/status-map.js';

const config: NaverConfig = {
  environment: 'sandbox',
  clientId: 'test-client',
  clientSecret: 'test-client-secret',
  chainId: 'test-chain',
};

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}

type Reply = { status?: number; json: unknown } | Error;

/** A fake `fetch` that records calls and answers from a queue. */
function fakeFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: String(init?.body ?? ''),
    });
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected request');
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { fn, calls };
}

function setup(...replies: Reply[]) {
  const { fn, calls } = fakeFetch(...replies);
  const provider = new NaverPaymentProvider(config, new NaverClient(config, fn));
  return { provider, calls };
}

const ok = (body: unknown): Reply => ({ json: { code: 'Success', message: '성공', body } });
const fail = (code: string, status = 200): Reply => ({ status, json: { code, message: 'x' } });

function record(over: Partial<NaverPaymentDetail>): NaverPaymentDetail {
  return {
    paymentId: '20261209NP0000000001',
    payHistId: 'h1',
    merchantPayKey: 'order-1',
    admissionTypeCode: '01',
    admissionYmdt: '20261209120000',
    admissionState: 'SUCCESS',
    merchantId: 'np_merchant',
    merchantName: 'Test merchant',
    merchantUserKey: 'user-1',
    productName: 'Test item',
    tradeConfirmYmdt: '',
    totalPayAmount: 15000,
    applyPayAmount: 15000,
    primaryPayAmount: 15000,
    npointPayAmount: 0,
    discountPayAmount: 0,
    taxScopeAmount: 15000,
    taxExScopeAmount: 0,
    environmentDepositAmount: 0,
    primaryPayMeans: 'CARD',
    cardCorpCode: 'C0',
    cardNo: '465887**********',
    cardAuthNo: '17545616',
    cardInstCount: 0,
    usedCardPoint: false,
    bankCorpCode: '',
    bankAccountNo: '',
    merchantExtraParameter: '',
    extraDeduction: false,
    useCfmYmdt: '',
    ...over,
  };
}

const history = (...list: NaverPaymentDetail[]) =>
  ok({ list, totalCount: list.length, responseCount: list.length, totalPageCount: 1, currentPageNumber: 1 });

describe('createPayment', () => {
  it('reserves the payment and returns the Naver Pay page as redirectUrl', async () => {
    const { provider, calls } = setup(ok({ reserveId: 'R123' }));
    const result = await provider.createPayment({
      orderId: 'order-1',
      amount: { amount: 15000, currency: 'KRW' },
      productName: 'Test item',
      customerId: 'u-hash',
      returnUrl: 'https://shop.example/naver/return?x=1',
    });

    expect(result).toMatchObject({
      provider: 'naver',
      orderId: 'order-1',
      status: 'pending',
      amount: { amount: 15000, currency: 'KRW' },
      redirectUrl: 'https://test-m.pay.naver.com/payments/R123',
    });
    expect(result.paymentId).toMatch(/^naver-rsv:\d+:[A-Za-z0-9_-]{11}:R123$/);
    expect(parseNaverReservationId(result.paymentId)).toMatchObject({ reserveId: 'R123' });
    expect(naverReservationMatches(result.paymentId, 'R123')).toBe(true);
    expect(naverReservationMatches(result.paymentId, 'R999')).toBe(false);
    expect(naverReservationMatches(result.paymentId, undefined)).toBe(false);

    const [call] = calls;
    expect(call!.url).toBe('https://dev-pay.paygate.naver.com/naverpay-partner/naverpay/payments/v2/reserve');
    expect(call!.headers).toMatchObject({
      'X-Naver-Client-Id': 'test-client',
      'X-Naver-Client-Secret': 'test-client-secret',
      'X-NaverPay-Chain-Id': 'test-chain',
      'Content-Type': 'application/json',
    });
    expect(call!.headers['X-NaverPay-Idempotency-Key']).toMatch(/^reserve-[A-Za-z0-9_-]+$/);
    expect(call!.headers['X-NaverPay-Idempotency-Key']!.length).toBeLessThanOrEqual(64);
    expect(JSON.parse(call!.body)).toMatchObject({
      modelVersion: '2',
      merchantPayKey: 'order-1',
      merchantUserKey: 'u-hash',
      totalPayAmount: 15000,
      taxScopeAmount: 15000,
      taxExScopeAmount: 0,
      returnUrl: 'https://shop.example/naver/return?x=1&orderId=order-1',
      productItems: [{ categoryType: 'ETC', categoryId: 'ETC', uid: 'order-1', name: 'Test item', count: 1 }],
    });
  });

  it('uses the same idempotency key for the same order', async () => {
    const { provider, calls } = setup(ok({ reserveId: 'R1' }), ok({ reserveId: 'R1' }));
    const req = { orderId: 'o', amount: { amount: 100, currency: 'KRW' }, productName: 'p', returnUrl: 'https://a.b/r' };
    await provider.createPayment(req);
    await provider.createPayment(req);
    expect(calls[0]!.headers['X-NaverPay-Idempotency-Key']).toBe(calls[1]!.headers['X-NaverPay-Idempotency-Key']);
  });

  it('rejects non-KRW, too small amounts and a missing returnUrl without calling Naver', async () => {
    const { provider, calls } = setup();
    const base = { orderId: 'o', productName: 'p', returnUrl: 'https://a.b/r' };
    await expect(provider.createPayment({ ...base, amount: { amount: 100, currency: 'USD' } })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(provider.createPayment({ ...base, amount: { amount: 5, currency: 'KRW' } })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(
      provider.createPayment({ orderId: 'o', productName: 'p', amount: { amount: 100, currency: 'KRW' } }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(calls).toHaveLength(0);
  });

  it('maps Naver error codes and HTTP failures to PaymentError', async () => {
    const req = { orderId: 'o', amount: { amount: 100, currency: 'KRW' }, productName: 'p', returnUrl: 'https://a.b/r' };
    await expect(setup(fail('InvalidMerchant')).provider.createPayment(req)).rejects.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
    });
    await expect(setup(fail('MaintenanceOngoing')).provider.createPayment(req)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    });
    await expect(setup({ status: 401, json: {} }).provider.createPayment(req)).rejects.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
    });
    await expect(setup({ status: 502, json: {} }).provider.createPayment(req)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    await expect(setup(new Error('socket hang up')).provider.createPayment(req)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
  });

  it('accepts an idempotent replay (HTTP 409) as the original answer', async () => {
    const { provider } = setup({ status: 409, json: { code: 'Success', body: { reserveId: 'R9' } } });
    const res = await provider.createPayment({
      orderId: 'o',
      amount: { amount: 100, currency: 'KRW' },
      productName: 'p',
      returnUrl: 'https://a.b/r',
    });
    expect(parseNaverReservationId(res.paymentId)?.reserveId).toBe('R9');
  });
});

describe('parseWebhook (returnUrl redirect)', () => {
  it('approves a successful return and reports paid', async () => {
    const { provider, calls } = setup(ok({ paymentId: 'P1', detail: record({ paymentId: 'P1' }) }));
    const event = await provider.parseWebhook({
      body: '?resultCode=Success&paymentId=P1&orderId=order-1',
      headers: {},
    });

    expect(event).toMatchObject({ provider: 'naver', paymentId: 'P1', orderId: 'order-1', status: 'paid' });
    expect(event.occurredAt.toISOString()).toBe('2026-12-09T03:00:00.000Z');
    expect(calls[0]!.url).toMatch(/\/v2\.2\/apply\/payment$/);
    expect(calls[0]!.body).toBe('paymentId=P1');
    expect(calls[0]!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0]!.headers['X-NaverPay-Idempotency-Key']).toMatch(/^apply-/);
  });

  it('falls back to history when the payment was already approved', async () => {
    const { provider } = setup(fail('AlreadyComplete'), history(record({ paymentId: 'P1' })));
    const event = await provider.parseWebhook({ body: 'resultCode=Success&paymentId=P1', headers: {} });
    expect(event).toMatchObject({ paymentId: 'P1', orderId: 'order-1', status: 'paid' });
  });

  it('reports an approved payment for the order Naver names, even if the URL claims another one', async () => {
    const { provider } = setup(ok({ paymentId: 'P1', detail: record({ merchantPayKey: 'order-1' }) }));
    const event = await provider.parseWebhook({ body: 'resultCode=Success&paymentId=P1&orderId=order-2', headers: {} });
    expect(event).toMatchObject({ paymentId: 'P1', orderId: 'order-1', status: 'paid' });
    expect(event.raw).toMatchObject({ claimedOrderId: 'order-2' });
  });

  it('reports a declined approval as a failed event for the order in Naver history', async () => {
    const { provider } = setup(fail('NotEnoughAccountBalance'), history(record({ admissionState: 'FAIL' })));
    const event = await provider.parseWebhook({ body: 'resultCode=Success&paymentId=P1&orderId=order-1', headers: {} });
    expect(event).toMatchObject({ paymentId: 'P1', orderId: 'order-1', status: 'failed' });
    expect(event.raw).toMatchObject({ declined: { naverCode: 'NotEnoughAccountBalance' }, orderVerified: true });
  });

  it('marks a declined approval unverified when Naver history does not confirm the order', async () => {
    const { provider } = setup(fail('TimeExpired'), history());
    const event = await provider.parseWebhook({ body: 'resultCode=Success&paymentId=P1&orderId=order-9', headers: {} });
    expect(event).toMatchObject({ orderId: 'order-9', status: 'failed' });
    expect(event.raw).toMatchObject({ orderVerified: false, claimedOrderId: 'order-9' });
  });

  it('still throws when the approval outcome is unknown', async () => {
    await expect(
      setup(fail('AlreadyOnGoing')).provider.parseWebhook({ body: 'resultCode=Success&paymentId=P1', headers: {} }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });

  it('turns a user cancel or failure into an event without calling Naver', async () => {
    const { provider, calls } = setup();
    const cancelled = await provider.parseWebhook({
      body: 'resultCode=UserCancel&resultMessage=x&reserveId=R1&orderId=order-1',
      headers: {},
    });
    expect(cancelled).toMatchObject({ paymentId: 'R1', orderId: 'order-1', status: 'cancelled' });

    // Query parameters stay under raw.redirect, so `&approval=1` can't look like an approval.
    const crafted = await provider.parseWebhook({
      body: 'resultCode=UserCancel&orderId=order-1&approval=1&reserveId=junk',
      headers: {},
    });
    expect(crafted.raw).toEqual({
      redirect: { resultCode: 'UserCancel', orderId: 'order-1', approval: '1', reserveId: 'junk' },
    });

    const failed = await provider.parseWebhook({ body: '{"resultCode":"TimeExpired","reserveId":"R1"}', headers: {} });
    expect(failed.status).toBe('failed');
    expect(calls).toHaveLength(0);
  });

  it('rejects a return without resultCode or paymentId', async () => {
    const { provider } = setup();
    await expect(provider.parseWebhook({ body: '', headers: {} })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(provider.parseWebhook({ body: 'resultCode=Success', headers: {} })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });
});

describe('getPayment', () => {
  it('reads the status from history', async () => {
    const { provider, calls } = setup(history(record({})));
    const res = await provider.getPayment('P1');
    expect(res).toMatchObject({ paymentId: 'P1', orderId: 'order-1', status: 'paid', amount: { amount: 15000 } });
    expect(calls[0]!.url).toMatch(/\/v2\.3\/list\/history\/P1$/);
  });

  it('throws NOT_FOUND for an unknown payment', async () => {
    const { provider } = setup(history());
    await expect(provider.getPayment('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('follows every history page', async () => {
    const { provider, calls } = setup(
      ok({ list: [record({})], totalCount: 2, responseCount: 1, totalPageCount: 2, currentPageNumber: 1 }),
      ok({
        list: [record({ admissionTypeCode: '03', totalPayAmount: 15000, payHistId: 'h2' })],
        totalCount: 2,
        responseCount: 1,
        totalPageCount: 2,
        currentPageNumber: 2,
      }),
    );
    expect((await provider.getPayment('P1')).status).toBe('refunded');
    expect(calls).toHaveLength(2);
  });
});

describe('reservations that were never approved', () => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
  const reservation = (m: number, orderId = 'order-1') =>
    `naver-rsv:${minutesAgo(m).getTime()}:${createHash('sha256').update(orderId).digest('base64url').slice(0, 11)}:R1`;

  it('reports pending while the reservation can still be paid, without calling Naver', async () => {
    const { provider, calls } = setup();
    const res = await provider.getPayment(reservation(5));
    expect(res).toMatchObject({ status: 'pending', amount: { amount: 0, currency: 'KRW' } });
    expect(calls).toHaveLength(0);
  });

  it('reports cancelled once the window has passed and Naver has no approval for the order', async () => {
    const { provider, calls } = setup(history(record({ merchantPayKey: 'someone-else', paymentId: 'P9' })));
    const res = await provider.getPayment(reservation(60));
    expect(res.status).toBe('cancelled');
    expect(calls[0]!.url).toMatch(/\/v2\.3\/list\/history$/);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ approvalType: 'APPROVAL', rowsPerPage: 100 });
    expect(JSON.parse(calls[0]!.body).startTime).toMatch(/^\d{14}$/);
  });

  it('finds an approval the host missed and returns it with the real paymentId', async () => {
    const { provider } = setup(history(record({ paymentId: 'P1' })), history(record({ paymentId: 'P1' })));
    const res = await provider.getPayment(reservation(60));
    expect(res).toMatchObject({ paymentId: 'P1', orderId: 'order-1', status: 'paid', amount: { amount: 15000 } });
  });

  it('cancels an open reservation locally and refuses to refund it', async () => {
    const { provider, calls } = setup();
    const id = reservation(5);
    expect(await provider.cancelPayment(id)).toMatchObject({ paymentId: id, status: 'cancelled' });
    await expect(provider.refundPayment({ paymentId: id })).rejects.toMatchObject({ code: 'REFUND_NOT_ALLOWED' });
    expect(calls).toHaveLength(0);
  });
});

describe('cancelPayment / refundPayment', () => {
  it('cancels the full remaining amount', async () => {
    const { provider, calls } = setup(history(record({})), ok({ paymentId: 'P1', payHistId: 'h2' }));
    const res = await provider.cancelPayment('P1', 'customer asked');
    expect(res).toMatchObject({ paymentId: 'P1', status: 'refunded', amount: { amount: 15000 } });

    const form = new URLSearchParams(calls[1]!.body);
    expect(calls[1]!.url).toMatch(/\/v1\/cancel$/);
    expect(Object.fromEntries(form)).toEqual({
      paymentId: 'P1',
      cancelAmount: '15000',
      cancelReason: 'customer asked',
      cancelRequester: '2',
      taxScopeAmount: '15000',
      taxExScopeAmount: '0',
      doCompareRest: '1',
      expectedRestAmount: '0',
    });
  });

  it('refunds part of a payment and keeps it paid', async () => {
    const { provider, calls } = setup(
      history(record({}), record({ admissionTypeCode: '04', totalPayAmount: 5000, taxScopeAmount: 5000, payHistId: 'h2' })),
      ok({ paymentId: 'P1', payHistId: 'h3' }),
    );
    const res = await provider.refundPayment({
      paymentId: 'P1',
      amount: { amount: 4000, currency: 'KRW' },
      idempotencyKey: 'refund-1',
    });
    expect(res.status).toBe('paid');
    const form = new URLSearchParams(calls[1]!.body);
    expect(form.get('cancelAmount')).toBe('4000');
    expect(form.get('expectedRestAmount')).toBe('6000');
  });

  it('refuses to refund more than is left, or a fully cancelled payment', async () => {
    const left = setup(history(record({})));
    await expect(
      left.provider.refundPayment({ paymentId: 'P1', amount: { amount: 20000, currency: 'KRW' }, idempotencyKey: 'r' }),
    ).rejects.toMatchObject({ code: 'REFUND_NOT_ALLOWED' });

    const done = setup(history(record({}), record({ admissionTypeCode: '03', payHistId: 'h2' })));
    await expect(done.provider.cancelPayment('P1')).rejects.toMatchObject({ code: 'ALREADY_CANCELLED' });
  });

  it('retries a timed-out partial refund with the same idempotency key', async () => {
    // First try: Naver refunds 4000 but the response times out.
    const { provider, calls } = setup(
      history(record({})),
      new DOMException('timed out', 'TimeoutError'),
      // Retry: history already shows the 4000 refund; Naver replays its first answer (409).
      history(record({}), record({ admissionTypeCode: '04', totalPayAmount: 4000, taxScopeAmount: 4000, payHistId: 'h2' })),
      { status: 409, json: { code: 'Success', body: { paymentId: 'P1', payHistId: 'h2' } } },
    );
    const req = { paymentId: 'P1', amount: { amount: 4000, currency: 'KRW' }, idempotencyKey: 'refund-1' };
    await expect(provider.refundPayment(req)).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    await provider.refundPayment(req);
    expect(calls[3]!.headers['X-NaverPay-Idempotency-Key']).toBe(calls[1]!.headers['X-NaverPay-Idempotency-Key']);
  });

  it('refuses a partial refund without an idempotency key, without calling Naver', async () => {
    const { provider, calls } = setup();
    await expect(
      provider.refundPayment({ paymentId: 'P1', amount: { amount: 4000, currency: 'KRW' } }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(calls).toHaveLength(0);
  });

  it('allows a refund of the whole rest without a key', async () => {
    const { provider } = setup(history(record({})), ok({ paymentId: 'P1', payHistId: 'h2' }));
    expect((await provider.refundPayment({ paymentId: 'P1' })).status).toBe('refunded');
  });

  it('uses a different idempotency key for a different refund request', async () => {
    const { provider, calls } = setup(history(record({})), ok({}), history(record({})), ok({}));
    await provider.refundPayment({ paymentId: 'P1', amount: { amount: 1000, currency: 'KRW' }, idempotencyKey: 'a' });
    await provider.refundPayment({ paymentId: 'P1', amount: { amount: 1000, currency: 'KRW' }, idempotencyKey: 'b' });
    expect(calls[3]!.headers['X-NaverPay-Idempotency-Key']).not.toBe(calls[1]!.headers['X-NaverPay-Idempotency-Key']);
  });

  it('treats CancelNotComplete as accepted, as Naver asks', async () => {
    const { provider } = setup(history(record({})), {
      json: { code: 'CancelNotComplete', message: 'later', body: { paymentId: 'P1', payHistId: 'h2' } },
    });
    expect((await provider.cancelPayment('P1')).status).toBe('refunded');
  });
});

describe('NaverClient', () => {
  it('reports a timeout while reading the response body as retryable', async () => {
    const fn = (async () =>
      ({
        status: 200,
        json: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
      }) as unknown as Response) as typeof fetch;
    const client = new NaverClient(config, fn);
    await expect(client.approve('P1')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
  });

  it('keeps UNKNOWN for a body that is not JSON', async () => {
    const fn = (async () => new Response('<html>', { status: 200 })) as typeof fetch;
    await expect(new NaverClient(config, fn).approve('P1')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });
});

describe('summarizeNaverHistory', () => {
  it('never reports paid without a successful approval', () => {
    expect(summarizeNaverHistory([record({ admissionState: 'FAIL' })]).status).toBe('failed');
  });
});

describe('mapReturnResultCode', () => {
  it('maps user cancel and other failures', () => {
    expect(mapReturnResultCode('UserCancel')).toBe('cancelled');
    expect(mapReturnResultCode('UnderAgeAmountLimit')).toBe('failed');
  });
});

describe('naverConfigFromEnv', () => {
  it('lists the missing env vars', () => {
    expect(() => naverConfigFromEnv({})).toThrowError(/NAVER_CLIENT_ID/);
  });

  it('does not need a webhook secret', () => {
    const cfg = naverConfigFromEnv({ NAVER_CLIENT_ID: 'a', NAVER_CLIENT_SECRET: 'b', NAVER_CHAIN_ID: 'c' });
    expect(cfg).toEqual({ environment: 'sandbox', clientId: 'a', clientSecret: 'b', chainId: 'c' });
  });

  it('is a PaymentError', () => {
    expect(() => naverConfigFromEnv({})).toThrowError(PaymentError);
  });
});
