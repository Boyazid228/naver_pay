# @payments/naver

Naver Pay provider. **Owned by Team Naver.**

Implements `PaymentProvider` from `@payments/core`.

## Layout

| File | Purpose |
|---|---|
| `src/config.ts` | Config + `NAVER_*` env loading |
| `src/client.ts` | All HTTP calls to Naver. Raw Naver types live here and are **not exported**. |
| `src/status-map.ts` | Naver states → shared `PaymentStatus` |
| `src/provider.ts` | `NaverPaymentProvider` — maps between client and shared types |
| `src/subscriptions.ts` | `NaverSubscriptions` — recurrent payments (자동결제), Naver-only API |
| `src/util.ts` | Shared helpers (idempotency keys, KST dates, returnUrl parsing) |
| `test/` | Unit tests (`pnpm test` from repo root) |

## How Naver Pay works here

Naver Pay one-time payments (결제형 API, docs.pay.naver.com) have **no server webhooks**.
The flow is:

1. `createPayment` → `POST v2/reserve`. Returns `pending`, `paymentId` = Naver's **reserveId**,
   and `redirectUrl` = the Naver Pay page. The provider adds `orderId=<your orderId>` to `returnUrl`.
2. The user pays; Naver redirects them to `returnUrl?resultCode=Success&paymentId=…&orderId=…`
   (or `resultCode=UserCancel|TimeExpired|…&reserveId=…` on failure).
3. The host passes that query string as `WebhookInput.body` to `parseWebhook`. On success it calls
   `POST v2.2/apply/payment` (must happen within 10 minutes) and returns a `paid` event with
   Naver's real `paymentId`. Use that `paymentId` from now on.
4. `getPayment` reads `v2.3/list/history/{paymentId}`. `cancelPayment` / `refundPayment` call
   `v1/cancel` (Naver has one cancel API for both; a fully cancelled payment is `refunded`).

Notes for the host app:

- The redirect is not signed. The provider only trusts what Naver returns on approve, and checks
  that the approved `merchantPayKey` matches the `orderId` in the URL. **Compare
  `event.raw.approval.totalPayAmount` with the amount you stored for the order** before
  fulfilling it (Naver security guide).
- Failure redirects are not verified with Naver (there is no API for that), so they should only
  move a still-`pending` order to `failed` / `cancelled`.
- KRW only, minimum 10 KRW, everything is reserved as taxable.
- `metadata.naverCategoryType`, `metadata.naverCategoryId`, `metadata.naverProductUid` set the
  product item (default `ETC`/`ETC`/orderId). `customerId` is sent as `merchantUserKey`, so it
  must not be personal data.
- Idempotency keys are derived from `orderId` / `paymentId`, so retries after a timeout are safe.
- Timeout defaults to 60s (Naver's requirement for approve/cancel); override with `NAVER_TIMEOUT_MS`.
- `NAVER_MOCK=true` (or `NAVER_API_BASE_URL` / `NAVER_PAYMENT_PAGE_BASE_URL`) points the client at
  the mock server in `apps/naver-mock`. Unset them for real Naver Pay; no code changes.

## Subscriptions (자동결제)

`@payments/core` has no subscription contract, so `NaverSubscriptions` is a Naver-only API
exported next to the provider. The service side (tables, scheduler, routes) is in
`apps/naver-service/src/providers/naver/subscriptions`.

1. `startRegistration` → `POST recurrent/regist/v1/reserve`. Send the user to `redirectUrl`
   (`/payments/recurrent/{reserveId}`; never in an iframe). `subscriptionId` is added to `returnUrl`.
2. Naver redirects to `returnUrl?resultCode=Success&reserveId=…&tempReceiptId=…` (or
   `UserCancel`, `DataExist&recurrentId=<existing>`, …). `parseRegistrationReturn` reads it;
   `completeRegistration` → `POST recurrent/regist/v1/approval` returns the **recurrentId**.
   The redirect is unsigned: check its `reserveId` against the stored one first.
3. Each charge: `reserveCharge` → `POST recurrent/pay/v3/reserve` returns Naver's `paymentId`
   (store it), then `approveCharge` → `POST recurrent/pay/v3/approval`. `AlreadyComplete` is read
   back from history. One `chargeId` (`merchantPayId`) per attempt.
4. `expire` → `POST recurrent/expire/v1/request` (`Expired` counts as done).
   `getRegistration` → `POST recurrent/v1/list` (`VALID` / `EXPIRED`).

Charges are normal Naver payments: `getPayment`, `refundPayment` and `cancelPayment` on
`NaverPaymentProvider` work with their `paymentId` (same history and `v1/cancel` APIs).
All recurrent calls send idempotency keys derived from our IDs.

Users can also cancel a registration in the Naver app; Naver sends no notice, and the next
charge fails with `InvalidRecurrentId`.

## Rules

- Env vars must be prefixed `NAVER_`. DB tables must be prefixed `naver_`.
- Return route: `/webhooks/naver` (one-time), `/webhooks/naver/recurrent` (subscriptions).
