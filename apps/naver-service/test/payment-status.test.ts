import type { PaymentStatus } from '@payments/core';
import { describe, expect, it } from 'vitest';
import { canTransition, decideStatusChange } from '../src/payments/payment-status.js';

const ALL: PaymentStatus[] = ['pending', 'paid', 'failed', 'cancelled', 'refunded'];
const ALLOWED = new Set(['pending→paid', 'pending→failed', 'pending→cancelled', 'paid→refunded']);

describe('canTransition', () => {
  for (const from of ALL) {
    for (const to of ALL) {
      if (from === to) continue;
      const allowed = ALLOWED.has(`${from}→${to}`);
      it(`${allowed ? 'allows' : 'rejects'} ${from} → ${to}`, () => {
        expect(canTransition(from, to)).toBe(allowed);
      });
    }
  }
});

describe('decideStatusChange', () => {
  const t = (seconds: number) => new Date(Date.UTC(2026, 11, 10, 0, 0, seconds));

  it('applies an allowed change', () => {
    expect(decideStatusChange({ status: 'pending', statusChangedAt: t(0) }, { toStatus: 'paid', occurredAt: t(5) })).toBe('applied');
  });

  it('reports unchanged when the status is the same', () => {
    expect(decideStatusChange({ status: 'paid', statusChangedAt: t(5) }, { toStatus: 'paid', occurredAt: t(9) })).toBe('unchanged');
  });

  it('rejects going backwards (paid → pending, refunded → paid)', () => {
    expect(decideStatusChange({ status: 'paid', statusChangedAt: t(5) }, { toStatus: 'pending', occurredAt: t(9) })).toBe('rejected');
    expect(decideStatusChange({ status: 'refunded', statusChangedAt: t(5) }, { toStatus: 'paid', occurredAt: t(9) })).toBe('rejected');
  });

  it('ignores an event older than the current status, even if the change itself is allowed', () => {
    expect(decideStatusChange({ status: 'paid', statusChangedAt: t(10) }, { toStatus: 'refunded', occurredAt: t(5) })).toBe('stale');
  });

  it('never treats an event as older than the starting pending state (avoids clock skew)', () => {
    expect(decideStatusChange({ status: 'pending', statusChangedAt: t(10) }, { toStatus: 'paid', occurredAt: t(9) })).toBe('applied');
  });
});
