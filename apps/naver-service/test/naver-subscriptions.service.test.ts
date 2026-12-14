import 'reflect-metadata';
import { Logger, NotFoundException } from '@nestjs/common';
import { PaymentError } from '@payments/core';
import { NaverApiError, type NaverSubscriptions } from '@payments/naver';
import type { DataSource, Repository } from 'typeorm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentEventEntity } from '../src/payments/payment-event.entity.js';
import { PaymentEventsService } from '../src/payments/payment-events.service.js';
import { PaymentEntity } from '../src/payments/payment.entity.js';
import { periodStart } from '../src/providers/naver/subscriptions/billing-period.js';
import { NaverSubscriptionChargeEntity } from '../src/providers/naver/subscriptions/naver-subscription-charge.entity.js';
import { NaverSubscriptionEntity } from '../src/providers/naver/subscriptions/naver-subscription.entity.js';
import {
  DEFAULT_SUBSCRIPTION_OPTIONS,
  NaverSubscriptionsService,
  chargeId,
} from '../src/providers/naver/subscriptions/naver-subscriptions.service.js';
import { fakeDataSource, InMemoryRepo } from './in-memory-db.js';

beforeAll(() => Logger.overrideLogger(false));

type Row = Record<string, unknown>;
const SUB_ID = '11111111-2222-3333-4444-555555555555';

function approval(over: Record<string, unknown> = {}) {
  return {
    paymentId: 'NP1',
    payHistId: 'H1',
    admissionTypeCode: '01',
    admissionState: 'SUCCESS',
    admissionYmdt: '20261212093000',
    totalPayAmount: 9900,
    ...over,
  };
}

function setup(sub: Partial<NaverSubscriptionEntity> = {}) {
  const subscriptions = new InMemoryRepo<NaverSubscriptionEntity & Row>('sub');
  const charges = new InMemoryRepo<NaverSubscriptionChargeEntity & Row>('chg');
  const payments = new InMemoryRepo<PaymentEntity & Row>('pay');
  const events = new InMemoryRepo<PaymentEventEntity & Row>('evt');
  subscriptions.rows.push({
    id: SUB_ID,
    externalId: 'ext-1',
    customerId: 'u1',
    productCode: 'plan-basic',
    productName: 'Basic plan',
    amount: 9900,
    currency: 'KRW',
    intervalUnit: 'month',
    intervalCount: 1,
    status: 'active',
    reserveId: 'R1',
    redirectUrl: null,
    recurrentId: 'RC1',
    startAt: null,
    anchorAt: new Date('2026-01-31T01:00:00Z'),
    periodsPaid: 0,
    failedAttempts: 0,
    nextChargeAt: new Date('2026-01-31T01:00:00Z'),
    lockedUntil: new Date(Date.now() + 60_000),
    lastError: null,
    endedAt: null,
    ...sub,
  } as NaverSubscriptionEntity & Row);

  const naver = {
    startRegistration: vi.fn(async () => ({ reserveId: 'R-new', redirectUrl: 'https://test-m.pay.naver.com/payments/recurrent/R-new' })),
    parseRegistrationReturn: vi.fn(),
    completeRegistration: vi.fn(async () => ({ recurrentId: 'RC-new', userEmail: 'x', userIdentifier: 'y' })),
    reserveCharge: vi.fn(async () => 'NP1'),
    approveCharge: vi.fn(async () => ({ paymentId: 'NP1', status: 'paid', occurredAt: new Date(), approval: approval() })),
    expire: vi.fn(async () => undefined),
    getRegistration: vi.fn(),
  };
  // Use the real parser: it has no side effects.
  naver.parseRegistrationReturn.mockImplementation((q: string) => {
    const p = new URLSearchParams(q);
    const code = p.get('resultCode')!;
    return code === 'Success'
      ? { ok: true, subscriptionId: p.get('subscriptionId') ?? undefined, reserveId: p.get('reserveId')!, tempReceiptId: p.get('tempReceiptId')! }
      : { ok: false, resultCode: code, subscriptionId: p.get('subscriptionId') ?? undefined, reserveId: p.get('reserveId') ?? undefined };
  });

  const dataSource = {
    ...fakeDataSource(
      new Map<unknown, InMemoryRepo<Row>>([
        [PaymentEntity, payments as InMemoryRepo<Row>],
        [PaymentEventEntity, events as InMemoryRepo<Row>],
        [NaverSubscriptionChargeEntity, charges as InMemoryRepo<Row>],
      ]),
    ),
    query: vi.fn(async () => [{ id: SUB_ID }]),
  };
  const service = new NaverSubscriptionsService(
    subscriptions as unknown as Repository<NaverSubscriptionEntity>,
    charges as unknown as Repository<NaverSubscriptionChargeEntity>,
    payments as unknown as Repository<PaymentEntity>,
    naver as unknown as NaverSubscriptions,
    DEFAULT_SUBSCRIPTION_OPTIONS,
    new PaymentEventsService(dataSource as unknown as DataSource),
    dataSource as unknown as DataSource,
  );
  const sub0 = () => subscriptions.rows[0]!;
  return { service, subscriptions, charges, payments, events, naver, dataSource, sub0 };
}

