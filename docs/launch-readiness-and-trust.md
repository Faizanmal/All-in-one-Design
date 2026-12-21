# Launch readiness and trust checklist

## Gate decision

**Not ready for public launch.** The editor create → edit → save → reopen → editable SVG flow has a deterministic browser test and previous local browser evidence, and the local canvas regression suite was rerun during this review. The pricing page now reads active limits and prices from the public subscription-tier API. A real independent fresh-account signup/export was not exercised in this environment. Public Terms and Privacy pages are absent even though signup links to `/terms` and `/privacy`; do not enable public registration until approved documents exist and both routes return accessible content. This is a release blocker requiring product/legal ownership, not an engineering placeholder.

## Evidence and source audit

- The requested repository instruction files `AGENTS.md`, `MASTER_PROMPT.md`, `reference/REPOSITORY_SPOT_CHECK.md`, and `reference/QUALITY_GATES.md` are absent from this checkout (`rg --files -g` found no matches). I inspected the available setup, browser-release, frontend, backend, and test sources listed below instead; this missing baseline documentation is a repository hygiene gap.
- `frontend/e2e/editor-release.spec.ts` starts from an empty project list, creates a graphic, edits text, saves, reloads, and exports SVG; it uses a seeded browser fixture/token, so it is not evidence of registration or a production account.
- `frontend/src/app/signup/page.tsx` registers an account through `authAPI.register`. The backend returns JWTs nested under `tokens`, while the page previously read only top-level fields and entered a protected route without auth state. `frontend/src/lib/registration-session.ts` now persists the nested response, and successful signup reloads the protected route so `AuthProvider` initializes from it. The linked `/terms` and `/privacy` routes are absent. The account screen's unsupported enterprise-grade encryption claim was also removed.
- `frontend/src/app/layout.tsx` previously advertised “stunning designs” and “in minutes,” positioned the product as Canva/Figma alternatives, and included a placeholder Google verification token. Metadata now describes the tested editable canvas/export workflow and optional AI, and removes the placeholder verification value.
- `frontend/src/components/analytics/InsightsPanel.tsx` previously requested missing analytics routes and replaced failures with fabricated team adoption, export share, performance, and AI-efficiency metrics. It now calls the authenticated owner-scoped `/api/v1/analytics/insights/` route, presents errors/trace IDs/retry and honest empty states, and no longer advertises unsupported trend, scheduled-report, or recommendation actions.
- `frontend/src/components/analytics/AnalyticsDashboard.tsx` was an older exported dashboard that called unsupported `/api/analytics/advanced/*` paths and substituted fabricated customer/team/activity metrics when requests failed. Its compatibility export now delegates to `GeneralAnalyticsDashboard`, which reads the account-scoped `/api/v1/analytics/dashboard/`, activity, and AI usage endpoints and has tested loading, empty, error, and retry states.
- `frontend/src/app/subscription/page.tsx` previously used hard-coded tier/usage values and claimed 20% annual savings, a custom SLA, SOC 2/HIPAA readiness, SSO, and global CDN. The configured annual Pro and Enterprise prices are 299.99 / 29.99 monthly and 999.99 / 99.99 monthly: approximately 17% lower than twelve monthly payments, not 20%. Pricing now reads active tier limits and prices from the backend; unsupported trust, compliance, SLA, priority queue, and fake usage claims were removed.
- `backend/subscriptions/views.py` exposes active tier price, project, AI, storage, and collaborator limits via a public read-only endpoint. Seeded defaults are in `backend/subscriptions/management/commands/init_subscription_tiers.py`; database configuration can change, so the client uses the live API.
- Checkout uses Stripe price IDs while the public tier endpoint displays database amounts. Before launch, reconcile each active Stripe price ID/currency with its configured display amount; the pricing UI now tells users to review the final currency and amount at checkout.
- `frontend/src/app/subscription-manage/page.tsx` and `backend/subscriptions/test_billing_state_machine.py` cover plan management and provider-confirmed lifecycle behavior. Pricing links now take signed-out visitors to account creation and signed-in visitors to subscription management.
- `docs/development/LOCAL_SETUP.md` documents that editing and export work without an AI key and that generation returns an explicit unavailable response when no provider is configured. `docs/browser-e2e-release-report.md` records an earlier 3-test browser run and its fixture-backed limitations.

## Verified public copy

Use only claims supported by these paths:

> Create and edit designs on a structured canvas. Save a project and reopen it for further edits. Export SVG as vector output, or export PNG/PDF renderings. AI generation is optional and depends on configured provider availability and plan limits.

Do not claim PNG/PDF round-trip editability, provider uptime, API/SAML/SSO availability, compliance certification, custom SLA, dedicated support, or data-at-rest encryption until deployment and contractual evidence supports those claims. Display plan prices and limits from the live tier endpoint; clarify currency and billing period before checkout.

## Launch checklist

