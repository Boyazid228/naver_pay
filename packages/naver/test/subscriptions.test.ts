import { describe, expect, it } from 'vitest';
import { PaymentError } from '@payments/core';
import { NaverSubscriptions, NaverApiError, type NaverConfig } from '@payments/naver';
import { NaverClient } from '../src/client.js';

const config: NaverConfig = { environment: 'sandbox', clientId: 'cid', clientSecret: 'secret', chainId: 'chain' };

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}
type Reply = { status?: number; json: unknown } | Error;

function setup(...replies: Reply[]) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? '') });
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected request');
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { subs: new NaverSubscriptions(config, new NaverClient(config, fn)), calls };
}

const ok = (body: unknown): Reply => ({ json: { code: 'Success', message: '성공', body } });
const fail = (code: string): Reply => ({ json: { code, message: 'x' } });
const API = 'https://dev-pay.paygate.naver.com/naverpay-partner/naverpay/payments';
const form = (body: string) => Object.fromEntries(new URLSearchParams(body));

const approval = {
  paymentId: 'NP1',
  payHistId: 'H1',
  merchantPayKey: 'charge-1',
  admissionTypeCode: '01',
  admissionState: 'SUCCESS',
  admissionYmdt: '20261212093000',
  totalPayAmount: 9900,
};

