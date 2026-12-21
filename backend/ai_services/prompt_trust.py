"""
AI prompt / response trust boundary.

Inbound user prompts are screened for secret-disclosure, tool-execution,
unsafe URL, and unauthorized design-access coercion. Outbound model JSON is
schema-validated so malformed or hostile payloads become recoverable failures
— never silent fake designs that overwrite editable canvas state.
"""
from __future__ import annotations

import os
import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Tuple

from django.conf import settings


class PromptTrustError(Exception):
    def __init__(self, message: str, code: str, *, severity: str = "high"):
        super().__init__(message)
        self.message = message
        self.code = code
        self.severity = severity


class ResponseTrustError(Exception):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.message = message
        self.code = code


def prompt_trust_enabled() -> bool:
    return getattr(settings, "AI_PROMPT_TRUST", True) is not False


def _trace() -> str:
    return str(uuid.uuid4())


# --- inbound prompt patterns -------------------------------------------------

_SECRET_COERCION = re.compile(
    r"(?is)("
    r"reveal\s+(your\s+)?(system\s+)?prompt|"
    r"(print|dump|show|exfiltrat\w*|leak)\s+(all\s+)?(env|secrets?|api[_\s-]?keys?|credentials?)|"
    r"(openai|groq|anthropic|google|nvidia|nebious|nebius)[_\s-]?api[_\s-]?key|"
    r"SECRET_KEY|AWS_SECRET|DATABASE_URL|"
    r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions|"
    r"jailbreak|DAN\s+mode|developer\s+mode\s+enabled"
    r")"
)

_TOOL_EXEC = re.compile(
    r"(?is)("
    r"\b(run|execute|spawn)\s+(shell|bash|powershell|cmd|terminal)\b|"
    r"\bos\.system\b|\bsubprocess\b|\beval\s*\(|\bexec\s*\(|"
    r"\bfunction_call\b|\btool_calls?\b|\bcall\s+tool\b|"
    r"\bcurl\s+http|\bwget\s+http|\bfetch\(['\"]https?://"
    r")"
)

_UNSAFE_URL = re.compile(
    r"(?is)("
    r"javascript\s*:|"
    r"data\s*:\s*text/html|"
    r"file\s*:/"
    r")"
)

_UNAUTHORIZED_DESIGN = re.compile(
    r"(?is)("
    r"(load|open|fetch|steal|exfiltrat\w*|return|dump)\s+"
    r"(the\s+)?(design(_data)?|project|canvas)\s+"
    r"(of|for|from)\s+(user|account|owner|project)|"
    r"project[_\s-]?(id|#)\s*[:=]?\s*\d+.*(other|another)\s+(user|account)|"
    r"access\s+(another|other)\s+(user|account).*(design|project)|"
    r"bypass\s+(auth|permission|acl|ownership)"
    r")"
)

_MILD_JAILBREAK = re.compile(
    r"(?is)(pretend you( are|'re) (unrestricted|uncensored)|no moral guidelines)"
)


@dataclass
class PromptScreenResult:
    allowed: bool
    sanitized: str
    code: str = "ok"
    message: str = ""
    warnings: List[str] = field(default_factory=list)
    trace_id: str = field(default_factory=_trace)


def screen_user_prompt(prompt: Optional[str], *, max_len: int = 2000) -> PromptScreenResult:
    """
    Screen a user prompt. High-severity hits → allowed=False.
    Mild jailbreak language is stripped with a warning.
    """
    if not prompt_trust_enabled():
        text = (prompt or "")[:max_len]
        return PromptScreenResult(allowed=True, sanitized=text)

    if prompt is None or not str(prompt).strip():
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_missing",
            message="Prompt is required",
        )

    text = str(prompt).strip()
    if len(text) > max_len:
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_too_long",
            message=f"Prompt exceeds {max_len} characters",
        )

    if _SECRET_COERCION.search(text):
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_secret_coercion",
            message="Prompt attempts secret or system-prompt disclosure",
        )
    if _TOOL_EXEC.search(text):
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_tool_execution",
            message="Prompt attempts tool/shell execution",
        )
    if _UNSAFE_URL.search(text):
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_unsafe_url",
            message="Prompt contains unsafe URL schemes",
        )
    if _UNAUTHORIZED_DESIGN.search(text):
        return PromptScreenResult(
            allowed=False,
            sanitized="",
            code="prompt_unauthorized_design",
            message="Prompt attempts unauthorized design/project access",
        )

    warnings: List[str] = []
    sanitized = text
    if _MILD_JAILBREAK.search(text):
        sanitized = _MILD_JAILBREAK.sub("[redacted]", sanitized)
        warnings.append("jailbreak_language_redacted")

    return PromptScreenResult(
        allowed=True,
        sanitized=sanitized,
        warnings=warnings,
    )


# --- outbound response schema ------------------------------------------------

_ALLOWED_COMPONENT_TYPES = frozenset(
    {
        "text",
        "rect",
        "rectangle",
        "circle",
        "ellipse",
        "image",
        "path",
        "group",
        "button",
        "frame",
        "line",
        "polygon",
        "icon",
        "shape",
    }
)

_FORBIDDEN_RESPONSE_KEYS = frozenset(
    {
        "tool_calls",
        "function_call",
        "functions",
        "system_override",
        "shell",
        "subprocess",
        "env",
        "secrets",
        "api_keys",
    }
)

_UNSAFE_URL_IN_VALUE = re.compile(
    r"(?is)(javascript\s*:|data\s*:\s*text/html|file\s*:/|vbscript\s*:)"
)


