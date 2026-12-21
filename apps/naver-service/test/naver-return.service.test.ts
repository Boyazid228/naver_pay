import 'reflect-metadata';
import { Logger, NotFoundException } from '@nestjs/common';
import { PaymentError, ProviderRegistry, type PaymentStatus } from '@payments/core';
import { NaverPaymentProvider } from '@payments/naver';
import type { DataSource, Repository } from 'typeorm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentEventEntity } from '../src/payments/payment-event.entity.js';
import { PaymentEventsService } from '../src/payments/payment-events.service.js';
import { PaymentEntity } from '../src/payments/payment.entity.js';
import { NaverApiError } from '../../../packages/naver/src/client.js';
import { NaverReturnService } from '../src/providers/naver/naver-return.service.js';
import { fakeDataSource, InMemoryRepo } from './in-memory-db.js';

beforeAll(() => Logger.overrideLogger(false));

type Row = Record<string, unknown>;
type NaverClientLike = NonNullable<ConstructorParameters<typeof NaverPaymentProvider>[1]>;

const RESERVE_ID = 'reserve-1';
/** What `createPayment` stored for the order (see `parseNaverReservationId`). */
const RESERVATION_ID = `naver-rsv:${Date.now()}:AAAAAAAAAAA:${RESERVE_ID}`;
const NAVER_PAYMENT_ID = '20261211NP0000000001';

function approval(over: Record<string, unknown> = {}) {
  return {
    paymentId: NAVER_PAYMENT_ID,
    payHistId: 'hist-1',
    merchantPayKey: 'order-1',
    admissionTypeCode: '01',
    admissionState: 'SUCCESS',
    admissionYmdt: '20261211120000',
    totalPayAmount: 15000,
    taxScopeAmount: 15000,
    taxExScopeAmount: 0,
    ...over,
  };
}

function setup(opts: { amount?: number; currency?: string; status?: PaymentStatus; approval?: Record<string, unknown> } = {}) {
  const payments = new InMemoryRepo<PaymentEntity & Row>('pay');
  const events = new InMemoryRepo<PaymentEventEntity & Row>('evt');
  payments.rows.push({
    id: 'pay-1',
    provider: 'naver',
    orderId: 'order-1',
    providerPaymentId: RESERVATION_ID,
    status: opts.status ?? 'pending',
    statusChangedAt: new Date(0),
    amount: opts.amount ?? 15000,
    currency: opts.currency ?? 'KRW',
  } as PaymentEntity & Row);

  const approved = approval(opts.approval);
  const client = {
    approve: vi.fn(async () => ({ paymentId: NAVER_PAYMENT_ID, detail: approved })),
    history: vi.fn(async () => [approved]),
    cancel: vi.fn(async () => ({ paymentId: NAVER_PAYMENT_ID })),
  };
  const provider = new NaverPaymentProvider(
    { environment: 'sandbox', clientId: 'id', clientSecret: 'secret', chainId: 'chain' },
    client as unknown as NaverClientLike,
  );
  const registry = new ProviderRegistry();
  registry.register(provider);

  const dataSource = fakeDataSource(
    new Map<unknown, InMemoryRepo<Row>>([
      [PaymentEntity, payments as InMemoryRepo<Row>],
      [PaymentEventEntity, events as InMemoryRepo<Row>],
    ]),
  );
  const service = new NaverReturnService(
    payments as unknown as Repository<PaymentEntity>,
    registry,
    new PaymentEventsService(dataSource as unknown as DataSource),
  );
  return { service, payments, events, client };
}

const success = `resultCode=Success&paymentId=${NAVER_PAYMENT_ID}&orderId=order-1`;

