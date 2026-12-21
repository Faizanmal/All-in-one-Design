# Migration plan — compatibility & versioned path

**Slice:** 03-system-architecture  
**Goal:** Evolve architecture without breaking existing projects, `design_data` (incl. `vector_paths` / `whiteboard_elements`), stable routes, or prior fixtures.

---

## 1. Compatibility constraints (non-negotiable)

| Constraint | Implication |
| --- | --- |
| Existing `Project.design_data` blobs | Soft-load forever; stamp `schema_version` on write |
| Unknown JSON keys | Retain on normalize/save |
| Owner isolation | Other accounts keep getting 404 on private projects |
| Legacy API prefixes | Remain until deprecation window completes |
| Django app migrations | Prefer reversible `RunPython` / schema ops; no destructive wipe of design JSON |
| AI optional | Manual edit path must work with zero providers |

---

## 2. Document schema migration (implemented)

| Version | Shape | Loader behavior |
| --- | --- | --- |
| unmarked / `0` | Fabric `objects` and/or legacy `layers` / AI `components` | `load_design_for_editor` → warnings `legacy_unversioned` / `legacy_layers_shape` |
| `1` (current) | Same + optional `schema_version: 1` | Default stamp on `save_design` / normalize |
| `>1` | Future | Load with `newer_schema_version` warning; do not strip keys |

**Code:** `backend/projects/design_schema.py`  
**Fixtures:** `backend/projects/fixtures/design_data/*.json`  
**DB migration:** none required (JSONField in place).

### Reversibility

- Relational: standard Django migration reverse when adding tables/columns.
- Document: saving always keeps supersets; downgrading a reader ignores unknown fields — **no irreversible rewrite**.
- Rollback of this slice: revert `design_schema` wiring; stored `schema_version` keys remain harmless.

---

## 3. Phased system migration

### Phase A — Done in this slice

- [x] Codify design schema helpers + API validation codes  
- [x] Fixture load tests for legacy / AI / workspace keys  
- [x] ADRs + system map  
- [x] Introduce `ENABLE_EXPERIMENTAL_APPS` setting (default `True`, advisory)

### Phase B — Next engineering prompts

1. **Gate labs URLs** when `ENABLE_EXPERIMENTAL_APPS=False` (feature flag becomes real).  
2. Emit product analytics events from `docs/product/METRICS.md`.  
3. Optional optimistic concurrency: `If-Match` / `updated_at` on `save_design` for true concurrent editors.  
4. Deprecate legacy `/api/projects` mounts after traffic audit (90-day dual-run).

### Phase C — Optional hard cut

- Split labs into optional install profile / separate compose service.  
- `/api/v2` only if breaking auth or project contract is unavoidable.

---

## 4. Relational migration hygiene

| Practice | Rule |
| --- | --- |
| Expand/contract | Add columns nullable → backfill → enforce |
| Data `RunPython` | Provide `reverse_code` or no-op reverse with comment |
| Never | `DELETE FROM projects_project` or wipe `design_data` in migrations |
| Tests | `--create-db` / migrate on SQLite or Postgres CI |

---

## 5. Fixture & reopen checklist

Before claiming a schema change complete:

1. Load each file under `projects/fixtures/design_data/`.  
2. `GET` project returns `design_compat.editable: true` (or honest `editable: false` if corrupt).  
3. `save_design` with omitted workspace keys does not drop `vector_paths` / `whiteboard_elements`.  
4. Other-account save remains 404.  
5. Core loop tests: create → save → reopen → export.

---

## 6. Feature flag

| Flag | Default | Effect today | Target effect |
| --- | --- | --- | --- |
| `ENABLE_EXPERIMENTAL_APPS` | `True` | Documented signal in settings | Omit labs `include()` routes + optionally trim boot |

Core editor/AI/projects **never** gated by this flag.

---

## 7. Risk register (architecture)

| Risk | Mitigation |
| --- | --- |
| Large INSTALLED_APPS → OOM on migrate (observed Docker 137) | Host SQLite path; raise Docker RAM; Phase B gating |
| Clients assume create response without `id` | Already fixed; keep regression |
| Concurrent last-write-wins | Documented; Phase B revision tokens |
| Forward schema > CURRENT | Warn, don’t wipe |
