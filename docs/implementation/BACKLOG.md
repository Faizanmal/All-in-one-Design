# Implementation backlog

**Slice:** 04-implementation-backlog  
**Date:** 2026-11-24  
**Product north star:** Solo founders complete editable create → (optional AI) → edit → save → reopen → export  
**Sources:** `docs/audit/*`, `docs/product/*`, `docs/architecture/*`, `docs/development/LOCAL_SETUP.md`

> **Honesty rule:** This backlog contains **no unverified vulnerability claims**. Dependency noise from `npm audit` is listed as *advisory triage*, not as confirmed exploitable CVEs. Security work below is limited to **observed** authz/behavior gaps and hardening already evidenced in tests/logs.

---

## Legend

| Field | Meaning |
| --- | --- |
| **Priority** | P0 = blocks trustworthy core release; P1 = next hardening/product; P2 = later |
| **Owner** | Responsible role (assign named humans in tracker) |
| **Regression test** | Existing or required automated test path |
| **Acceptance gate** | Objective pass condition (see also `RELEASE_GATES.md`) |
| **Status** | `done` / `open` |

Machine-readable blocks use HTML comments so CI can validate P0/P1 completeness:

```
<!-- TASK
id: BL-XXX
priority: P0|P1
owner: Role
status: done|open
regression_test: path or command
acceptance_gate: short statement
-->
```

---

## P0 — Core release blockers / trust

<!-- TASK
id: BL-001
priority: P0
owner: Backend Platform
status: done
regression_test: ai_services/test_local_reproducibility.py::TestProjectLocalLoop::test_create_returns_id
acceptance_gate: POST /api/v1/projects/ 201 includes integer id
-->

### BL-001 — Create project returns `id` (was R-01)

| | |
| --- | --- |
| **Why** | Editor redirect `/editor?project=<id>` requires id in create response |
| **Evidence fixed** | `ProjectCreateSerializer` includes `id`; test asserts id |
| **Status** | **done** |

<!-- TASK
id: BL-002
priority: P0
owner: Backend AI
status: done
regression_test: ai_services/test_local_reproducibility.py::TestMissingAICredentials
acceptance_gate: No AI keys → generate-layout/logo HTTP 503; components empty; no fake success design
-->

### BL-002 — Honest AI failure without keys (slice 01)

| | |
| --- | --- |
| **Why** | Product promise forbids successful-looking fake designs |
| **Status** | **done** |

<!-- TASK
id: BL-003
priority: P0
owner: Backend Platform
status: done
regression_test: projects/test_design_schema.py
acceptance_gate: create→save→reopen→export_svg OK; other account 404; missing/corrupt design_data 400
-->

### BL-003 — Core canvas persistence + authz + schema compat

| | |
| --- | --- |
| **Why** | Editability source of truth + owner isolation |
| **Includes** | `design_schema` stamp/load; workspace key preserve; corrupt reject |
| **Status** | **done** |

<!-- TASK
id: BL-004
priority: P0
owner: Backend Platform
status: open
regression_test: projects/test_views.py::TestDesignComponentViewSet (must be green after fix); add projects/test_router_collision.py covering GET/POST /api/v1/projects/components/
acceptance_gate: /api/v1/projects/components/ is not interpreted as project pk; list/create return 2xx for authorized user; detail still 404 for other-owner project ids
-->

### BL-004 — Fix `/api/v1/projects/` router collision (R-03)

| | |
| --- | --- |
| **Why** | `components` (and peers) collide with `{pk}` detail routes |
| **Work** | Reorder URL patterns / nest routers so static segments win |
| **Status** | **open** |

<!-- TASK
id: BL-005
priority: P0
owner: QA / Backend
status: open
regression_test: projects/tests.py::ProjectPermissionTests (fix list assertion); projects/test_models.py related_name; projects/test_views.py::TestProjectSearch (Postgres or skip)
acceptance_gate: Targeted projects test modules green on CI matrix (SQLite unit + Postgres API); no unverified vuln language in failure reports
-->

