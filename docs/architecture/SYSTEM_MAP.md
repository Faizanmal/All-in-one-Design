# System map — All-in-one-Design

**Slice:** 03-system-architecture  
**Date:** 2026-11-24  
**Primary product path:** auth → project → Fabric editor → `design_data` → export (AI optional)

---

## 1. Runtime topology

```
                    ┌─────────────────────────┐
  Browser           │ Next.js 16 (frontend/)  │
                    │ App Router + Fabric.js  │
                    └───────────┬─────────────┘
                         HTTPS/JSON │ JWT Bearer
                    ┌───────────▼─────────────┐
                    │ Django 5.2 + DRF        │
                    │ Daphne ASGI (HTTP+WS)   │
                    │ backend/backend/asgi.py │
                    └───┬─────────┬───────┬───┘
           ┌────────────┘         │       └────────────┐
           ▼                      ▼                    ▼
    PostgreSQL/SQLite          Redis              Celery worker/beat
    Project.design_data        cache/channels     subscriptions/analytics
                                                    cleanup tasks
           │
           └─ optional: S3 media, Stripe, LLM providers, OAuth IdPs
```

**Local defaults:** SQLite when `DB_HOST` unset; LocMem/Redis depending on env. See `docs/development/LOCAL_SETUP.md`.

---

## 2. Core request / data / control flow

### 2.1 Editable design (source of truth)

```
Editor (CanvasEditor)
  getCanvasData() → Fabric JSON { objects[], background, ... }
       │
       ▼
projectsAPI.saveDesign(id, design_data)
  POST /api/v1/projects/{id}/save_design/
       │  IsAuthenticated + owner/collab queryset
       │  normalize_design_data()  → schema_version, preserve workspace keys
       │  optional ProjectVersion snapshot (max 50)
       ▼
Project.design_data  (JSONField)
       │
GET /api/v1/projects/{id}/
       │  load_design_for_editor() — legacy fixtures still load; unknown keys kept
       ▼
loadCanvasData() / AI components renderer — still editable objects
```

**Hard rule:** Exports (PNG/SVG/PDF) are **outputs**. Persistence never replaces `design_data` with a raster or free-text “design.”

### 2.2 AI draft (optional, provider-dependent)

```
AI dialog → POST /api/v1/ai/generate-layout|generate-logo/
  → Quota check (if subscription)
  → ResilientAIGateway (Groq→Nvidia→Gemini→Nebious→OpenAI→Anthropic)
  → EnhancedGenerationEngine → { components[] | metadata.status=fallback }
  → 200 apply to canvas  |  503 honest failure (empty components)
```

Manual edit/save/export remains available when AI returns 503.

### 2.3 Realtime (secondary)

```
WebSocket (Channels)
  JwtAuthMiddlewareStack → notifications.routing + projects.routing
```

Collab sync is best-effort; whiteboard docs state live cursors are **not** productized.

---

## 3. Bounded contexts (apps)

| Context | Path | Role |
| --- | --- | --- |
| Identity | `accounts`, `authentication` | Register/login/JWT/OAuth |
| Design studio (core) | `projects`, `ai_services`, `assets`, `templates` | Projects, canvas JSON, AI, media |
| Monetization | `subscriptions` | Tiers, Stripe, quotas |
| Team | `teams`, `notifications` | Orgs, alerts |
| Labs | `studio3d`, `whiteboard`, `social_scheduler`, … | Experimental — see product tiers |

Compatibility constraint: labs apps are **installed and URL-mounted** today (`backend/urls.py`, `INSTALLED_APPS`). Product positioning treats them as experimental; migration plan gates them behind `ENABLE_EXPERIMENTAL_APPS`.

---

## 4. Public contracts (core)

| Surface | Contract |
| --- | --- |
| REST | `/api/v1/*` (+ legacy `/api/projects|ai|assets|auth/`) |
| Auth | Bearer JWT; Token; optional API key |
| Errors | `backend.exceptions.custom_exception_handler` + `trace_id` |
| Design JSON | `projects.design_schema.CURRENT_SCHEMA_VERSION` (=1); accept unversioned legacy |
| OpenAPI | `/api/schema/` when DEBUG / `ENABLE_API_DOCS` |

Failure taxonomy (core): `401`, `404` (incl. other-owner), `400` (`design_data_*` codes), `503` (`ai_providers_*`), `500` unexpected.

---

## 5. Persistence model (editability-critical)

| Store | Contents |
| --- | --- |
| `projects.Project.design_data` | Fabric `objects`, AI `components`, `layers` (legacy), `vector_paths`, `whiteboard_elements`, unknown plugin keys |
| `projects.ProjectVersion.design_data` | Snapshots before overwrite |
| `ai_services.AIGenerationRequest` | Prompt/result audit |
| Media | Local volume or S3 (`USE_S3_STORAGE`) |

Schema evolution is **document-oriented** (JSON version field), not a destructive SQL rewrite of canvas blobs.

---

## 6. Security boundaries

- Server-side authz on every project/AI/export action (`IsAuthenticated` + queryset).
- Secrets only in server env (LLM, Stripe, OAuth client secrets).
- CORS/CSRF allowlists from env.
- Rate limit / bot middleware in production path (disabled under pytest).

---

## 7. Source anchors

| Concern | File |
| --- | --- |
| HTTP/WS entry | `backend/backend/asgi.py`, `urls.py` |
| Settings / DB / DRF | `backend/backend/settings.py` |
| Celery | `backend/backend/celery.py` |
| Project API | `backend/projects/views.py` |
| Design schema | `backend/projects/design_schema.py` |
| Workspace merge | `backend/projects/workspace_data.py` |
| AI gateway | `backend/ai_services/resilient_gateway.py` |
| Editor | `frontend/src/app/editor/page.tsx`, `components/canvas/CanvasEditor.tsx` |
| Client API | `frontend/src/lib/design-api.ts` |
