"""Local webhook consumer harness: verify signature, freshness and replay ID."""
import json
import sys

from notifications.webhook_security import verify_webhook_v1


def consume(headers, body, secret, seen_delivery_ids):
    if not verify_webhook_v1(headers, body, secret, seen_delivery_ids):
        return {"accepted": False, "error": "invalid_signature_or_replay"}
    try:
        payload = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {"accepted": False, "error": "invalid_json"}
    return {"accepted": True, "delivery_id": headers["X-Webhook-Delivery"], "payload": payload}


if __name__ == "__main__":  # small CLI for manual fixture use
    sys.stderr.write("Import consume() and pass the exact request headers/body; no secrets are read from arguments.\n")
    raise SystemExit(2)
