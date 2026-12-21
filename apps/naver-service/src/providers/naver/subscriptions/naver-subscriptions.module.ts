import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NaverSubscriptions, naverConfigFromEnv } from '@payments/naver';
import { PaymentEntity } from '../../../payments/payment.entity.js';
import { PaymentsModule } from '../../../payments/payments.module.js';
import { NaverSubscriptionChargeEntity } from './naver-subscription-charge.entity.js';
import { NaverSubscriptionEntity } from './naver-subscription.entity.js';
import { NaverSubscriptionScheduler } from './naver-subscription.scheduler.js';
import { NaverSubscriptionReturnController, NaverSubscriptionsController } from './naver-subscriptions.controller.js';
import {
  DEFAULT_SUBSCRIPTION_OPTIONS,
  NAVER_SUBSCRIPTION_OPTIONS,
  NAVER_SUBSCRIPTIONS,
  NaverSubscriptionsService,
  type NaverSubscriptionOptions,
} from './naver-subscriptions.service.js';

/** Overrides for the defaults from `NAVER_SUBSCRIPTION_*` env vars. */
export function subscriptionOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): NaverSubscriptionOptions {
  const num = (key: string, fallback: number, min: number) => {
    const value = Number(env[key]);
    return env[key] && Number.isInteger(value) && value >= min ? value : fallback;
  };
  return {
    maxAttempts: num('NAVER_SUBSCRIPTION_MAX_ATTEMPTS', DEFAULT_SUBSCRIPTION_OPTIONS.maxAttempts, 1),
    retryDelayMs: num('NAVER_SUBSCRIPTION_RETRY_DELAY_MS', DEFAULT_SUBSCRIPTION_OPTIONS.retryDelayMs, 60_000),
    // Reserve and approve may each take up to 60s, so never less than 3 minutes.
    leaseMs: num('NAVER_SUBSCRIPTION_LEASE_MS', DEFAULT_SUBSCRIPTION_OPTIONS.leaseMs, 180_000),
    batchSize: num('NAVER_SUBSCRIPTION_BATCH_SIZE', DEFAULT_SUBSCRIPTION_OPTIONS.batchSize, 1),
    unknownOutcomeLimitMs: num(
      'NAVER_SUBSCRIPTION_UNKNOWN_OUTCOME_LIMIT_MS',
      DEFAULT_SUBSCRIPTION_OPTIONS.unknownOutcomeLimitMs,
      60 * 60 * 1000,
    ),
    reserveRetryLimitMs: num('NAVER_SUBSCRIPTION_RESERVE_RETRY_LIMIT_MS', DEFAULT_SUBSCRIPTION_OPTIONS.reserveRetryLimitMs, 60 * 60 * 1000),
    registrationTtlMs: num('NAVER_SUBSCRIPTION_REGISTRATION_TTL_MS', DEFAULT_SUBSCRIPTION_OPTIONS.registrationTtlMs, 10 * 60 * 1000),
  };
}

/** True when `NAVER_SUBSCRIPTIONS_ENABLED=true`. Off by default until the `naver_subscriptions` migration exists. */
export function naverSubscriptionsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NAVER_SUBSCRIPTIONS_ENABLED === 'true';
}

/**
 * Naver Pay subscriptions (자동결제). Loaded with the other Naver routes, only when
 * Naver is enabled and `NAVER_SUBSCRIPTIONS_ENABLED=true`.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([NaverSubscriptionEntity, NaverSubscriptionChargeEntity, PaymentEntity]),
    PaymentsModule,
  ],
  controllers: [NaverSubscriptionsController, NaverSubscriptionReturnController],
  providers: [
    { provide: NAVER_SUBSCRIPTIONS, useFactory: () => new NaverSubscriptions(naverConfigFromEnv()) },
    { provide: NAVER_SUBSCRIPTION_OPTIONS, useFactory: () => subscriptionOptionsFromEnv() },
    NaverSubscriptionsService,
    NaverSubscriptionScheduler,
  ],
  // The demo routes (apps/naver-service/src/demo) use the service directly.
  exports: [NaverSubscriptionsService],
})
export class NaverSubscriptionsModule {}
