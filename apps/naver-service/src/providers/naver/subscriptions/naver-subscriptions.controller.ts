import { Body, Controller, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isPaymentError } from '@payments/core';
import type { Request, Response } from 'express';
import { CancelNaverSubscriptionDto, CreateNaverSubscriptionDto } from './create-naver-subscription.dto.js';
import { toSubscriptionView, type NaverSubscriptionView } from './naver-subscription.view.js';
import { NaverSubscriptionsService } from './naver-subscriptions.service.js';

@Controller('naver/subscriptions')
export class NaverSubscriptionsController {
  constructor(private readonly subscriptions: NaverSubscriptionsService) {}

  /** Start a subscription: returns `redirectUrl`, the Naver registration page to send the user to. */
  @Post()
  async create(@Body() dto: CreateNaverSubscriptionDto): Promise<NaverSubscriptionView> {
    return toSubscriptionView(await this.subscriptions.create(dto));
  }

  @Get(':id')
  async findOne(@Param('id', new ParseUUIDPipe()) id: string): Promise<NaverSubscriptionView> {
    return toSubscriptionView(await this.subscriptions.findOne(id));
  }

  /** Stop billing and expire the registration at Naver. */
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelNaverSubscriptionDto,
  ): Promise<NaverSubscriptionView> {
    return toSubscriptionView(await this.subscriptions.cancel(id, dto.reason));
  }
}

/**
 * `GET /webhooks/naver/recurrent`: the `returnUrl` for registrations.
 *
 * With `NAVER_SUBSCRIPTION_RESULT_URL` set, the browser is sent on to that page
 * with `subscriptionId` (the caller's), `status` and, on failure, `reason`
 * (or `status=error&code=…`); otherwise the result is returned as JSON.
 */
@Controller('webhooks/naver/recurrent')
export class NaverSubscriptionReturnController {
  constructor(
    private readonly subscriptions: NaverSubscriptionsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  async handleReturn(@Req() req: Request, @Res() res: Response): Promise<void> {
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '';
    const resultUrl = this.config.get<string>('NAVER_SUBSCRIPTION_RESULT_URL');

    if (!resultUrl) {
      const { subscription, reason } = await this.subscriptions.handleRegistrationReturn(query);
      res.json({ ...(reason ? { reason } : {}), subscription: toSubscriptionView(subscription) });
      return;
    }

    let params: Record<string, string>;
    try {
      const { subscription, reason } = await this.subscriptions.handleRegistrationReturn(query);
      params = { subscriptionId: subscription.externalId, status: subscription.status, ...(reason ? { reason } : {}) };
    } catch (err) {
      params = { status: 'error', code: errorCode(err) };
    }
    const target = new URL(resultUrl);
    for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
    res.redirect(302, target.toString());
  }
}

function errorCode(err: unknown): string {
  if (isPaymentError(err)) return err.code;
  if (err instanceof HttpException && err.getStatus() === 404) return 'NOT_FOUND';
  return 'UNKNOWN';
}
