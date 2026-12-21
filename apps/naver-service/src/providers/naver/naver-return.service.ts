import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PaymentError, ProviderRegistry, type PaymentEvent, type PaymentProvider } from '@payments/core';
import { naverReservationMatches } from '@payments/naver';
import type { Repository } from 'typeorm';
import { PaymentEventsService, type StatusEventOutcome } from '../../payments/payment-events.service.js';
import { PaymentEntity } from '../../payments/payment.entity.js';

export interface NaverReturnResult {
  outcome: StatusEventOutcome;
  payment: PaymentEntity;
  /**
   * Set when the payment was not marked paid for a reason the user should see:
   * `amount_mismatch` the approved amount differs from the order (cancelled at Naver);
   * `order_closed` the order was already cancelled or failed (cancelled at Naver).
   */
  reason?: 'amount_mismatch' | 'order_closed';
}

/** Fields of Naver's approval record that this service reads (`PaymentEvent.raw.approval`). */
interface NaverApproval {
  paymentId: string;
  payHistId?: string;
  totalPayAmount?: number;
}

/** What the adapter puts in `PaymentEvent.raw` (see `NaverPaymentProvider.parseWebhook`). */
interface NaverEventRaw {
  approval?: unknown;
  claimedOrderId?: string;
  declined?: { naverCode?: string; message?: string };
  orderVerified?: boolean;
}

