# PRD — Coherent design-studio product (Phase 00.02)

**Product:** All-in-one-Design  
**Primary segment:** Solo founders / indie creators (see `POSITIONING.md`)  
**Promise:** Editable AI-assisted designs + reliable export  
**Doc owners:** Product + engineering (this checkout)

---

## 0. Pre-code inspection summary

### Gate docs

| Path | Present |
| --- | --- |
| `AGENTS.md` | **Missing** |
| `MASTER_PROMPT.md` | **Missing** |
| `reference/REPOSITORY_SPOT_CHECK.md` | **Missing** |
| `reference/QUALITY_GATES.md` | **Missing** |

### Actual implementations found

| Capability | Location | Working / missing |
| --- | --- | --- |
| Auth JWT + account APIs | `accounts/`, `/api/token/`, `/api/v1/auth/` | Working (tests) |
| Project CRUD + ownership queryset | `projects/views.py` `ProjectViewSet` | Working; other user → 404 |
| Canvas editor | `frontend/src/app/editor/page.tsx`, Fabric components | Working; browser E2E historically unverified |
| Save / reopen | `POST .../save_design/`, `GET .../{id}/` | Working |
| Preserve vector/whiteboard keys | `projects/workspace_data.py` | Working |
| Export SVG/PNG/PDF paths | ViewSet actions + client exporters | SVG API verified in probes; client PNG/PDF present |
| AI generate layout/logo | `ai_services/` + editor dialog | Working **with keys**; 503 empty components without |
| Subscriptions / quotas | `subscriptions/` | Code present; Stripe **external** |
| ~40 experimental apps | `backend/backend/urls.py` mounts | Conflict: mounted vs README “experimental” |

**Doc conflict:** README core product matches editor+AI; URL surface implies a mega-suite. This PRD resolves by **tiering**: Core / Supported-with-deps / Experimental.

---

## 1. Problem

Founders need brand and marketing assets quickly. Generative image tools produce non-editable outputs; full design tools are heavy. They need a middle path: **fast draft, full edit, clean export**.

---

## 2. Goals / non-goals

### Goals (measurable)

1. One coherent **core loop**: create → (optional AI) → edit → save → reopen → export  
2. Accurate labeling of shipped vs experimental  
3. AI outages do not block manual editing  
4. Metrics defined for activation, quality, retention, conversion (`METRICS.md`)

### Non-goals

- Feature parity with Figma  
- Certifying accessibility or conversion from QA scores  
- Productizing every experimental Django app in this phase  
- Changing stable API contracts (except already-shipped create `id` inclusion)

---

## 3. Feature tiers mapped to JTBD

### Tier A — Core (must work offline from AI)

| Feature | JTBD | Screens | APIs | Outcome metric |
| --- | --- | --- | --- | --- |
| Sign up / login | Access studio | `/signup`, `/login` | `/api/v1/auth/*`, `/api/token/` | Account created |
| Project create/list | Start work | `/projects`, `/dashboard` | `POST/GET /api/v1/projects/` | Project with `id` |
| Canvas edit | Keep control | `/editor` | Client Fabric state | Objects mutated |
| Save / autosave | Return later | Editor save UX | `POST .../save_design/` | Persisted `design_data` |
| Reopen | Return later | `/editor?project=` | `GET .../{id}/` | Objects restored |
| Export | Ship file | Export modal/toolbar | `export_svg` / client PNG/PDF | File downloaded |
| Authz isolation | Trust | — | queryset owner/collab/public | Other account 404 |

### Tier B — Core AI (requires provider keys)

| Feature | JTBD | Screens | APIs | Outcome metric |
| --- | --- | --- | --- | --- |
| Generate layout | Draft from sentence | AI dialog on editor | `POST /api/v1/ai/generate-layout/` | Editable components applied |
| Generate logo | Draft brand mark | AI / logo flows | `POST /api/v1/ai/generate-logo/` | Square editable logo |
| Honest failure | Know AI is down | Toast | 503 + `code`/`message`/`metadata` | No fake success design |

### Tier C — Supported-with-deps (not primary promise)

| Feature | JTBD | Notes |
| --- | --- | --- |
| Templates | Start faster | Needs template content / marketplace config |
| Settings / prefs | Account control | Persisted per `WORKSPACE_COMPLETION.md` |
| Subscriptions / Stripe | Paid conversion | Needs Stripe keys |
| Quotas | Cost control | `QuotaService` |
| OAuth login | Faster signup | Google/GitHub env |

