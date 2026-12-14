import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, ProviderRegistry, type PaymentProvider, type ProviderName } from '@payments/core';
import { DataSource, type Repository } from 'typeorm';
import type { CreatePaymentDto } from './dto/create-payment.dto.js';
import { PaymentEventEntity } from './payment-event.entity.js';
import { isUniqueViolation } from './payment-events.service.js';
import { PaymentEntity } from './payment.entity.js';

/**
 * Provider-agnostic payment flow: picks the provider from the registry, calls it
 * through the shared contract and records the result in the service database.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @InjectRepository(PaymentEntity) private readonly payments: Repository<PaymentEntity>,
    @Inject(ProviderRegistry) private readonly registry: ProviderRegistry,
    private readonly dataSource: DataSource,
  ) {}

  /** Idempotent per (provider, orderId): a repeated request returns the stored payment. */
  async create(dto: CreatePaymentDto): Promise<PaymentEntity> {
    const existing = await this.findByOrder(dto);
    if (existing) return existing;

    const result = await this.getProvider(dto.provider).createPayment({
      orderId: dto.orderId,
      amount: dto.amount,
      productName: dto.productName,
      customerId: dto.customerId,
      returnUrl: dto.returnUrl,
      metadata: dto.metadata,
    });

    const now = new Date();

    try {
      // The payment and its first history event are saved together, or not at all.
      return await this.dataSource.transaction(async (manager) => {
        const payments = manager.getRepository(PaymentEntity);
        const payment = await payments.save(
          payments.create({
            provider: result.provider,
            orderId: result.orderId,
            providerPaymentId: result.paymentId,
            status: result.status,
            statusChangedAt: now,
            amount: result.amount.amount,
            currency: result.amount.currency,
            productName: dto.productName,
            customerId: dto.customerId ?? null,
            redirectUrl: result.redirectUrl ?? null,
            metadata: dto.metadata ?? null,
          }),
        );
        await manager.getRepository(PaymentEventEntity).insert({
          paymentId: payment.id,
          provider: payment.provider,
          source: 'api',
          providerEventId: null,
          fromStatus: null,
          toStatus: payment.status,
          outcome: 'applied',
          occurredAt: now,
        });
        return payment;
      });
    } catch (err) {
      // A concurrent request for the same order got there first.
      if (isUniqueViolation(err)) {
        const winner = await this.findByOrder(dto);
        if (winner) return winner;
      }
      throw err;
    }
  }

  async findOne(id: string): Promise<PaymentEntity> {
    const payment = await this.payments.findOneBy({ id });
    if (!payment) throw new NotFoundException(`Payment ${id} not found`);
    return payment;
  }

  private getProvider(name: ProviderName): PaymentProvider {
    if (!this.registry.has(name)) {
      throw new PaymentError('PROVIDER_UNAVAILABLE', `Provider "${name}" is disabled`, name);
    }
    return this.registry.get(name);
  }

  private findByOrder(dto: Pick<CreatePaymentDto, 'provider' | 'orderId'>): Promise<PaymentEntity | null> {
    return this.payments.findOneBy({ provider: dto.provider, orderId: dto.orderId });
  }
}

