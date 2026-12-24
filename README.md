# Naver Pay integration + mock Naver Pay

### ▶ [Open the live demo: naver-pay.onrender.com](https://naver-pay.onrender.com)

Free hosting: the first request can take about a minute.

Our Naver Pay integration as a standalone, runnable app, plus a **mock Naver Pay server** so the
whole flow can be shown and tested without Naver keys. With sandbox keys the same code talks to the
real Naver Pay sandbox.

![Demo shop: one-time payment, subscription, payment list](docs/images/demo-shop.png)

Contents: [Demo pages](#demo-pages) · [What I built](#what-i-built) · [Status](#status) ·
[Quick start](#quick-start-one-command) · [Online demo](#online-demo-render-free) · [Layout](#layout) ·
[Mock vs real](#mock-vs-real-naver-pay)

## What it does

- **One-time payments** (결제형): `v2/reserve` → Naver Pay page → `returnUrl` → `v2.2/apply/payment`,
  with a check that the approved amount equals the stored order amount (mismatch → auto-cancel).
  Refunds (full / partial) via `v1/cancel`, lookups via `v2.3/list/history`.
- **Subscriptions** (자동결제, recurrent): registration (`recurrent/regist/v1/reserve` + `approval`
  → `recurrentId`), scheduled charges (`recurrent/pay/v3/reserve` + `approval`), retries,
  `past_due` after 3 declines, `expired` when the user cancels in the Naver app
  (`InvalidRecurrentId`), cancel via `recurrent/expire/v1/request`.
- Every Naver call sends a deterministic `X-NaverPay-Idempotency-Key`, so a retry after a timeout
  never charges twice.

## Demo pages

The pages are in Korean, like the real Naver Pay checkout.

| Page | Address | What you can do there |
|---|---|---|
| Demo shop | `/` | Pay once (①), subscribe (②), refund in full or in part, look a payment up at Naver, see its status history, jump to the next billing date, cancel a subscription, reset the demo |
| Payment page (mock) | `/payments/{reserveId}` on the mock | Pay, cancel, or pick a failure: card declined, amount tampering, under-age limit, time expired |
| Subscription page (mock) | `/payments/recurrent/{reserveId}` on the mock | Register or cancel the recurring payment |
| Result page | `/result.html` | Where the buyer lands after Naver: paid, cancelled, failed (with the reason) |
| Mock dashboard | `/__mock` on the mock | Inject faults, decline the next charge, cancel as the user, read the API log with idempotency keys |

The mock runs on `localhost:4010` with Docker Compose and under `/naver-mock` in the online demo.
With real sandbox keys, Naver's own pages replace the two mock pages and there is no dashboard.

| Payment page | Subscription page | Result page |
|---|---|---|
| ![Mock payment page](docs/images/pay-page.png) | ![Mock subscription page](docs/images/subscription-page.png) | ![Result page](docs/images/result-page.png) |

<details>
<summary>Mock dashboard</summary>

![Mock dashboard: fault injection, registrations, payments, API log](docs/images/mock-dashboard.png)

</details>

A step-by-step walkthrough (in Russian) is in [docs/DEMO_SCRIPT.ru.md](docs/DEMO_SCRIPT.ru.md).

## What I built

I'm [Boyazid](https://github.com/Boyazid228), on the Naver side of a team payments service
([Sirojiddin96/payments](https://github.com/Sirojiddin96/payments), private) that supports Google Pay
and Naver Pay. This repository is a standalone copy of my Naver part, plus a demo around it.

**In the team service** (merged into `develop`):

| Part | What it covers | PR | Here |
|---|---|---|---|
| One-time payments | Reserve, approve, look up, cancel, full and partial refund on Naver's side; error mapping; idempotency keys | [#64](https://github.com/Sirojiddin96/payments/pull/64) | `packages/naver` |
| Buyer return and amount check | `GET /webhooks/naver`; an approved amount that differs from the order is cancelled automatically | [#66](https://github.com/Sirojiddin96/payments/pull/66) | `providers/naver` |
| Subscriptions | Registration, scheduled charges, retries, cancellation, and their tables | [#68](https://github.com/Sirojiddin96/payments/pull/68), [#93](https://github.com/Sirojiddin96/payments/pull/93) | `packages/naver`, `providers/naver/subscriptions` |
| Metrics, tracing and alerts | OpenTelemetry, Grafana dashboard, alert rules, runbook | [#65](https://github.com/Sirojiddin96/payments/pull/65) | not included |
| Logs and error tracking | Structured logs with request IDs, Sentry | [#67](https://github.com/Sirojiddin96/payments/pull/67) | not included |

**Only in this repository:** the mock Naver Pay server, the demo shop and result pages, the
end-to-end check (`scripts/smoke.mjs`), and the Docker Compose and Render setup.

**Built by teammates:**

- [Sirojiddin96](https://github.com/Sirojiddin96) (tech lead): the shared payment contract
  (`packages/core`) and the original service scaffold that `apps/naver-service` is based on.
- [yusufjonc07](https://github.com/yusufjonc07): payment status rules and the event history used here
  (`payment-status.ts`, `payment-events.service.ts`), and the first version of the Naver response types
  that my client builds on. In the team service, also the shared cancel/refund API and the background
  check of stuck payments. The refund button in this demo uses a demo-only route instead.
- The Google Pay integration is the Google team's work and is not in this repository.

## Status

| Flow | Mock | Real Naver Pay sandbox |
|---|---|---|
| One-time payment, lookup, full and partial refund | works | works (checked 2026-12-21) |
| Subscription registration and cancellation | works | works (checked 2026-12-21) |
| Subscription charge | works | blocked: Naver answers `InvalidRecurrentPayMerchant`; recurring charges seem to need enabling for our test merchant on Naver's side |

Not tested with production keys or real money.

## Quick start (one command)

Needs Docker.

```bash
docker compose up --build
```

| URL | What |
|---|---|
| http://localhost:3000 | Demo shop: buy, subscribe, refund, fast-forward billing |
| http://localhost:4010/__mock | Mock Naver Pay dashboard: payments, registrations, API log, fault injection |

Run `node scripts/smoke.mjs` (Node 20+) against the running stack to check all scenarios
end to end (25 checks). It ends with a demo reset, so the stack is empty afterwards.
The **🗑 데모 초기화** button on the shop page (`POST /demo/reset`) clears all payments and
subscriptions and the mock's state.

## Online demo (Render, free)

`render.yaml` deploys the shop and the mock as **one** web service plus a free Postgres. The mock is
served under the same URL at `/naver-mock` (`scripts/start-online-demo.sh`), so returnUrl and
payment-page links work without any manual URL setup.

1. https://dashboard.render.com → sign in with GitHub.
2. **New → Blueprint** → connect / pick `Boyazid228/naver_pay` → **Apply**.
3. Wait for the deploy (≈5 min), then open `https://<service>.onrender.com`
   (mock dashboard: `/naver-mock/__mock`).

A plain Render **Web Service** (Docker, no env vars) also works: the image's default command
starts the mock, the service and, with no `DB_HOST` / `DATABASE_URL`, an embedded Postgres inside
the container (data is lost on each restart).

**Online demo on the real Naver Pay sandbox:** in the Render service → Environment add
`NAVER_MOCK=false`, `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, `NAVER_CHAIN_ID` (keys from
developers.pay.naver.com) and redeploy. The mock is then not started; the shop calls
`dev-pay.paygate.naver.com` and opens `test-m.pay.naver.com`. Remove `NAVER_MOCK` to go back to the mock.

Free services sleep after ~15 min without traffic; the first request then takes about a minute.
Free Render Postgres expires after 30 days.

### Without Docker for the apps

```bash
pnpm install
pnpm db:up                                   # Postgres only, on localhost:5433
cp apps/naver-service/.env.example apps/naver-service/.env
pnpm mock                                    # terminal 1: mock Naver Pay on :4010
pnpm service                                 # terminal 2: service on :3000
pnpm test                                    # unit tests (no DB needed)
```

## Layout

| Path | What |
|---|---|
| `packages/naver` | Naver Pay adapter: HTTP client, one-time provider, `NaverSubscriptions` |
| `packages/core` | The shared payment contract the adapter implements (types, `PaymentProvider`, errors, registry) |
| `apps/naver-service` | NestJS + TypeORM + Postgres service: `POST /payments`, `GET /webhooks/naver` (returnUrl + amount check), `/naver/subscriptions`, scheduler, demo page |
| `apps/naver-mock` | Mock Naver Pay: partner API, payment / registration pages, `/__mock` dashboard. No dependencies |
| `scripts/smoke.mjs` | End-to-end check of every demo scenario |
| `docs/DEMO_SCRIPT.ru.md` | Step-by-step demo script (Russian) |
| `docs/SANDBOX_CHECK.ru.md` | How to check the flows on the real Naver Pay sandbox (Russian) |

## Mock vs real Naver Pay

The adapter takes two optional settings; nothing else differs between mock and real.

| Env | Mock (default in compose) | Real Naver Pay |
|---|---|---|
| `NAVER_MOCK` | `true` | `false` or unset |
| `NAVER_API_BASE_URL` | `http://naver-mock:4010` (compose) | empty → `https://dev-pay.paygate.naver.com` / `pay.paygate.naver.com` |
| `NAVER_PAYMENT_PAGE_BASE_URL` | `http://localhost:4010` | empty → `https://test-m.pay.naver.com` / `m.pay.naver.com` |
| `NAVER_CLIENT_ID` / `_SECRET` / `NAVER_CHAIN_ID` | any value | keys from Naver |
| `PAYMENTS_ENV` | `sandbox` | `sandbox` (dev hosts) or `production` |

**Switching to real Naver Pay:** `cp .env.real.example .env`, fill in the keys, `docker compose up`.
Naver must be able to redirect the buyer back to `returnUrl`, so for a real test the service URL
has to be one the buyer's browser can open (localhost works when testing on the same machine).

## What the mock does

Same paths, `{code, message, body}` envelope, form vs JSON bodies, result codes and
`X-NaverPay-Idempotency-Key` behaviour (a repeated key gets **HTTP 409 with the first response**)
as the Naver docs. Payment page `/payments/{reserveId}` and registration page
`/payments/recurrent/{reserveId}` redirect to `returnUrl` exactly like Naver
(`resultCode=Success&paymentId=…`, `resultCode=UserCancel&resultMessage=…&reserveId=…`,
`resultCode=Success&reserveId=…&tempReceiptId=…`, `resultCode=DataExist&…&recurrentId=…`).

Scenarios:

| Where | Scenario | Result in our service |
|---|---|---|
| Payment page | Pay | `paid` |
| Payment page | Cancel | `cancelled` (UserCancel) |
| Payment page | Card declined at approval | apply returns `Fail`, Naver history confirms the order → `failed`, never `paid` |
| Payment page | Amount tampering | approved amount ≠ order → auto `v1/cancel` + `failed` (`amount_mismatch`) |
| Payment page | UnderAgeAmountLimit / TimeExpired | `failed` |
| Registration page | Register twice with the same plan code | `DataExist` → subscription `failed` |
| `/__mock` | Decline next charge | `declined`, retried later; 3 in a row → `past_due` |
| `/__mock` | User cancels in Naver app | next charge → `InvalidRecurrentId` → `expired` |
| `/__mock` | Fault: timeout / HTTP 503 / MaintenanceOngoing on any API | `retry_later`; the retry gets the 409 replay, charged once |

Mock settings: `MOCK_PORT` (4010), `MOCK_TIMEOUT_MS` (15000, how long a timeout fault holds the
answer), `MOCK_LATENCY_MS` (100), and optional `MOCK_CLIENT_ID` / `MOCK_CLIENT_SECRET` /
`MOCK_CHAIN_ID` to require exact credentials (otherwise any non-empty values pass; missing → 401).
State is in memory: restart the mock or press "Reset" on `/__mock` to clear it.

## Demo-only parts

`DEMO_MODE=true` adds the shop page (`/`, `/result.html`) and `/demo/*` helper routes (list,
refund, "move to next billing date"). Set `DEMO_MODE=false` for anything real. The database
schema is created from the entities on start (`DB_SYNCHRONIZE=true`); a real deployment would
use migrations.
