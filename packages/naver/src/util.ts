import { createHash } from 'node:crypto';
import { PaymentError, type Money } from '@payments/core';

export function assertKrw(money: Money): void {
  if (money.currency !== 'KRW') {
    throw new PaymentError('INVALID_REQUEST', `Naver Pay only supports KRW, got ${money.currency}`, 'naver');
  }
  if (!Number.isInteger(money.amount)) {
    throw new PaymentError('INVALID_REQUEST', 'KRW amounts must be whole numbers', 'naver');
  }
}

export function krw(amount: number): Money {
  return { amount, currency: 'KRW' };
}

/** Naver idempotency keys: ≤64 chars of [A-Za-z0-9_-]. Hashing keeps them deterministic. */
export function idempotencyKey(kind: string, value: string): string {
  const hash = createHash('sha256').update(`${kind}:${value}`).digest('base64url');
  return `${kind}-${hash}`.slice(0, 64);
}

/** Add `key=value` to an absolute URL's query string. */
export function withQueryParam(url: string, key: string, value: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    throw new PaymentError('INVALID_REQUEST', `returnUrl is not a valid absolute URL: ${url}`, 'naver');
  }
}

/** productItems[].uid allows letters, digits, `/`, `-`, `_` and spaces, up to 100 bytes. */
export function sanitizeUid(value: string): string {
  return value.replace(/[^A-Za-z0-9/_\- ]/g, '_').slice(0, 100) || 'item';
}

export function parseReturnParams(body: string): URLSearchParams {
  const text = body.trim();
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      return new URLSearchParams(
        Object.entries(obj)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]): [string, string] => [k, String(v)]),
      );
    } catch {
      throw new PaymentError('INVALID_REQUEST', 'Naver return body is not valid JSON', 'naver');
    }
  }
  // Only strip a leading URL or `?`: a `?` inside a parameter value (e.g. a
  // resultMessage) is valid and must not cut the query string.
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).searchParams;
    } catch {
      throw new PaymentError('INVALID_REQUEST', 'Naver return URL is not valid', 'naver');
    }
  }
  return new URLSearchParams(text.startsWith('?') ? text.slice(1) : text);
}

/** `yyyyMMddHHmmss` in KST (GMT+9) → Date. */
export function parseKst(value: string | undefined): Date | undefined {
  const m = value?.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}+09:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}
