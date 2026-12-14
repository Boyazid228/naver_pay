import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, ProviderRegistry, type PaymentEvent, type PaymentProvider } from '@payments/core';
import type { Repository } from 'typeorm';
import { PaymentEventsService, type StatusEventOutcome } from '../../payments/payment-events.service.js';
import { PaymentEntity } from '../../payments/payment.entity.js';

export interface NaverReturnResult {
  outcome: StatusEventOutcome;
  payment: PaymentEntity;
  /** Set when the payment was not marked paid for a reason the user should see. */
  reason?: 'amount_mismatch';
}

/** Fields of Naver's approval record that this service reads (`PaymentEvent.raw.approval`). */
interface NaverApproval {
  paymentId?: string;
  payHistId?: string;
  totalPayAmount?: number;
}

/**
 * Handles the user's return from the Naver Pay page (`returnUrl`).
 *
 * Naver sends no server webhooks and does not sign the redirect, so:
 * - on `Success` the adapter approves the payment server-to-server and we only
 *   trust Naver's answer, then compare the approved amount with the stored order;
 * - on any other result we only change the status when the redirect carries the
 *   `reserveId` we stored for that order, so a guessed `orderId` can't cancel it.
 */
@Injectable()
export class NaverReturnService {
  private readonly logger = new Logger(NaverReturnService.name);

  constructor(
    @InjectRepository(PaymentEntity) private readonly payments: Repository<PaymentEntity>,
    @Inject(ProviderRegistry) private readonly registry: ProviderRegistry,
    private readonly events: PaymentEventsService,
  ) {}

  /** `query` is the raw query string Naver appended to `returnUrl`. */
  async handleReturn(query: string): Promise<NaverReturnResult> {
    const provider = this.provider();
    const event = await provider.parseWebhook({ body: query, headers: {} });
    return isApproval(event) ? this.handleApproval(provider, event) : this.handleNotPaid(event);
  }

  private async handleApproval(provider: PaymentProvider, event: PaymentEvent): Promise<NaverReturnResult> {
    const payment = await this.payments.findOneBy({ provider: 'naver', orderId: event.orderId });
    if (!payment) {
      // Naver approved a payment we have no order for. Nothing to fulfil, so log loudly for a manual refund.
      this.logger.error(`Naver approved payment ${event.paymentId} for unknown order ${event.orderId}`);
      throw new NotFoundException(`Order ${event.orderId} not found`);
    }

    const approval = (event.raw as { approval?: NaverApproval } | undefined)?.approval ?? {};

    // From now on Naver's paymentId (not the reserveId) is what refunds and lookups need.
    if (payment.providerPaymentId !== event.paymentId) {
      await this.payments.update({ id: payment.id }, { providerPaymentId: event.paymentId });
      payment.providerPaymentId = event.paymentId;
    }

    const providerEventId = `apply:${approval.payHistId ?? event.paymentId}`;
    const approvedAmount = approval.totalPayAmount;

    if (event.status === 'paid' && !amountMatches(payment, approvedAmount)) {
      this.logger.error(
        `Naver payment ${event.paymentId} for order ${payment.orderId} approved ${approvedAmount} KRW, ` +
          `but the order is ${payment.amount} ${payment.currency}. Cancelling it.`,
      );
      await this.cancelQuietly(provider, event.paymentId);
      const result = await this.events.applyStatusEvent({
        paymentId: payment.id,
        toStatus: 'failed',
        source: 'webhook',
        providerEventId,
        occurredAt: event.occurredAt,
        raw: { ...(event.raw as object), amountMismatch: { expected: payment.amount, approved: approvedAmount ?? null } },
      });
      return { ...result, reason: 'amount_mismatch' };
    }

    return this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: event.status,
      source: 'webhook',
      providerEventId,
      occurredAt: event.occurredAt,
      raw: event.raw,
    });
  }

  private async handleNotPaid(event: PaymentEvent): Promise<NaverReturnResult> {
    const reserveId = event.paymentId;
    const payment = event.orderId
      ? await this.payments.findOneBy({ provider: 'naver', orderId: event.orderId })
      : await this.payments.findOneBy({ provider: 'naver', providerPaymentId: reserveId });
    if (!payment) throw new NotFoundException('Naver payment not found');

    // The redirect is unsigned: only the reserveId we got from Naver proves it belongs to this order.
    if (!reserveId || payment.providerPaymentId !== reserveId) {
      throw new PaymentError('INVALID_SIGNATURE', 'Naver return does not match the reservation for this order', 'naver');
    }

    return this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: event.status,
      source: 'webhook',
      occurredAt: event.occurredAt,
      raw: event.raw,
    });
  }

  private async cancelQuietly(provider: PaymentProvider, paymentId: string): Promise<void> {
    try {
      await provider.cancelPayment(paymentId, 'Amount does not match the order');
    } catch (err) {
      this.logger.error(`Could not cancel Naver payment ${paymentId} after an amount mismatch; refund it by hand`, err as Error);
    }
  }

  private provider(): PaymentProvider {
    if (!this.registry.has('naver')) {
      throw new PaymentError('PROVIDER_UNAVAILABLE', 'Provider "naver" is disabled', 'naver');
    }
    return this.registry.get('naver');
  }
}

/** True when the event was built from Naver's approval answer (`Success` redirect), not from the redirect alone. */
function isApproval(event: PaymentEvent): boolean {
  return Boolean((event.raw as { approval?: unknown } | undefined)?.approval);
}

function amountMatches(payment: PaymentEntity, approved: number | undefined): boolean {
  return payment.currency === 'KRW' && typeof approved === 'number' && approved === payment.amount;
}
