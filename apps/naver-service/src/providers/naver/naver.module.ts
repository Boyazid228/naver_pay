import { Module } from '@nestjs/common';
import { NaverPaymentProvider, naverConfigFromEnv } from '@payments/naver';

/**
 * Team Naver owns this folder.
 *
 * Add Naver-only controllers, services and entities here (tables `naver_*`).
 */
export const NAVER_PROVIDER = Symbol('NAVER_PROVIDER');

@Module({
  providers: [{ provide: NAVER_PROVIDER, useFactory: () => new NaverPaymentProvider(naverConfigFromEnv()) }],
  exports: [NAVER_PROVIDER],
})
export class NaverModule {}
