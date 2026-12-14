import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from './database/database.module.js';
import { DemoModule } from './demo/demo.module.js';
import { HealthController } from './health/health.controller.js';
import { PaymentsModule } from './payments/payments.module.js';
import { NaverReturnModule } from './providers/naver/naver-return.module.js';
import { ProvidersModule } from './providers/providers.module.js';

@Module({
  // ConfigModule.forRoot() populates process.env from .env synchronously before the modules below read it.
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    ProvidersModule,
    PaymentsModule,
    NaverReturnModule,
    DemoModule.forRoot(),
  ],
  controllers: [HealthController],
})
export class AppModule {}