/**
 * Handles the user's return from the Naver Pay page (`returnUrl`).
 *
 * Naver sends no server webhooks and does not sign the redirect, so:
 * - on `Success` the adapter approves the payment server-to-server and we only
 *   trust Naver's answer, then compare the approved amount with the stored order;
 * - an approval Naver declines only fails the order when Naver's history confirms it;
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

    // Pick the path from the resultCode we parse ourselves plus what only the adapter sets,
    // never from a field a query parameter could fake.
    if (new URLSearchParams(query).get('resultCode') !== 'Success') return this.handleNotPaid(event);
    const raw = (event.raw ?? {}) as NaverEventRaw;
    if (raw.declined) return this.handleDeclined(event, raw);
    const approval = approvalOf(raw);
    if (!approval) {
      throw new PaymentError('UNKNOWN', 'Naver approval event has no approval record', 'naver');
    }
    return this.handleApproval(provider, event, raw, approval);
  }

  private async handleApproval(
    provider: PaymentProvider,
    event: PaymentEvent,
    raw: NaverEventRaw,
    approval: NaverApproval,
  ): Promise<NaverReturnResult> {
    if (raw.claimedOrderId !== undefined) {
      this.logger.warn(
        `Naver payment ${event.paymentId} belongs to order ${event.orderId}, but the returnUrl said ${raw.claimedOrderId}`,
      );
    }

    const payment = await this.payments.findOneBy({ provider: 'naver', orderId: event.orderId });
    if (!payment) {
      // Naver approved a payment we have no order for. Nothing to fulfil, so log loudly for a manual refund.
      this.logger.error(`Naver approved payment ${event.paymentId} for unknown order ${event.orderId}`);
      throw new NotFoundException(`Order ${event.orderId} not found`);
    }

    // From now on Naver's paymentId (not the reservation ID) is what refunds and lookups need.
    if (payment.providerPaymentId !== approval.paymentId) {
      await this.payments.update({ id: payment.id }, { providerPaymentId: approval.paymentId });
      payment.providerPaymentId = approval.paymentId;
    }

    const providerEventId = `apply:${approval.payHistId ?? approval.paymentId}`;
    const approvedAmount = approval.totalPayAmount;

    if (event.status === 'paid' && !amountMatches(payment, approvedAmount)) {
      this.logger.error(
        `Naver payment ${approval.paymentId} for order ${payment.orderId} approved ${approvedAmount} KRW, ` +
          `but the order is ${payment.amount} ${payment.currency}. Cancelling it.`,
      );
      await this.cancelQuietly(provider, approval.paymentId, 'Amount does not match the order');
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

    const result = await this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: event.status,
      source: 'webhook',
      providerEventId,
      occurredAt: event.occurredAt,
      raw: event.raw,
    });

    // Naver has taken the money, but the order was already closed (cancel or failure
    // before the buyer paid): give the money back instead of keeping it. Use the status
    // the locked update saw, so a cancel that committed after our read still counts.
    const closedStatus = result.payment.status;
    if (
      event.status === 'paid' &&
      (result.outcome === 'rejected' || result.outcome === 'stale') &&
      (closedStatus === 'cancelled' || closedStatus === 'failed')
    ) {
      this.logger.error(
        `Naver approved payment ${approval.paymentId} for order ${payment.orderId}, which is already ${closedStatus}. Cancelling it.`,
      );
      await this.cancelQuietly(provider, approval.paymentId, `Order is already ${closedStatus}`);
      return { ...result, reason: 'order_closed' };
    }
    return result;
  }

  /** Naver declined the approval, so nothing was charged. Only trust the order if Naver confirmed it. */
  private async handleDeclined(event: PaymentEvent, raw: NaverEventRaw): Promise<NaverReturnResult> {
    const payment = event.orderId ? await this.payments.findOneBy({ provider: 'naver', orderId: event.orderId }) : null;
    if (!payment || !raw.orderVerified) {
      // Unverified: leave the order as it is. If it is never paid, reconciling it after the
      // reservation window marks it cancelled.
      this.logger.warn(
        `Naver declined payment ${event.paymentId} (${raw.declined?.naverCode ?? 'unknown'}); ` +
          `order ${event.orderId || '-'} not confirmed by Naver, left unchanged`,
      );
      throw new PaymentError('PAYMENT_DECLINED', 'Naver declined the payment', 'naver');
    }

    return this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: 'failed',
      source: 'webhook',
      providerEventId: `declined:${event.paymentId}`,
      occurredAt: event.occurredAt,
      raw: event.raw,
    });
  }

  private async handleNotPaid(event: PaymentEvent): Promise<NaverReturnResult> {
    const reserveId = event.paymentId;
    const payment = event.orderId ? await this.payments.findOneBy({ provider: 'naver', orderId: event.orderId }) : null;

    // The redirect is unsigned: only the reserveId we got from Naver proves it belongs to this order.
    // "No such order" and "wrong reserveId" give the same error, so order IDs can't be probed.
    if (!payment || !naverReservationMatches(payment.providerPaymentId, reserveId)) {
      throw new PaymentError('INVALID_SIGNATURE', 'Naver return does not match a reservation', 'naver');
    }

    return this.events.applyStatusEvent({
      paymentId: payment.id,
      toStatus: event.status,
      source: 'webhook',
      occurredAt: event.occurredAt,
      raw: event.raw,
    });
  }

  private async cancelQuietly(provider: PaymentProvider, paymentId: string, reason: string): Promise<void> {
    try {
      await provider.cancelPayment(paymentId, reason);
    } catch (err) {
      this.logger.error(`Could not cancel Naver payment ${paymentId} (${reason}); refund it by hand`, err as Error);
    }
  }

  private provider(): PaymentProvider {
    if (!this.registry.has('naver')) {
      throw new PaymentError('PROVIDER_UNAVAILABLE', 'Provider "naver" is disabled', 'naver');
    }
    return this.registry.get('naver');
  }
}

/** Naver's approval record, only if it has the shape the adapter builds from Naver's answer. */
function approvalOf(raw: NaverEventRaw): NaverApproval | undefined {
  const approval = raw.approval;
  if (typeof approval !== 'object' || approval === null) return undefined;
  const { paymentId } = approval as { paymentId?: unknown };
  return typeof paymentId === 'string' && paymentId ? (approval as NaverApproval) : undefined;
}

function amountMatches(payment: PaymentEntity, approved: number | undefined): boolean {
  return payment.currency === 'KRW' && typeof approved === 'number' && approved === payment.amount;
}
