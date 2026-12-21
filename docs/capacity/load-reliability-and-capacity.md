# Load reliability, cost model, and capacity plan

## Current measured evidence

The CI editor fixture is `frontend/src/__fixtures__/performance-large-design-v1.json` (600 Fabric objects, 221,073 bytes). On 2026-12-01 the performance suite passed 6 tests; migration p95 was 16.16 ms against the existing 1,000 ms local budget. The lifecycle check passed 12 open/close cycles, observed 12 disposed Fabric instances, and 0 retained Fabric listeners. These are local JavaScript/test-runtime measurements; they do not represent API throughput, browser frame time, memory RSS, database capacity, or concurrent users.

There is no agreed production SLO, production-like environment, or repeatable API load result in this checkout. Do not report an API capacity number until the probe below has run against staging with approved read-only routes and representative authentication. Initial probe defaults (p95 500 ms, errors <=1%) are provisional guardrails, not a customer commitment.

## Reproducible read-only probe

From repository root, target the staging API. The default paths are liveness and dependency readiness; add an owner-scoped list endpoint only with a dedicated synthetic account. Never pass project mutation, export creation, billing, or AI generation routes to this GET probe.

```powershell
$env:LOAD_BASE_URL = 'https://staging-api.example.com'
# Optional, read-only synthetic test account token. Never put it on the command line.
$env:LOAD_BEARER_TOKEN = '<short-lived synthetic-account token>'
python scripts/load_reliability.py `
  --duration 60 --concurrency 1 --max-requests 10000 `
  --output artifacts/load/staging-c1.json
python scripts/load_reliability.py `
  --duration 120 --concurrency 10 --max-requests 30000 `
  --output artifacts/load/staging-c10.json
python scripts/load_reliability.py `
  --duration 300 --concurrency 50 --max-requests 75000 `
  --output artifacts/load/staging-c50.json
```

Reports include request rate, status counts, p50/p95/p99, error rate and up to ten failure trace IDs. A run with zero completed responses fails; a timeout is recorded as an error rather than silently discarded. Tokens are not written to reports or logs. Tune thresholds only after product/ops agree availability and latency SLOs. Capture the CI run URL, commit, environment, region, instance/database/cache tiers, and synthetic fixture revision alongside reports.

CI's manual workflow dispatch also has `run_staging_load_probe`. Enable it together with `deploy_staging` to run the baseline (1 client), normal (10), and burst (50) health/readiness GET profiles after deploy. The readiness view writes and reads one short-lived health marker in cache; neither route mutates user data. Set the protected staging environment variable `STAGING_API_BASE_URL` to the HTTPS API root. Each profile uploads its JSON report even when the SLO step fails. The dispatch policy rejects probes without a staging deployment.

## Queue pressure and data safety

Canvas save remains synchronous and should stay out of Celery; see ADR-003. Current Celery defaults use prefetch multiplier 1 and a 1,000-task child recycle limit. Export requests have owner-scoped job state, trace IDs, retry semantics, deterministic artifacts and an existing worker-loss recovery drill (`docs/test-artifacts/celery-worker-loss-drill.json`). Per-account export/AI concurrency limits return an explicit 429 with `Retry-After`; queue enqueue failure persists a retryable failed job rather than dropping it. Validate those controls under staging load with synthetic projects before increasing throughput. Monitor queue depth/oldest age, task retries/loss, API p95/5xx/429, DB pool saturation, Redis latency, worker RSS, storage errors and design-save conflicts. Alert before the queue's oldest age exceeds the user-visible job wait budget.

Load the synthetic exports at stepped concurrency and inspect unique job IDs, trace IDs, final status, object count/hash, and credit ledger. Stop ramping on rising 5xx, DB saturation, growing oldest-job age, or failed saves. Do not infer capacity from one worker-loss drill or the frontend geometry benchmark.

## Cost model and sizing worksheet

No cloud account rates, deployment topology, retention volumes, or traffic forecast are configured in this repository. Therefore this plan intentionally gives a formula, not invented dollar amounts:

`monthly_total = api_compute_hours * api_rate + worker_compute_hours * worker_rate + db_instance_hours * db_rate + redis_hours * redis_rate + storage_GB_month * storage_rate + egress_GB * egress_rate + provider_calls_by_model`

For AI, calculate `calls * (input_tokens * input_rate + output_tokens * output_rate)`, separately by provider/model. Include retry amplification and cache hit rate. For exports/storage include artifact bytes, retention, and downloads. Populate all rates from the actual cloud/provider invoice region and include a 30% headroom scenario; label taxes/discounts separately.

Capacity from measurements: `required_api_instances = ceil(peak_RPS / measured_safe_RPS_per_instance)`; `required_workers = ceil(peak_jobs_per_second * mean_service_seconds / target_utilization)`; queue drain estimate is `queued_jobs / (workers * measured_jobs_per_second_per_worker)`. Use a target utilization no higher than 0.7 for initial planning, then validate with a sustained staging run and a burst/recovery run. Record CPU, RSS, database connections, lock waits, Redis memory, queue age, artifact volume, and error traces. Do not extrapolate beyond the tested concurrency, document size, region, or provider mix.

## Known blockers and rollback

Current measured evidence is the local frontend fixture suite only. API/database/Redis/Celery capacity and cost remain unknown until staging is provisioned and the read-only probe and isolated queue drill run there. The Windows sandbox may block local sockets; use CI or a permitted staging runner. No API/schema/migration change is part of the probe. Remove `scripts/load_reliability.py`, its unit test, and this document to roll back the reporting tooling. The probe is opt-in and read-only; there is no runtime feature flag.

Sandbox blocker evidence for this checkout is in `artifacts/load/sandbox-blocker.json`: a one-request loopback attempt reached no HTTP server (`URLError`, no response trace ID), so its status is `blocked_or_fail`, with one failed request and error rate 1.0. This records an environment limitation rather than a service SLO result.

Next: agree the SLO, provision a production-like staging tier and synthetic account, execute the stepped profile plus queue-pressure drill, and attach the JSON reports and infrastructure cost rates to the release record.
