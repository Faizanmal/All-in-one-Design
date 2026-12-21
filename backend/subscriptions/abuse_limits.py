"""
Ops / abuse limits and trusted-proxy client IP helpers.

Layered limits (identity, IP, plan, endpoint, provider) are applied via
QuotaService + middleware + DRF throttles. This module centralizes numeric
caps and safe IP extraction so spoofed X-Forwarded-For cannot bypass limits
unless the proxy is trusted.
"""
from __future__ import annotations

import ipaddress
from typing import Optional

from django.conf import settings


def abuse_limits_enabled() -> bool:
    return getattr(settings, "ABUSE_LIMITS_ENFORCE", True) is not False


# Credit units (opaque to clients — not USD)
CREDIT_COSTS = {
    "layout_generation": 10,
    "logo_generation": 8,
    "color_palette": 2,
    "font_suggestion": 2,
    "design_refinement": 12,
    "image_generation": 20,
    "design_critique": 6,
    "typography_suggestion": 3,
    "layout_optimization": 8,
    "trend_analysis": 5,
    "improvement_suggestions": 8,
    "image_to_design": 15,
    "style_transfer": 12,
    "voice_to_design": 12,
    "export_svg": 1,
    "export_pdf": 2,
    "export_batch": 5,
}

def _setting_int(name: str, default: int) -> int:
    return int(getattr(settings, name, default) or default)


def max_concurrent_ai() -> int:
    return _setting_int("ABUSE_MAX_CONCURRENT_AI", 2)


def max_concurrent_export() -> int:
    return _setting_int("ABUSE_MAX_CONCURRENT_EXPORT", 2)


def max_export_design_bytes() -> int:
    return _setting_int("ABUSE_MAX_EXPORT_DESIGN_BYTES", 5 * 1024 * 1024)


def max_pdf_pages() -> int:
    return _setting_int("ABUSE_MAX_PDF_PAGES", 50)


# Module-level names kept for importers; call sites that need live settings
# should use the functions above (tests use override_settings).
MAX_CONCURRENT_AI = 2
MAX_CONCURRENT_EXPORT = 2
MAX_EXPORT_DESIGN_BYTES = 5 * 1024 * 1024
MAX_PDF_PAGES = 50

# Plan → monthly credit budget (when subscription tier lacks explicit field)
PLAN_MONTHLY_CREDITS = {
    "free": 100,
    "pro": 2000,
    "team": 10000,
    "enterprise": -1,  # unlimited
}

# Endpoint window limits (requests / window_seconds) keyed by scope
ENDPOINT_LIMITS = {
    "ai": {"requests": 30, "window": 60},
    "export": {"requests": 20, "window": 60},
    "upload": {"requests": 40, "window": 60},
    "token": {"requests": 50, "window": 60},
    "default": {"requests": 120, "window": 60},
}


def credits_for(request_type: str) -> int:
    return int(CREDIT_COSTS.get(request_type, 5))


def _parse_networks(values) -> list:
    nets = []
    for raw in values or []:
        raw = (raw or "").strip()
        if not raw:
            continue
        try:
            nets.append(ipaddress.ip_network(raw, strict=False))
        except ValueError:
            continue
    return nets


def trusted_proxy_networks():
    configured = getattr(settings, "TRUSTED_PROXY_IPS", None)
    if configured is None:
        # Safe defaults for local / docker bridge; production must set TRUSTED_PROXY_IPS
        configured = ["127.0.0.1/32", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]
    if isinstance(configured, str):
        configured = [p.strip() for p in configured.split(",") if p.strip()]
    return _parse_networks(configured)


def get_client_ip(request) -> str:
    """
    Resolve client IP with correct proxy trust.

    - If REMOTE_ADDR is a trusted proxy, take the *rightmost-untrusted* /
      leftmost client from X-Forwarded-For (first public hop).
    - Otherwise ignore X-Forwarded-For (prevents spoofing).
    """
    remote = (request.META.get("REMOTE_ADDR") or "0.0.0.0").strip()
    try:
        remote_ip = ipaddress.ip_address(remote)
    except ValueError:
        return "0.0.0.0"

    trusted = trusted_proxy_networks()
    is_trusted = any(remote_ip in net for net in trusted)

    forwarded = request.META.get("HTTP_X_FORWARDED_FOR") or ""
    if is_trusted and forwarded:
        # Prefer first (leftmost) address as original client when proxy is trusted
        candidate = forwarded.split(",")[0].strip()
        try:
            ipaddress.ip_address(candidate)
            return candidate
        except ValueError:
            pass
    return remote


def retry_after_seconds(scope: str = "default") -> int:
    limits = ENDPOINT_LIMITS.get(scope, ENDPOINT_LIMITS["default"])
    return int(limits.get("window", 60))
