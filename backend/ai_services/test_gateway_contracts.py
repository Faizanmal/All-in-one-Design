"""Replayable provider-fault tests over the real gateway policy."""
import json
from pathlib import Path

import pytest

from .gateway_contracts import (
    CONTRACT_VERSION,
    GatewayExhaustedError,
    GatewayProviderFault,
    PROVIDER_CAPABILITIES,
    STRUCTURED_DESIGN_JSON,
    execute_provider_plan,
)


FIXTURE = Path(__file__).parent / "fixtures" / "gateway_replay.json"


def _replay(case):
    events = iter(case["events"])
    attempts = {"Groq": 0, "OpenAI": 0}

    def provider(name):
        def call():
            attempts[name] += 1
            event = next(events)
            if event == "success":
                return case["expected_result"]
            if event == "safe_unavailable":
                raise GatewayProviderFault(
                    "connection refused before dispatch", not_dispatched=True,
                    retryable=True, code="not_dispatched",
                )
            if event == "ambiguous_timeout":
                raise TimeoutError("read timed out after dispatch")
            if event == "malformed":
                raise ValueError("malformed provider JSON")
            raise AssertionError(f"unknown fixture event: {event}")
        return call

    providers = [
        ("Groq", STRUCTURED_DESIGN_JSON, provider("Groq")),
        ("OpenAI", STRUCTURED_DESIGN_JSON, provider("OpenAI")),
    ]
    try:
        name, result = execute_provider_plan(providers)
        return {"provider": name, "result": result, "attempts": sum(attempts.values())}
    except GatewayExhaustedError as exc:
        return {"code": exc.code, "attempts": sum(attempts.values())}


def test_replayable_provider_fault_corpus():
    corpus = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert corpus["contract_version"] == CONTRACT_VERSION
    for case in corpus["cases"]:
        observed = _replay(case)
        assert observed["attempts"] == case["expected_attempts"], case["name"]
        if "expected_code" in case:
            assert observed["code"] == case["expected_code"], case["name"]
        else:
            assert observed["provider"] == case["expected_provider"], case["name"]
            assert observed["result"] == case["expected_result"], case["name"]


def test_provider_capability_registry_is_uniform_and_explicit():
    assert set(PROVIDER_CAPABILITIES) == {
        "Groq", "Nvidia", "Gemini", "Nebious", "OpenAI", "Anthropic"
    }
    assert all(cap.supports_json_mode for cap in PROVIDER_CAPABILITIES.values())
    assert all(cap.contract == STRUCTURED_DESIGN_JSON for cap in PROVIDER_CAPABILITIES.values())
    assert not any(cap.supports_idempotency for cap in PROVIDER_CAPABILITIES.values())


def test_semantically_incompatible_fallback_is_rejected():
    calls = []
    with pytest.raises(GatewayExhaustedError) as error:
        execute_provider_plan([
            ("Groq", STRUCTURED_DESIGN_JSON, lambda: calls.append("first")),
            ("image-provider", "generated-image-url-v1", lambda: calls.append("second")),
        ])
    assert error.value.code == "contract_mismatch"
    assert calls == []


def test_retry_limit_is_bounded_even_when_caller_requests_more():
    calls = []

    def fail_safely():
        calls.append("attempt")
        raise GatewayProviderFault("not sent", not_dispatched=True, retryable=True)

    with pytest.raises(GatewayExhaustedError):
        execute_provider_plan(
            [("Groq", STRUCTURED_DESIGN_JSON, fail_safely)],
            max_attempts_per_provider=100,
        )
    assert len(calls) == 2