describe('periodStart', () => {
  it('counts months from the anchor in KST, clamping to the month end', () => {
    // 2026-01-31 10:00 KST
    const anchor = new Date('2026-01-31T01:00:00Z');
    expect(periodStart(anchor, 'month', 1, 1).toISOString()).toBe('2026-02-28T01:00:00.000Z');
    expect(periodStart(anchor, 'month', 1, 2).toISOString()).toBe('2026-03-31T01:00:00.000Z');
    expect(periodStart(anchor, 'month', 1, 12).toISOString()).toBe('2027-01-31T01:00:00.000Z');
    expect(periodStart(anchor, 'month', 3, 1).toISOString()).toBe('2026-04-30T01:00:00.000Z');
  });

  it('uses the KST date, not the UTC one', () => {
    // 2026-03-01 08:00 KST is still Feb 28 in UTC.
    const anchor = new Date('2026-02-28T23:00:00Z');
    expect(periodStart(anchor, 'month', 1, 1).toISOString()).toBe('2026-03-31T23:00:00.000Z');
  });

  it('adds days and weeks', () => {
    const anchor = new Date('2026-01-01T00:00:00Z');
    expect(periodStart(anchor, 'day', 1, 3).toISOString()).toBe('2026-01-04T00:00:00.000Z');
    expect(periodStart(anchor, 'week', 2, 1).toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });
});

describe('NaverSubscriptionsService.create', () => {
  const dto = {
    subscriptionId: 'ext-2',
    customerId: 'u2',
    productName: 'Pro plan',
    amount: { amount: 19900, currency: 'KRW' },
    interval: 'month' as const,
    returnUrl: 'https://api.example.com/webhooks/naver/recurrent',
  };

  it('stores the subscription and starts registration at Naver', async () => {
    const { service, subscriptions, naver } = setup();
    const sub = await service.create(dto);
    expect(sub).toMatchObject({ status: 'registering', reserveId: 'R-new', productCode: 'ext-2', intervalCount: 1 });
    expect(naver.startRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ subscriptionId: sub.id, customerId: 'u2', productCode: 'ext-2', returnUrl: dto.returnUrl }),
    );
    expect(subscriptions.rows[1]).toMatchObject({ externalId: 'ext-2', reserveId: 'R-new' });
  });

  it('is idempotent per subscriptionId', async () => {
    const { service, naver } = setup();
    const first = await service.create(dto);
    const second = await service.create(dto);
    expect(second.id).toBe(first.id);
    expect(naver.startRegistration).toHaveBeenCalledTimes(1);
  });

  it('rejects non-KRW amounts', async () => {
    const { service } = setup();
    await expect(service.create({ ...dto, amount: { amount: 10, currency: 'USD' } })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });
});

