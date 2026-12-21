# Abuse limits and AI cost control

**Slice:** `04-rate-limits-and-cost-abuse`  
**Feature flag:** `ABUSE_LIMITS_ENFORCE` (default `True`; set `False` for emergency soft-allow)  
**Related:** `subscriptions/abuse_limits.py`, `subscriptions/quota_service.py`, `subscriptions/quota_models.py` (`AICreditLedgerEntry`)

---

## 1. Current-state finding (pre-fix)

| Area | Evidence | Gap |
| --- | --- | --- |
| Quota models | `AIUsageQuota` / `AIUsageRecord` | Soft-allow in `@check_ai_quota` forced `allowed=True` |
| Cost | Internal USD in records | Client APIs could expose `total_cost` / pricing |
| IP | `security_middleware._get_client_ip` | Trusted XFF from any peer (spoofable) |
| Concurrency | DRF throttles only | No per-user in-flight AI/export caps |
| Celery | `generate_layout_async` | No reserve/settle |

---

## 2. Control flow (UI → persist)

```
Client (Idempotency-Key)
  → AI view (@throttle + @check_ai_quota)
      → endpoint window (cache, identity)
      → concurrency slot (cache)
      → check_quota (requests / opaque credits / tokens / images / budget)
      → reserve_credits (SELECT FOR UPDATE + AICreditLedgerEntry)
      → view body (provider call)
      → settle_credits (2xx) | refund/cancel (4xx/5xx/timeout)
  → AIUsageRecord + quota counters
```

Export path: size gate → export concurrency slot → SVG/PDF → release slot.

Manual edit/save/reopen is **not** on this path; provider outage returns 503 and **refunds** reserved credits — canvas remains editable.

---

## 3. Public contract & failure taxonomy

| Code | HTTP | Meaning |
| --- | --- | --- |
| `quota_exceeded` | 429 + `Retry-After` | Credits / budget / request limit |
| `rate_limited` | 429 | Endpoint window |
| `concurrency_exceeded` | 429 | In-flight job cap |
| `duplicate_request` | 409 | Settled idempotency key replay |
| `payload_too_large` | 413 | Export design over size cap |
| `quota_check_failed` | 429 | Fail-closed when enforce=True |

Client-visible usage fields: `credits_remaining`, `credits_limit`, `credits_this_request`, `period_end`.  
**Never** expose provider USD rates, Stripe secrets, or auth tokens.

---

## 4. Ops limits (defaults)

| Limit | Setting / constant | Default |
| --- | --- | --- |
| Concurrent AI | `ABUSE_MAX_CONCURRENT_AI` | 2 |
| Concurrent export | `ABUSE_MAX_CONCURRENT_EXPORT` | 2 |
| Export design bytes | `ABUSE_MAX_EXPORT_DESIGN_BYTES` | 5 MiB |
| AI endpoint | `ENDPOINT_LIMITS['ai']` | 30 / 60s |
| Trusted proxies | `TRUSTED_PROXY_IPS` | loopback + RFC1918 |
| Plan credits | `PLAN_MONTHLY_CREDITS` | free 100 / pro 2000 / … |

---

## 5. Abuse scenarios (tests)

See `subscriptions/test_abuse_limits.py`:

- Concurrent reserves cannot overspend credits  
- Idempotent reserve/settle — no double debit  
- Refund / cancel on failure & 503  
- Decorator 429 + Retry-After, no `$` leak  
- Other account cannot read owner quota (403/404)  
- Spoofed XFF ignored unless `REMOTE_ADDR` is trusted proxy  
- `ABUSE_LIMITS_ENFORCE=False` soft-allows  

---

## 6. Rollback

1. Set `ABUSE_LIMITS_ENFORCE=False` (soft-allow; logging only for denials).  
2. Optional: revert migration `0005_aicreditledger_and_credits` only if unused (keeps ledger history otherwise).  
3. Throttles / export size checks remain independently useful.

---

## 7. Privacy / security impact

- Stops credit overspend races via row locks + ledger uniqueness.  
- Closes XFF spoofing for IP-based blocks when peer is not a trusted proxy.  
- Removes public USD price leakage from quota serializers / estimate / pricing list.  
- Auth secrets remain server-side; clients only see opaque credits.