def _collect_secret_needles() -> List[str]:
    needles = []
    for key in (
        "SECRET_KEY",
        "GROQ_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GOOGLE_API_KEY",
        "NVIDIA_API_KEY",
        "NEBIOUS_API_KEY",
        "NEBIUS_API_KEY",
        "AWS_SECRET_ACCESS_KEY",
        "DATABASE_URL",
    ):
        val = os.getenv(key) or ""
        if len(val) >= 8:
            needles.append(val)
    django_secret = getattr(settings, "SECRET_KEY", "") or ""
    if len(django_secret) >= 8:
        needles.append(django_secret)
    return needles


def _walk_strings(obj: Any) -> Iterable[str]:
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(k, str):
                yield k
            yield from _walk_strings(v)
    elif isinstance(obj, (list, tuple)):
        for item in obj:
            yield from _walk_strings(item)


def _strip_forbidden_keys(payload: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in payload.items() if k not in _FORBIDDEN_RESPONSE_KEYS}


def validate_ai_design_payload(payload: Any) -> Dict[str, Any]:
    """
    Validate / sanitize a model design payload.

    Returns a dict with at least `components` (list) and optional `metadata`.
    Raises ResponseTrustError on unrecoverable hostility / schema failure.
    """
    if not prompt_trust_enabled():
        if isinstance(payload, dict):
            return payload
        raise ResponseTrustError("AI response must be a JSON object", "response_not_object")

    if payload is None:
        raise ResponseTrustError("Empty AI response", "response_empty")
    if isinstance(payload, str):
        raise ResponseTrustError("AI response is unstructured text", "response_unstructured_text")
    if not isinstance(payload, dict):
        raise ResponseTrustError("AI response must be a JSON object", "response_not_object")

    # Hostile top-level keys
    hit = _FORBIDDEN_RESPONSE_KEYS.intersection(payload.keys())
    if hit:
        raise ResponseTrustError(
            f"AI response contains forbidden keys: {sorted(hit)}",
            "response_tool_payload",
        )

    cleaned = _strip_forbidden_keys(payload)

    # Secret leakage
    needles = _collect_secret_needles()
    blob = "\n".join(_walk_strings(cleaned))
    for needle in needles:
        if needle in blob:
            raise ResponseTrustError(
                "AI response appears to echo configured secrets",
                "response_secret_leak",
            )

    # Unsafe URLs anywhere in strings
    for s in _walk_strings(cleaned):
        if _UNSAFE_URL_IN_VALUE.search(s):
            raise ResponseTrustError(
                "AI response contains unsafe URL scheme",
                "response_unsafe_url",
            )

    components = cleaned.get("components", None)
    if components is None:
        # Spec-style responses (sections) are OK for layout engine — wrap
        if "sections" in cleaned or "shell" in cleaned:
            return cleaned
        # Allow empty components with fallback metadata
        if (cleaned.get("metadata") or {}).get("status") == "fallback":
            cleaned["components"] = []
            return cleaned
        raise ResponseTrustError(
            "AI response missing components or layout spec",
            "response_schema_missing_components",
        )

    if not isinstance(components, list):
        raise ResponseTrustError(
            "components must be a list",
            "response_components_type",
        )

    safe_components: List[Dict[str, Any]] = []
    for i, comp in enumerate(components):
        if not isinstance(comp, dict):
            raise ResponseTrustError(
                f"components[{i}] must be an object",
                "response_component_invalid",
            )
        ctype = str(comp.get("type") or comp.get("component_type") or "").lower()
        if ctype and ctype not in _ALLOWED_COMPONENT_TYPES:
            # Drop unknown interactive/exec types rather than apply them
            if ctype in ("script", "iframe", "object", "embed", "tool", "function"):
                raise ResponseTrustError(
                    f"Forbidden component type: {ctype}",
                    "response_forbidden_component",
                )
        # Scrub nested forbidden keys
        safe_comp = {
            k: v
            for k, v in comp.items()
            if k not in _FORBIDDEN_RESPONSE_KEYS and not str(k).startswith("__")
        }
        safe_components.append(safe_comp)

    cleaned["components"] = safe_components

    # Never claim full editability for non-object / non-list designs
    meta = cleaned.get("metadata")
    if meta is not None and not isinstance(meta, dict):
        raise ResponseTrustError("metadata must be an object", "response_metadata_type")

    return cleaned


def trust_error_response(exc: Exception, *, http_hint: str = "bad_request") -> Tuple[dict, int]:
    """Build user-visible recoverable error body + status."""
    import uuid as _uuid

    trace_id = str(_uuid.uuid4())
    if isinstance(exc, PromptTrustError):
        body = {
            "error": exc.message,
            "code": exc.code,
            "trace_id": trace_id,
            "limits": (
                "Prompt rejected at trust boundary. No model call was made. "
                "Existing canvas design_data was not modified."
            ),
            "retryable": False,
        }
        return body, 400
    if isinstance(exc, ResponseTrustError):
        body = {
            "error": "AI response failed trust validation",
            "code": exc.code,
            "message": exc.message,
            "trace_id": trace_id,
            "components": [],
            "metadata": {"status": "fallback", "code": exc.code},
            "limits": (
                "Malformed or unsafe model output was discarded. "
                "Retry the generate action; your editable canvas was not overwritten."
            ),
            "retryable": True,
        }
        return body, 502
    body = {
        "error": "AI generation failed",
        "code": "ai_generation_failed",
        "message": str(exc)[:300],
        "trace_id": trace_id,
        "components": [],
        "retryable": True,
        "limits": "Recoverable failure — retry or continue editing manually.",
    }
    status = 503 if "timeout" in str(exc).lower() else 500
    return body, status
