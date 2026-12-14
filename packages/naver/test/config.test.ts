import { describe, expect, it } from 'vitest';
import { naverConfigFromEnv } from '../src/config.js';

describe('naverConfigFromEnv', () => {
  it('requires credentials for real Naver Pay', () => {
    expect(() => naverConfigFromEnv({})).toThrow(/NAVER_CLIENT_ID/);
  });

  it('defaults credentials and hosts with NAVER_MOCK=true', () => {
    const config = naverConfigFromEnv({ NAVER_MOCK: 'true', NAVER_CLIENT_ID: '' });
    expect(config.clientId).toBe('mock-client-id');
    expect(config.apiBaseUrl).toBe('http://localhost:4010');
    expect(config.paymentPageBaseUrl).toBe('http://localhost:4010');
  });

  it('keeps explicit values with NAVER_MOCK=true', () => {
    const config = naverConfigFromEnv({ NAVER_MOCK: 'true', NAVER_CLIENT_ID: 'x', NAVER_API_BASE_URL: 'http://mock:1/' });
    expect(config.clientId).toBe('x');
    expect(config.apiBaseUrl).toBe('http://mock:1');
  });
});
