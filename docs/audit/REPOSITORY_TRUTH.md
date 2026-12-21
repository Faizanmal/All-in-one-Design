# Repository Truth — 00-repository-forensics

**Audit date:** 2026-11-23  
**Final status:** FAIL (see Completion Contract)  
**Scope:** Current-state forensics only. No product feature code was changed. Evidence artifacts: `backups/forensics_workflow_probe.py`, `backups/pytest-core-forensics.txt` (if present), terminal run logs.

---

## 1. Current-state finding

This repo is a **Next.js 16 + Django 5.2+/DRF** “AI Design Tool” with a Fabric.js canvas editor as the core product, plus a large set of experimental Django apps (3D, whiteboard, marketplace, social scheduler, etc.). README correctly marks many of those as experimental; `INSTALLED_APPS` and `backend/urls.py` still mount nearly all of them under `/api/v1/`.

**Truthful core loop (verified at API / unit level):**

1. Authenticate (JWT Bearer / legacy Token in older tests)
2. `POST /api/v1/projects/` create
3. Edit canvas client-side (Fabric) → `POST .../save_design/`
4. `GET /api/v1/projects/{id}/` reopen
5. Export via `export_svg` / client PNG / related actions

**Honest limits:**

| Claim | Status |
| --- | --- |
| Frontend vitest suite green | **Verified** — 162/162 passed |
| Frontend eslint quiet | **Verified** — exit 0 |
| Frontend production build | **Verified** — Next.js 16.2.1 build exit 0 |
| Django `manage.py check` | **Verified** — 0 issues |
| Full backend `pytest -q` | **Not fully executable** — cold env missing packages; Google AI stack `pip install -r requirements.txt` hung on resolver backtracking |
| Core projects/accounts pytest | **Partial** — 85 passed, 8 failed |
| Negative permission (other account) | **Verified** — GET/SAVE/EXPORT → 404 for other user |
| Missing `design_data` on save | **Verified** — 400 `{error: design_data is required}` |
| Browser UI create→edit→save→reopen→export | **Unverified** — no live frontend/backend servers exercised in this audit |
| AI provider failover (Groq→…→Anthropic) | **Unverified** — requires live API keys; not called in forensics probe |

### Source files examined (primary)

| Area | Paths |
| --- | --- |
| Product README / ops | `README.md`, `WORKSPACE_COMPLETION.md`, `.env.example`, `docker-compose*.yml` |
| Backend routing | `backend/backend/urls.py`, `backend/projects/urls.py`, `backend/ai_services/urls.py`, `backend/accounts/urls.py`, `backend/assets/urls.py` |
| Settings / apps | `backend/backend/settings.py`, `backend/backend/settings_test.py`, `backend/pytest.ini`, `backend/conftest.py` |
| Core project API | `backend/projects/views.py`, `backend/projects/serializers.py`, `backend/projects/models.py` |
| Permission tests | `backend/projects/tests.py` (`ProjectPermissionTests`) |
| Frontend editor | `frontend/src/app/editor/page.tsx`, `frontend/src/lib/design-api.ts`, `frontend/src/components/canvas/*` |
| Core loop tests | `frontend/src/__tests__/e2e/core-editor-loop.test.tsx`, `frontend/src/__tests__/e2e/project-workflow.test.tsx` |
| Package manifests | `frontend/package.json`, `backend/requirements.txt` |

---

## 2. Architecture snapshot

```
frontend/   Next.js App Router (~69 routes), Fabric canvas, TanStack Query, axios → NEXT_PUBLIC_API_URL
backend/    Django + DRF + Channels + Celery hooks; SQLite locally unless DB_HOST set (Postgres)
```

- **Auth:** JWT (`/api/token/`, Bearer) plus legacy Token usage in older tests; OAuth under `authentication`.
- **Persistence:** `Project.design_data` JSON is the canvas source of truth; versions via `ProjectVersion` / `save_design` auto-versioning.
- **Editability rule:** Canvas state remains structured JSON / Fabric objects — not replaced by screenshots. Export produces raster/SVG/PDF **outputs**; source remains editable `design_data`.

---

## 3. Implementation changes in this slice

| Change | Detail |
| --- | --- |
| Product / API / schema / migrations | **None** |
| Privacy / security code | **None** |
| Backwards compatibility | N/A (docs + probe only) |
| Audit docs added | `docs/audit/REPOSITORY_TRUTH.md`, `ROUTES_AND_APIS.md`, `RISK_REGISTER.md` |
| Evidence probe | `backups/forensics_workflow_probe.py` (non-production helper) |

---

## 4. Test commands executed (exact outputs summarized)

### Frontend (`frontend/`)

```text
npm ci                          → exit 0 (701 packages)
npm test                        → Test Files 26 passed; Tests 162 passed (162); Duration ~45s
npx eslint src --quiet          → ESLINT_EXIT: 0
npm run build                   → Next.js 16.2.1; 69 routes; exit 0
```

### Backend (`backend/`)

