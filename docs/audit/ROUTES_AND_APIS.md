# Routes and APIs — 00-repository-forensics

**Source of truth examined:** `backend/backend/urls.py`, per-app `urls.py`, `frontend/src/app/**/page.tsx`, `frontend/src/lib/design-api.ts`.  
**Note:** OpenAPI (`/api/schema/`, `/api/docs/`) is only mounted when `DEBUG` or `ENABLE_API_DOCS=True`.

---

## 1. Frontend App Router pages

Static (○) unless noted. Built successfully (69 routes) on 2026-11-23.

| Route | Role / notes |
| --- | --- |
| `/` | Marketing / landing |
| `/login`, `/signup` | Auth |
| `/auth/google/callback`, `/auth/github/callback` | OAuth return |
| `/dashboard`, `/projects`, `/projects/[id]` | Project hub (`[id]` dynamic) |
| `/editor`, `/editor-v2` | **Core Fabric canvas** |
| `/ai-logo-designer`, `/ai-uiux-generator`, `/ai-assistant` | AI surfaces |
| `/templates`, `/template-marketplace` | Templates |
| `/export`, `/pdf-export` | Export UX |
| `/collaboration`, `/commenting`, `/teams` | Collab / teams |
| `/settings`, `/subscription`, `/subscription-manage` | Account / billing |
| `/whiteboard`, `/vector-editing`, `/studio-3d` | Experimental editors |
| `/animation-studio`, `/animation-timeline` | Motion |
| `/design-system`, `/design-qa`, `/optimization`, `/auto-layout` | Design systems / QA |
| `/design-branches`, `/component-variants`, `/design-analytics` | Phase 2+ |
| `/accessibility-testing`, `/presentation-mode` | A11y / present |
| `/offline-pwa`, `/mobile-api`, `/plugin-marketplace` | Platform |
| `/integrations-hub`, `/advanced-integrations`, `/slack-teams-integration` | Integrations |
| `/social-scheduler`, `/web-publishing`, `/brand-kit`, `/whitelabel`, `/agency` | Monetization / agency |
| `/asset-management`, `/assets`, `/font-assets`, `/media-assets` | Assets |
| `/granular-permissions`, `/time-tracking`, `/data-binding`, `/interactive-components`, `/smart-tools` | Misc features |
| `/analytics`, `/analytics-dashboard`, `/activity`, `/notifications`, `/search`, `/advanced-search`, `/help`, `/features-demo`, `/design-hub` | Support / discovery |

Treat non-editor feature pages as **experimental** unless actively maintained (per README / `WORKSPACE_COMPLETION.md`).

---

## 2. Backend mount map (`backend/urls.py`)

### Platform

| Method / path | Purpose |
| --- | --- |
| `GET /health/`, `/health/ready/`, `/health/live/` | Health |
| `/admin/` | Django admin |
| `POST /api/token/`, `/api/token/refresh/`, `/api/token/verify/` | JWT |
| `GET /api/schema/`, `/api/docs/`, `/api/redoc/` | OpenAPI (gated) |

### API v1 includes

| Prefix | App |
| --- | --- |
| `/api/v1/auth/` | `accounts` + `authentication` |
| `/api/v1/projects/` | `projects` (core) |
| `/api/v1/ai/` | `ai_services` |
| `/api/v1/assets/` | `assets` |
| `/api/v1/analytics/` | `analytics` |
| `/api/v1/notifications/` | `notifications` |
| `/api/v1/subscriptions/` | `subscriptions` |
| `/api/v1/teams/` | `teams` |
| `/api/v1/integrations/` | `integrations` |
| `/api/v1/3d-studio/` | `studio3d` |
| `/api/v1/animations/` | `animations` |
| `/api/v1/design-systems/` | `design_systems` |
| `/api/v1/optimization/` | `optimization` |
| `/api/v1/whitelabel/` | `whitelabel` |
| `/api/v1/advanced-integrations/` | `advanced_integrations` |
| `/api/v1/font-assets/` | `font_assets` |
| `/api/v1/plugins/` | `plugins` |
| `/api/v1/auto-layout/` | `auto_layout` |
| `/api/v1/variants/` | `component_variants` |
| `/api/v1/branches/` | `design_branches` |
| `/api/v1/timeline/` | `animation_timeline` |
| `/api/v1/qa/` | `design_qa` |
| `/api/v1/presentation/` | `presentation_mode` |
| `/api/v1/whiteboard/` | `whiteboard` |
| `/api/v1/mobile/` | `mobile_api` |
| `/api/v1/vector/` | `vector_editing` |
| `/api/v1/smart-tools/` | `smart_tools` |
| `/api/v1/interactive/` | `interactive_components` |
| `/api/v1/media/` | `media_assets` |
| `/api/v1/data-binding/` | `data_binding` |
| `/api/v1/design-analytics/` | `design_analytics` |
| `/api/v1/comments/` | `commenting` |
| `/api/v1/pdf/` | `pdf_annotation` |
| `/api/v1/accessibility/` | `accessibility_testing` |
| `/api/v1/code-export/` | `code_export` |
| `/api/v1/slack-teams/` | `slack_teams_integration` |
| `/api/v1/offline/` | `offline_pwa` |
| `/api/v1/asset-management/` | `asset_management` |
| `/api/v1/marketplace/` | `template_marketplace` |
| `/api/v1/time-tracking/` | `time_tracking` |
| `/api/v1/pdf-export/` | `pdf_export` |
| `/api/v1/permissions/` | `granular_permissions` |
| `/api/v1/social-scheduler/` | `social_scheduler` |
| `/api/v1/web-publishing/` | `web_publishing` |
| `/api/v1/brand-kit/` | `brand_kit` |

