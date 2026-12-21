# AI job observability and offline evaluation

## Current state

The backend already had a 20-case deterministic text-to-design fixture corpus and tests that replay a fake gateway. API errors also return trace IDs, while generation metadata records provider/token estimates in some routes. There was no runnable scorecard command, pinned quality/cost baseline, or CI regression threshold for prompt drift.

## Harness and scorecard

Run from `backend/`:

```powershell
python -m ai_services.eval_harness
```

The harness runs logo, social, marketing, and UI fixtures through the real structured generation and layout code. It bypasses gateway construction and uses a deterministic fixture gateway, so no provider request, API key, or charge is possible. It validates every result with the canonical design-data validator and reports schema validity, editable geometry rate, required-copy retention, overlap count, component count, fixture gateway call units, prompt hashes, and a reproducible evaluation trace ID.

`fixtures/eval_baseline_v1.json` is the checked-in reference scorecard. The gate fails on scorecard/canonical schema drift, corpus or prompt hash changes without review, any schema/content/quality metric regression, any new overlap, or a greater than 20% simulated-provider-call or estimated-token-unit increase. `provider_cost_usd` is zero for this offline run; simulated calls and character-based token units are deterministic cost proxies, not provider requests, tokenizer results, or an invoice estimate.

The prompt manifest `fixtures/prompt_versions_v1.json` labels the evaluated prompt families. The harness hashes the exact system prompts sent through the replay gateway; prompt edits require a new prompt-set version, deliberate baseline review, and updated scorecard.

## CI and safety

CI runs the offline gate before backend tests. It reads fixtures and writes no project data. The evaluator does not execute generated code, call providers, persist designs, or perform cross-account operations; no permissions or database schema changes were needed. API/provider timeout and billing behavior are covered by the existing gateway contract tests; this deterministic harness itself has no network timeout path.

## Rollback

Remove the CI step, `ai_services/eval_harness.py`, its behavioral tests, prompt manifest, and scorecard fixture. The original generation engine, provider gateway, and API contract do not depend on the harness. No feature flag or migration is required.
