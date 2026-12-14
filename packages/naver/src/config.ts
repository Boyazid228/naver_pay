import { PaymentError, type Environment } from '@payments/core';

export interface NaverConfig {
  environment: Environment;
  /** `X-Naver-Client-Id` issued by Naver Pay. */
  clientId: string;
  /** `X-Naver-Client-Secret`. Server-side only, never ship it to a client. */
  clientSecret: string;
  /** `X-NaverPay-Chain-Id`. */
  chainId: string;
  /**
   * Request timeout in ms. Naver asks for at least 60s on approve and cancel,
   * so that is the default.
   */
  timeoutMs?: number;
  /**
   * Override the Naver API host, e.g. `http://localhost:4010` for the mock server.
   * Default: Naver's dev/prod host for `environment`.
   */
  apiBaseUrl?: string;
  /**
   * Override the host of the payment / registration page the user is sent to.
   * Must be reachable from the user's browser. Default: Naver's test/prod host.
   */
  paymentPageBaseUrl?: string;
}

/** Where the mock server listens by default (see apps/naver-mock). */
export const NAVER_MOCK_DEFAULT_URL = 'http://localhost:4010';

/**
 * Build the config from `NAVER_*` environment variables (see .env.example).
 *
 * Naver Pay one-time payments have no server webhooks and no signing secret:
 * the only callback is the redirect to `returnUrl`, which the provider then
 * confirms with Naver server-to-server. So there is no `NAVER_WEBHOOK_SECRET`.
 */
export function naverConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NaverConfig {
  // The mock accepts any credentials, so they are optional with NAVER_MOCK=true.
  if (env.NAVER_MOCK === 'true') {
    env = {
      NAVER_CLIENT_ID: 'mock-client-id',
      NAVER_CLIENT_SECRET: 'mock-client-secret',
      NAVER_CHAIN_ID: 'mock-chain-id',
      ...Object.fromEntries(Object.entries(env).filter(([, v]) => v)),
    };
  }
  const required = ['NAVER_CLIENT_ID', 'NAVER_CLIENT_SECRET', 'NAVER_CHAIN_ID'] as const;
  const missing = required.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new PaymentError('INVALID_REQUEST', `Missing env vars: ${missing.join(', ')}`, 'naver');
  }
  const timeoutMs = env.NAVER_TIMEOUT_MS ? Number(env.NAVER_TIMEOUT_MS) : undefined;
  // NAVER_MOCK=true points both hosts at the mock server unless they are set explicitly.
  // With real keys: leave NAVER_MOCK and both URLs unset, nothing else changes.
  const mock = env.NAVER_MOCK === 'true';
  const apiBaseUrl = env.NAVER_API_BASE_URL || (mock ? NAVER_MOCK_DEFAULT_URL : undefined);
  const paymentPageBaseUrl = env.NAVER_PAYMENT_PAGE_BASE_URL || (mock ? NAVER_MOCK_DEFAULT_URL : undefined);
  return {
    environment: env.PAYMENTS_ENV === 'production' ? 'production' : 'sandbox',
    clientId: env.NAVER_CLIENT_ID!,
    clientSecret: env.NAVER_CLIENT_SECRET!,
    chainId: env.NAVER_CHAIN_ID!,
    ...(timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    ...(apiBaseUrl ? { apiBaseUrl: apiBaseUrl.replace(/\/+$/, '') } : {}),
    ...(paymentPageBaseUrl ? { paymentPageBaseUrl: paymentPageBaseUrl.replace(/\/+$/, '') } : {}),
  };
}