describe('NaverReturnService.handleReturn', () => {
  it('approves, checks the amount and marks the payment paid', async () => {
    const { service, payments, events, client } = setup();

    const result = await service.handleReturn(success);

    expect(client.approve).toHaveBeenCalledOnce();
    expect(result.outcome).toBe('applied');
    expect(result.reason).toBeUndefined();
    expect(payments.rows[0]).toMatchObject({ status: 'paid', providerPaymentId: NAVER_PAYMENT_ID });
    expect(events.rows).toEqual([
      expect.objectContaining({ source: 'webhook', providerEventId: 'apply:hist-1', fromStatus: 'pending', toStatus: 'paid' }),
    ]);
  });

  it('works when Naver drops our orderId from the redirect', async () => {
    const { service, payments } = setup();

    await service.handleReturn(`resultCode=Success&paymentId=${NAVER_PAYMENT_ID}`);

    expect(payments.rows[0]!.status).toBe('paid');
  });

  it('treats a repeated return (browser refresh) as a duplicate', async () => {
    const { service, payments, events } = setup();

    await service.handleReturn(success);
    const again = await service.handleReturn(success);

    expect(again.outcome).toBe('duplicate');
    expect(payments.rows[0]!.status).toBe('paid');
    expect(events.rows).toHaveLength(1);
  });

  it('cancels at Naver and marks the payment failed when the approved amount differs', async () => {
    const { service, payments, events, client } = setup({ approval: { totalPayAmount: 100 } });

    const result = await service.handleReturn(success);

    expect(result).toMatchObject({ outcome: 'applied', reason: 'amount_mismatch' });
    expect(client.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: NAVER_PAYMENT_ID, cancelAmount: 100 }),
      expect.any(String),
    );
    expect(payments.rows[0]).toMatchObject({ status: 'failed', providerPaymentId: NAVER_PAYMENT_ID });
    expect(events.rows[0]).toMatchObject({
      toStatus: 'failed',
      raw: expect.objectContaining({ amountMismatch: { expected: 15000, approved: 100 } }),
    });
  });

  it('still marks the payment failed when the cancel after a mismatch fails', async () => {
    const { service, payments, client } = setup({ approval: { totalPayAmount: 100 } });
    client.cancel.mockRejectedValueOnce(new PaymentError('PROVIDER_UNAVAILABLE', 'down', 'naver'));

    const result = await service.handleReturn(success);

    expect(result.reason).toBe('amount_mismatch');
    expect(payments.rows[0]!.status).toBe('failed');
  });

  it('never marks a non-KRW order paid', async () => {
    const { service, payments } = setup({ currency: 'USD' });

    const result = await service.handleReturn(success);

    expect(result.reason).toBe('amount_mismatch');
    expect(payments.rows[0]!.status).toBe('failed');
  });

  it('marks the payment failed when Naver rejects the approval', async () => {
    const { service, payments, client } = setup({ approval: { admissionState: 'FAIL' } });

    const result = await service.handleReturn(success);

    expect(result.reason).toBeUndefined();
    expect(client.cancel).not.toHaveBeenCalled();
    expect(payments.rows[0]!.status).toBe('failed');
  });

  it('404s when Naver approved a payment for an order we do not have', async () => {
    const { service } = setup({ approval: { merchantPayKey: 'order-unknown' } });

    await expect(service.handleReturn(`resultCode=Success&paymentId=${NAVER_PAYMENT_ID}`)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('cancels the payment when the user cancelled on the Naver page', async () => {
    const { service, payments, client } = setup();

    const result = await service.handleReturn(`resultCode=UserCancel&resultMessage=x&reserveId=${RESERVE_ID}&orderId=order-1`);

    expect(client.approve).not.toHaveBeenCalled();
    expect(result.outcome).toBe('applied');
    expect(payments.rows[0]!.status).toBe('cancelled');
  });

  it('marks the payment failed on a failure redirect with the right reserveId', async () => {
    const { service, payments } = setup();

    await service.handleReturn(`resultCode=OwnerAuthFail&reserveId=${RESERVE_ID}&orderId=order-1`);

    expect(payments.rows[0]!.status).toBe('failed');
  });

  it('ignores a crafted approval parameter on a failure redirect', async () => {
    const { service, payments, client } = setup();

    await expect(
      service.handleReturn('resultCode=UserCancel&orderId=order-1&approval=1&reserveId=junk'),
    ).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    await expect(service.handleReturn('resultCode=UserCancel&orderId=order-1&approval=1')).rejects.toMatchObject({
      code: 'INVALID_SIGNATURE',
    });

    expect(client.approve).not.toHaveBeenCalled();
    expect(payments.rows[0]).toMatchObject({ status: 'pending', providerPaymentId: RESERVATION_ID });
  });

  it('gives the same error for an unknown order and a wrong reserveId', async () => {
    const { service } = setup();

    const unknown = service.handleReturn(`resultCode=UserCancel&reserveId=${RESERVE_ID}&orderId=no-such-order`);
    const noOrder = service.handleReturn(`resultCode=UserCancel&reserveId=${RESERVE_ID}`);

    await expect(unknown).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
    await expect(noOrder).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
  });

  it('cancels at Naver when the order was already cancelled before the buyer paid', async () => {
    const { service, payments, client } = setup({ status: 'cancelled' });

    const result = await service.handleReturn(success);

    expect(result).toMatchObject({ reason: 'order_closed' });
    expect(client.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: NAVER_PAYMENT_ID, cancelAmount: 15000 }),
      expect.any(String),
    );
    expect(payments.rows[0]).toMatchObject({ status: 'cancelled', providerPaymentId: NAVER_PAYMENT_ID });
  });

  it('cancels at Naver when the order is cancelled between the read and the status update', async () => {
    const { service, payments, client } = setup();
    // A merchant cancel commits after the service read the row as pending.
    const read = payments.findOneBy.getMockImplementation()!;
    payments.findOneBy.mockImplementationOnce(async (where) => {
      const row = await read(where);
      payments.rows[0]!.status = 'cancelled';
      payments.rows[0]!.statusChangedAt = new Date();
      return row;
    });

    const result = await service.handleReturn(success);

    expect(result).toMatchObject({ reason: 'order_closed' });
    expect(client.cancel).toHaveBeenCalledOnce();
    expect(payments.rows[0]!.status).toBe('cancelled');
  });

  it('does not cancel a repeated return for a paid order', async () => {
    const { service, client } = setup({ status: 'paid' });

    await service.handleReturn(success);

    expect(client.cancel).not.toHaveBeenCalled();
  });

  it('marks the order paid for the order Naver names when the URL claims another one', async () => {
    const { service, payments } = setup();

    await service.handleReturn(`resultCode=Success&paymentId=${NAVER_PAYMENT_ID}&orderId=order-2`);

    expect(payments.rows[0]!.status).toBe('paid');
  });

  it('marks the payment failed when Naver declines the approval and history confirms the order', async () => {
    const { service, payments, client } = setup({ approval: { admissionState: 'FAIL' } });
    client.approve.mockRejectedValueOnce(new NaverApiError('PAYMENT_DECLINED', 'Fail', 'declined'));

    const result = await service.handleReturn(success);

    expect(result.outcome).toBe('applied');
    expect(payments.rows[0]!.status).toBe('failed');
  });

  it('leaves the order alone when Naver declines and cannot confirm the order', async () => {
    const { service, payments, client } = setup();
    client.approve.mockRejectedValueOnce(new NaverApiError('PAYMENT_DECLINED', 'TimeExpired', 'expired'));
    client.history.mockResolvedValueOnce([]);

    await expect(service.handleReturn(success)).rejects.toMatchObject({ code: 'PAYMENT_DECLINED' });

    expect(payments.rows[0]!.status).toBe('pending');
  });

  it('refuses an unpaid return whose reserveId does not match the order', async () => {
    const { service, payments } = setup();

    await expect(service.handleReturn('resultCode=UserCancel&reserveId=someone-else&orderId=order-1')).rejects.toMatchObject({
      code: 'INVALID_SIGNATURE',
    });
    await expect(service.handleReturn('resultCode=UserCancel&orderId=order-1')).rejects.toMatchObject({
      code: 'INVALID_SIGNATURE',
    });
    expect(payments.rows[0]!.status).toBe('pending');
  });

  it('does not move a paid payment back on a late failure redirect', async () => {
    const { service, payments } = setup({ status: 'paid' });

    const result = await service.handleReturn(`resultCode=UserCancel&reserveId=${RESERVE_ID}&orderId=order-1`);

    expect(result.outcome).toBe('rejected');
    expect(payments.rows[0]!.status).toBe('paid');
  });
});
