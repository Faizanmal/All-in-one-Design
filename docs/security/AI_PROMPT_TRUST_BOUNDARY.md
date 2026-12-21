# AI prompt trust boundary

**Slice:** 03-ai-prompt-trust  
**Module:** `backend/ai_services/prompt_trust.py`  
**Flag:** `AI_PROMPT_TRUST` (default `True`)

## Trust boundaries

| Boundary | Rule |
| --- | --- |
| **Inbound prompt** | Screened before any provider call. High-severity coercion → **400**, no model call, canvas untouched. |
| **Provider call** | Only sanitized prompt text; system prompts stay server-owned. |
| **Outbound JSON** | Must be an object; forbidden tool/secret keys rejected; unsafe URL schemes rejected; `components[]` schema checked. |
| **Editability** | Failures return empty `components` + `retryable` + `limits`. Never replace `design_data` with prose/raster while claiming editability. |
| **Authz** | Generation history is per-user. Prompts cannot coerce loading another account’s project. |

## Blocked inbound codes

| Code | Meaning |
| --- | --- |
| `prompt_secret_coercion` | Asks for keys / system prompt / env dump / classic jailbreak override |
| `prompt_tool_execution` | Shell/tool/function_call coercion |
| `prompt_unsafe_url` | `javascript:`, `data:text/html`, `file:` |
| `prompt_unauthorized_design` | Cross-account / bypass ownership design access |
| `prompt_missing` / `prompt_too_long` | Input shape |

## Outbound / provider failure codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `response_*` | 502 | Schema/hostility validation failed — discarded |
| `ai_providers_*` / fallback | 503 | No keys or providers exhausted — honest empty design |
| timeouts / connect | 503 | Recoverable; `retryable: true` |

## Schema validator (summary)

- Top-level must be `dict`.  
- Reject keys: `tool_calls`, `function_call`, `shell`, `secrets`, `api_keys`, …  
- String walk: no secret env echo, no unsafe URL schemes.  
- `components` if present: list of objects; forbid `script`/`iframe`/`tool` types.  
- Spec-style `{sections, shell}` allowed for layout engine.  
- Fallback metadata with empty components allowed.

## Evidence

`ai_services/test_prompt_trust.py` — adversarial corpus, malformed responses, authz negative case, timeouts/repeated requests.

## Rollback

```bash
AI_PROMPT_TRUST=False
```

## Residual risks

- Prompt classifiers are regex heuristics, not a full LLM guardrail.  
- Live provider content policies vary; this layer is defense-in-depth after the model.  
- SVG/text content inside allowed components is not HTML-sanitized for browser XSS (canvas renderer responsibility).
