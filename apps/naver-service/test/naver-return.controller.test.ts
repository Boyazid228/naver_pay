import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PaymentError } from '@payments/core';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { NaverReturnController } from '../src/providers/naver/naver-return.controller.js';
import type { NaverReturnService } from '../src/providers/naver/naver-return.service.js';

const payment = { id: 'pay-1', orderId: 'order-1', status: 'paid', amount: 15000, currency: 'KRW' };

function setup(resultUrl: string | undefined, handleReturn = vi.fn(async () => ({ outcome: 'applied', payment }))) {
  const controller = new NaverReturnController(
    { handleReturn } as unknown as NaverReturnService,
    { get: () => resultUrl } as unknown as ConfigService,
  );
  const res = { json: vi.fn(), redirect: vi.fn() };
  const req = { originalUrl: '/webhooks/naver?resultCode=Success&paymentId=np-1' } as Request;
  return { controller, res, req, handleReturn };
}

describe('NaverReturnController', () => {
  it('passes the raw query string to the service and answers JSON without NAVER_RESULT_URL', async () => {
    const { controller, res, req, handleReturn } = setup(undefined);

    await controller.handleReturn(req, res as unknown as Response);

    expect(handleReturn).toHaveBeenCalledWith('resultCode=Success&paymentId=np-1');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'applied', payment: expect.objectContaining({ id: 'pay-1' }) }));
  });

  it('redirects to NAVER_RESULT_URL with the result', async () => {
    const { controller, res, req } = setup('https://shop.example/naver/done?lang=ko');

    await controller.handleReturn(req, res as unknown as Response);

    expect(res.redirect).toHaveBeenCalledWith(
      302,
      'https://shop.example/naver/done?lang=ko&paymentId=pay-1&orderId=order-1&status=paid',
    );
  });

  it('redirects with the error code when handling fails', async () => {
    const { controller, res, req } = setup(
      'https://shop.example/naver/done',
      vi.fn(async () => {
        throw new PaymentError('INVALID_SIGNATURE', 'nope', 'naver');
      }),
    );

    await controller.handleReturn(req, res as unknown as Response);

    expect(res.redirect).toHaveBeenCalledWith(302, 'https://shop.example/naver/done?status=error&code=INVALID_SIGNATURE');
  });

  it('logs an unexpected error with its stack before redirecting', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { controller, res, req } = setup(
      'https://shop.example/naver/done',
      vi.fn(async () => {
        throw new Error('connection terminated');
      }),
    );

    await controller.handleReturn(req, res as unknown as Response);

    expect(error).toHaveBeenCalledWith(expect.stringContaining('paymentId=np-1'), expect.stringContaining('connection terminated'));
    expect(res.redirect).toHaveBeenCalledWith(302, 'https://shop.example/naver/done?status=error&code=UNKNOWN');
    error.mockRestore();
  });
});
