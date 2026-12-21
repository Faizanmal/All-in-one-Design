# Phase 06.00 — Workspaces, roles and memberships

## Public contract

The canonical API lives under `/api/v1/teams/workspaces/` and `/api/v1/teams/workspace-invitations/`. Workspace identifiers are UUIDs. A project may have a nullable `workspace` foreign key; `null` continues to mean a legacy personal project. Workspace creation accepts `{name, max_members}`. Project creation may include `workspace_id`; the server resolves it only when the caller has an active owner, admin or editor membership. A successful invitation response returns the raw token once; only its SHA-256 digest is stored. Accept requires the matching signed-in email and token.

## Role matrix

| Capability | Owner | Admin | Editor | Commenter | Viewer |
|---|---:|---:|---:|---:|---:|
| Read workspace projects | yes | yes | yes | yes | yes |
| Edit canvas and create projects | yes | yes | yes | no | no |
| Export projects | yes | yes | yes | no | yes |
| Comment | yes | yes | yes | yes | no |
| Manage members and invites | yes | yes | no | no | no |
| Assign admin / change member limit | yes | no | no | no | no |
| Transfer workspace ownership | yes | no | no | no | no |
| Archive shared workspace | yes | no | no | no | no |

Private personal-project permissions retain their existing owner/collaborator/public-view behavior. A workspace project is authorized only through an active workspace membership; owner and collaborator fields never bypass a workspace removal.

## Request/data/control flow

1. UI `/workspaces` calls the existing authenticated API client. It shows the active role, member list, invites, status/error messages and retry action. The invitee opens `/accept-workspace-invite?id=…#token=…`; the token is in the fragment and is not transmitted in the HTTP request URL.
2. DRF authenticates the account, scopes workspace lookups to active memberships and checks role on each operation. Project create validates membership and quota; project read/write/export filters resolve workspace membership in the database.
3. Membership changes and audit events run transactionally. A committed removal sends a revocation event to collaboration groups. Subsequent REST and socket authorization reads current membership state.
4. Export workers re-check the requester’s export role when executing queued work. User provider credentials and private integration records remain account-scoped; they are not copied into a workspace.
5. PostgreSQL is required to exercise production row-lock behavior. SQLite tests can check functional policy but do not prove multi-process locking semantics.

## Failure taxonomy

| Condition | HTTP behavior | Meaning |
|---|---:|---|
| Unknown workspace or no active membership | 404 | Hides tenant existence |
| Active member with insufficient role | 403 | Role policy denied operation |
| Capacity exhausted / owner transfer needed | 409 | Conflict requires a state change |
| Invalid role/name/limit | 400 | Caller payload is invalid |
| Expired invite | 410 | Invite cannot be reused |
| Wrong email, bad token, revoked invite | 404 | Invite existence is not disclosed |

Mutation endpoints return stable `code` values for expected conflicts. Invitation creation includes a trace UUID. Unexpected server faults remain logged by Django and the request logging middleware.

## Migration and compatibility

`teams.0005` creates a personal workspace and owner membership for every existing account, imports each legacy team and maps `member` to `editor`. `projects.0011` assigns a project only when it has exactly one explicitly shared legacy `TeamProject` row. Personal projects, private associations and ambiguous multi-team projects remain unassigned; JSON design fields are not rewritten. New accounts receive personal workspaces from a user-created signal. The legacy Team routes remain mounted and synchronize membership changes with the canonical workspace. Existing Team identifiers and routes are unchanged.

Rollback: deploy the prior application version and reverse `projects.0011` then `teams.0005` only after backing up workspace/audit/invitation rows. Reversal deletes workspace state, so reversing migrations is data-destructive. Preferred operational rollback is application rollback with migrations retained; nullable `Project.workspace` and old API routes are backward compatible. `OBJECT_PERMISSIONS_STRICT=False` is an emergency legacy access-policy switch and weakens authorization; do not use it as the normal rollback.

## Reproduction

Run backend checks from `backend/` with the local SQLite setting (`DB_HOST` unset/empty):

```powershell
$env:DB_HOST=''
$env:TESTING='True'
python -m pytest teams/test_workspaces.py teams/test_workspace_migrations.py -q
python manage.py check
python manage.py makemigrations --check --dry-run
```

Run UI tests from `frontend/`:

```powershell
npx vitest run src/app/workspaces/page.test.tsx
npx eslint src/app/workspaces/page.tsx src/app/accept-workspace-invite/page.tsx src/lib/teams-api.ts src/components/layout/DashboardSidebar.tsx --quiet
npm run build
```

Manual flow: sign in; open **Workspaces & roles** in the sidebar; create a shared workspace; invite a second account as editor; accept the link at `/accept-workspace-invite` while signed in with the invited email; verify role and project access; remove the member and retry their project URL to confirm access is denied.

## Known gaps

Billing remains attached to the workspace owner’s existing subscription for project quota checks; workspace-level invoices/seats are not implemented. Agency brands and external provider integrations remain private to their creating account. Existing specialized project sub-APIs still require a follow-up authorization inventory before claiming every product endpoint is tenant-scoped. No deployment feature flag was added; core project authorization defaults to strict mode and has an emergency compatibility setting.