### BL-005 — Stabilize core projects test suite (R-02/R-04/R-05/R-06)

| | |
| --- | --- |
| **Why** | Forensics saw 8 failures in projects tests — CI cannot gate on green |
| **Work** | Fix pagination assertions; related_name; search backend branch or Postgres CI job; keep permission 404 cases |
| **Status** | **open** |

<!-- TASK
id: BL-006
priority: P0
owner: Frontend / QA
status: open
regression_test: frontend/src/__tests__/e2e/core-editor-loop.test.tsx (keep); add Playwright/Cypress smoke `e2e/canvas-loop.spec.ts` covering create→edit→save→reopen→export against running stack
acceptance_gate: Automated browser smoke passes once against docker or host stack; documents screenshot or trace artifact path
-->

### BL-006 — Browser E2E for core canvas loop (R-08)

| | |
| --- | --- |
| **Why** | Unit/API evidence exists; live browser path still unverified |
| **Status** | **open** |

---

## P1 — Hardening & product instrumentation

<!-- TASK
id: BL-010
priority: P1
owner: Backend Platform
status: open
regression_test: backend/tests/test_experimental_flag.py (to add) asserting labs routes 404 when ENABLE_EXPERIMENTAL_APPS=False while /api/v1/projects/ remains
acceptance_gate: Flag false removes labs includes; core projects/ai/auth still healthy; default true preserves compat
-->

### BL-010 — Gate labs URLs behind `ENABLE_EXPERIMENTAL_APPS`

| | |
| --- | --- |
| **Why** | ADR-004 transitional; shrink attack/boot surface |
| **Flag** | `ENABLE_EXPERIMENTAL_APPS` (already in settings; advisory today) |
| **Status** | **open** |

<!-- TASK
id: BL-011
priority: P1
owner: Full-stack
status: open
regression_test: analytics or frontend test asserting event names from docs/product/METRICS.md are emitted on save/export/AI fail (behavior with fake analytics sink)
acceptance_gate: Events `project_created`, `canvas_saved`, `design_exported`, `ai_generate_failed` recorded in test sink with required properties
-->

### BL-011 — Product scorecard instrumentation

| | |
| --- | --- |
| **Why** | Metrics doc events not end-to-end yet |
| **Status** | **open** |

<!-- TASK
id: BL-012
priority: P1
owner: Backend Platform
status: done
regression_test: projects/test_persistence_recovery.py
acceptance_gate: base_revision / If-Match on save_design; stale → 409 save_conflict; force overwrite explicit; soft-delete + backup restore
-->

### BL-012 — Optimistic concurrency on `save_design`

| | |
| --- | --- |
| **Why** | Migration plan Phase B; last-write-wins today |
| **Evidence** | `docs/development/RECOVERY_RUNBOOK.md`; `content_revision` migration `0010_*` |
| **Status** | **done** |

<!-- TASK
id: BL-013
priority: P1
owner: DevOps
status: open
regression_test: CI job `pip install -r requirements-local.txt` + `pytest ai_services/test_local_reproducibility.py projects/test_design_schema.py -q` green; document full requirements.txt as Docker-only
acceptance_gate: Host CI does not hang on Google AI resolver; Docker image build remains on full requirements.txt
-->

### BL-013 — Split/pin install paths for CI (R-02 env)

| | |
| --- | --- |
| **Why** | Full `requirements.txt` stalled pip on Windows/3.13 historically |
| **Status** | **open** |

<!-- TASK
id: BL-014
priority: P1
owner: Security Reviewer
status: open
regression_test: tests/test_backlog_docs.py::test_backlog_has_no_unverified_vuln_claims
acceptance_gate: Triage doc exists when produced; BACKLOG remains free of unverified vuln severity claims; no exploitability asserted without PoC
-->