```text
python manage.py check          → System check identified no issues (0 silenced). exit 0

python -m pytest projects/tests.py projects/test_views.py projects/test_models.py accounts/test_views.py -q --tb=line
→ collected 93 items
→ 8 failed, 85 passed, 1 warning in 253.82s

Failures:
  projects/tests.py::ProjectCRUDTests::test_list_projects
  projects/tests.py::ProjectPermissionTests::test_user_only_sees_own_projects
  projects/test_views.py::TestProjectCollaboration::test_add_collaborator
  projects/test_views.py::TestProjectSearch::test_search_projects   (sqlite "@" / full-text)
  projects/test_views.py::TestDesignComponentViewSet::test_list_components
  projects/test_views.py::TestDesignComponentViewSet::test_create_component
  projects/test_models.py::TestDesignComponent::test_multiple_components
  projects/test_models.py::TestProjectVersion::test_multiple_versions

python -m pytest projects/tests.py::ProjectPermissionTests -q --tb=short
→ 1 failed, 3 passed
  PASS: cannot access / update / delete other users' projects (404)
  FAIL: test_user_only_sees_own_projects (len assertion vs paginated/public list)

python -m pytest -q             → BLOCKED initially (ModuleNotFoundError: drf_standardized_errors),
                                  then after partial install blocked again on missing modules /
                                  Google stack resolver hang when installing full requirements.txt
```

### Observed API workflow (runtime evidence)

Command: `python backups/forensics_workflow_probe.py` with `DJANGO_SETTINGS_MODULE=backend.settings_test`

```text
CREATE 201  (response body omits id — ProjectCreateSerializer fields)
PROJECT_ID 2  (resolved from DB)
SAVE 200
REOPEN 200 objects 1
EXPORT_SVG 200 ctype image/svg+xml len 113
OTHER_GET 404
OTHER_SAVE 404
OTHER_EXPORT 404
MISSING_DESIGN 400 {'error': 'design_data is required'}
MISSING_NAME 400
WORKFLOW_OK
```

Trace IDs observed on denied/error paths (example): `46552ad6-76a4-46f0-a62c-75cc48edf051`.

### Not executable / unverified external dependencies

- Live Groq / Nvidia / Gemini / Nebious / OpenAI / Anthropic keys
- Stripe, Resend/Anymail delivery, S3, Elasticsearch, Firebase Admin, stock Unsplash/Pexels/Pixabay
- Redis/Celery workers, Channels websocket collab
- Browser E2E against running `next dev` + `runserver`/`daphne`
- Full `pip install -r requirements.txt` on this Windows/Python 3.13 host (Google Generative AI dependency resolution stalled)

---

## 5. Core canvas regression

| Layer | Result |
| --- | --- |
| Vitest `core-editor-loop.test.tsx` | Included in 162 passed (mocked Fabric + API fns) |
| Vitest `project-workflow.test.tsx` | Included (API heavily mocked — asserts call shapes more than live I/O) |
| Django APIClient probe | create → save → reopen → export + other-account 404 + missing body 400 |
| Live browser | **Unverified** |

---

## 6. Operational & accessibility affordances (observed gaps)

Present in places: loading/saving flags on editor (`loading`, `saving`), toast errors, PDF→PNG export fallback event, API exception logging with **Trace ID**, 400 validation on missing `design_data`, rate-limit middleware (disabled in tests).

Gaps / uneven: keyboard/focus coverage incomplete across experimental feature pages; many feature UIs rely on workspace patterns documented in `WORKSPACE_COMPLETION.md`; empty states and cancel/retry not uniformly implemented; create-project API returns 201 **without `id`**, which breaks clients that expect `response.data.id` (frontend `projectsAPI.create` and tests assume `id`).

---

## 7. User demo (running application)

Prerequisites: copy `.env.example` → `.env`, set `SECRET_KEY` + at least one AI key; start stack (`docker compose -f docker-compose.dev.yml up` or local Next + Django).

1. Open `http://localhost:3000/signup` (or `/login`), create/sign in.
2. Open `/projects` → **New Project** → expect redirect `/editor?project=<id>`.
3. Add text/shape on canvas; wait for autosave or trigger save; confirm toast/status.
4. Refresh `/editor?project=<id>` — design objects still present.
5. Export PNG/SVG via toolbar / Export modal.
6. Negative check: second account must not open first account’s private project URL (API returns 404).

**Unverified in this audit:** steps 1–5 against a live browser session.

---

## 8. Rollback / feature flag / next prompt

- **Rollback:** delete `docs/audit/*` and `backups/forensics_workflow_probe.py` if undesired; no migrations or feature flags introduced.
- **Feature flag:** none added. Risky experimental modules remain always-mounted; recommend env-gated `INSTALLED_APPS` / URL includes in a later prompt.
- **Next prompt recommendation:** (1) fix `ProjectCreateSerializer` to return `id` (and align list pagination assertions), (2) repair DesignComponent routing/`related_name` test mismatches and SQLite-incompatible search, (3) pin/split Google AI deps so `pip install -r requirements.txt` completes, (4) add real browser E2E for create→edit→save→reopen→export.

---

## 9. Completion contract status

**FAIL**

Evidence for FAIL (not PASS):

1. Backend core suite not green (8 failures).
2. Full backend pytest not run to completion on a fully installed environment.
3. Live browser canvas workflow remains **unverified**.
4. Create API omits `id` — client contract hazard documented with runtime evidence.

Frontend automated checks and Django system check **passed**; API workflow probe **passed** including negative permission and missing-input cases.
