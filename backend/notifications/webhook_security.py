"""Versioned signing helpers for outbound webhook consumers and local harnesses."""
import hashlib
import hmac
import time


def signature_v1(secret, timestamp, delivery_id, event_type, body):
    material = b".".join((
        str(timestamp).encode(), str(delivery_id).encode(), str(event_type).encode(), body,
    ))
    digest = hmac.new(secret.encode(), material, hashlib.sha256).hexdigest()
    return f"v1={digest}"


def verify_webhook_v1(headers, body, secret, seen_delivery_ids=None, now=None, tolerance_seconds=300):
    """Verify signature freshness and reject a repeated delivery id."""
    timestamp = headers.get("X-Webhook-Timestamp", "")
    delivery_id = headers.get("X-Webhook-Delivery", "")
    event_type = headers.get("X-Webhook-Event", "")
    supplied = headers.get("X-Webhook-Signature-V1", "")
    try:
        timestamp_value = int(timestamp)
    except (TypeError, ValueError):
        return False
    if not delivery_id or not event_type or abs((now or time.time()) - timestamp_value) > tolerance_seconds:
        return False
    expected = signature_v1(secret, timestamp, delivery_id, event_type, body)
    if not hmac.compare_digest(expected, supplied):
        return False
    if seen_delivery_ids is not None:
        if delivery_id in seen_delivery_ids:
            return False
        seen_delivery_ids.add(delivery_id)
    return True
