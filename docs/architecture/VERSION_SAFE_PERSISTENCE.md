# Version-safe persistence

**Companion:** `docs/development/RECOVERY_RUNBOOK.md`  
**ADR links:** ADR-001 (design_data SoT), ADR-003 (sync save), ADR-005 (schema_version)

## Flow

```
Editor (content_revision N)
  → POST save_design { design_data, base_revision: N }
      → SELECT FOR UPDATE Project
      → if OPTIMISTIC_SAVE_CONCURRENCY and N != content_revision → 409 save_conflict
      → normalize_design_data (preserve workspace keys / schema_version)
      → optional ProjectVersion snapshot of previous
      → content_revision := N+1; save
  → 200 + ETag rev-(N+1)
```

Soft delete: `DELETE` → `deleted_at` + auto `export_project_backup`.  
Recover: `POST …/recover/` or `restore_backup` / `restore_version`.

Never replaces `design_data` with a raster or free-text “AI dump” while claiming editability.
