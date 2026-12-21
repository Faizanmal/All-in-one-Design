# Permission matrix — object access

**Slice:** 01-object-permissions  
**Policy module:** `backend/projects/object_access.py`  
**DRF class:** `backend/projects/permissions.py` (`HasProjectObjectAccess`)  
**Flag:** `OBJECT_PERMISSIONS_STRICT` (default `True`)

## Roles

| Role | How assigned |
| --- | --- |
| **owner** | `Project.user` |
| **collaborator** | `Project.collaborators` M2M |
| **public_viewer** | Authenticated user + `is_public=True` (not owner/collab) |
| **none** | Everyone else (incl. anonymous) |

Unauthenticated API calls → **401**. Role `none` on private objects → **404** (no existence / `design_data` leak). Insufficient role (e.g. public_viewer edit) → **403** with `code`, `trace_id`, honest `limits`.

## Action matrix

| Action | owner | collaborator | public_viewer | none |
| --- | :---: | :---: | :---: | :---: |
| `view` (GET retrieve/list) | ✓ | ✓ | ✓ | ✗ 404 |
| `edit` (PATCH/PUT/save_design/components mutate) | ✓ | ✓ | ✗ 403 | ✗ 404 |
| `delete` (DESTROY project) | ✓ | ✗ 403 | ✗ 403 | ✗ 404 |
| `export` (SVG/PDF/Figma/batch) | ✓ | ✓ | ✓ | ✗ 404 |
| `manage_collaborators` | ✓ | ✗ 403 | ✗ 403 | ✗ 404 |
| `join_room` (WS connect) | ✓ | ✓ | ✓ | ✗ close |
| `edit_room` (WS component/element mutate) | ✓ | ✓ | ✗ error | ✗ |

## Nested & related

| Resource | Rule |
| --- | --- |
| Design components | List scoped to **visible** projects; create/update/delete require **edit** |
| Export jobs | Queryset = `user=request.user` only; download 404 for others |
| Export templates | Public readable; mutate/delete **owner only** |
| Batch export | Each `project_id` must pass `export`; denied_count only (no names) |
| Realtime rooms | `join_room` on connect; `edit_room` re-checked per mutating message (revoke mid-session safe) |

## Editability

Denied or failed authz **never** replaces `design_data` with rasters or prose. Corrupt `design_data` → `400` + `design_data_*` codes (unchanged).

## Evidence

`projects/test_object_permissions.py` — policy helpers, HTTP matrix, nested/export, revoke mid-session, WS policy.

## Rollback

```bash
# env
OBJECT_PERMISSIONS_STRICT=False
```

Restores legacy “any visible project is mutable” behavior (unsafe). Prefer keeping strict on and fixing clients.
