"""
Cross-account object permission matrix + negative access suite.

Covers GET/POST/PATCH/DELETE, nested components, exports, realtime room policy,
tampered IDs, and collaborator revoke mid-session.
"""
from __future__ import annotations

import pytest
from django.contrib.auth.models import User
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from projects.models import DesignComponent, ExportJob, Project
from projects.object_access import can, decide, resolve_role


@pytest.fixture
def owner(db):
    return User.objects.create_user("own_a", "own_a@example.com", "Pass1234!")


@pytest.fixture
def other(db):
    return User.objects.create_user("oth_b", "oth_b@example.com", "Pass1234!")


@pytest.fixture
def collab(db):
    return User.objects.create_user("col_c", "col_c@example.com", "Pass1234!")


def _client(user) -> APIClient:
    c = APIClient()
    refresh = RefreshToken.for_user(user)
    c.credentials(HTTP_AUTHORIZATION=f"Bearer {str(refresh.access_token)}")
    return c


@pytest.fixture
def private_project(owner):
    return Project.objects.create(
        user=owner,
        name="Private Design",
        project_type="graphic",
        is_public=False,
        design_data={"objects": [{"type": "rect", "id": "r1"}]},
    )


@pytest.fixture
def public_project(owner):
    return Project.objects.create(
        user=owner,
        name="Public Design",
        project_type="graphic",
        is_public=True,
        design_data={"objects": [{"type": "circle", "id": "c1"}]},
    )


@pytest.mark.django_db
class TestPolicyHelpers:
    def test_roles(self, owner, other, collab, private_project, public_project):
        private_project.collaborators.add(collab)
        assert resolve_role(owner, private_project) == "owner"
        assert resolve_role(collab, private_project) == "collaborator"
        assert resolve_role(other, private_project) == "none"
        assert resolve_role(other, public_project) == "public_viewer"

    def test_public_viewer_cannot_edit(self, other, public_project):
        d = decide(other, public_project, "edit")
        assert d.allowed is False
        assert d.code == "permission_denied"
        assert can(other, public_project, "view") is True
        assert can(other, public_project, "export") is True
        assert can(other, public_project, "edit_room") is False
        assert can(other, public_project, "join_room") is True

    def test_none_has_object_not_found_code(self, other, private_project):
        d = decide(other, private_project, "view")
        assert d.allowed is False
        assert d.code == "object_not_found"


