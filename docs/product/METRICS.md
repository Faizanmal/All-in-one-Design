# Product metrics & scorecard

**Slice:** 02-product-positioning  
**Primary segment:** Solo founders / indie creators  
**North star:** Weekly creators who complete at least one **export** (or equivalent saved shippable design) after editing.

---

## 1. Scorecard (must track)

| Metric | Definition | Customer job | Target (initial hypothesis) | Instrumentation today |
| --- | --- | --- | --- | --- |
| **First useful design** | Session where user creates a project and either saves non-empty `design_data` or exports | Draft + control | ≥40% of new signups in 7 days | Partial: project create + `save_design` server logs / `AIGenerationRequest`; **need product event** |
| **Prompt-to-edit success** | AI generate returns 200 **and** user saves or edits within 10 minutes | Draft from sentence | ≥50% of successful generates | Server: generate 200 vs 503; client edit not fully evented |
| **Export correctness** | Export completes (200 / blob) for PNG or SVG without fallback error toast | Ship file | ≥95% of export attempts | SVG API probe OK; client PNG/PDF needs telemetry |
| **Returning creators** | Users with ≥2 distinct days with save or export in 28 days | Return later | ≥25% of activated users | `Project.updated_at` proxy; weak |
| **Paid conversion** | Free → paid subscription within 30 days of first export | Monetize | Baseline TBD once Stripe live | `subscriptions` + Stripe checkout — **external** |

---

## 2. Funnel events (proposed contract)

Implement as first-class analytics events (names stable):

| Event | Properties |
| --- | --- |
| `auth_signup_completed` | method |
| `project_created` | `project_id`, `project_type` |
| `ai_generate_requested` | `design_type`, `has_provider` |
| `ai_generate_succeeded` | `design_type`, `provider`, `latency_ms` |
| `ai_generate_failed` | `design_type`, `code` (`ai_providers_unconfigured` / `ai_providers_exhausted` / …), `trace_id` |
| `canvas_saved` | `project_id`, `object_count` |
| `design_exported` | `project_id`, `format`, `source` (`client`\|`api`) |
| `export_failed` | `format`, `trace_id` |
| `subscription_checkout_started` | `tier` |
| `subscription_activated` | `tier` |

Until these exist end-to-end, report metrics as **proxies** from DB tables (`Project`, `AIGenerationRequest`, `ExportJob` if used) and label them **unverified for product analytics**.

---

## 3. Guardrail metrics (quality / trust)

| Guardrail | Why | Signal |
| --- | --- | --- |
| Fake-success rate | Honesty | AI 200 responses with `metadata.status=fallback` must be **0** |
| Cross-account access | Security | Other-owner GET/SAVE/EXPORT → 404 (tested) |
| Save without canvas | Ops | 400 / client “Nothing to save” |
| AI outage editability | Promise | Saves/exports succeed with no AI keys |

---

## 4. Mapping: feature → job → outcome

| Feature (PRD tier) | Job | Outcome metric |
| --- | --- | --- |
| Project create | Start work | `project_created` |
| AI generate | Draft from sentence | `prompt-to-edit success` |
| Canvas edit + save | Keep control / return | `canvas_saved`, returning creators |
| Export | Ship | `export correctness`, north star |
| 503 AI failure UX | Know AI is down | `ai_generate_failed` with code |
| Subscriptions | Pay for more AI/projects | paid conversion |

**Rule:** No proposed feature enters the roadmap without a row here.

---

## 5. Experiment backlog (hypotheses)

1. **Blank-canvas first vs AI-first CTA** on `/projects` — does AI-first raise or lower first useful design?  
2. **Logo-only onboarding** for founders — higher export rate than multi-type picker?  
3. **Quota messaging** before generate — reduce rage-retries / cost?

Each experiment must declare primary metric from the scorecard and a stop rule.

---

## 6. What is *not* a success metric yet

- Count of mounted Django apps  
- Number of frontend routes (~69)  
- QA “scores” as conversion predictors (`WORKSPACE_COMPLETION.md`)  
- Lottie/3D/whiteboard usage (experimental)

---

## 7. Reporting cadence

| Cadence | Review |
| --- | --- |
| Weekly | North star, first useful design, AI success/fail mix |
| Monthly | Returning creators, paid conversion, export failure reasons |
| Per release | Guardrails: fake-success = 0, permission tests green |

---

## 8. Known unverified dependencies

Live Groq/OpenAI/etc., Stripe, Resend, OAuth IdPs, S3, Elasticsearch, Celery workers under load, browser E2E export visual QA.
