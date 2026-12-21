# ADR-002: Multi-provider AI gateway with honest failure

**Status:** Accepted  
**Date:** 2026-11-24

## Context

Single-vendor LLM outages and missing keys blocked generation. Silent “fake designs” violated product honesty (slice 01).

## Decision

1. Route generation through `ResilientAIGateway` with ordered failover: Groq → Nvidia → Gemini → Nebious → OpenAI → Anthropic.
2. When no providers are configured or all fail, return **503** with `metadata.status=fallback`, empty `components`, and explicit `code`/`message` — not a successful-looking layout.
3. Keep AI off the critical path for manual edit/save/export.

## Consequences

- Local/dev without keys remains usable as a canvas tool.
- Requires at least one valid key for AI value moment.
- Redis may cache successful JSON; failures are not cached as success.

## Alternatives considered

- Hard-require OpenAI only — rejected (availability).
- Client-side model calls — rejected (secret leakage).