@pytest.mark.django_db
class TestCrossAccountProjectMatrix:
    """GET/POST/PATCH/DELETE matrix for private project."""

    def test_other_get_404(self, other, private_project):
        r = _client(other).get(f"/api/v1/projects/{private_project.id}/")
        assert r.status_code == status.HTTP_404_NOT_FOUND
        # No design_data leakage
        body = r.data if hasattr(r, "data") else {}
        assert "design_data" not in (body or {})
        assert "objects" not in str(body)

    def test_other_patch_404(self, other, private_project):
        r = _client(other).patch(
            f"/api/v1/projects/{private_project.id}/",
            {"name": "Hacked"},
            format="json",
        )
        assert r.status_code == status.HTTP_404_NOT_FOUND
        private_project.refresh_from_db()
        assert private_project.name == "Private Design"

    def test_other_delete_404(self, other, private_project):
        r = _client(other).delete(f"/api/v1/projects/{private_project.id}/")
        assert r.status_code == status.HTTP_404_NOT_FOUND
        assert Project.objects.filter(id=private_project.id).exists()

    def test_other_save_design_404(self, other, private_project):
        r = _client(other).post(
            f"/api/v1/projects/{private_project.id}/save_design/",
            {"design_data": {"objects": []}},
            format="json",
        )
        assert r.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND)

    def test_owner_crud_ok(self, owner, private_project):
        c = _client(owner)
        assert c.get(f"/api/v1/projects/{private_project.id}/").status_code == 200
        assert (
            c.patch(
                f"/api/v1/projects/{private_project.id}/",
                {"name": "Renamed"},
                format="json",
            ).status_code
            == 200
        )
        assert (
            c.post(
                f"/api/v1/projects/{private_project.id}/save_design/",
                {"design_data": {"objects": [{"type": "text"}]}},
                format="json",
            ).status_code
            == 200
        )

    def test_public_viewer_get_ok_patch_denied(self, other, public_project):
        c = _client(other)
        assert c.get(f"/api/v1/projects/{public_project.id}/").status_code == 200
        r = c.patch(
            f"/api/v1/projects/{public_project.id}/",
            {"name": "Nope"},
            format="json",
        )
        assert r.status_code == status.HTTP_403_FORBIDDEN
        public_project.refresh_from_db()
        assert public_project.name == "Public Design"

    def test_public_viewer_save_denied(self, other, public_project):
        r = _client(other).post(
            f"/api/v1/projects/{public_project.id}/save_design/",
            {"design_data": {"objects": [{"type": "evil"}]}},
            format="json",
        )
        assert r.status_code == status.HTTP_403_FORBIDDEN
        public_project.refresh_from_db()
        assert public_project.design_data["objects"][0]["type"] == "circle"

    def test_public_viewer_delete_denied(self, other, public_project):
        r = _client(other).delete(f"/api/v1/projects/{public_project.id}/")
        assert r.status_code == status.HTTP_403_FORBIDDEN
        assert Project.objects.filter(id=public_project.id).exists()

    def test_collaborator_edit_ok_delete_denied(self, owner, collab, private_project):
        private_project.collaborators.add(collab)
        c = _client(collab)
        assert (
            c.patch(
                f"/api/v1/projects/{private_project.id}/",
                {"name": "Collab Edit"},
                format="json",
            ).status_code
            == 200
        )
        r = c.delete(f"/api/v1/projects/{private_project.id}/")
        assert r.status_code == status.HTTP_403_FORBIDDEN
        assert Project.objects.filter(id=private_project.id).exists()

    def test_tampered_project_id(self, other):
        r = _client(other).get("/api/v1/projects/99999999/")
        assert r.status_code == status.HTTP_404_NOT_FOUND

    def test_corrupt_save_payload(self, owner, private_project):
        r = _client(owner).post(
            f"/api/v1/projects/{private_project.id}/save_design/",
            {"design_data": "not-json-design"},
            format="json",
        )
        assert r.status_code == status.HTTP_400_BAD_REQUEST
        assert r.data.get("code") == "design_data_invalid_type"

    def test_missing_design_data(self, owner, private_project):
        r = _client(owner).post(
            f"/api/v1/projects/{private_project.id}/save_design/",
            {},
            format="json",
        )
        assert r.status_code == status.HTTP_400_BAD_REQUEST
        assert r.data.get("code") == "design_data_missing"


@pytest.mark.django_db
class TestNestedComponentsAndExport:
    def test_other_cannot_list_components(self, owner, other, private_project):
        """
        Nested DesignComponent queryset must not leak other-account components.
        Invokes the viewset directly — router collision (BL-004) can shadow
        /projects/components/ behind ProjectViewSet pk capture.
        """
        from rest_framework.test import APIRequestFactory, force_authenticate
        from projects.views import DesignComponentViewSet

        DesignComponent.objects.create(
            project=private_project,
            component_type="shape",
            properties={"secret": "leak-me"},
        )
        factory = APIRequestFactory()
        request = factory.get("/components/", {"project_id": private_project.id})
        force_authenticate(request, user=other)
        response = DesignComponentViewSet.as_view({"get": "list"})(request)
        assert response.status_code == 200
        data = response.data
        results = data if isinstance(data, list) else data.get("results", [])
        assert list(results) == []
        assert "leak-me" not in str(data)

    def test_other_cannot_export_svg(self, other, private_project):
        r = _client(other).post(f"/api/v1/projects/{private_project.id}/export_svg/")
        assert r.status_code in (403, 404)
        assert b"rect" not in r.content or r.status_code != 200

    def test_owner_export_svg(self, owner, private_project):
        r = _client(owner).post(f"/api/v1/projects/{private_project.id}/export_svg/")
        # Export may 200 or 500 if renderer missing — must not be 403/404 for owner
        assert r.status_code not in (401, 403, 404)

    def test_other_cannot_download_export_job(self, owner, other, private_project):
        from django.http import Http404
        from rest_framework.test import APIRequestFactory, force_authenticate
        from projects.views import ExportJobViewSet

        job = ExportJob.objects.create(
            user=owner,
            format="svg",
            status="completed",
        )
        job.projects.add(private_project)
        # Queryset isolation — other account never resolves the job
        assert not ExportJob.objects.filter(user=other, pk=job.id).exists()

        factory = APIRequestFactory()
        request = factory.get(f"/export-jobs/{job.id}/download/")
        force_authenticate(request, user=other)
        view = ExportJobViewSet.as_view({"get": "download"})
        try:
            response = view(request, pk=job.id)
        except Http404:
            return
        assert response.status_code in (403, 404)
        assert "design_data" not in str(getattr(response, "data", {}))
        assert private_project.name not in str(getattr(response, "data", {}))

    def test_batch_export_rejects_other_project(self, owner, other, private_project):
        from rest_framework.test import APIRequestFactory, force_authenticate
        from projects.views import ExportJobViewSet

        factory = APIRequestFactory()
        request = factory.post(
            "/export-jobs/batch_export/",
            {"project_ids": [private_project.id], "format": "svg"},
            format="json",
        )
        force_authenticate(request, user=other)
        response = ExportJobViewSet.as_view({"post": "batch_export"})(request)
        assert response.status_code == 403
        assert response.data.get("code") == "batch_export_forbidden"
        assert "trace_id" in response.data
        assert private_project.name not in str(response.data)


