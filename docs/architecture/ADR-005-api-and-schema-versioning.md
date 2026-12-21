# ADR-005: Dual REST prefixes + document schema versioning

**Status:** Accepted  
**Date:** 2026-11-24

## Context

Clients use `/api/v1/...` while legacy mounts `/api/projects|ai|assets|auth/` remain. Canvas JSON evolved without a formal version field (Fabric `version` string ≠ product schema).

## Decision

1. Keep dual URL mounts until telemetry shows legacy traffic is negligible; prefer `/api/v1` for new clients.
2. Version **document** shape via `design_data.schema_version` (`projects.design_schema`), independent of Fabric’s internal `version`.
3. Loaders accept older schemas; newer-than-current schemas load with a `newer_schema_version` warning rather than hard fail (forward-compatible).
4. Reject non-object `design_data` (strings/arrays) to prevent “screenshot-as-project” mistakes.
5. Canonical v1 contract, compatibility bounds and rollback are documented in [canonical-document-schema-v1.md](canonical-document-schema-v1.md).

## Consequences

- Django migrations stay reversible for relational tables; canvas blobs migrate in place.
- API deprecation of legacy prefixes is a scheduled migration step, not a silent remove.

## Alternatives considered

- `/api/v2` with hard cutover — deferred until contract tests cover clients.
