import { PaymentError } from './errors.js';
import type { PaymentProvider } from './provider.js';
import type { ProviderName } from './types.js';

/**
 * Holds the configured providers. The host app registers both at startup and
 * picks one per payment, e.g. `registry.get(order.paymentMethod)`.
 */
export class ProviderRegistry {
  private readonly providers = new Map<ProviderName, PaymentProvider>();

  register(provider: PaymentProvider): this {
    if (this.providers.has(provider.name)) {
      throw new PaymentError('INVALID_REQUEST', `Provider "${provider.name}" is already registered`);
    }
    this.providers.set(provider.name, provider);
    return this;
  }

  get(name: ProviderName): PaymentProvider {
    const provider = this.providers.get(name);
    if (!provider) {
      throw new PaymentError('NOT_FOUND', `Provider "${name}" is not registered`, name);
    }
    return provider;
  }

  has(name: ProviderName): boolean {
    return this.providers.has(name);
  }

  list(): ProviderName[] {
    return [...this.providers.keys()];
  }
}
