"""Behavior tests for editable template clones and responsive variants."""
import copy
import json
import random
from pathlib import Path

import pytest
from django.contrib.auth.models import User
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.magic_resize_service import MagicResizeService
from projects.models import DesignTemplate, Project
from template_marketplace.models import MarketplaceTemplate


def auth_client(user):
    client = APIClient()
    token = RefreshToken.for_user(user).access_token
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return client


@pytest.fixture
def authored_design():
    path = Path(__file__).parent / 'fixtures' / 'responsive_variant.json'
    return json.loads(path.read_text(encoding='utf-8'))


def test_smart_variant_preserves_elements_and_reports_overlap_and_truncation(authored_design):
    source = copy.deepcopy(authored_design)
    service = MagicResizeService()
    result = service.resize(source, 1920, 1080, "facebook_cover", "smart")
    warnings = service.layout_warnings(result, 820, 312)

    assert [item["id"] for item in result["objects"]] == ["box-a", "box-b", "required-copy"]
    assert next(item for item in result["objects"] if item["id"] == "required-copy")["text"] == "Required offer"
    assert result["custom_metadata"] == source["custom_metadata"]
    assert {warning["kind"] for warning in warnings} >= {"truncation", "overlap"}
    assert source == authored_design  # preview is non-mutating


def test_fabric_scale_is_applied_once_without_mutating_dimensions(authored_design):
    authored_design["objects"] = [{"id": "scaled", "type": "rect", "left": 100, "top": 80, "width": 100, "height": 60, "scaleX": 2, "scaleY": 3}]
    result = MagicResizeService().resize(authored_design, 1920, 1080, "presentation_16_9", "smart")
    item = result["objects"][0]
    assert item["width"] == 100 and item["height"] == 60
    assert item["scaleX"] == pytest.approx(2) and item["scaleY"] == pytest.approx(3)


def test_randomized_variants_are_deterministic_and_preserve_required_text():
    rng = random.Random(1844)
    data = {'objects': [
        {'id': f'obj-{i}', 'type': 'textbox' if i % 3 == 0 else 'rect', 'left': rng.randrange(0, 1800),
         'top': rng.randrange(0, 1000), 'width': rng.randrange(10, 180), 'height': rng.randrange(10, 120),
         **({'text': f'Required {i}'} if i % 3 == 0 else {})}
        for i in range(80)
    ], 'required_metadata': {'campaign': 'fall'}}
    original = copy.deepcopy(data)
    service = MagicResizeService()
    first = service.resize(data, 1920, 1080, 'instagram_post', 'smart')
    second = service.resize(data, 1920, 1080, 'instagram_post', 'smart')
    assert first == second
    assert data == original
    assert [obj['id'] for obj in first['objects']] == [obj['id'] for obj in original['objects']]
    assert [obj.get('text') for obj in first['objects']] == [obj.get('text') for obj in original['objects']]
    assert first['required_metadata'] == original['required_metadata']


def test_vector_paths_are_preserved_and_warned_as_not_adapted(authored_design):
    authored_design['vector_paths'] = [{'id': 'path-1', 'points': [{'x': 2, 'y': 3}, {'x': 8, 'y': 9}]}]
    variant = MagicResizeService().resize(authored_design, 1920, 1080, 'presentation_16_9', 'smart')
    assert variant['vector_paths'] == authored_design['vector_paths']
    warnings = MagicResizeService.layout_warnings(variant, 1920, 1080)
    assert any(warning['kind'] == 'unsupported_transform' for warning in warnings)


@pytest.mark.parametrize("bad_data,bad_width,bad_strategy", [
    ([], 1920, "smart"), ({"objects": "bad"}, 1920, "smart"), ({"objects": []}, 0, "smart"), ({"objects": []}, 1920, "instant"),
])
def test_resize_rejects_missing_malformed_or_invalid_input(bad_data, bad_width, bad_strategy):
    with pytest.raises(ValueError):
        MagicResizeService().resize(bad_data, bad_width, 1080, "facebook_cover", bad_strategy)