### Tier D — Experimental (do not market as product pillars)

Whiteboard (no live cursors), 3D studio, animation timeline, social scheduler, web publishing, brand kit agency portal, plugin marketplace, offline PWA as full offline editor, Slack/Teams, granular permissions suites, etc. — code exists; treat as **labs**.

---

## 4. Request / data / control flow (core)

```
[Editor UI]
   |  Fabric objects (client)
   |  getCanvasData() / loadCanvasData()
   v
[projectsAPI] axios + Bearer JWT  (NEXT_PUBLIC_API_URL)
   |
   |  POST /api/v1/projects/                  → Project row (owner=user)
   |  POST /api/v1/projects/{id}/save_design/ → design_data JSON (+ version)
   |       preserve_workspace_data() merges vector_paths / whiteboard_elements
   |  GET  /api/v1/projects/{id}/             → reopen
   |  POST /api/v1/projects/{id}/export_svg/  → bytes
   v
[PostgreSQL / SQLite]  Project.design_data

[AI path — optional]
   AI dialog → POST /api/v1/ai/generate-layout/
   → ResilientAIGateway (Redis cache optional)
   → EnhancedGenerationEngine → components JSON
   → render onto Fabric (still editable)
   On failure: 503, components=[], toast; canvas unchanged
```

**Background jobs:** Celery present for workers; core save path is synchronous request/response. Do not assume export/AI always enqueued.

**Public contract (typed, core):**

| Endpoint | Success | Failure taxonomy |
| --- | --- | --- |
| `POST /projects/` | 201 + `id` | 400 validation, 401, 403 quota |
| `POST .../save_design/` | 200/201 | 400 missing `design_data`, 401, 404 |
| `GET .../{id}/` | 200 | 401, 404 (incl. other owner) |
| `POST .../export_svg/` | 200 bytes | 401, 404, 400 bad state |
| `POST /ai/generate-layout/` | 200 design JSON | 401, 503 unconfigured/exhausted, 500 provider/runtime |

Secrets: API keys server-side only (`.env`); client holds JWT only.

---

## 5. Authorization & privacy

- Every project mutation uses `IsAuthenticated` + queryset filter (owner | public | collaborator).
- Negative case required for any persisted/download path: other account → **404** (not leakage via 403 detail).
- AI generation records `AIGenerationRequest` under the authenticated user; quota checks when subscription present.
- No provider secrets in frontend env beyond public OAuth client IDs if used.

---

## 6. Editability rule (hard)

- Source of truth = structured `design_data` / Fabric objects.  
- Export may produce raster/SVG **outputs**; never replace the project with a screenshot and claim editability.  
- Partial AI results must be marked unavailable (empty components + error), not silent template invent.

---

## 7. Operational & a11y affordances (core editor)

| Concern | Current / required |
| --- | --- |
| Progress | Saving spinner / AI loading on dialog |
| Errors | Toasts; API `trace_id` on many errors |
| Empty | “No project” / “Nothing to save” toasts |
| Retry | User re-clicks Generate / Save |
| Keyboard | Ctrl+S/Z/Y, Delete, T/R/O shortcuts on editor |
| Cancel | Close AI dialog (in-flight request cancel: improve later) |

---

## 8. Proposed vs shipped (accuracy)

| Item | Status |
| --- | --- |
| Core loop | **Shipped** (API/unit evidence) |
| AI draft + honest failure | **Shipped with provider deps** |
| Marketing landing brand hero | **Not shipped** — `/` redirects to login/dashboard |
| Team-first positioning | **Proposed / not primary** |
| Env-gating experimental apps | **Proposed** (engineering follow-up) |
| Product analytics events for scorecard | **Partial** (`analytics` app); instrumentation gaps → `METRICS.md` |
| Browser E2E automation | **Proposed** |

---

## 9. Rollout / feature flags

- No new risky module in this docs slice.  
- Recommendation: `ENABLE_EXPERIMENTAL_APPS` (future) to omit URL mounts for labs apps.  
- AI already “flagged” by presence of provider keys.

---

## 10. Acceptance for this slice

1. `POSITIONING.md`, `PRD.md`, `METRICS.md` exist and distinguish shipped vs proposed.  
2. Every Tier A/B feature maps to a JTBD + metric.  
3. Regression: core create→edit→save→reopen→export + negative permission + missing AI keys.  
4. No false “available now” claims for experimental modules.
