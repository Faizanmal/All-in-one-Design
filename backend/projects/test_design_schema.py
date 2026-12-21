"""Behavior tests for design_data schema compatibility and save validation."""
import json
from pathlib import Path

import pytest
from rest_framework import status

from projects.design_schema import (
    CURRENT_SCHEMA_VERSION,
    DesignDataError,
    editor_to_canonical,
    legacy_to_canonical,
    load_design_for_editor,
    normalize_design_data,
    validate_design_data,
)
from projects.models import Project

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "design_data"


def _load_fixture(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


@pytest.mark.unit
class TestDesignSchemaCompat:
    def test_legacy_unversioned_fixture_loads_editable(self):
        raw = _load_fixture("legacy_unversioned.json")
        payload, warnings = load_design_for_editor(raw)
        assert payload["objects"]
        assert "custom_plugin_meta" in payload  # unknown keys retained
        assert "legacy_unversioned" in warnings
        assert payload["schema_version"] == 0

    def test_legacy_layers_fixture_loads(self):
        raw = _load_fixture("legacy_layers.json")
        payload, warnings = load_design_for_editor(raw)
        assert payload["layers"]
        assert "legacy_layers_shape" in warnings

    def test_ai_components_fixture_loads(self):
        raw = _load_fixture("ai_components_only.json")
        payload, warnings = load_design_for_editor(raw)
        assert len(payload["components"]) == 2
        assert payload.get("objects") in (None, [])

    def test_workspace_keys_preserved_on_normalize(self):
        previous = _load_fixture("with_workspace_keys.json")
        incoming = {"objects": [{"type": "circle", "radius": 5}]}
        normalized = normalize_design_data(incoming, previous=previous)
        assert normalized["vector_paths"]
        assert normalized["whiteboard_elements"]
        assert normalized["schema_version"] == CURRENT_SCHEMA_VERSION
        assert normalized["objects"][0]["type"] == "circle"

    def test_workspace_keys_are_not_dropped_from_previous_document(self):
        previous = _load_fixture("with_workspace_keys.json")
        normalized = normalize_design_data({"objects": [{"type": "rect"}]}, previous=previous)
        assert normalized["vector_paths"] == previous["vector_paths"]
        assert normalized["whiteboard_elements"] == previous["whiteboard_elements"]

    def test_corrupt_string_rejected(self):
        with pytest.raises(DesignDataError) as exc:
            validate_design_data("not-json-object")
        assert exc.value.code == "design_data_invalid_type"

    def test_corrupt_list_rejected(self):
        with pytest.raises(DesignDataError) as exc:
            validate_design_data([{"type": "rect"}])
        assert exc.value.code == "design_data_invalid_type"

    def test_null_rejected(self):
        with pytest.raises(DesignDataError) as exc:
            validate_design_data(None)
        assert exc.value.code == "design_data_missing"

    def test_legacy_fixture_roundtrips_through_canonical_editor_and_back(self):
        legacy = _load_fixture("legacy_unversioned.json")
        canonical = legacy_to_canonical(legacy)
        # Editor-visible snapshot: Fabric preserves editable object geometry.
        editor_snapshot = {"version": canonical["version"], "objects": canonical["objects"],
                           "background": canonical["background"]}
        reopened = editor_to_canonical(editor_snapshot, source=canonical)
        assert reopened["objects"] == canonical["objects"]
        assert reopened["objects"][0]["left"] == 40
        assert reopened["objects"][0]["top"] == 40
        assert reopened["objects"][0]["width"] == 240
        assert reopened["objects"][0]["text"] == "Legacy Title"
        assert reopened["custom_plugin_meta"] == {"keep": True}
        assert reopened["schema_version"] == CURRENT_SCHEMA_VERSION

    @pytest.mark.parametrize("mutate,code", [
        ("cycle", "design_data_cycle"),
        ("matrix", "design_data_invalid_transform"),
        ("asset", "design_data_asset_too_large"),
        ("nan", "design_data_invalid_value"),
        ("version", "design_data_invalid_version"),
    ])
    def test_schema_rejects_malformed_nested_values(self, mutate, code):
        data = {"objects": []}
        if mutate == "cycle":
            data["objects"].append(data)
        elif mutate == "matrix":
            data["objects"].append({"transformMatrix": [1, 0, float("nan"), 0, 1, 0]})
        elif mutate == "asset":
            data["objects"].append({"src": "data:image/png;base64," + "A" * 7_000_000})
        elif mutate == "nan":
            data["objects"].append({"left": float("nan")})
        else:
            data["schema_version"] = "one"
        with pytest.raises(DesignDataError) as exc:
            validate_design_data(data)
        assert exc.value.code == code

    def test_schema_rejects_deeply_nested_payload(self):
        data = {"objects": []}
        node = data["objects"]
        for _ in range(70):
            nested = []
            node.append(nested)
            node = nested
        with pytest.raises(DesignDataError) as exc:
            validate_design_data(data)
        assert exc.value.code == "design_data_limit_exceeded"

    def test_legacy_adapter_does_not_downgrade_newer_documents(self):
        newer = {"schema_version": CURRENT_SCHEMA_VERSION + 1,
                 "layers": [{"type": "text", "content": "future"}]}
        adapted = legacy_to_canonical(newer)
        assert adapted["schema_version"] == CURRENT_SCHEMA_VERSION + 1

    def test_newer_schema_is_reported_read_only(self):
        from projects.design_schema import describe_compatibility

        compatibility = describe_compatibility({
            "schema_version": CURRENT_SCHEMA_VERSION + 1,
            "objects": [{"type": "rect"}],
        })
        assert "newer_schema_version" in compatibility["warnings"]
        assert compatibility["editable"] is False
        assert compatibility["trace_id"]


@pytest.mark.api
class TestDesignSchemaAPI:
    def test_save_stamps_schema_and_reopen_loads_fixture_shapes(self, auth_client, user):
        project = Project.objects.create(
            user=user,
            name="Schema Project",
            project_type="graphic",
            design_data=_load_fixture("legacy_unversioned.json"),
        )
        reopen = auth_client.get(f"/api/v1/projects/{project.id}/")
        assert reopen.status_code == 200
        assert reopen.data["design_data"]["objects"]
        assert reopen.data["design_compat"]["editable"] is True

        save = auth_client.post(
            f"/api/v1/projects/{project.id}/save_design/",
            {
                "design_data": {
                    "objects": [{"type": "textbox", "text": "Updated"}],
                    "mystery_field": 123,
                }
            },
            format="json",
        )
        assert save.status_code in (200, 201)
        assert save.data["design_data"]["schema_version"] == CURRENT_SCHEMA_VERSION
        assert save.data["design_data"]["mystery_field"] == 123
        # Workspace data is retained from the existing document if omitted.
        assert "schema_version" in save.data["design_data"]

    def test_save_corrupt_payload_400(self, auth_client, user):
        project = Project.objects.create(
            user=user, name="Bad", project_type="graphic", design_data={}
        )
        response = auth_client.post(
            f"/api/v1/projects/{project.id}/save_design/",
            {"design_data": "i-am-a-png-base64-claiming-editability"},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST
        assert response.data.get("code") == "design_data_invalid_type"

    def test_corrupt_stored_document_is_not_editable_and_has_trace_id(self, auth_client, user):
        project = Project.objects.create(
            user=user, name="Corrupt", project_type="graphic", design_data="raster-only"
        )
        response = auth_client.get(f"/api/v1/projects/{project.id}/")
        assert response.status_code == status.HTTP_200_OK
        assert response.data["design_data"] is None
        assert response.data["design_compat"]["editable"] is False
        assert response.data["design_compat"]["trace_id"]

    def test_other_account_cannot_save_normalized_design(
        self, auth_client, auth_client2, user
    ):
        project = Project.objects.create(
            user=user, name="Private", project_type="logo", design_data={}
        )
        response = auth_client2.post(
            f"/api/v1/projects/{project.id}/save_design/",
            {"design_data": {"objects": [{"type": "rect"}]}},
            format="json",
        )
        assert response.status_code in (403, 404)

    def test_repeated_saves_keep_last_editable_state(self, auth_client, user):
        project = Project.objects.create(
            user=user, name="Concurrent", project_type="graphic", design_data={}
        )
        for i in range(3):
            r = auth_client.post(
                f"/api/v1/projects/{project.id}/save_design/",
                {"design_data": {"objects": [{"type": "rect", "i": i}]}},
                format="json",
            )
            assert r.status_code in (200, 201)
        project.refresh_from_db()
        assert project.design_data["objects"][0]["i"] == 2
        assert project.design_data["schema_version"] == CURRENT_SCHEMA_VERSION
