"""Behavioral contract tests for linked, editable campaign variants."""
import copy
import json
from pathlib import Path

import pytest
from django.contrib.auth.models import User
from django.test import override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.models import CampaignVariant, CampaignVariantSet, Project


def client_for(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(user).access_token}")
    return client


@pytest.fixture
def source_data():
    data = json.loads((Path(__file__).parent / "fixtures" / "responsive_variant.json").read_text(encoding="utf-8"))
    data["vector_paths"] = [{"id": "vector-kept", "points": [{"x": 1, "y": 2}]}]
    return data


@pytest.mark.django_db
def test_shared_copy_updates_source_and_variants_without_erasing_layout_edits(source_data):
    owner = User.objects.create_user("campaign_owner", password="Pass1234!")
    source = Project.objects.create(user=owner, name="Launch", project_type="graphic", design_data=source_data, canvas_width=1920, canvas_height=1080)
    api = client_for(owner)

    created = api.post(f"/api/v1/projects/resize/{source.id}/", {
        "formats": ["facebook_cover"], "strategy": "smart", "create_copies": True, "create_campaign": True,
    }, format="json")
    assert created.status_code == 200, created.data
    campaign_id = created.data["campaign"]["id"]
    assert len(created.data["campaign"]["shared_copies"]) == 1
    copy_entry = next(iter(CampaignVariantSet.objects.get(pk=campaign_id).shared_copy_map.values()))
    assert "text" not in copy_entry and copy_entry["source_text_sha256"]
    link = CampaignVariant.objects.get(campaign_id=campaign_id, is_source=False)
    variant = link.project
    original_variant = copy.deepcopy(variant.design_data)
    text_node = next(item for item in variant.design_data["objects"] if item.get("campaign_shared_copy_id"))
    text_node["fill"] = "#7c3aed"
    text_node["left"] = 73
    variant.design_data["format_specific_edit"] = {"keep": True}
    variant.content_revision += 1
    variant.save(update_fields=["design_data", "content_revision", "updated_at"])

    group = api.get(f"/api/v1/projects/{source.id}/campaign-variants/")
    assert group.status_code == 200
    campaign = group.data["campaigns"][0]
    copy_id = campaign["shared_copies"][0]["id"]
    revisions = {str(member["project_id"]): member["content_revision"] for member in campaign["variants"]}
    updated = api.post(f"/api/v1/projects/campaign-variants/{campaign_id}/shared-copy/", {
        "copy_id": copy_id, "text": "New launch offer", "expected_revisions": revisions,
    }, format="json")

    assert updated.status_code == 200, updated.data
    source.refresh_from_db(); variant.refresh_from_db()
    assert source.design_data["objects"][2]["text"] == "New launch offer"
    changed = next(item for item in variant.design_data["objects"] if item.get("campaign_shared_copy_id"))
    assert changed["text"] == "New launch offer"
    assert changed["fill"] == "#7c3aed" and changed["left"] == 73
    assert variant.design_data["format_specific_edit"] == {"keep": True}
    assert variant.design_data["vector_paths"] == source_data["vector_paths"]
    assert variant.design_data["custom_metadata"] == original_variant["custom_metadata"]
    assert source.versions.count() == 1 and variant.versions.count() == 1

    # A replay with old revisions is rejected and changes no design document.
    replay = api.post(f"/api/v1/projects/campaign-variants/{campaign_id}/shared-copy/", {
        "copy_id": copy_id, "text": "Conflicting text", "expected_revisions": revisions,
    }, format="json")
    assert replay.status_code == 409
    source.refresh_from_db(); variant.refresh_from_db()
    assert source.design_data["objects"][2]["text"] == "New launch offer"
    assert next(item for item in variant.design_data["objects"] if item.get("campaign_shared_copy_id"))["text"] == "New launch offer"


@pytest.mark.django_db
def test_other_account_cannot_read_or_update_campaign(source_data):
    owner = User.objects.create_user("campaign_private_owner", password="Pass1234!")
    other = User.objects.create_user("campaign_private_other", password="Pass1234!")
    source = Project.objects.create(user=owner, name="Private campaign", project_type="graphic", design_data=source_data, canvas_width=1920, canvas_height=1080)
    created = client_for(owner).post(f"/api/v1/projects/resize/{source.id}/", {
        "formats": ["facebook_cover"], "create_campaign": True,
    }, format="json")
    assert created.status_code == 200
    campaign_id = created.data["campaign"]["id"]
    assert client_for(other).get(f"/api/v1/projects/{source.id}/campaign-variants/").status_code == 404
    denied = client_for(other).post(f"/api/v1/projects/campaign-variants/{campaign_id}/shared-copy/", {
        "copy_id": next(iter(CampaignVariantSet.objects.get(pk=campaign_id).shared_copy_map)),
        "text": "Unauthorized", "expected_revisions": {str(source.id): source.content_revision},
    }, format="json")
    assert denied.status_code == 404
    source.refresh_from_db()
    assert source.design_data == source_data


