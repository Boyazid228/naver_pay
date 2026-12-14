export const INTERVAL_UNITS = ['day', 'week', 'month'] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When period `n` starts (period 0 = `anchor`), counted from the anchor, not
 * from the previous charge, so dates never drift: a subscription started on
 * Jan 31 renews Feb 28 (29), Mar 31, Apr 30… Months are counted in KST.
 */
export function periodStart(anchor: Date, unit: IntervalUnit, count: number, n: number): Date {
  const steps = count * n;
  if (unit === 'day') return new Date(anchor.getTime() + steps * DAY_MS);
  if (unit === 'week') return new Date(anchor.getTime() + steps * 7 * DAY_MS);

  // Months: do the calendar math on the KST wall clock.
  const kst = new Date(anchor.getTime() + KST_OFFSET_MS);
  const year = kst.getUTCFullYear();
  const month = kst.getUTCMonth() + steps;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(kst.getUTCDate(), lastDay);
  const wall = Date.UTC(year, month, day, kst.getUTCHours(), kst.getUTCMinutes(), kst.getUTCSeconds(), kst.getUTCMilliseconds());
  return new Date(wall - KST_OFFSET_MS);
}