describe('NaverSubscriptionsService.handleRegistrationReturn', () => {
  const registering = { status: 'registering' as const, recurrentId: null, anchorAt: null, nextChargeAt: null };

  it('completes registration and schedules the first charge now', async () => {
    const { service, naver, sub0 } = setup(registering);
    const { subscription } = await service.handleRegistrationReturn(
      `resultCode=Success&reserveId=R1&tempReceiptId=T1&subscriptionId=${SUB_ID}`,
    );
    expect(naver.completeRegistration).toHaveBeenCalledWith('R1', 'T1');
    expect(subscription.status).toBe('active');
    expect(sub0()).toMatchObject({ status: 'active', recurrentId: 'RC-new' });
    expect(Math.abs(sub0().nextChargeAt!.getTime() - Date.now())).toBeLessThan(5000);
  });

  it('starts billing at startAt when it is in the future (trial)', async () => {
    const startAt = new Date(Date.now() + 7 * 86_400_000);
    const { service, sub0 } = setup({ ...registering, startAt });
    await service.handleRegistrationReturn(`resultCode=Success&reserveId=R1&tempReceiptId=T1&subscriptionId=${SUB_ID}`);
    expect(sub0().nextChargeAt).toEqual(startAt);
    expect(sub0().anchorAt).toEqual(startAt);
  });

  it('refuses a redirect whose reserveId is not ours', async () => {
    const { service, naver } = setup(registering);
    await expect(
      service.handleRegistrationReturn(`resultCode=Success&reserveId=FORGED&tempReceiptId=T1&subscriptionId=${SUB_ID}`),
    ).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    expect(naver.completeRegistration).not.toHaveBeenCalled();
  });

  it('marks the subscription failed when the user cancels', async () => {
    const { service, sub0 } = setup(registering);
    const result = await service.handleRegistrationReturn(`resultCode=UserCancel&reserveId=R1&subscriptionId=${SUB_ID}`);
    expect(result.reason).toBe('UserCancel');
    expect(sub0()).toMatchObject({ status: 'failed', lastError: 'UserCancel' });
  });

  it('does nothing on a reload after completion', async () => {
    const { service, naver } = setup();
    const { subscription } = await service.handleRegistrationReturn(
      `resultCode=Success&reserveId=R1&tempReceiptId=T1&subscriptionId=${SUB_ID}`,
    );
    expect(subscription.status).toBe('active');
    expect(naver.completeRegistration).not.toHaveBeenCalled();
  });

  it('404s for an unknown subscription', async () => {
    const { service } = setup();
    await expect(
      service.handleRegistrationReturn('resultCode=Success&reserveId=R9&tempReceiptId=T1&subscriptionId=not-a-uuid'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('NaverSubscriptionsService charging', () => {
  it('charges the period, records a payments row and schedules the next period', async () => {
    const { service, naver, payments, charges, events, sub0 } = setup();
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'paid' });

    const expectedChargeId = chargeId(SUB_ID, 1, 1);
    expect(naver.reserveCharge).toHaveBeenCalledWith({
      recurrentId: 'RC1',
      chargeId: expectedChargeId,
      customerId: 'u1',
      productName: 'Basic plan',
      amount: { amount: 9900, currency: 'KRW' },
    });
    expect(naver.approveCharge).toHaveBeenCalledWith('NP1');
    expect(payments.rows).toHaveLength(1);
    expect(payments.rows[0]).toMatchObject({ provider: 'naver', orderId: expectedChargeId, providerPaymentId: 'NP1', status: 'paid' });
    expect(charges.rows[0]).toMatchObject({ subscriptionId: SUB_ID, period: 1, attempt: 1, paymentId: payments.rows[0]!.id });
    expect(events.rows.map((e) => e.toStatus)).toEqual(['pending', 'paid']);
    expect(sub0()).toMatchObject({ periodsPaid: 1, failedAttempts: 0, lockedUntil: null });
    expect(sub0().nextChargeAt!.toISOString()).toBe('2026-02-28T01:00:00.000Z');
    expect(chargeId(SUB_ID, 12, 3).length).toBeLessThanOrEqual(64);
  });

  it('resumes after a crash between reserve and approve without reserving again', async () => {
    const { service, naver, payments, charges } = setup();
    naver.approveCharge.mockRejectedValueOnce(new Error('process died'));
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'retry_later' });
    expect(payments.rows[0]).toMatchObject({ status: 'pending' });

    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'paid' });
    expect(naver.reserveCharge).toHaveBeenCalledTimes(1);
    expect(payments.rows).toHaveLength(1);
    expect(charges.rows).toHaveLength(1);
  });

  it('does not charge again when the payment was already paid', async () => {
    const { service, naver, sub0 } = setup();
    await service.chargeDue();
    // Pretend the subscription update was lost: same period is due again.
    Object.assign(sub0(), { periodsPaid: 0, nextChargeAt: new Date(0) });
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'paid' });
    expect(naver.approveCharge).toHaveBeenCalledTimes(1);
    expect(sub0().periodsPaid).toBe(1);
  });

  it('retries a declined charge later with a new attempt, then goes past_due', async () => {
    const { service, naver, payments, sub0 } = setup();
    const decline = () => new NaverApiError('INSUFFICIENT_FUNDS', 'NotEnoughAccountBalance', 'no money');
    naver.approveCharge.mockRejectedValue(decline());

    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'declined' });
    expect(sub0()).toMatchObject({ failedAttempts: 1, lastError: 'NotEnoughAccountBalance', status: 'active' });
    expect(sub0().nextChargeAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect(payments.rows[0]!.status).toBe('failed');

    await service.chargeDue();
    expect(naver.reserveCharge).toHaveBeenLastCalledWith(expect.objectContaining({ chargeId: chargeId(SUB_ID, 1, 2) }));
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'past_due' });
    expect(sub0()).toMatchObject({ status: 'past_due', failedAttempts: 3, nextChargeAt: null });
    expect(payments.rows.map((p) => p.status)).toEqual(['failed', 'failed', 'failed']);
  });

  it('keeps the payment pending when the approval outcome is unknown', async () => {
    const { service, naver, payments, sub0 } = setup();
    naver.approveCharge.mockRejectedValueOnce(new PaymentError('UNKNOWN', 'non-JSON response', 'naver'));
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'retry_later' });
    expect(payments.rows[0]!.status).toBe('pending');
    expect(sub0().failedAttempts).toBe(0);
  });

  it('postpones on a Naver outage without counting an attempt and keeps the lease', async () => {
    const { service, naver, sub0 } = setup();
    naver.reserveCharge.mockRejectedValueOnce(new PaymentError('PROVIDER_UNAVAILABLE', 'maintenance', 'naver'));
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'retry_later' });
    expect(sub0()).toMatchObject({ failedAttempts: 0, periodsPaid: 0, status: 'active' });
    expect(sub0().lockedUntil).not.toBeNull();
  });

  it('marks the subscription expired when Naver no longer knows the recurrentId', async () => {
    const { service, naver, sub0 } = setup();
    naver.reserveCharge.mockRejectedValueOnce(new NaverApiError('NOT_FOUND', 'InvalidRecurrentId', 'gone'));
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'expired' });
    expect(sub0()).toMatchObject({ status: 'expired', nextChargeAt: null });
  });

  it('skips subscriptions that are no longer active', async () => {
    const { service, naver } = setup({ status: 'cancelled' });
    expect(await service.chargeDue()).toEqual({ [SUB_ID]: 'skipped' });
    expect(naver.reserveCharge).not.toHaveBeenCalled();
  });

  it('claims due rows with SKIP LOCKED and a lease', async () => {
    const { service, dataSource } = setup();
    await service.claimDue(5);
    const [sql, params] = dataSource.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(params).toEqual([5, DEFAULT_SUBSCRIPTION_OPTIONS.leaseMs]);
  });
});

describe('NaverSubscriptionsService.cancel', () => {
  it('expires the registration at Naver and stops billing', async () => {
    const { service, naver, sub0 } = setup();
    const sub = await service.cancel(SUB_ID, 'user asked');
    expect(naver.expire).toHaveBeenCalledWith('RC1', 'user asked');
    expect(sub.status).toBe('cancelled');
    expect(sub0()).toMatchObject({ status: 'cancelled', nextChargeAt: null });
  });

  it('is a no-op for an ended subscription', async () => {
    const { service, naver } = setup({ status: 'expired' });
    await service.cancel(SUB_ID);
    expect(naver.expire).not.toHaveBeenCalled();
  });

  it('cancels a registration that never completed without calling Naver', async () => {
    const { service, naver, sub0 } = setup({ status: 'registering', recurrentId: null });
    await service.cancel(SUB_ID);
    expect(naver.expire).not.toHaveBeenCalled();
    expect(sub0().status).toBe('cancelled');
  });
});
