# Structured text-to-design pipeline

The generation endpoint keeps its editable component JSON contract. Logo,
graphic/social, and UI generation use the existing deterministic layout
engines after receiving a semantic spec; output remains text, shapes, and
components with position/size/style fields. The 20-case corpus at
`backend/ai_services/fixtures/text_to_design_eval_v1.json` drives the actual
`EnhancedGenerationEngine` with replayed semantic provider responses. The
provider boundary is replayed so the geometry evaluation is deterministic;
it does not claim to measure external model relevance.

The evaluation checks that all component entries have complete editable
geometry, and counts partial bounding-box intersections between text, button,
and input content. It excludes mark geometry and backgrounds because their
layered intersections are intentional. The corpus currently reports 20/20
editable results and zero text/content-box collisions (292 components total).

Targeted regeneration is opt-in through the existing
`POST /api/v1/ai/refine-design/` endpoint by supplying `target_ids`. The service
sends only selected, unlocked, unmodified elements to the model. It validates
the structured response, rejects out-of-scope IDs, and merges replacements
into a deep copy, retaining locked/manual elements, unrelated content, and
unknown document keys. Omitting `target_ids` keeps the prior full-refinement
request shape. This opt-in API parameter is the rollout gate; no migration or
separate feature flag is required.

Run deterministic tests from `backend`:

```powershell
python -m pytest -p no:django ai_services/test_structured_generation.py ai_services/test_gateway_contracts.py -q --confcutdir=ai_services -o addopts=
```

The existing API trust suite (`ai_services/test_prompt_trust.py`) includes
malformed provider response and other-account generation history cases; run it
with the configured Django test database. To demo, open the editor, use the AI
generation dialog, and inspect the generated text and shape layers. For an API
targeted refinement, submit `current_design`, `refinement_instruction`, and
selected `target_ids` to `/api/v1/ai/refine-design/`; locked or manually changed
items remain as submitted.

Rollback the optional API behavior by reverting `structured_design.py`, the
serializer/service/view changes, and the optional frontend `target_ids` field.
Rollback the headline spacing fix by reverting `graphic_layout_engine.py`.
No data migration is needed. Risks remaining: external providers can emit
semantically poor copy despite structurally valid JSON, and the deterministic
fixture corpus does not validate real-provider semantics or browser-rendered
font metrics.
