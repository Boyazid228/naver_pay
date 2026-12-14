import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CreatePaymentDto } from './dto/create-payment.dto.js';
import { toView, type PaymentView } from './payment.view.js';
import { PaymentsService } from './payments.service.js';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  async create(@Body() dto: CreatePaymentDto): Promise<PaymentView> {
    return toView(await this.payments.create(dto));
  }

  @Get(':id')
  async findOne(@Param('id', new ParseUUIDPipe()) id: string): Promise<PaymentView> {
    return toView(await this.payments.findOne(id));
  }
}
