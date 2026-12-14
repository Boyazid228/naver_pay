import { Module, type DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentEventEntity } from '../payments/payment-event.entity.js';
import { PaymentEntity } from '../payments/payment.entity.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { NaverSubscriptionChargeEntity } from '../providers/naver/subscriptions/naver-subscription-charge.entity.js';
import { NaverSubscriptionEntity } from '../providers/naver/subscriptions/naver-subscription.entity.js';
import { NaverSubscriptionsModule } from '../providers/naver/subscriptions/naver-subscriptions.module.js';
import { DemoController } from './demo.controller.js';

/** Demo-only routes (`/demo/*`). Loaded unless `DEMO_MODE=false`. */
@Module({})
export class DemoModule {
  static forRoot(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    if (env.DEMO_MODE === 'false') return { module: DemoModule };
    return {
      module: DemoModule,
      imports: [
        TypeOrmModule.forFeature([PaymentEntity, PaymentEventEntity, NaverSubscriptionEntity, NaverSubscriptionChargeEntity]),
        PaymentsModule,
        NaverSubscriptionsModule,
      ],
      controllers: [DemoController],
    };
  }
}
