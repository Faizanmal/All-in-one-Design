# Billing state machine and entitlement contract

## Current-state findings

`backend/subscriptions/webhooks.py` previously dispatched Stripe events without a durable event receipt, so a delivery replay could repeat side effects. Subscription changes were not ordered against provider event timestamps, and invoice rows could be recreated. The subscription view exposed generic model writes and its `subscribe` action created an active paid subscription without payment. The subscription page/API client used mismatched paths and fields.

The current implementation routes paid plan starts through Checkout and lets only verified Stripe events change paid entitlements. The server remains the authority; the browser only requests a change and reports that it is pending until provider confirmation.

## Public contract and state transitions

| Operation | Contract | State change |
| --- | --- | --- |
| Start paid plan | `POST /api/v1/subscriptions/create-checkout-session/` with `tier`, `billing_period`, and `Idempotency-Key` | Checkout URL only; no local paid entitlement |
| Change plan | `PATCH /api/v1/subscriptions/subscriptions/update_subscription/` with tier, period, key | Stripe price update; returns `202 pending_provider_confirmation`; webhook applies tier |
| Cancel | `POST /api/v1/subscriptions/subscriptions/cancel/` | Provider cancellation first; scheduled cancellation retains access until `end_date` |
| Resume | `POST /api/v1/subscriptions/subscriptions/resume/` | Provider first; rejects ended periods |
| Read | `GET .../subscriptions/current/` and `.../usage/` | Authenticated caller only; query scoped to caller |
| Webhook | `POST /api/v1/subscriptions/webhook/` with Stripe signature | Durable unique event receipt; duplicate acknowledged; stale subscription events ignored |

Webhook failure taxonomy: malformed or bad signature is `400`; missing prerequisite or transient incomplete receipt is `503` for Stripe retry; unexpected handler/provider failure is `500`; already processed event is `200`. Invoice identity is unique per non-empty Stripe invoice ID. Invoice payment events update billing records only; they do not grant AI credits. A future explicit credit purchase product must have its own idempotent ledger transaction keyed to Stripe invoice/payment identity.

## Persistence and compatibility

Migration `subscriptions.0006_stripe_event_state_machine` adds unique webhook event receipts, event ordering cursors, and conditional unique invoice identifiers. Existing subscriptions retain their rows and receive cursor defaults. The API removes generic subscription create/update/delete routes (405); clients should use the named lifecycle actions. The free tier can still be activated through the existing subscribe action. No canvas/document schema changes were made.

Security impact: user-facing reads remain scoped by authenticated user; paid entitlement mutation requires Stripe signature verification; Checkout return URLs are constrained to the app origin; plan mutation requires an idempotency key and configured price. No secrets are added to frontend code. External Stripe network behavior is not exercised in unit tests.

## Rollout and rollback

`BILLING_WEBHOOKS_ENABLED=false` pauses webhook processing with a retryable `503`; Stripe retains deliveries for retry. Use this operational flag if the new receiver needs to be paused. Roll back code only after stopping webhook delivery, and preserve migration 0006 while any event receipts or invoice rows exist. Reverting the migration would discard deduplication history and is unsafe after production events; use a forward fix instead. Rollback to a previous application version requires a compatible release that ignores the new fields, then pause the webhook endpoint until corrected code is deployed.

## Demo

1. Sign in and open `/subscription-manage`.
2. Select a billing period and choose a paid plan. The browser should navigate to Stripe Checkout; API entitlement remains unchanged until the signed provider event arrives.
3. For an existing Stripe subscription, select another plan. The page reports that the change is pending, then reflects the tier after `customer.subscription.updated` is received.
4. Cancel and confirm the current period remains available; resume while the period is open.

## Remaining risks

Stripe SDK calls are synchronous and their timeout/retry behavior depends on configured SDK/network settings. Webhook receipt processing is transactionally idempotent, but true simultaneous database race behavior needs a PostgreSQL-backed integration run; SQLite test mode does not prove row-lock semantics. There is no credit grant on invoice success by design because no paid credit pack exists. Monitoring should alert on repeated `500`/`503` deliveries and surface Stripe event IDs from structured logs.
