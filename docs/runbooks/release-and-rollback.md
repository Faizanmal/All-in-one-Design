# Release pipeline, staging, and rollback

## Current release path

`.github/workflows/ci.yml` runs backend tests and migration checks, frontend tests/lint/type-check/build, browser E2E and visual artifacts, security configuration checks, and release policy behavior tests. Image build/push and either deployment path require those jobs to pass. Production remains a protected manual dispatch. Staging is a separate protected environment and is the only environment allowed to run an intentional rollback drill.

The API deployment currently rebuilds from a clean Git checkout on the host. The remote release transaction records the last healthy commit, creates a database and media backup, checks out the candidate, deploys it, and verifies `/health/ready/` plus a Celery worker ping. If deployment or readiness fails, it checks out and rebuilds the previous commit. The database is deliberately left at its forward-migrated schema so user edits and projects are not overwritten during code rollback.

## Staging configuration

In GitHub, create a protected environment named `staging` and configure these environment variables:

- `STAGING_DEPLOY_HOST`
- `STAGING_DEPLOY_USER`
- `STAGING_DEPLOY_PATH` (absolute path to a clean clone with `origin` configured)

Configure these environment secrets:

- `STAGING_DEPLOY_SSH_KEY`
- `STAGING_DEPLOY_KNOWN_HOSTS` (pinned host key; strict checking stays enabled)

The host must already have its staging-only `.env`, Docker Compose, `python3`, Git remote access, and a healthy database/Redis stack. Keep staging media, database, OAuth, and billing credentials separate from production. Do not point the staging path or Compose project at production volumes.

## Deploy and rollback drill

1. On `main` or `master`, open **Actions → CI/CD Pipeline → Run workflow**.
2. Select `deploy_staging`. For an intentional rollback drill, also select `staging_rollback_drill`. The dispatch policy rejects a drill without staging and rejects simultaneous production/staging deployments.
3. Wait for backend, frontend, E2E, security, migration compatibility, and image build jobs to pass. A failing test or build makes the deploy job ineligible.
4. Review the staging deploy log for the candidate SHA, backup completion, readiness result, and Celery ping.
5. For a rollback drill, confirm the final `STAGING_ROLLBACK_DRILL_OK` and `ROLLBACK_HEALTHY_SHA` lines. The drill intentionally leaves the previous app version serving while retaining the migrated database and existing project data.
6. Run the staging editor create → edit → save → reopen → export smoke journey. Download and inspect the exported file before approving a production dispatch.

`scripts/test_release_pipeline.py` runs a local isolated Git/deployment harness. It checks additive migration acceptance, blocks destructive/data migrations, confirms release jobs depend on all required gates, and simulates failed-candidate recovery with a persisted design fixture. The harness does not replace a real staging-host drill.

## Data compatibility policy

During the rollback window, migrations may add new nullable/defaulted fields, tables, or indexes while old and new application versions can coexist. The CI gate rejects `AlterField`, `DeleteModel`, `RemoveField`, rename operations, `RunSQL`, `RunPython`, and `SeparateDatabaseAndState` in changed migrations. Use an expand/contract sequence: add and dual-write first, migrate/backfill, deploy code that no longer reads the old field, then remove the old schema only in a later release after rollback is no longer required.

Each CI deployment creates a full database and media backup under the host's ignored `backups/` directory before changing code. A code rollback does not restore this backup because restoring it would discard writes made after deployment. Use `scripts/restore.py` only as a separate, incident-approved data recovery operation after reconciling post-backup edits.

## Manual recovery

If the candidate does not become ready, the transaction restores the previous Git SHA and rebuilds backend, worker, and scheduler. If automatic recovery also fails, preserve logs and the backup manifest, then on the host:

```bash
git checkout --detach <last-healthy-sha>
docker compose up --build -d backend celery celery-beat
docker compose exec -T backend curl -fsS http://localhost:8000/health/ready/
docker compose exec -T celery celery -A backend inspect ping --timeout=5
```

Do not run `docker compose down -v` or automatically restore the database dump as part of a code rollback. Keep the CI run URL, candidate/rollback SHAs, backup manifest, health output, and relevant trace IDs in the release record.

## Rollback and remaining dependencies

The rollback transaction and migration policy are reversible by reverting the CI/script/docs changes. No data migration or API schema change is introduced. The deployment path is intentionally opt-in and does not deploy on pull requests or ordinary pushes. No new runtime feature flag is needed.

The real remote staging deployment is still dependent on GitHub's protected `staging` environment and staging SSH/host configuration. Cloud-host behavior, DNS/TLS issuance, S3 permissions, and provider-specific deployment integrations are not covered by the local harness. Configure those staging credentials before treating this release gate as operationally complete.