### Legacy (backward compatibility)

| Prefix | Same as |
| --- | --- |
| `/api/auth/` | accounts |
| `/api/projects/` | projects |
| `/api/ai/` | ai_services |
| `/api/assets/` | assets |

Frontend axios base: `NEXT_PUBLIC_API_URL` default `http://localhost:8000/api` → calls `/v1/...` paths.

---

## 3. Core projects API (editability-critical)

Registered primarily via DRF `DefaultRouter` on `ProjectViewSet` plus many nested routers in `projects/urls.py`.

### Project CRUD & canvas

| Action | Path | Auth | Notes |
| --- | --- | --- | --- |
| List | `GET /api/v1/projects/` | JWT | Own + public + collaborator |
| Create | `POST /api/v1/projects/` | JWT | **201 body omits `id`** (`ProjectCreateSerializer`) |
| Retrieve | `GET /api/v1/projects/{id}/` | JWT | 404 if not in queryset |
| Update | `PATCH/PUT /api/v1/projects/{id}/` | JWT | |
| Delete | `DELETE /api/v1/projects/{id}/` | JWT | |
| Save canvas | `POST /api/v1/projects/{id}/save_design/` | JWT | Requires `design_data`; auto-versions |
| My projects | `GET /api/v1/projects/my_projects/` | JWT | |
| Export SVG | `POST /api/v1/projects/{id}/export_svg/` | JWT | Verified 200 in probe |
| Export PDF | `POST /api/v1/projects/{id}/export_pdf/` | JWT | |
| Export Figma | `GET /api/v1/projects/{id}/export_figma/` | JWT | |
| Versions | `/api/v1/projects/projects/{id}/versions/...` | JWT | Also ViewSet actions |
| Guest share | `GET /api/v1/projects/share/{token}/` | Public token | |

### Permission behavior (observed)

- Other authenticated user: **404** on get/save/export of private project (not 403) — intentional via queryset filter.
- Unauthenticated list: **401** (`test_list_projects_unauthenticated`).
- Missing `design_data`: **400** with `{error: 'design_data is required'}`.

### Router collision risk

`ProjectViewSet` is registered at `r''`, so paths like `/api/v1/projects/components/` can be interpreted as `pk='components'`. Tests hit **404** / `Field 'id' expected a number but got 'components'` — document as routing debt.

---

## 4. Auth & accounts (`/api/v1/auth/`)

| Path | Purpose |
| --- | --- |
| `register/`, `login/`, `users/me/` | Core auth |
| `password/reset/`, `confirm/`, `change/` | Password |
| `email/verify/`, `resend-verification/` | Email |
| `preferences/`, `onboarding/complete/` | Profile |
| `security/login-history/`, `audit-logs/` | Security |
| OAuth (`authentication`) | Google / GitHub / Firebase / connections |

---

## 5. AI services (`/api/v1/ai/`) — selected

| Path | Purpose |
| --- | --- |
| `generate-layout/`, `generate-logo/`, `generate-color-palette/` | Core AI |
| `suggest-fonts/`, `refine-design/`, `generate-image/` | Helpers |
| `critique-design/`, `optimize-layout/`, … | Assistant |
| `advanced/*` | Image/style/voice |
| `accessibility/*` | Contrast / audit |
| `background-remover/*` | BG tools |
| Routers: `requests`, `templates`, `chat`, `feedback`, `enhanced`, `trends`, `suggestions`, `layout` | CRUD-ish |

External providers — **unverified** without keys.

---

## 6. Assets (`/api/v1/assets/`)

Routers: `assets`, `palettes`, `fonts`, `versions`, `comments`, `collections`.  
Also: `upload/`, `stock/search/`, `stock/download/...`, `stock/providers/`.

---

## 7. Frontend client contract (`design-api.ts`)

```text
projectsAPI.create  → POST /v1/projects/          (expects id in body — mismatch)
projectsAPI.get     → GET  /v1/projects/{id}/
projectsAPI.saveDesign → POST /v1/projects/{id}/save_design/
projectsAPI.exportDesign → POST /v1/projects/{id}/export_{fmt}/
```

Timeout: 120s. 401 clears tokens and redirects to `/login`.

---

## 8. WebSockets

`backend/asgi.py` includes `notifications.routing` + `projects.routing` for Channels. Live collab cursors — **unverified** in this audit.

---

## 9. Inventory completeness

Per-app `path()` inventory was extracted for all 47 `urls.py` files. Full leaf path lists are large (export, search, resize, batch, marketplace, etc.). Use `backend/projects/urls.py` and each feature app’s `urls.py` as authoritative for detail beyond this summary.
