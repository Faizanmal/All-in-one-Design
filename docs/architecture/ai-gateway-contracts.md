# AI gateway contracts and replay harness

The gateway contract is versioned as `1.0.0` in
`backend/ai_services/gateway_contracts.py`. Registered providers currently
implement the same `structured-design-json-v1` response capability. This
does not mean their transport or billing behavior is interchangeable.

The policy caps attempts at two per provider. It retries and fails over only
after an adapter explicitly reports both `not_dispatched` and `retryable`.
Generic SDK errors, timeouts, malformed JSON, and unknown failures stop the
chain because the request may have reached a billable provider. Current SDK
adapters do not yet emit the explicit pre-dispatch fault, so their ambiguous
exceptions intentionally do not retry. No provider advertises idempotency-key
support. The semantic response contract is identical across the registered
chain; incompatible capabilities are rejected before a call.

Replay the deterministic fault corpus with:

```powershell
cd backend
python -m pytest -p no:django ai_services/test_gateway_contracts.py -q --confcutdir=ai_services -o addopts=
```

The JSON fixture exercises no-dispatch retry, same-contract failover,
ambiguous timeout, malformed output, and the maximum attempt bound. The
existing prompt-trust API tests additionally verify unsafe response rejection
and account-scoped generation history; they require the configured Django
test database.

Rollback consists of reverting `gateway_contracts.py`, the gateway dispatch
change, its replay fixture/tests, and this document. No model or API schema
migration is required. Existing API response contracts remain unchanged.
