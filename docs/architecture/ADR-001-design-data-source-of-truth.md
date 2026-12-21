# ADR-001: `design_data` JSON as editable source of truth

**Status:** Accepted  
**Date:** 2026-11-24  
**Slice:** 03-system-architecture

## Context

The product promise is editable AI-assisted design. Fabric.js already serializes canvases to JSON. Export formats (PNG/SVG/PDF) are lossy or non-round-tripping for full editor state.

## Decision

1. Persist designs as `Project.design_data` JSON (`projects.models.Project`).
2. Treat Fabric `objects[]` (and AI `components[]` prior to materialization) as editable structures.
3. Never replace stored design with a raster screenshot or unstructured prose while claiming editability.
4. Retain unknown keys (plugins, future fields) on save/load.
5. Stamp `schema_version` (currently `1`) via `projects.design_schema`; accept unversioned legacy as version `0` on load.

## Consequences

- Migrations of canvas shape are soft (loader warnings + normalize), not obligatory SQL.
- Clients must handle `design_compat` warnings when present.
- Corrupt non-object payloads are rejected with `design_data_*` error codes (400).

## Alternatives considered

- Store only exported PNG — rejected (breaks editability).
- Normalize everything to a custom scene graph now — deferred (costly; Fabric is current engine).