- [x] Pricing page reads active prices and configured project/AI/storage/collaborator caps from the backend.
- [x] Annual savings label is calculated from configured monthly/yearly prices.
- [x] Pricing load and empty states are explicit; failed reads offer a retry.
- [x] Malformed tier payloads fail to a recoverable error state instead of crashing plan rendering.
- [x] Analytics request failures no longer render synthetic customer metrics; denied scope and empty results are explicit.
- [x] Legacy analytics imports use the live account-scoped dashboard rather than generated fallback metrics.
- [x] Pricing links have working destinations for signed-in and signed-out users.
- [x] Registration session handling matches the backend nested token response; missing tokens lead to sign-in recovery rather than a broken protected route.
- [x] Manual editor/SVG behavior is tested independently of any AI provider.
- [x] Marketing copy no longer claims static demo usage, 20% discount, global CDN, compliance status, or custom SLA.
- [ ] Counsel-approved Terms of Service and Privacy Policy are available at `/terms` and `/privacy`; test the signup links.
- [ ] Independent tester registers a new account against a staging API, completes first edit, save, reopen, and SVG export, and confirms the account can be deleted/recovered per policy.
- [ ] Validate actual Stripe sandbox checkout, cancellation, plan update, invoice/receipt and webhook state with provider dashboard evidence.
- [ ] Reconcile displayed tier amounts/currency against every configured Stripe price ID in the launch environment.
- [ ] Run keyboard-only signup + first design + export, and a screen-reader smoke pass on the running browser app.
- [ ] Record staging URL, deployment commit, browser artifacts, API traces, backup/restore exercise, support owner and incident contact.

## Support notes

For a failed plan read, ask the user to retry and capture the request trace ID from the API response or server logs; never request a password or billing secret. Signup failures now include a server trace/reference ID when the API provides one. For AI provider errors, offer manual editing and SVG/PNG/PDF export without requiring another generation attempt. For missing projects, confirm the signed-in account and use the owner-scoped project list; do not ask users to share bearer tokens or public storage URLs. For billing discrepancies, compare the displayed active tier response, Stripe customer event, and subscription ledger under one correlation/trace ID; never promise an entitlement until provider-confirmed state updates.

## Reproduction and rollback

From `frontend`, run `npx vitest run src/lib/registration-session.test.ts src/app/subscription/page.test.tsx src/app/subscription-manage/page.test.tsx --reporter=dot`. Then in a running app, open `/subscription`, compare limits with `GET /api/v1/subscriptions/tiers/`, toggle annual billing, and test retry with the tier endpoint unavailable. Follow `/signup` and verify legal links before accepting terms. For the editor journey, run `npm run test:e2e:browser`; the current browser fixture proves the empty-project design flow but not real account creation.

Revert `frontend/src/app/subscription/page.tsx`, its focused test, the signup copy change, and `frontend/src/lib/registration-session.ts` plus its test to restore prior behavior. This adds no API schema or database migration. No feature flag is needed; the pricing route and session fix are reversible. Do not roll out public signup until the legal and independent fresh-account gates above are complete.

## Validation record (2026-12-01)

- `npm test -- --reporter=dot`: **66 test files passed, 328 tests passed** on the full rerun. This includes signup navigation/session, subscription recovery, analytics privacy/error/empty behavior, and canvas edit/save/export regression. Existing test harnesses emit React `act(...)` and dialog accessibility warnings; these remain follow-up cleanup items.
- After the full run, added a compatibility-wrapper regression: `npx vitest run src/__tests__/analytics-live.test.tsx --reporter=dot`: **1 file passed, 5 tests passed**, including failure behavior through the legacy export.
- Focused verification: `npx vitest run src/lib/registration-session.test.ts src/app/subscription/page.test.tsx src/app/subscription-manage/page.test.tsx src/components/analytics/InsightsPanel.test.tsx src/__tests__/analytics-live.test.tsx src/__tests__/e2e/core-editor-loop.test.tsx --reporter=dot`: **6 files passed, 27 tests passed**. Signup/approval regression follow-up: **2 files passed, 12 tests passed**.
- Targeted `npx eslint ... --quiet`: passed; `npx tsc --noEmit`: passed after moving tier validation out of the Next page module.
- `npm run test:performance` and `npm run performance:dashboard`: **6 tests passed; 7 editor budgets passed** (600-object fixture, 12 lifecycle cycles, 0 retained Fabric listeners; report in `frontend/artifacts/performance/latest.json`).
- `npx next build --webpack`: compilation and TypeScript completed; static prerender then failed on `/design-qa` because Windows sandbox denied creation of `frontend/.next/server/app/design-qa.segments/design-qa` (`EPERM`). An earlier one-worker retry also failed creating a generated `.next/types` directory. This is not a passing build result.
- Backend analytics privacy test invocation (`python -m pytest -q analytics/test_privacy_contract.py analytics/test_analytics.py`, from `backend`) did not return output after more than a minute; it was interrupted. Pytest reported version 9.1.1, but the cause was not established, so server-side privacy tests are not counted as passed for this launch review.
- The Playwright browser release suite was not rerun here because the sandbox denied loopback socket access. The existing report's three passing browser cases use an in-memory API fixture and do not verify a genuinely registered fresh account. No live Stripe or staging exercise was available.
