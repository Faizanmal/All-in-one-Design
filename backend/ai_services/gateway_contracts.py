"""Versioned provider contracts and conservative retry/fallback policy.

Provider adapters must opt into retrying by declaring that a request was not
dispatched, or by supporting idempotency keys. Unknown transport errors are
treated as potentially billable and are never retried or failed over.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Iterable, Mapping


CONTRACT_VERSION = "1.0.0"
STRUCTURED_DESIGN_JSON = "structured-design-json-v1"


@dataclass(frozen=True)
class ProviderCapability:
    name: str
    contract: str
    supports_json_mode: bool
    supports_idempotency: bool = False


PROVIDER_CAPABILITIES: Mapping[str, ProviderCapability] = {
    name: ProviderCapability(name, STRUCTURED_DESIGN_JSON, True, False)
    for name in ("Groq", "Nvidia", "Gemini", "Nebious", "OpenAI", "Anthropic")
}


class GatewayProviderFault(Exception):
    """Provider failure with explicit billing and dispatch semantics."""

    def __init__(self, message: str, *, not_dispatched: bool = False,
                 retryable: bool = False, code: str = "provider_error"):
        super().__init__(message)
        self.not_dispatched = bool(not_dispatched)
        self.retryable = bool(retryable)
        self.code = code

    @property
    def retry_safe(self) -> bool:
        return self.not_dispatched and self.retryable


class GatewayExhaustedError(Exception):
    def __init__(self, message: str, *, code: str = "provider_unavailable"):
        super().__init__(message)
        self.code = code


def execute_provider_plan(
    providers: Iterable[tuple[str, str, Callable[[], Any]]],
    *,
    max_attempts_per_provider: int = 2,
) -> tuple[str, Any]:
    """Execute bounded attempts, advancing only after a proven no-dispatch fault.

    All entries must implement the same registered semantic contract. This
    gateway operation is read-only generation; providers never execute tools.
    """
    attempts = max(1, min(int(max_attempts_per_provider), 2))
    errors: list[str] = []
    providers = list(providers)
    if any(contract != STRUCTURED_DESIGN_JSON for _, contract, _ in providers):
        raise GatewayExhaustedError("Provider contract mismatch", code="contract_mismatch")
    for name, _contract, invoke in providers:
        for _ in range(attempts):
            try:
                return name, invoke()
            except GatewayProviderFault as exc:
                errors.append(f"{name}:{exc.code}")
                if not exc.retry_safe:
                    raise GatewayExhaustedError(
                        "Provider outcome may be billable; request was not repeated",
                        code="provider_outcome_unknown",
                    ) from exc
            except Exception as exc:
                # SDK/network errors do not reliably say whether request bytes
                # reached a billable endpoint. Fail closed instead of retrying.
                raise GatewayExhaustedError(
                    "Provider outcome is unknown; request was not repeated",
                    code="provider_outcome_unknown",
                ) from exc
        # An explicit not-dispatched result proves no charge and permits same-
        # contract failover. Any other exception stops at the billing boundary.
    raise GatewayExhaustedError(
        "No provider completed the structured generation request: " + ",".join(errors)
    )
