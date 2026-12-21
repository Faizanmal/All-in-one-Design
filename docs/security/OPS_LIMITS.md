# Ops limits cheat sheet

Companion to `ABUSE_LIMITS_AND_COST.md`. Tunables for on-call / deploy.

| Knob | Env | Default | Effect |
| --- | --- | --- | --- |
| Enforce denials | `ABUSE_LIMITS_ENFORCE` | `True` | `False` = soft-allow (log only) |
| AI in-flight / user | `ABUSE_MAX_CONCURRENT_AI` | `2` | Extra jobs → 429 |
| Export in-flight / user | `ABUSE_MAX_CONCURRENT_EXPORT` | `2` | Extra exports → 429 |
| Max design JSON for export | `ABUSE_MAX_EXPORT_DESIGN_BYTES` | `5242880` | 413 |
| Trusted reverse proxies | `TRUSTED_PROXY_IPS` | loopback+RFC1918 CIDRs | Who may set XFF |
| DRF AI throttle | `REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']['ai_generation']` | `50/hour` | Layered with credits |

Credit costs per request type live in `subscriptions/abuse_limits.py` → `CREDIT_COSTS`.
