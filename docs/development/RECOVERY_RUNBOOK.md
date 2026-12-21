# Recovery runbook — version-safe persistence

**Slice:** `06-data-integrity-and-recovery`  
**Flags:** `OPTIMISTIC_SAVE_CONCURRENCY` (default True), `PROJECT_SOFT_DELETE` (default True)  
**Code:** `projects/persistence.py`, `projects/views.py` (`save_design`, `create_backup`, `restore_backup`, `recover`)

---

## 1. Conflict resolution (parallel saves)

Clients must send `base_revision` (or `If-Match: rev-N`) matching `Project.content_revision`.

| Outcome | HTTP | Code | Client action |
| --- | --- | --- | --- |
| Match | 200 | — | Keep returned `content_revision` / `ETag` |
| Stale | **409** | `save_conflict` | Reload → merge → save with new revision; or `force=true` after user confirms overwrite |
| Bad JSON | 400 | `design_data_*` | Fix payload; do not store raster as design |

Response includes `resolution.options`: `reload` | `overwrite` | `restore_version` and a `trace_id`.

---

## 2. Soft delete → recover

```bash
# Soft delete (API)
DELETE /api/v1/projects/{id}/
# → { "code": "project_soft_deleted" }  (auto JSON backup under backend/backups/projects/)

# Restore from trash
POST /api/v1/projects/{id}/recover/
```

Hard delete only when `PROJECT_SOFT_DELETE=False`.

---

## 3. Proven project backup / restore (corrupt design)

```bash
# Create checksummed backup
POST /api/v1/projects/{id}/create_backup/
# → filename, checksum_sha256, backup_path

# After accidental wipe / bad save
POST /api/v1/projects/restore_backup/
{ "filename": "project_123_YYYYMMDD_HHMMSS.json" }
```

Files live in `backend/backups/projects/` (gitignored recommended). Format: `aid_project_backup_v1` with SHA-256 over canonical JSON (excludes checksum field).

**Automated proof:** `pytest projects/test_persistence_recovery.py::BackupRestoreRecoveryTests::test_backup_and_restore_corrupted_design -q`

---

## 4. Version history restore

```bash
POST /api/v1/projects/{id}/restore_version/
{ "version_number": 3 }
```

Snapshots current state into `ProjectVersion` first (via save path), then applies historical **editable** `design_data`.

---

## 5. Full DB backup (ops)

Use existing `backend/backend/backup.py` / Celery daily jobs for Postgres dumps. Project JSON backups are the **fast** path for single-design recovery without a DB dump.

---

## 6. Rollback

1. `OPTIMISTIC_SAVE_CONCURRENCY=False` — last-write-wins (legacy).  
2. `PROJECT_SOFT_DELETE=False` — hard DELETE again.  
3. Migration `0010_*` fields remain harmless if unused.

---

## 7. Privacy

- Other accounts cannot restore your backup (`recovery_forbidden` / 403).  
- Soft-deleted projects stay out of list/retrieve for non-owners.  
- Backups contain design JSON — treat `backups/projects/` as sensitive.
