import { describe, expect, it } from 'vitest';
import { PaymentError, ProviderRegistry, type PaymentProvider } from '@payments/core';

const fakeProvider = (name: 'google' | 'naver'): PaymentProvider => ({
  name,
  createPayment: async () => {
    throw new Error('unused');
  },
  getPayment: async () => {
    throw new Error('unused');
  },
  cancelPayment: async () => {
    throw new Error('unused');
  },
  refundPayment: async () => {
    throw new Error('unused');
  },
  parseWebhook: async () => {
    throw new Error('unused');
  },
});

describe('ProviderRegistry', () => {
  it('registers and returns providers by name', () => {
    const registry = new ProviderRegistry().register(fakeProvider('google')).register(fakeProvider('naver'));
    expect(registry.get('google').name).toBe('google');
    expect(registry.list()).toEqual(['google', 'naver']);
  });

  it('throws NOT_FOUND for an unregistered provider', () => {
    const registry = new ProviderRegistry();
    expect(() => registry.get('naver')).toThrowError(PaymentError);
    try {
      registry.get('naver');
    } catch (err) {
      expect((err as PaymentError).code).toBe('NOT_FOUND');
    }
  });

  it('refuses duplicate registration', () => {
    const registry = new ProviderRegistry().register(fakeProvider('google'));
    expect(() => registry.register(fakeProvider('google'))).toThrowError(/already registered/);
  });
});
