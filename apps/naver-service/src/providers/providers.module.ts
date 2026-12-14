import { Global, Module } from '@nestjs/common';
import { ProviderRegistry, type PaymentProvider } from '@payments/core';
import { NAVER_PROVIDER, NaverModule } from './naver/naver.module.js';

/**
 * Standalone version of the shared ProvidersModule: this app only runs Naver,
 * so the registry holds just the Naver provider. The rest of the service only
 * ever sees the shared `ProviderRegistry`, same as in the payments monorepo.
 */
@Global()
@Module({
  imports: [NaverModule],
  providers: [
    {
      provide: ProviderRegistry,
      inject: [NAVER_PROVIDER],
      useFactory: (naver: PaymentProvider) => new ProviderRegistry().register(naver),
    },
  ],
  exports: [ProviderRegistry],
})
export class ProvidersModule {}
