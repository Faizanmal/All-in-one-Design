# Background job operations

## Job surfaces

- Export operators: `GET /api/v1/projects/export-jobs/` and `GET /api/v1/projects/export-jobs/{id}/status/` (owner-scoped). The Export Options dialog polls while open, reports queue/progress/failure, displays a support trace ID, and offers a retry for failed jobs.
- Retry: `POST /api/v1/projects/export-jobs/{id}/retry/`. Only the owning account can retry a failed job. A second request after the job leaves `failed` returns `409 export_job_not_retryable`; unknown or other-account IDs return 404.
- AI request history: `GET /api/v1/ai/requests/` (owner-scoped). The async layout task keys one persisted request by a stable task trace across redelivery; final failure stores a safe retry/manual-edit message and the same trace ID visible to the user/support. Credits stay reserved across transient retries and are refunded only after terminal failure; a completed duplicate delivery returns the existing result.

## Export worker lifecycle

`ExportJob.pending → processing → completed` or `pending → processing → pending` on a retryable failure, then `failed` after Celery retries are exhausted. `process_batch_export` uses late acknowledgement and rejects worker-lost deliveries. It serializes duplicate deliveries using a row lock, writes to a deterministic per-job storage key, adopts a valid ZIP left behind when a worker dies between storage and database commit, and treats already-completed redeliveries as no-ops. Batch export does not debit AI credits or create billing ledger entries.

If the broker rejects an enqueue, the committed job is marked failed with `export_queue_unavailable`, a support trace, and a retry action. The UI polls job status while open; pending and processing states use the persisted progress percentage and failed states expose retry/support guidance.

When Django uses its default filesystem storage (`MEDIA_ROOT=/app/media`), the API and Celery worker must mount the same media volume. This is configured for the `celery` service in `docker-compose.yml`, `docker-compose.dev.yml`, and `docker-compose.full.yml`. Deployments using S3 keep the shared bucket configuration instead.

On a terminal failure, the API-safe message tells the user to retry or contact support; `error_details.trace_id` is the correlation key. Detailed exception context stays in worker logs keyed by job ID and trace ID. Do not include prompts, tokens, signed storage URLs, or provider secrets in support tickets.

## Triage

1. Find the job by owner and job ID in the Export Jobs panel or Django admin.
2. Search worker logs for `job=<id>` and `trace_id=<id>`; correlate with Celery task ID and broker redelivery logs.
3. Check the job status, `error_details.code`, retry attempt, worker health, queue depth, and object-storage availability.
4. Confirm the user still has export permission for every source project. Revoked access is terminal and intentionally prevents artifact generation.
5. For `failed` jobs, ask the user to use **Retry export** after fixing access/provider/storage conditions. Verify the job becomes pending/processing and then completed before directing them to download.
6. Never copy the media URL from a job record into a browser. Use the authenticated owner-scoped download route.

## Fault injection and local reproduction

From `backend/` with the project test environment installed:

```powershell
$env:DJANGO_SETTINGS_MODULE='backend.settings_provider_test'
python -m pytest projects/test_job_lifecycle.py -q --no-migrations -o addopts=
```

The worker-death test writes a valid ZIP to temporary storage, raises `SystemExit` before the transaction can commit, redelivers the same job, and verifies recovery uses one artifact and does not add billing ledger entries. The AI timeout test drives the authenticated endpoint with a deterministic failing engine and verifies the response and owner-visible history share one trace ID and actionable recovery message.

For a deployment-level redelivery drill, use a non-production broker and storage bucket: pause a worker after the deterministic ZIP write but before the task transaction commits, terminate that worker process, and confirm Celery redelivers the same job. Verify one object at `exports/YYYY/MM/DD/batch_export_<job-id>.zip`, one completed owner job, and no credit ledger change. Never perform this drill against production user projects.

The local Compose drill was exercised on an isolated project and synthetic data: a Celery pool child was SIGKILLed while rendering an 800-project export. Celery logged `WorkerLostError`, received the same task ID again, and completed the job. The API container then opened the shared-storage ZIP and verified 800 unique entries with no corrupt member. Use this command shape to prevent the worker and API from getting separate filesystem volumes:

```powershell
docker compose -f docker-compose.dev.yml up --build -d db redis backend celery
```

For a new one-off drill, use a unique Compose project name and non-conflicting ports, and delete only that project's synthetic data after preserving the logs needed for the incident record.

## Rollback

Revert the `process_batch_export` lifecycle implementation and retry route/UI if a deployment issue requires rollback. Keep the trace ID field/migration until any rollback is deployed and database rollback is planned; the additive UUID field has a default and old API clients can ignore it. No job worker rollout flag has been introduced. Drain the export queue before code rollback if workers may be running mixed task versions.