@pytest.mark.django_db
class TestRoleRevokeMidSession:
    def test_revoked_collaborator_loses_edit(self, owner, collab, private_project):
        private_project.collaborators.add(collab)
        c = _client(collab)
        ok = c.post(
            f"/api/v1/projects/{private_project.id}/save_design/",
            {"design_data": {"objects": [{"type": "rect", "id": "ok"}]}},
            format="json",
        )
        assert ok.status_code == 200

        revoke = _client(owner).post(
            f"/api/v1/projects/{private_project.id}/remove_collaborator/",
            {"username": collab.username},
            format="json",
        )
        assert revoke.status_code == 200
        assert revoke.data.get("code") == "collaborator_revoked"

        denied = c.post(
            f"/api/v1/projects/{private_project.id}/save_design/",
            {"design_data": {"objects": [{"type": "rect", "id": "after-revoke"}]}},
            format="json",
        )
        assert denied.status_code in (403, 404)
        private_project.refresh_from_db()
        # Last successful editable state retained — not overwritten by revoked user
        objs = private_project.design_data.get("objects", [])
        assert objs and objs[0].get("id") == "ok"

    def test_collaborator_cannot_manage_roles(self, collab, other, private_project):
        private_project.collaborators.add(collab)
        r = _client(collab).post(
            f"/api/v1/projects/{private_project.id}/add_collaborator/",
            {"username": other.username},
            format="json",
        )
        assert r.status_code == status.HTTP_403_FORBIDDEN


@pytest.mark.django_db
class TestRealtimeRoomPolicy:
    """Realtime consumers call object_access.can for join_room / edit_room."""

    def test_other_cannot_join_private_room(self, other, private_project):
        assert can(other, private_project, "join_room") is False
        assert can(other, private_project, "edit_room") is False

    def test_public_viewer_joins_but_cannot_edit_room(self, other, public_project):
        assert can(other, public_project, "join_room") is True
        assert can(other, public_project, "edit_room") is False

    def test_revoked_collab_cannot_edit_room(self, collab, private_project):
        private_project.collaborators.add(collab)
        assert can(collab, private_project, "edit_room") is True
        private_project.collaborators.remove(collab)
        assert can(collab, private_project, "join_room") is False
        assert can(collab, private_project, "edit_room") is False

    def test_tampered_room_project_id(self, owner):
        from asgiref.sync import async_to_sync
        from projects.realtime_consumers import CollaborationConsumer

        assert Project.objects.filter(id=99999999).exists() is False
        consumer = CollaborationConsumer()
        consumer.project_id = 99999999
        consumer.user = owner
        assert async_to_sync(consumer.check_project_access)() is False


@pytest.mark.django_db
class TestRepeatedRequests:
    def test_repeated_denied_requests_stable(self, other, private_project):
        c = _client(other)
        codes = [
            c.get(f"/api/v1/projects/{private_project.id}/").status_code
            for _ in range(3)
        ]
        assert codes == [404, 404, 404]
