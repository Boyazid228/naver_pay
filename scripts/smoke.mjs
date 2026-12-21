#!/usr/bin/env node
// End-to-end check of the demo against the mock: plays the browser's part
// (payment page buttons + redirects) and prints each step.
// Usage: node scripts/smoke.mjs   (service on :3000, mock on :4010)

const SERVICE = process.env.SERVICE_URL ?? 'http://localhost:3000';
const MOCK = process.env.MOCK_URL ?? 'http://localhost:4010';
let failures = 0;

const check = (label, cond, extra = '') => {
  console.log(`${cond ? '✔' : '✘'} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failures++;
};

async function json(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** Press a button on the mock's payment page and follow the redirects like a browser. Returns the final URL. */
async function pressButton(pageUrl, action) {
  let res = await fetch(pageUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action }),
    redirect: 'manual',
  });
  let location = res.headers.get('location');
  for (let i = 0; i < 5 && location; i++) {
    res = await fetch(location, { redirect: 'manual' });
    const next = res.headers.get('location');
    if (!next) break;
    location = new URL(next, location).toString();
  }
  return location;
}

const finalParams = (url) => Object.fromEntries(new URL(url).searchParams);
const state = async () => (await json('GET', `${SERVICE}/demo/state`)).body;
const paymentByOrder = async (orderId) => (await state()).payments.find((p) => p.orderId === orderId);
const subById = async (id) => (await json('GET', `${SERVICE}/naver/subscriptions/${id}`)).body;

async function createPayment(amount = 15000) {
  const orderId = `smoke_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const { status, body } = await json('POST', `${SERVICE}/payments`, {
    provider: 'naver',
    orderId,
    amount: { amount, currency: 'KRW' },
    productName: 'Smoke test item',
    customerId: 'smoke-user',
    returnUrl: `${SERVICE}/webhooks/naver`,
  });
  return { status, payment: body, orderId };
}

async function createSubscription(productCode) {
  const { status, body } = await json('POST', `${SERVICE}/naver/subscriptions`, {
    subscriptionId: `smoke_sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    customerId: 'smoke-user',
    ...(productCode ? { productCode } : {}),
    productName: 'Smoke plan',
    amount: { amount: 9900, currency: 'KRW' },
    interval: 'month',
    returnUrl: `${SERVICE}/webhooks/naver/recurrent`,
  });
  return { status, sub: body };
}

console.log('— One-time payment —');
{
  const { status, payment, orderId } = await createPayment();
  check('POST /payments → pending + redirectUrl to the payment page', status === 201 && payment.status === 'pending' && payment.redirectUrl?.startsWith(MOCK), payment.redirectUrl);

  const again = await createPayment();
  check('a second order gets its own reserveId', again.payment.providerPaymentId !== payment.providerPaymentId);

  const end = await pressButton(payment.redirectUrl, 'pay');
  const p = finalParams(end);
  check('Pay → returnUrl → apply → result page status=paid', p.status === 'paid', end);
  const stored = await paymentByOrder(orderId);
  check('payment row is paid and now holds Naver paymentId', stored.status === 'paid' && stored.providerPaymentId !== payment.providerPaymentId, stored.providerPaymentId);

  const partial = await json('POST', `${SERVICE}/demo/payments/${stored.id}/refund`, { amount: 5000 });
  check('partial refund 5000 → still paid', partial.status === 200 && partial.body.payment.status === 'paid', JSON.stringify(partial.body.naver?.totalRestAmount));
  const full = await json('POST', `${SERVICE}/demo/payments/${stored.id}/refund`, {});
  check('refund the rest → refunded', full.status === 200 && full.body.payment.status === 'refunded');
  const naver = await json('GET', `${SERVICE}/demo/payments/${stored.id}/naver`);
  check('Naver history says refunded (01 + 04 + 03)', naver.body.status === 'refunded' && naver.body.raw.length === 3);
}
{
  const { payment, orderId } = await createPayment(20000);
  const end = await pressButton(payment.redirectUrl, 'user_cancel');
  check('UserCancel → status=cancelled', finalParams(end).status === 'cancelled', end);
  check('payment row cancelled', (await paymentByOrder(orderId)).status === 'cancelled');
}
{
  const { payment, orderId } = await createPayment(30000);
  const end = await pressButton(payment.redirectUrl, 'tamper_amount');
  const p = finalParams(end);
  check('amount tampering → failed + reason=amount_mismatch', p.status === 'failed' && p.reason === 'amount_mismatch', end);
  const stored = await paymentByOrder(orderId);
  const naver = await json('GET', `${SERVICE}/demo/payments/${stored.id}/naver`);
  check('…and it was auto-cancelled at Naver', naver.body.status === 'refunded');
}
{
  const { payment, orderId } = await createPayment(12000);
  const end = await pressButton(payment.redirectUrl, 'decline_at_approval');
  // Naver's history confirms the order, so the decline is trusted and the order fails (never paid).
  check('decline at approval → status=failed', finalParams(end).status === 'failed', end);
  check('payment row failed (never marked paid)', (await paymentByOrder(orderId)).status === 'failed');
}

console.log('— Subscription (자동결제) —');
{
  const { status, sub } = await createSubscription();
  check('POST /naver/subscriptions → registering + redirectUrl', status === 201 && sub.status === 'registering' && sub.redirectUrl?.includes('/payments/recurrent/'), sub.redirectUrl);
  const end = await pressButton(sub.redirectUrl, 'register');
  check('Register → returnUrl → approval → active', finalParams(end).status === 'active', end);
  let s = await subById(sub.id);
  check('recurrentId stored', Boolean(s.recurrentId), s.recurrentId);

  let charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('charge period 1 → paid', charge.body.outcome === 'paid' && charge.body.subscription.periodsPaid === 1, charge.body.outcome);

  await json('POST', `${MOCK}/__mock/recurrent/${s.recurrentId}/decline-next`, {});
  charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('declined charge → declined, retry scheduled', charge.body.outcome === 'declined' && charge.body.subscription.lastError === 'NotEnoughAccountBalance', charge.body.outcome);
  charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('retry → paid (period 2)', charge.body.outcome === 'paid' && charge.body.subscription.periodsPaid === 2, charge.body.outcome);

  // Timeout: the mock processes the approval but answers too late; the retry gets the 409 replay.
  await json('POST', `${MOCK}/__mock/faults`, { type: 'timeout', match: '/recurrent/pay/v3/approval' });
  charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('approval timeout → retry_later (not charged twice, not lost)', charge.body.outcome === 'retry_later', charge.body.outcome);
  charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('retry with the same idempotency key → paid (period 3), one approval at Naver', charge.body.outcome === 'paid' && charge.body.subscription.periodsPaid === 3, charge.body.outcome);

  await json('POST', `${MOCK}/__mock/recurrent/${s.recurrentId}/user-cancel`, {});
  charge = await json('POST', `${SERVICE}/demo/subscriptions/${sub.id}/charge-now`);
  check('user cancelled in Naver app → InvalidRecurrentId → expired', charge.body.outcome === 'expired' && charge.body.subscription.status === 'expired', charge.body.outcome);
}
{
  const first = await createSubscription('smoke-plan');
  await pressButton(first.sub.redirectUrl, 'register');
  const second = await createSubscription('smoke-plan');
  const end = await pressButton(second.sub.redirectUrl, 'register');
  check('same user + same productCode → DataExist → failed', finalParams(end).reason === 'DataExist', end);
  const cancel = await json('POST', `${SERVICE}/naver/subscriptions/${first.sub.id}/cancel`, { reason: 'smoke' });
  check('merchant cancel → cancelled (recurrent expire at Naver)', cancel.body.status === 'cancelled');
}

console.log('— Demo reset —');
{
  const reset = await json('POST', `${SERVICE}/demo/reset`);
  const after = await state();
  const mock = await json('GET', `${MOCK}/__mock/state`);
  check('POST /demo/reset clears our tables and the mock', reset.status === 200 && after.payments.length === 0 && after.subscriptions.length === 0 && mock.body.payments.length === 0, JSON.stringify(reset.body));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