describe('NaverSubscriptions registration', () => {
  it('reserves a registration and points the user at the recurrent page', async () => {
    const { subs, calls } = setup(ok({ reserveId: 'R1' }));
    const start = await subs.startRegistration({
      subscriptionId: 'sub-1',
      customerId: 'u1',
      productCode: 'plan-basic',
      productName: 'Basic plan',
      firstAmount: { amount: 9900, currency: 'KRW' },
      returnUrl: 'https://api.example.com/webhooks/naver/recurrent',
    });

    expect(start).toEqual({ reserveId: 'R1', redirectUrl: 'https://test-m.pay.naver.com/payments/recurrent/R1' });
    expect(calls[0]!.url).toBe(`${API}/recurrent/regist/v1/reserve`);
    expect(calls[0]!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0]!.headers['X-NaverPay-Idempotency-Key']).toMatch(/^rreg-/);
    expect(form(calls[0]!.body)).toEqual({
      productCode: 'plan-basic',
      productName: 'Basic plan',
      totalPayAmount: '9900',
      returnUrl: 'https://api.example.com/webhooks/naver/recurrent?subscriptionId=sub-1',
      merchantUserId: 'u1',
    });
  });

  it('uses the same idempotency key for the same subscription', async () => {
    const { subs, calls } = setup(ok({ reserveId: 'R1' }), ok({ reserveId: 'R1' }));
    const req = {
      subscriptionId: 'sub-1',
      customerId: 'u1',
      productCode: 'p',
      productName: 'P',
      firstAmount: { amount: 0, currency: 'KRW' as const },
      returnUrl: 'https://x.test/r',
    };
    await subs.startRegistration(req);
    await subs.startRegistration(req);
    expect(calls[0]!.headers['X-NaverPay-Idempotency-Key']).toBe(calls[1]!.headers['X-NaverPay-Idempotency-Key']);
  });

  it('rejects non-KRW amounts', async () => {
    const { subs } = setup();
    await expect(
      subs.startRegistration({
        subscriptionId: 's',
        customerId: 'u',
        productCode: 'p',
        productName: 'P',
        firstAmount: { amount: 10, currency: 'USD' },
        returnUrl: 'https://x.test/r',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('parses success and failure returns', () => {
    const { subs } = setup();
    expect(subs.parseRegistrationReturn('?resultCode=Success&reserveId=R1&tempReceiptId=T1&subscriptionId=s1')).toEqual({
      ok: true,
      subscriptionId: 's1',
      reserveId: 'R1',
      tempReceiptId: 'T1',
    });
    expect(subs.parseRegistrationReturn('resultCode=DataExist&resultMessage=dup&reserveId=R1&recurrentId=OLD&subscriptionId=s1')).toEqual({
      ok: false,
      resultCode: 'DataExist',
      resultMessage: 'dup',
      reserveId: 'R1',
      existingRecurrentId: 'OLD',
      subscriptionId: 's1',
    });
    expect(() => subs.parseRegistrationReturn('reserveId=R1')).toThrow(PaymentError);
    // A `?` inside a value must not cut the query string.
    expect(subs.parseRegistrationReturn('resultMessage=%EC%B7%A8%EC%86%8C?&resultCode=UserCancel&reserveId=R1')).toMatchObject({
      ok: false,
      resultCode: 'UserCancel',
      resultMessage: '취소?',
    });
    expect(subs.parseRegistrationReturn('resultMessage=why?&resultCode=UserCancel&reserveId=R1')).toMatchObject({
      resultCode: 'UserCancel',
      resultMessage: 'why?',
    });
    expect(
      subs.parseRegistrationReturn('https://api.example.com/webhooks/naver/recurrent?resultCode=Success&reserveId=R1&tempReceiptId=T1'),
    ).toMatchObject({ ok: true, reserveId: 'R1' });
    expect(() => subs.parseRegistrationReturn('resultCode=Success&reserveId=R1')).toThrow(/tempReceiptId/);
  });

  it('completes registration and returns the recurrentId', async () => {
    const { subs, calls } = setup(
      ok({ reserveId: 'R1', tempReceiptId: 'T1', recurrentId: 'RC1', userEmail: 'a***@naver.com', userIdentifier: 'enc' }),
    );
    await expect(subs.completeRegistration('R1', 'T1')).resolves.toEqual({
      recurrentId: 'RC1',
      userEmail: 'a***@naver.com',
      userIdentifier: 'enc',
    });
    expect(calls[0]!.url).toBe(`${API}/recurrent/regist/v1/approval`);
    expect(form(calls[0]!.body)).toEqual({ reserveId: 'R1', tempReceiptId: 'T1' });
  });
});

describe('NaverSubscriptions charges', () => {
  const charge = {
    recurrentId: 'RC1',
    chargeId: 'charge-1',
    customerId: 'u1',
    productName: 'Basic plan',
    amount: { amount: 9900, currency: 'KRW' as const },
  };

  it('reserves a charge with the full amount taxable', async () => {
    const { subs, calls } = setup(ok({ recurrentId: 'RC1', paymentId: 'NP1' }));
    await expect(subs.reserveCharge(charge)).resolves.toBe('NP1');
    expect(calls[0]!.url).toBe(`${API}/recurrent/pay/v3/reserve`);
    expect(calls[0]!.headers['X-NaverPay-Idempotency-Key']).toMatch(/^rpay-/);
    expect(form(calls[0]!.body)).toEqual({
      recurrentId: 'RC1',
      totalPayAmount: '9900',
      taxScopeAmount: '9900',
      taxExScopeAmount: '0',
      productName: 'Basic plan',
      productCount: '1',
      merchantPayId: 'charge-1',
      merchantUserId: 'u1',
    });
  });

  it('refuses charges under 10 won', async () => {
    const { subs } = setup();
    await expect(subs.reserveCharge({ ...charge, amount: { amount: 9, currency: 'KRW' } })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });

  it('approves a charge', async () => {
    const { subs, calls } = setup(ok({ recurrentId: 'RC1', paymentId: 'NP1', detail: approval }));
    const result = await subs.approveCharge('NP1');
    expect(result.status).toBe('paid');
    expect(result.occurredAt.toISOString()).toBe('2026-12-12T00:30:00.000Z');
    expect(calls[0]!.url).toBe(`${API}/recurrent/pay/v3/approval`);
    expect(form(calls[0]!.body)).toEqual({ paymentId: 'NP1' });
  });

  it('reads the approval from history when Naver says it is already complete', async () => {
    const { subs, calls } = setup(fail('AlreadyComplete'), ok({ list: [approval], totalPageCount: 1 }));
    await expect(subs.approveCharge('NP1')).resolves.toMatchObject({ status: 'paid', paymentId: 'NP1' });
    expect(calls[1]!.url).toBe(`${API}/v2.3/list/history/NP1`);
  });

  it('retries instead of failing when AlreadyComplete is not in history yet', async () => {
    const { subs } = setup(fail('AlreadyComplete'), ok({ list: [], totalPageCount: 1 }));
    const err = await subs.approveCharge('NP1').catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect((err as PaymentError).retryable).toBe(true);
  });

  it('reads a charge outcome from history', async () => {
    const { subs } = setup(ok({ list: [approval], totalPageCount: 1 }), ok({ list: [], totalPageCount: 1 }), fail('InvalidPaymentId'));
    await expect(subs.chargeStatus('NP1')).resolves.toMatchObject({ status: 'paid' });
    await expect(subs.chargeStatus('NP1')).resolves.toEqual({ status: 'not_paid' });
    await expect(subs.chargeStatus('NP1')).resolves.toEqual({ status: 'not_paid' });
  });

  it('maps declines and outages to shared error codes', async () => {
    const declined = setup(fail('UnderAgeAmountLimit'));
    await expect(declined.subs.approveCharge('NP1')).rejects.toMatchObject({ code: 'PAYMENT_DECLINED', naverCode: 'UnderAgeAmountLimit' });

    const bank = setup(fail('BankCheckTime'));
    const err = await bank.subs.approveCharge('NP1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NaverApiError);
    expect((err as PaymentError).retryable).toBe(true);

    const gone = setup(fail('InvalidRecurrentId'));
    await expect(gone.subs.reserveCharge(charge)).rejects.toMatchObject({ code: 'NOT_FOUND', naverCode: 'InvalidRecurrentId' });
  });
});

describe('NaverSubscriptions expire and lookup', () => {
  it('expires a registration as the merchant', async () => {
    const { subs, calls } = setup(ok({ recurrentId: 'RC1' }));
    await subs.expire('RC1', 'user asked');
    expect(calls[0]!.url).toBe(`${API}/recurrent/expire/v1/request`);
    expect(form(calls[0]!.body)).toEqual({ recurrentId: 'RC1', expireRequester: '2', expireReason: 'user asked' });
  });

  it('treats an already expired registration as done', async () => {
    const { subs } = setup(fail('Expired'));
    await expect(subs.expire('RC1', 'again')).resolves.toBeUndefined();
  });

  it('reports the registration state', async () => {
    const reg = (state: string) => ok({ list: [{ recurrentId: 'RC1', recurrentState: state }], totalPageCount: 1 });
    const { subs, calls } = setup(reg('VALID'), reg('EXPIRED'), ok({ list: [], totalPageCount: 0 }), fail('InvalidRecurrentId'));
    expect((await subs.getRegistration('RC1')).state).toBe('valid');
    expect((await subs.getRegistration('RC1')).state).toBe('expired');
    expect((await subs.getRegistration('RC1')).state).toBe('not_found');
    expect((await subs.getRegistration('RC1')).state).toBe('not_found');
    expect(calls[0]!.url).toBe(`${API}/recurrent/v1/list`);
    expect(JSON.parse(calls[0]!.body)).toEqual({ recurrentId: 'RC1' });
  });
});
