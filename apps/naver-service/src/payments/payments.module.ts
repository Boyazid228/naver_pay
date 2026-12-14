import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentEventEntity } from './payment-event.entity.js';
import { PaymentEventsService } from './payment-events.service.js';
import { PaymentEntity } from './payment.entity.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([PaymentEntity, PaymentEventEntity])],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentEventsService],
  exports: [PaymentEventsService],
})
export class PaymentsModule {}
