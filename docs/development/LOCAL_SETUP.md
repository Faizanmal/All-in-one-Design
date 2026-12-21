# Local setup & reproducibility

**Slice:** 01-local-reproducibility  
**Goal:** A clean checkout + documented commands produce a running local stack. Missing AI credentials fail honestly (no fake “successful” designs).

---

## Prerequisites

| Tool | Notes |
| --- | --- |
| Docker Engine 24+ & Compose v2 | **Recommended** path (matches CI/production images) |
| Node.js 20+ / npm 10+ | Frontend host runs & tests |
| Python 3.11–3.13 | Host API runs & pytest (3.11 used in Docker) |
| Git | |

Optional for non-Docker host API: PostgreSQL 15, Redis 7 (Compose provides both).

---

## 1. Clean checkout → running stack (Docker)

```bash
git clone <your-fork-or-remote> All-in-one-Design
cd All-in-one-Design
cp .env.example .env
```

Edit `.env`:

1. Set `SECRET_KEY` (e.g. `python -c "import secrets; print(secrets.token_urlsafe(50))"`).
2. For **AI generation**, set at least one of: `GROQ_API_KEY`, `NVIDIA_API_KEY`, `GOOGLE_API_KEY`, `NEBIOUS_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`.
3. Leave AI keys empty to boot the stack — canvas create/edit/save/export still works; generation returns **503** with an explicit error (not a fake design).

```bash
docker compose -f docker-compose.dev.yml up --build
```

| Service | URL |
| --- | --- |
| Frontend | http://localhost:3000 |
| API | http://localhost:8000 |
| Health | http://localhost:8000/health/ |
| OpenAPI (DEBUG) | http://localhost:8000/api/docs/ |

First boot runs migrations, collectstatic, and warns if no AI key is set (`backend/entrypoint.sh`).

Stop: `docker compose -f docker-compose.dev.yml down`

---

## 2. Host development (without full Docker app)

### Backend

```bash
cd backend
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements-local.txt
```

Use **`requirements-local.txt`** on the host. Full `requirements.txt` includes Google AI / Firebase / Elasticsearch packages that can hang pip’s resolver (especially Windows + Python 3.13). Docker still installs the full file.

SQLite is used when `DB_HOST` is unset (default). For Postgres via Compose only:

```bash
docker compose -f docker-compose.dev.yml up -d db redis
# then set DB_HOST=localhost DB_PASSWORD=... in .env
```

```bash
# from backend/, ensure repo-root .env exists; leave DB_HOST unset for SQLite
python manage.py migrate
python manage.py check
python manage.py runserver 127.0.0.1:8010
# Verify: curl http://127.0.0.1:8010/health/  → {"status":"healthy",...}
# Unauthenticated API returns 401 with trace_id (expected).
```

### Frontend

```bash
cd frontend
npm ci          # or npm install
npm run dev     # http://localhost:3000
```

Ensure `NEXT_PUBLIC_API_URL=http://localhost:8000/api` (from `.env` / `.env.local`).

---

## 3. Smoke commands

### Windows

```powershell
powershell -ExecutionPolicy Bypass -File scripts/smoke-local.ps1
# API/tests only:
powershell -ExecutionPolicy Bypass -File scripts/smoke-local.ps1 -SkipDocker
```

### macOS / Linux

```bash
bash scripts/smoke-local.sh
bash scripts/smoke-local.sh --skip-docker
```

### Manual checks

```bash
# frontend
cd frontend && npm test
cd frontend && npx eslint src --quiet
cd frontend && npm run build

# backend
cd backend && python manage.py check
cd backend && python -m pytest ai_services/test_local_reproducibility.py -q
cd backend && python -m pytest -q   # full suite; needs deps + may need Postgres for search tests
```

---

## 4. Expected behavior without AI keys

| Action | Expected |
| --- | --- |
| Boot stack / open editor | OK |
| Create project / save canvas / export SVG/PNG | OK (editability preserved in `design_data`) |
| `POST /api/v1/ai/generate-layout/` | **503** `{ error, code, message, metadata.status: "fallback" }` — empty `components` |
| `POST /api/v1/ai/generate-logo/` | **503** same pattern — **not** a fabricated logo |
| UI Generate dialog | Destructive toast: “AI unavailable” + message (+ `trace_id` when present) |

Invalid keys that fail all providers behave the same (exhausted providers → 503).

---

## 5. Core canvas demo

1. Open http://localhost:3000/signup (or `/login`).
2. `/projects` → **New Project** → `/editor?project=<id>` (create response includes `id`).
3. Add text/shapes; wait for autosave or save.
4. Refresh — objects remain (JSON `design_data`, not a screenshot).
5. Export PNG/SVG.
6. Optional: AI Generate with no keys → error toast, canvas unchanged.
7. Negative: second account cannot open/save another user’s private project (API **404**).

---

## 6. Honest limits

- Live LLM quality and multi-provider failover require real keys — not covered by unit smoke.
- Stock photos, Stripe, OAuth IdPs, S3, Elasticsearch need their own credentials.
- Full `pytest` on SQLite still has known failures around Postgres-only search and some router collisions (see `docs/audit/RISK_REGISTER.md`). Local reproducibility tests in `ai_services/test_local_reproducibility.py` cover the create→save→reopen→export + AI-unconfigured contract.
- Browser E2E automation is not part of the smoke scripts; use the demo steps above.

---

## 7. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `pip install -r requirements.txt` hangs | Use `requirements-local.txt` or Docker build |
| `Bind for 0.0.0.0:6379 failed` / Postgres port busy | Set `REDIS_PUBLISH_PORT=6380` and/or `POSTGRES_PUBLISH_PORT=5433` in `.env`, then re-up |
| Backend container `Exited (137)` | Host OOM during migrate/boot — free RAM, raise Docker memory (≥8 GB), or use the host SQLite path below |
| Backend unhealthy | `docker compose -f docker-compose.dev.yml logs backend` |
| CORS / CSRF | Match `CORS_ALLOWED_ORIGINS` / `CSRF_TRUSTED_ORIGINS` to frontend origin |
| Create project but editor has no id | Upgrade past create serializer fix (response must include `id`) |
| AI returns a “finished” blank/error toast | Expected without keys — configure a provider |

---

## 8. Rollback / feature flags

- Revert this slice’s code/docs if needed; no migrations were added.
- No feature flag: AI unavailability is always explicit. Experimental Django apps remain mounted (env-gate them in a later prompt if desired).