### BL-014 — Dependency advisory triage (no unverified vuln claims)

| | |
| --- | --- |
| **Why** | `npm ci` reported advisories; reachability in this app is **not verified** |
| **Status** | **open** |

<!-- TASK
id: BL-015
priority: P1
owner: Product / Frontend
status: open
regression_test: frontend root-page test updated for marketing landing OR explicit redirect contract test remains
acceptance_gate: Either branded landing ships or POSITIONING updated; `/` behavior covered by test
-->

### BL-015 — Landing vs redirect clarity

| | |
| --- | --- |
| **Why** | `/` only redirects to login/dashboard — weak brand activation |
| **Status** | **open** |

<!-- TASK
id: BL-016
priority: P1
owner: Backend Platform / Security
status: done
regression_test: subscriptions/test_abuse_limits.py
acceptance_gate: Atomic credit reserve/settle; 429+Retry-After; no client USD price leak; trusted-proxy IP; ABUSE_LIMITS_ENFORCE flag
-->

### BL-016 — Rate limits and AI cost abuse controls

| | |
| --- | --- |
| **Why** | Single account must not exhaust AI budget / export capacity |
| **Evidence** | `docs/security/ABUSE_LIMITS_AND_COST.md`; ledger migration `0005_*` |
| **Status** | **done** |

<!-- TASK
id: BL-017
priority: P1
owner: Backend Platform / Security
status: done
regression_test: tests/test_security_configuration.py; scripts/run_security_config_checks.py
acceptance_gate: check --deploy under settings_prod; header smoke; no live secrets in examples/bundles; SECURITY_CONFIGURATION_MATRIX.md
-->

### BL-017 — Security configuration matrix and CI checks

| | |
| --- | --- |
| **Why** | Prod deploy posture, headers, and secret hygiene must be gated in CI |
| **Evidence** | `docs/security/SECURITY_CONFIGURATION_MATRIX.md` |
| **Status** | **done** |

<!-- TASK
id: BL-018
priority: P1
owner: Backend Platform
status: done
regression_test: projects/test_persistence_recovery.py
acceptance_gate: Version-safe persistence, recovery runbook, concurrency tests PASS
-->

### BL-018 — Data integrity and recovery

| | |
| --- | --- |
| **Why** | Parallel saves must conflict clearly; deleted/corrupt designs recoverable |
| **Evidence** | `docs/development/RECOVERY_RUNBOOK.md` |
| **Status** | **done** |

---

## P2 — Later (not release-blocking)

| ID | Item | Notes |
| --- | --- | --- |
| BL-020 | Deprecate legacy `/api/projects` mounts | After 90-day traffic dual-run (ADR-005) |
| BL-021 | Playwright visual export golden | Optional; store fixtures not screenshots-as-source |
| BL-022 | Stripe sandbox conversion funnel | External; paid conversion metric |
| BL-023 | Search forced-Postgres in CI | Complements BL-005 |

---

## Explicitly out of backlog as “vuln claims”

Do **not** add tasks that assert unconfirmed CVEs, label a dependency issue as proven remote code execution in-product, or claim exploitability without:

1. Advisory ID + package version in tree  
2. Reachability analysis in this codebase  
3. Reproduction or vendor severity with context  

Until then, use BL-014 triage only.

---

## Regression suite (must stay green for P0 done items)

```bash
# frontend
cd frontend && npx vitest run src/__tests__/e2e/core-editor-loop.test.tsx
cd frontend && npm test
cd frontend && npx eslint src --quiet

# backend
cd backend && python manage.py check
cd backend && python -m pytest ai_services/test_local_reproducibility.py projects/test_design_schema.py projects/test_persistence_recovery.py subscriptions/test_abuse_limits.py tests/test_security_configuration.py tests/test_product_docs.py tests/test_backlog_docs.py -q
cd backend && python scripts/run_security_config_checks.py
```

