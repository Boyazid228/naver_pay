import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentEntity } from '../../payments/payment.entity.js';
import { PaymentsModule } from '../../payments/payments.module.js';
import { NaverReturnController } from './naver-return.controller.js';
import { NaverReturnService } from './naver-return.service.js';
import { NaverSubscriptionsModule } from './subscriptions/naver-subscriptions.module.js';

/**
 * Naver's HTTP routes: the one-time payment returnUrl and subscriptions
 * (`NaverSubscriptionsModule`). Kept apart from `NaverModule` because they need
 * the database, while `NaverModule` only builds the adapter.
 */
@Module({
  imports: [TypeOrmModule.forFeature([PaymentEntity]), PaymentsModule, NaverSubscriptionsModule],
  controllers: [NaverReturnController],
  providers: [NaverReturnService],
})
export class NaverReturnModule {}