@pytest.mark.django_db
def test_template_clone_is_independent_editable_and_reopenable(authored_design):
    owner = User.objects.create_user("template_owner", password="Pass1234!")
    template = DesignTemplate.objects.create(
        name="Editable template", category="marketing", created_by=owner, is_public=True,
        design_data=authored_design, canvas_width=1920, canvas_height=1080,
        color_palette=["#f00"], suggested_fonts=["Inter"],
    )
    client = auth_client(owner)
    response = client.post(f"/api/v1/projects/enhanced-templates/{template.id}/use/", {"name": "My copy"}, format="json")
    assert response.status_code == 201

    clone_id = response.data["project_id"]
    reopened = client.get(f"/api/v1/projects/{clone_id}/")
    assert reopened.status_code == 200
    assert reopened.data["design_data"]["objects"] == authored_design["objects"]
    assert reopened.data["design_data"]["custom_metadata"] == authored_design["custom_metadata"]
    assert reopened.data["design_data"]["schema_version"] == 0
    changed = copy.deepcopy(reopened.data["design_data"])
    changed["objects"][0]["fill"] = "#0f0"
    saved = client.post(f"/api/v1/projects/{clone_id}/save_design/", {"design_data": changed}, format="json")
    assert saved.status_code == 200

    template.refresh_from_db()
    clone = Project.objects.get(pk=clone_id)
    assert template.design_data["objects"][0]["fill"] == "#f00"
    assert clone.design_data["objects"][0]["fill"] == "#0f0"
    assert clone.design_data["custom_metadata"] == authored_design["custom_metadata"]


@pytest.mark.django_db
def test_other_account_cannot_resize_private_project_or_create_copies(authored_design):
    owner = User.objects.create_user("resize_owner", password="Pass1234!")
    other = User.objects.create_user("resize_other", password="Pass1234!")
    project = Project.objects.create(user=owner, name="Private", project_type="graphic", design_data=authored_design)
    response = auth_client(other).post(
        f"/api/v1/projects/resize/{project.id}/",
        {"formats": ["facebook_cover"], "strategy": "smart", "create_copies": True}, format="json",
    )
    assert response.status_code == 404
    assert Project.objects.filter(user=other).count() == 0


@pytest.mark.django_db
def test_marketplace_template_use_creates_an_editable_owned_copy_and_hides_unpublished_template(authored_design):
    owner = User.objects.create_user("marketplace_creator", password="Pass1234!")
    user = User.objects.create_user("marketplace_user", password="Pass1234!")
    public_template = MarketplaceTemplate.objects.create(
        creator=owner, title="Published template", slug="published-template", description="Editable fixture", short_description="Fixture",
        template_data=authored_design, canvas_width=1920, canvas_height=1080,
        pricing_type="free", status="approved", thumbnail="https://example.test/template.png",
    )
    private_template = MarketplaceTemplate.objects.create(
        creator=owner, title="Draft template", slug="draft-template", description="Private draft", short_description="Fixture",
        template_data=authored_design, canvas_width=1920, canvas_height=1080,
        pricing_type="free", status="draft", thumbnail="https://example.test/draft.png",
    )
    client = auth_client(user)
    response = client.post(f"/api/v1/marketplace/templates/{public_template.slug}/use/", {"name": "Purchased copy"}, format="json")
    assert response.status_code == 201
    clone = Project.objects.get(pk=response.data["project_id"])
    assert clone.user == user and clone.design_data["objects"] == authored_design["objects"]
    assert clone.canvas_width == 1920 and clone.canvas_height == 1080
    reopened = client.get(f"/api/v1/projects/{clone.id}/")
    assert reopened.status_code == 200
    changed = copy.deepcopy(reopened.data['design_data'])
    changed['objects'][0]['fill'] = '#0f0'
    assert client.post(f"/api/v1/projects/{clone.id}/save_design/", {'design_data': changed}, format='json').status_code == 200
    public_template.refresh_from_db()
    clone.refresh_from_db()
    assert public_template.template_data['objects'][0]['fill'] == '#f00'
    assert clone.design_data['objects'][0]['fill'] == '#0f0'

    denied = client.post(f"/api/v1/marketplace/templates/{private_template.slug}/use/", {}, format="json")
    assert denied.status_code == 404


@pytest.mark.django_db
def test_preview_endpoint_uses_owned_project_and_reports_layout_warnings(authored_design):
    owner = User.objects.create_user("preview_owner", password="Pass1234!")
    other = User.objects.create_user("preview_other", password="Pass1234!")
    project = Project.objects.create(user=owner, name="Editable source", project_type="graphic", design_data=authored_design, canvas_width=1920, canvas_height=1080)
    client = auth_client(owner)
    preview = client.post("/api/v1/projects/resize/preview/", {"project_id": project.id, "target_format": "facebook_cover"}, format="json")
    assert preview.status_code == 200
    assert len(preview.data["design_data"]["objects"]) == 3
    assert {item["kind"] for item in preview.data["warnings"]} >= {"truncation", "overlap"}

    denied = auth_client(other).post("/api/v1/projects/resize/preview/", {"project_id": project.id, "target_format": "facebook_cover"}, format="json")
    assert denied.status_code == 404

