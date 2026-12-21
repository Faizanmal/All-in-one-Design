# Canonical editable document schema v1

The persisted source of truth is structured JSON in `Project.design_data`. A raster export is a derived output and must never be used as a replacement for this editable document.

## Contract

- `schema_version` is the product document version, independent of Fabric's `version` string. Current version: **1**.
- Root values must be JSON objects. `objects` and `components`, when supplied, are arrays. Legacy `layers` is accepted and retained.
- Unknown root and nested metadata is retained by adapters. Editor saves merge Fabric's serialized canvas with the loaded source document so root metadata survives.
- Legacy documents without a version load as schema 0. Legacy `layers` entries are lifted into `objects` for display and retained in `layers` for reversible compatibility.
- Documents from a newer schema are returned with a compatibility warning and marked read-only; the server does not claim unsupported semantics or allow an older editor to overwrite them.
- Corrupt, non-object, cyclic, non-finite, too-deep, too-large, malformed-transform and oversized inline-asset inputs are rejected. A corrupt stored document is reported as non-editable with a trace ID; no image is fabricated.

## Bounds and transforms

The validator limits recursion to 64 levels, visits to 100,000 values, encoded JSON to 20 MiB, asset references to 4,096 characters, and base64 inline assets to 5 MiB. `transformMatrix` and `transform_matrix` accept six or nine finite numeric entries.

## Adapter workflow

`legacy_to_canonical` adapts supported legacy shapes and stamps schema 1. The editor loader exposes an editable payload and compatibility warnings. `editor_to_canonical` combines the editor snapshot with its original document, preserving unknown fields. Saves continue through the existing authenticated project endpoint and optimistic revision check.

## Migration and rollback

No relational migration is required: the schema version is embedded in JSON and legacy blobs are adapted on read or stamped on save. Rollback is to revert the adapter/editor changes; existing stored blobs remain readable because the prior representation was not rewritten in bulk. Do not lower the current schema version after writing schema-1 documents.

## Compatibility and operations

There is no feature flag for this compatibility hardening because it preserves the existing JSON persistence and API shape. Validation errors use stable `code` values and existing trace IDs on API save failures. The editor retains its current load error reporting; async load can be aborted on unmount. Export formats remain derived from editable JSON.
