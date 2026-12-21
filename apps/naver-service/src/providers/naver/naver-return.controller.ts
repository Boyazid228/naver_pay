import { Controller, Get, HttpException, Logger, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isPaymentError } from '@payments/core';
import type { Request, Response } from 'express';
import { toView } from '../../payments/payment.view.js';
import { NaverReturnService } from './naver-return.service.js';

/**
 * `GET /webhooks/naver`: the URL to pass as `returnUrl` when creating a Naver payment.
 *
 * Naver redirects the user's browser here. When `NAVER_RESULT_URL` is set, the
 * browser is sent on to that page with `paymentId`, `orderId` and `status`
 * (or `status=error&code=…`); otherwise the result is returned as JSON.
 *
 * Anyone can open `NAVER_RESULT_URL` with made-up parameters, so the result page
 * must load the payment from the API (`GET /payments/:id`) rather than trust them.
 */
@Controller('webhooks/naver')
export class NaverReturnController {
  private readonly logger = new Logger(NaverReturnController.name);

  constructor(
    private readonly naverReturn: NaverReturnService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  async handleReturn(@Req() req: Request, @Res() res: Response): Promise<void> {
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '';
    const resultUrl = this.config.get<string>('NAVER_RESULT_URL');

    if (!resultUrl) {
      const { outcome, payment, reason } = await this.naverReturn.handleReturn(query);
      res.json({ outcome, ...(reason ? { reason } : {}), payment: toView(payment) });
      return;
    }

    let params: Record<string, string>;
    try {
      const { payment, reason } = await this.naverReturn.handleReturn(query);
      params = { paymentId: payment.id, orderId: payment.orderId, status: payment.status, ...(reason ? { reason } : {}) };
    } catch (err) {
      this.logFailure(query, err);
      params = { status: 'error', code: errorCode(err) };
    }
    const target = new URL(resultUrl);
    for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
    res.redirect(302, target.toString());
  }

  /** The redirect hides the error from Nest's exception logging, so log it here. */
  private logFailure(query: string, err: unknown): void {
    const params = new URLSearchParams(query);
    const ids = ['resultCode', 'paymentId', 'reserveId', 'orderId']
      .map((key) => `${key}=${params.get(key) ?? '-'}`)
      .join(' ');
    if (isPaymentError(err) || err instanceof HttpException) {
      this.logger.warn(`Naver return failed (${ids}): ${(err as Error).message}`);
    } else {
      this.logger.error(`Naver return failed unexpectedly (${ids})`, err instanceof Error ? err.stack : String(err));
    }
  }
}

function errorCode(err: unknown): string {
  if (isPaymentError(err)) return err.code;
  if (err instanceof HttpException && err.getStatus() === 404) return 'NOT_FOUND';
  return 'UNKNOWN';
}