@pytest.mark.django_db
def test_missing_linked_layer_and_bad_payload_fail_without_partial_updates(source_data):
    owner = User.objects.create_user("campaign_stale_owner", password="Pass1234!")
    source = Project.objects.create(user=owner, name="Stale campaign", project_type="graphic", design_data=source_data, canvas_width=1920, canvas_height=1080)
    api = client_for(owner)
    created = api.post(f"/api/v1/projects/resize/{source.id}/", {"formats": ["facebook_cover"], "create_campaign": True}, format="json")
    campaign_id = created.data["campaign"]["id"]
    campaign = CampaignVariantSet.objects.get(pk=campaign_id)
    link = CampaignVariant.objects.get(campaign=campaign, is_source=False)
    link.project.design_data["objects"] = [obj for obj in link.project.design_data["objects"] if not obj.get("campaign_shared_copy_id")]
    link.project.content_revision += 1
    link.project.save(update_fields=["design_data", "content_revision", "updated_at"])
    current = api.get(f"/api/v1/projects/{source.id}/campaign-variants/").data["campaigns"][0]
    revisions = {str(member["project_id"]): member["content_revision"] for member in current["variants"]}
    before = copy.deepcopy(source.design_data)
    missing = api.post(f"/api/v1/projects/campaign-variants/{campaign_id}/shared-copy/", {
        "copy_id": next(iter(campaign.shared_copy_map)), "text": "Do not partially update", "expected_revisions": revisions,
    }, format="json")
    assert missing.status_code == 409
    source.refresh_from_db()
    assert source.design_data == before

    malformed = api.post(f"/api/v1/projects/campaign-variants/{campaign_id}/shared-copy/", {
        "copy_id": "", "text": {"unexpected": "object"}, "expected_revisions": [],
    }, format="json")
    assert malformed.status_code == 400


@pytest.mark.django_db
def test_campaign_create_idempotency_key_returns_same_group_and_never_duplicates(source_data):
    owner = User.objects.create_user("campaign_retry_owner", password="Pass1234!")
    source = Project.objects.create(user=owner, name="Retry campaign", project_type="graphic", design_data=source_data, canvas_width=1920, canvas_height=1080)
    api = client_for(owner)
    payload = {"formats": ["facebook_cover"], "create_campaign": True, "idempotency_key": "ded71c52-4ed7-4c8a-8428-195878ce6805"}
    first = api.post(f"/api/v1/projects/resize/{source.id}/", payload, format="json")
    second = api.post(f"/api/v1/projects/resize/{source.id}/", payload, format="json")
    assert first.status_code == second.status_code == 200
    assert second.data["idempotent_replay"] is True
    assert first.data["campaign"]["id"] == second.data["campaign"]["id"]
    assert Project.objects.filter(user=owner).count() == 2
    assert CampaignVariantSet.objects.filter(owner=owner, source_project=source).count() == 1

    invalid = api.post(f"/api/v1/projects/resize/{source.id}/", {
        **payload, "idempotency_key": "not-a-uuid",
    }, format="json")
    assert invalid.status_code == 400


@pytest.mark.django_db
def test_campaign_feature_flag_disables_linked_creation_without_changing_legacy_resize(source_data):
    owner = User.objects.create_user("campaign_flag_owner", password="Pass1234!")
    source = Project.objects.create(user=owner, name="Feature flag", project_type="graphic", design_data=source_data, canvas_width=1920, canvas_height=1080)
    api = client_for(owner)
    with override_settings(CAMPAIGN_VARIANTS_ENABLED=False):
        presets = api.get("/api/v1/projects/resize/presets/")
        assert presets.status_code == 200 and presets.data["campaign_variants_enabled"] is False
        disabled = api.post(f"/api/v1/projects/resize/{source.id}/", {
            "formats": ["facebook_cover"], "create_campaign": True,
        }, format="json")
        assert disabled.status_code == 503
        assert Project.objects.filter(user=owner).count() == 1

        # The old resize contract remains available without campaign linking.
        legacy = api.post(f"/api/v1/projects/resize/{source.id}/", {
            "formats": ["facebook_cover"], "create_copies": True,
        }, format="json")
        assert legacy.status_code == 200 and legacy.data["campaign"] is None
        assert len(legacy.data["created_projects"]) == 1
