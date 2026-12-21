"""Behavior tests for outbound webhook signatures and consumer replay handling."""
import json
import hashlib
import hmac
import time
from unittest.mock import Mock, patch

import pytest
import requests
from celery.exceptions import Retry
from django.contrib.auth import get_user_model

from notifications.webhook_harness import consume
from notifications.webhook_security import signature_v1
from notifications.models import Webhook
from notifications.tasks import send_webhook


def signed_headers(secret, body, delivery="delivery-123", event="project.updated", timestamp=None):
    timestamp = str(timestamp if timestamp is not None else int(time.time()))
    return {
        "X-Webhook-Timestamp": timestamp,
        "X-Webhook-Delivery": delivery,
        "X-Webhook-Event": event,
        "X-Webhook-Signature-V1": signature_v1(secret, timestamp, delivery, event, body),
    }


def test_webhook_consumer_accepts_valid_delivery_then_rejects_replay():
    secret = "local-contract-secret"
    body = json.dumps({"project_id": 42}, separators=(",", ":")).encode()
    headers = signed_headers(secret, body)
    seen = set()
    first = consume(headers, body, secret, seen)
    replay = consume(headers, body, secret, seen)
    assert first == {"accepted": True, "delivery_id": "delivery-123", "payload": {"project_id": 42}}
    assert replay == {"accepted": False, "error": "invalid_signature_or_replay"}


@pytest.mark.parametrize("mutate", ["body", "event", "signature", "timestamp"])
def test_webhook_consumer_rejects_tampered_or_expired_signatures(mutate):
    secret = "local-contract-secret"
    body = b'{"ok":true}'
    headers = signed_headers(secret, body)
    if mutate == "body":
        body = b'{"ok":false}'
    elif mutate == "event":
        headers["X-Webhook-Event"] = "project.deleted"
    elif mutate == "signature":
        headers["X-Webhook-Signature-V1"] = "v1=bad"
    elif mutate == "timestamp":
        headers["X-Webhook-Timestamp"] = str(int(time.time()) - 900)
    seen = set()
    assert consume(headers, body, secret, seen)["accepted"] is False
    assert seen == set()


def test_webhook_consumer_rejects_malformed_json_after_verification():
    secret = "local-contract-secret"
    body = b"not-json"
    result = consume(signed_headers(secret, body), body, secret, set())
    assert result == {"accepted": False, "error": "invalid_json"}


@pytest.mark.django_db
def test_real_delivery_task_emits_backward_compatible_and_replay_safe_signatures():
    user = get_user_model().objects.create_user(username="webhook-consumer", password="test-pass")
    secret = "delivery-contract-secret"
    webhook = Webhook.objects.create(
        user=user, name="Contract", url="https://receiver.example.test/hook",
        events=["project.updated"], secret_key=secret,
    )
    response = Mock(status_code=200, text="ok")
    with patch("notifications.tasks.requests.post", return_value=response) as post:
        result = send_webhook.apply(
            args=[webhook.pk, "project.updated", {"project_id": 9}], throw=True
        ).get()
    request = post.call_args.kwargs
    headers, body = request["headers"], request["data"]
    assert result["status"] == "success"
    assert request["timeout"] == 30
    legacy = hmac.new(secret.encode(), json.dumps({"project_id": 9}).encode(), hashlib.sha256).hexdigest()
    assert headers["X-Webhook-Signature"] == f"sha256={legacy}"
    assert consume(headers, body, secret, set())["accepted"] is True


@pytest.mark.django_db
def test_timeout_retry_reuses_delivery_id_so_receiver_can_dedupe():
    from notifications.models import WebhookDelivery

    user = get_user_model().objects.create_user(username="webhook-timeout", password="test-pass")
    webhook = Webhook.objects.create(
        user=user, name="Retry contract", url="https://receiver.example.test/hook",
        events=["project.updated"], secret_key="retry-secret",
    )
    response = Mock(status_code=200, text="ok")
    payload = {"project_id": 10}
    with patch("notifications.tasks.requests.post", side_effect=requests.Timeout("test timeout")) as first_post:
        with pytest.raises(Retry) as retry:
            send_webhook.apply(args=[webhook.pk, "project.updated", payload], throw=True)
    first_delivery_id = first_post.call_args.kwargs["headers"]["X-Webhook-Delivery"]
    retry_args = retry.value.sig.args
    assert str(retry_args[3]) == first_delivery_id
    with patch("notifications.tasks.requests.post", return_value=response) as retry_post:
        result = send_webhook.apply(args=retry_args, throw=True).get()
    retry_delivery_id = retry_post.call_args.kwargs["headers"]["X-Webhook-Delivery"]
    assert result["status"] == "success"
    assert first_delivery_id == retry_delivery_id
    assert WebhookDelivery.objects.filter(webhook=webhook).count() == 1
