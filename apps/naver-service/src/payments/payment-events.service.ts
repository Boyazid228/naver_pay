import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PaymentStatus } from '@payments/core';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { PaymentEventEntity, type PaymentEventSource } from './payment-event.entity.js';
import { decideStatusChange, type StatusDecision } from './payment-status.js';
import { PaymentEntity } from './payment.entity.js';

const UNIQUE_VIOLATION = '23505';

export interface StatusEventInput {
  paymentId: string;
  toStatus: PaymentStatus;
  source: PaymentEventSource;
  /** Required for webhooks: the provider's event ID, used to skip retried webhooks. */
  providerEventId?: string | null;
  /** When the event happened at the source. Defaults to now. */
  occurredAt?: Date;
  /** Untouched provider payload, for debugging only. */
  raw?: unknown;
}

/** `duplicate`: this webhook was already processed, so nothing was done. */
export type StatusEventOutcome = StatusDecision | 'duplicate';

export interface StatusEventResult {
  outcome: StatusEventOutcome;
  /** The payment after the event (unchanged unless `outcome` is `applied`). */
  payment: PaymentEntity;
}

/**
 * The one place a payment's status changes after it is created. Webhooks (#14),
 * cancel/refund (#16) and reconcile (#17) all go through `applyStatusEvent`.
 */
@Injectable()
export class PaymentEventsService {
  private readonly logger = new Logger(PaymentEventsService.name);

  constructor(private readonly dataSource: DataSource) {}

  async applyStatusEvent(input: StatusEventInput): Promise<StatusEventResult> {
    try {
      return await this.dataSource.transaction((manager) => this.apply(manager, input));
    } catch (err) {
      // Safety net: the unique index on (provider, provider_event_id) stopped a second copy of the same webhook.
      if (input.providerEventId && isUniqueViolation(err)) {
        const payment = await this.dataSource.getRepository(PaymentEntity).findOneByOrFail({ id: input.paymentId });
        return { outcome: 'duplicate', payment };
      }
      throw err;
    }
  }

  private async apply(manager: EntityManager, input: StatusEventInput): Promise<StatusEventResult> {
    const payments = manager.getRepository(PaymentEntity);
    const events = manager.getRepository(PaymentEventEntity);
    const occurredAt = input.occurredAt ?? new Date();
    const providerEventId = input.providerEventId ?? null;

    // Lock the payment row: events for the same payment are applied one at a time,
    // so two webhooks arriving together can't both read the old status.
    const payment = await payments.findOne({ where: { id: input.paymentId }, lock: { mode: 'pessimistic_write' } });
    if (!payment) throw new NotFoundException(`Payment ${input.paymentId} not found`);

    if (providerEventId) {
      const seen = await events.exists({ where: { provider: payment.provider, providerEventId } });
      if (seen) {
        this.logger.debug(`Duplicate ${payment.provider} event ${providerEventId} for payment ${payment.id} ignored`);
        return { outcome: 'duplicate', payment };
      }
    }

    const fromStatus = payment.status;
    const decision = decideStatusChange(payment, { toStatus: input.toStatus, occurredAt });

    // Nothing changed and there's no webhook ID to remember: don't add noise to the history
    // (e.g. reconcile runs every few minutes and usually finds nothing new).
    if (decision === 'unchanged' && !providerEventId) {
      return { outcome: decision, payment };
    }

    await events.save(
      events.create({
        paymentId: payment.id,
        provider: payment.provider,
        source: input.source,
        providerEventId,
        fromStatus,
        toStatus: input.toStatus,
        outcome: decision,
        occurredAt,
        raw: (input.raw ?? null) as Record<string, unknown> | null,
      }),
    );

    if (decision === 'applied') {
      payment.status = input.toStatus;
      payment.statusChangedAt = occurredAt;
      await payments.save(payment);
    } else if (decision === 'rejected') {
      this.logger.warn(
        `Rejected ${fromStatus} → ${input.toStatus} for payment ${payment.id} (source=${input.source}, event=${providerEventId ?? '-'})`,
      );
    } else if (decision === 'stale') {
      this.logger.log(
        `Ignored stale ${input.toStatus} event for payment ${payment.id}: occurred ${occurredAt.toISOString()}, ` +
          `current status ${fromStatus} since ${payment.statusChangedAt.toISOString()}`,
      );
    }

    return { outcome: decision, payment };
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof QueryFailedError && (err.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION;
}
