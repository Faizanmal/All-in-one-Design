"""Consumer-facing plugin boundary contract tests."""
import pytest
from pathlib import Path
import yaml
from rest_framework.test import APIClient

from accounts.models import User
from .models import Plugin, PluginInstallation
from .public_contract import validate_plugin_intent


def test_openapi_contract_keeps_public_plugin_paths_and_stable_plugin_fields():
    contract_path = Path(__file__).parents[2] / "docs" / "public-api-openapi.yaml"
    contract = yaml.safe_load(contract_path.read_text(encoding="utf-8"))
    assert contract["openapi"].startswith("3.")
    assert "/plugins/" in contract["paths"]
    assert "/installations/{installationId}/execute/" in contract["paths"]
    plugin_fields = contract["components"]["schemas"]["Plugin"]["properties"]
    assert {"id", "name", "slug", "current_version", "status", "permissions"} <= set(plugin_fields)
    list_schema = contract["paths"]["/plugins/"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert list_schema["required"] == ["count", "results"]
    assert contract["components"]["schemas"]["Unavailable"]["properties"]["code"]["enum"] == [
        "plugin_runtime_unavailable"
    ]


@pytest.fixture
def plugin_clients(db):
    owner = User.objects.create_user(username="plugin-owner", password="test-pass")
    other = User.objects.create_user(username="plugin-other", password="test-pass")
    plugin = Plugin.objects.create(
        developer=owner, name="Contract plugin", slug="contract-plugin",
        description="Contract fixture", current_version="1.0.0", permissions=["read_project"],
    )
    installation = PluginInstallation.objects.create(user=owner, plugin=plugin)
    owner_client, other_client = APIClient(), APIClient()
    owner_client.force_authenticate(owner)
    other_client.force_authenticate(other)
    return plugin, installation, owner_client, other_client


@pytest.mark.django_db
def test_public_plugin_execution_contract_is_explicit_and_non_mutating(plugin_clients):
    _, installation, owner, _ = plugin_clients
    endpoint = f"/api/v1/plugins/installations/{installation.pk}/execute/"
    rejected = owner.post(endpoint, {"function": "../../admin", "args": {}}, format="json")
    unavailable = owner.post(endpoint, {"function": "main", "args": {}}, format="json")
    assert rejected.status_code == 400
    assert rejected.data["error"] == "Invalid plugin function name"
    assert unavailable.status_code == 501
    assert unavailable.data["code"] == "plugin_runtime_unavailable"
    assert installation.plugin.installations.count() == 1


@pytest.mark.django_db
def test_plugin_scope_escalation_and_malicious_event_intents_fail_closed(plugin_clients):
    _, installation, owner, _ = plugin_clients
    execute = f"/api/v1/plugins/installations/{installation.pk}/execute/"
    escalated = owner.post(execute, {
        "function": "main", "args": {}, "permissions": ["write_project", "access_network"],
    }, format="json")
    event = owner.post(
        f"/api/v1/plugins/installations/{installation.pk}/trigger-event/",
        {"event": "project.delete_all", "data": {"all": True}}, format="json",
    )
    assert escalated.status_code == 400
    assert "cannot be supplied" in escalated.data["error"]
    assert event.status_code == 400
    assert event.data["error"] == "Unsupported plugin event"


@pytest.mark.django_db
def test_plugin_installation_is_not_visible_or_executable_by_another_account(plugin_clients):
    _, installation, _, other = plugin_clients
    response = other.post(
        f"/api/v1/plugins/installations/{installation.pk}/execute/",
        {"function": "main", "args": {}}, format="json",
    )
    assert response.status_code == 404


@pytest.mark.parametrize("payload", [None, [], {"args": []}, {"function": "x" * 65},
                                      {"function": "main", "args": {"x": "z" * 66000}}])
def test_plugin_intent_contract_rejects_corrupt_or_oversized_inputs(payload):
    assert validate_plugin_intent(payload)

