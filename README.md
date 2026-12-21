# Naver Pay integration + mock Naver Pay

Our Naver Pay integration as a standalone, runnable app, plus a **mock Naver Pay server** so the
whole flow can be shown and tested before Naver issues sandbox keys.

- **One-time payments** (결제형): `v2/reserve` → Naver Pay page → `returnUrl` → `v2.2/apply/payment`,
  with a check that the approved amount equals the stored order amount (mismatch → auto-cancel).
  Refunds (full / partial) via `v1/cancel`, lookups via `v2.3/list/history`.
- **Subscriptions** (자동결제, recurrent): registration (`recurrent/regist/v1/reserve` + `approval`
  → `recurrentId`), scheduled charges (`recurrent/pay/v3/reserve` + `approval`), retries,
  `past_due` after 3 declines, `expired` when the user cancels in the Naver app
  (`InvalidRecurrentId`), cancel via `recurrent/expire/v1/request`.
- Every Naver call sends a deterministic `X-NaverPay-Idempotency-Key`, so a retry after a timeout
  never charges twice.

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
| `docs/DEMO_SCRIPT.ru.md` | Step-by-step demo script |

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
