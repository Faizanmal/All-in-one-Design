# Release gates

**Slice:** 04-implementation-backlog  
**Applies to:** Core design-studio release (editor + AI-optional + export)  
**Does not certify:** Experimental labs apps, live Stripe, live LLM quality

---

## 1. Gate model

| Gate | When | Authority |
| --- | --- | --- |
| **G0 — Docs truth** | Every phase | Product + eng: claims match shipped vs experimental |
| **G1 — Automated core** | Pre-merge / pre-release | CI green on listed suites |
| **G2 — Authz & honesty** | Pre-release | Negative permission + AI 503 + corrupt design_data |
| **G3 — Editability** | Pre-release | Schema fixtures load; export does not replace source |
| **G4 — Ops smoke** | Pre-release | Health + local/docker smoke per `LOCAL_SETUP.md` |
| **G5 — Browser smoke** | Pre-release (BL-006) | Live create→edit→save→reopen→export |

A **core release** requires G0–G4. G5 is P0 open (BL-006) — until green, label release **API/unit certified, browser unverified**.

---

## 2. G0 — Documentation truth

- [ ] `docs/product/POSITIONING.md` primary segment unchanged or explicitly revised  
- [ ] Experimental modules not marketed as core  
- [ ] `docs/implementation/BACKLOG.md` P0/P1 tasks each have owner, regression_test, acceptance_gate  
- [ ] No unverified vulnerability severity claims in backlog/release notes  

**Evidence command:**

```bash
cd backend && python -m pytest tests/test_backlog_docs.py tests/test_product_docs.py -q
```

---

## 3. G1 — Automated core suite

| Check | Pass criteria |
| --- | --- |
| Frontend unit/e2e (vitest) | `npm test` — all pass |
| Core editor loop file | `vitest run src/__tests__/e2e/core-editor-loop.test.tsx` |
| ESLint | `npx eslint src --quiet` exit 0 |
| Django check | `python manage.py check` — 0 issues |
| Django deploy check (prod-like) | `DJANGO_SETTINGS_MODULE=backend.settings_prod python manage.py check --deploy` |
| Security config suite | `pytest tests/test_security_configuration.py -q` |
| Local reproducibility | `pytest ai_services/test_local_reproducibility.py -q` |
| Design schema | `pytest projects/test_design_schema.py -q` |

Full `pytest -q` may still fail on known open BL-005 items — **do not** claim full-suite green until BL-005 done. Gate on the **targeted** modules above.

Optional: `npm run build` for release candidates.

---

## 4. G2 — Authz & honesty

| Case | Expected |
| --- | --- |
| Other account GET/SAVE/EXPORT private project | 403 or **404** |
| Unauthenticated projects list | 401 |
| No AI provider keys | generate-layout/logo **503**, empty components |
| Missing `design_data` | 400 `design_data_missing` / required |
| Corrupt string/array `design_data` | 400 `design_data_invalid_type` |
| Repeated saves | Last editable state wins (200) |
| Exhausted AI credits (enforce on) | generate-* **429** + `Retry-After`; opaque `credits` only |
| Spoofed `X-Forwarded-For` from untrusted peer | Client IP = `REMOTE_ADDR` (not spoofed hop) |
| Other account GET owner quota | 403 or **404** |

Covered by `test_local_reproducibility.py` + `test_design_schema.py` + `subscriptions/test_abuse_limits.py`.

---

## 5. G3 — Editability & migration

| Case | Expected |
| --- | --- |
| Legacy unversioned fixture | Loads; unknown keys retained |
| AI `components`-only fixture | Loads editable path (client may materialize) |
| Workspace keys omitted on save | `vector_paths` / `whiteboard_elements` preserved |
| Raster/string payload as design | Rejected — never stored as “editable design” |

See `docs/architecture/MIGRATION_PLAN.md` and fixtures under `projects/fixtures/design_data/`.

---

## 6. G4 — Operational smoke

| Check | Pass |
| --- | --- |
| `GET /health/` | 200 healthy |
| Host or Docker stack per LOCAL_SETUP | Documented commands work |
| AI keys absent | Editor still saves/exports |
| Trace IDs | Present on unauthorized/error JSON where exception handler applies |

Docker OOM (exit 137) on small hosts is an **environment** fail — use host SQLite path; do not invent “passed docker” without logs.

---

## 7. G5 — Browser smoke (BL-006)

Reproducible steps (manual until automation lands):

1. Sign up / login at `/signup` or `/login`  
2. `/projects` → New Project → land on `/editor?project=<id>`  
3. Add text/shape; save (Ctrl+S)  
4. Refresh — objects present  
5. Export PNG or SVG  
6. Second account cannot open private project  
7. AI Generate with empty keys → error toast; canvas unchanged  

**Artifact:** save trace/HAR or test report path under `backups/` or CI artifacts — not a raster replacing `design_data`.

---

## 8. Mapping backlog → gates

| Backlog | Gates blocked until done |
| --- | --- |
| BL-001…003 (done) | Support G1–G3 |
| BL-004 router | G1 (components API) |
| BL-005 projects tests | Full pytest gate |
| BL-006 browser E2E | G5 |
| BL-010 flag gating | Hardening; optional for core MVP |
| BL-011 metrics | Product analytics release |
| BL-012 concurrency | **done** — 409 `save_conflict` + recovery runbook |
| BL-013 CI install | Host CI reliability |
| BL-014 advisory triage | Security communication hygiene |
| BL-015 landing | Growth/activation release |

---

## 9. Sign-off template

```text
Release candidate: <git sha>
G0 docs: PASS|FAIL — evidence: pytest tests/test_backlog_docs.py
G1 automated: PASS|FAIL — paste pass counts
G2 authz/honesty: PASS|FAIL
G3 editability: PASS|FAIL
G4 smoke: PASS|FAIL|BLOCKED (env)
G5 browser: PASS|FAIL|UNVERIFIED
Known open P0: <ids>
Signer: <name> <date>
```
