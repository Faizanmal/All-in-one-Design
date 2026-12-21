# Risk Register — 00-repository-forensics

**Audit date:** 2026-11-23  
**Status legend:** Open / Accepted / Mitigated  
**Severity:** Critical / High / Medium / Low

---

## R-01 — Project create response omits `id`

| Field | Value |
| --- | --- |
| Severity | **High** |
| Status | Open |
| Evidence | `POST /api/v1/projects/` → 201 body without `id` (`ProjectCreateSerializer` fields). Probe required DB lookup. Frontend `projectsAPI.create` and e2e mocks expect `id`. |
| Impact | Clients cannot navigate to `/editor?project=<id>` from create response alone; silent undefined project ids. |
| Recommendation | Include `id` (and ideally full `ProjectSerializer`) on create; add regression test asserting `id` present. |
| Feature flag | N/A |

---

## R-02 — Backend test suite not green / env install fragile

| Field | Value |
| --- | --- |
| Severity | **High** |
| Status | Open |
| Evidence | Core subset 8 failed / 85 passed. Full `pip install -r requirements.txt` hung on Google Generative AI dependency backtracking (Python 3.13 / Windows). Missing optional modules: `firebase_admin`, `google.generativeai`, `elasticsearch_dsl`, `PyGithub` at probe time. |
| Impact | CI/local confidence weak; forensics cannot claim full backend PASS. |
| Recommendation | Pin Google AI packages; split optional extras (`requirements-ai.txt`); fix failing tests (pagination, related_name, search on SQLite, components routing). |

---

## R-03 — Router collisions under `/api/v1/projects/`

| Field | Value |
| --- | --- |
| Severity | **High** |
| Status | Open |
| Evidence | `GET /api/v1/projects/components/` treated as project pk=`components` → 404 / ValueError in logs. Tests `TestDesignComponentViewSet` fail. |
| Impact | Nested resources unreliable; broken API surface for components. |
| Recommendation | Register ProjectViewSet under explicit prefix or put static routes before detail; use nested routers carefully. |

---

## R-04 — Search uses Postgres-only SQL on SQLite tests

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Open |
| Evidence | `test_search_projects` → `sqlite3.OperationalError: unrecognized token: "@"`; Trace ID logged. |
| Impact | Local SQLite / CI without Postgres cannot exercise search; potential 500s if misconfigured. |
| Recommendation | Branch search implementation by backend or force Postgres in CI. |

---

## R-05 — Model related_name / test drift

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Open |
| Evidence | `Project` has no `designcomponent_set` / `projectversion_set` attributes expected by `test_models.py`. |
| Impact | Tests fail; reverse relations may use custom `related_name` — docs/code inconsistency. |
| Recommendation | Align tests with actual `related_name` on FK fields. |

---

## R-06 — Permission list assertion vs queryset semantics

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Open |
| Evidence | `test_user_only_sees_own_projects` expects `len==1` but got 4. Cross-account get/update/delete correctly 404 (3/4 permission tests pass). |
| Impact | List may include public projects / pagination wrapper; test or filtering semantics unclear. |
| Recommendation | Assert by id membership + pagination shape (`results`), not raw list length. |

---

## R-07 — Surface area / experimental apps always mounted

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Accepted (documented) |
| Evidence | 40+ apps in `INSTALLED_APPS` and URL includes; README says treat many as experimental. |
| Impact | Attack surface, migration weight, import-time failures (e.g. missing AI SDKs), cognitive load. |
| Recommendation | Env feature flags for non-core apps; delay imports of heavy AI SDKs. |

---

## R-08 — Live browser canvas workflow unverified

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Open |
| Evidence | Vitest mocks Fabric/API; APIClient probe OK; no running `next`+Django browser session in audit. |
| Impact | Autosave, focus, export modal, collab overlay UX may diverge from unit tests. |
| Recommendation | Playwright/Cypress smoke: create → edit → save → reopen → export. |

---

## R-09 — External services untested

| Field | Value |
| --- | --- |
| Severity | **Medium** |
| Status | Accepted for this slice |
| Evidence | No live calls to LLM providers, Stripe, S3, OAuth IdPs, stock photo APIs, Slack/Teams, Vercel/Netlify deploy. |
| Impact | Production outages or secret misconfig undetected by local suite. |
| Recommendation | Contract tests with recorded fixtures; smoke with sandbox keys in staging. |

---

## R-10 — Accessibility / ops affordances uneven

| Field | Value |
| --- | --- |
| Severity | **Low–Medium** |
| Status | Open |
| Evidence | Editor has loading/saving; API exceptions emit Trace IDs; toolbar has some `aria-label`s. Many feature pages lack consistent empty/error/retry/cancel patterns. |
| Impact | Incomplete WCAG posture; support harder without correlating UI errors to Trace IDs. |
| Recommendation | Standardize error toast + Trace ID display; keyboard traps audit on `/editor`. |

---

## R-11 — Auth token dual-key legacy

| Field | Value |
| --- | --- |
| Severity | **Low** |
| Status | Mitigated in code / tested |
| Evidence | `core-editor-loop` tests cover `access_token` + legacy `auth_token` sync. |
| Impact | Residual confusion if third-party scripts only clear one key. |
| Recommendation | Keep dual-write until all clients migrate; then remove legacy. |

---

## R-12 — npm dependency advisories

| Field | Value |
| --- | --- |
| Severity | **Low–Medium** |
| Status | Open |
| Evidence | `npm ci` reported 28 vulnerabilities (1 low, 13 moderate, 13 high, 1 critical). |
| Impact | Supply-chain risk on frontend. |
| Recommendation | `npm audit` triage; upgrade Next/eslint toolchain carefully. |

---

## Privacy / security impact (this slice)

- No new data stores, migrations, or telemetry.
- Probe script creates disposable users `forensics_a` / `forensics_b` in the **test** DB only when run under `settings_test`.
- Cross-account access correctly denied (404) for private projects in observed probe.
- Rate-limit / bot middleware disabled under pytest (`conftest.disable_rate_limiting`) — do not assume production is unprotected.

---

## Backwards compatibility

- Legacy `/api/projects|ai|assets|auth/` mounts remain.
- Dual auth token keys retained on frontend.
- No schema migrations in this forensics slice.

---

## Rollback path

1. Remove `docs/audit/*.md` and `backups/forensics_workflow_probe.py` if unwanted.
2. No feature flag / DB rollback needed.

---

## Recommendation for next prompt

Prioritize **R-01 + R-03 + R-02** before new feature work: restore a trustworthy create→edit→save→reopen→export contract with green backend tests and a pinned install path.
