# ADR-004: Experimental apps remain installed for compatibility

**Status:** Accepted (transitional)  
**Date:** 2026-11-24

## Context

Dozens of Django apps are mounted under `/api/v1/*` while product positioning (Phase 00.02) scopes the promise to editor + AI + export. Removing apps abruptly breaks existing deployments and migrations.

## Decision

1. Keep labs apps in `INSTALLED_APPS` and URLConf for backwards compatibility.
2. Introduce `ENABLE_EXPERIMENTAL_APPS` setting (default `True`) as the **feature flag** for a future gated-mount migration (`MIGRATION_PLAN.md`).
3. Document labs as non-goals in product docs; do not market them as core.

## Consequences

- Migrate/boot cost and attack surface stay large until gating lands.
- Flag is advisory until URL gating is implemented — do not assume `False` removes routes yet.

## Alternatives considered

- Delete labs apps now — rejected (data/API breakage).
- Separate microservices — out of scope.
