# ADR-003: Synchronous core save/export path

**Status:** Accepted  
**Date:** 2026-11-24

## Context

Celery is installed for subscriptions, analytics, cleanup. Canvas save latency must stay interactive; users expect Ctrl+S feedback.

## Decision

1. Core `save_design`, project CRUD, and SVG export remain **request/response** on the web worker (Daphne/Django).
2. Celery handles non-interactive jobs (subscription status, analytics rollups, log cleanup) per `backend/celery.py` beat schedule.
3. Do not silently enqueue canvas saves without a job id and status UX.

## Consequences

- Large designs may hit request timeouts — monitor size; future async export jobs must expose progress/cancel.
- Horizontal scale of save depends on DB, not Celery throughput.

## Alternatives considered

- Always-async save via Celery — rejected for activation UX until job UI exists.
