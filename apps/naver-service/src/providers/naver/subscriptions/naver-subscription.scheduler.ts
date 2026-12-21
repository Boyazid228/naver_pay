import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NaverSubscriptionsService } from './naver-subscriptions.service.js';

const DEFAULT_POLL_MS = 60_000;

/**
 * Charges due Naver subscriptions every `NAVER_SUBSCRIPTION_POLL_MS` (default 60s).
 *
 * Off unless `NAVER_SUBSCRIPTION_SCHEDULER=true`, so tests, CLIs and extra
 * instances don't charge anyone by accident. Running it on several instances is
 * still safe: each subscription is leased before it is charged.
 * A plain timer, so the service needs no scheduling library.
 */
@Injectable()
export class NaverSubscriptionScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(NaverSubscriptionScheduler.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly subscriptions: NaverSubscriptionsService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.get<string>('NAVER_SUBSCRIPTION_SCHEDULER') !== 'true') return;
    const pollMs = Number(this.config.get<string>('NAVER_SUBSCRIPTION_POLL_MS') ?? DEFAULT_POLL_MS);
    const interval = Number.isFinite(pollMs) && pollMs >= 1000 ? pollMs : DEFAULT_POLL_MS;
    this.timer = setInterval(() => void this.tick(), interval);
    this.timer.unref();
    this.logger.log(`Naver subscription charges run every ${interval} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    // Let a charge in progress finish, so its result is saved.
    await this.running;
  }

  /** One run; skipped while the previous one is still going. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = (async () => {
      try {
        const expired = await this.subscriptions.expireStaleRegistrations();
        if (expired > 0) this.logger.log(`Naver subscriptions: ${expired} abandoned registrations marked failed`);
        const outcomes = await this.subscriptions.chargeDue();
        const count = Object.keys(outcomes).length;
        if (count > 0) this.logger.log(`Naver subscriptions charged: ${JSON.stringify(outcomes)}`);
      } catch (err) {
        this.logger.error('Naver subscription run failed', err as Error);
      } finally {
        this.running = undefined;
      }
    })();
    await this.running;
  }
}
