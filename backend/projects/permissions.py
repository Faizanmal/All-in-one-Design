"""
DRF permission classes backed by projects.object_access policy helpers.
"""
from __future__ import annotations

import uuid

from rest_framework import permissions
from rest_framework.exceptions import NotFound, PermissionDenied

from .object_access import Action, decide, denial_http_status


SAFE_VIEW_ACTIONS = frozenset(
    {
        "retrieve",
        "list",
        "my_projects",
        "search",
        "autocomplete",
        "advanced_filter",
        "suggestions",
        "popular_searches",
        "export_figma",
        "versions",
        "compare_versions",  # if present
    }
)

EDIT_ACTIONS = frozenset(
    {
        "update",
        "partial_update",
        "save_design",
        "restore_version",
        "create",  # nested
    }
)

DELETE_ACTIONS = frozenset({"destroy"})

EXPORT_ACTIONS = frozenset(
    {
        "export_svg",
        "export_pdf",
        "export_figma",
        "use_template",
        "download",
        "status",
        "batch_export",
    }
)

MANAGE_ACTIONS = frozenset({"add_collaborator", "remove_collaborator"})


def action_for_view(view) -> Action:
    name = getattr(view, "action", None) or ""
    if name in DELETE_ACTIONS:
        return "delete"
    if name in MANAGE_ACTIONS:
        return "manage_collaborators"
    if name in EXPORT_ACTIONS:
        return "export"
    if name in EDIT_ACTIONS or name in ("partial_update", "update"):
        return "edit"
    if name in SAFE_VIEW_ACTIONS or name == "retrieve":
        return "view"
    # Default mutations → edit; reads → view
    method = getattr(getattr(view, "request", None), "method", "GET")
    if method in ("GET", "HEAD", "OPTIONS"):
        return "view"
    if method == "DELETE":
        return "delete"
    return "edit"


class HasProjectObjectAccess(permissions.BasePermission):
    """
    Object permission for Project instances.
    Raises NotFound for role=none to avoid existence leaks.
    """

    message = "Permission denied"

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated)

    def has_object_permission(self, request, view, obj):
        # Only apply to Project-like objects
        if not hasattr(obj, "user_id") and not hasattr(obj, "is_public"):
            return True

        action = action_for_view(view)
        decision = decide(request.user, obj, action)
        if decision.allowed:
            return True

        trace_id = str(uuid.uuid4())
        body = decision.as_error_body(trace_id)
        status = denial_http_status(decision)
        if status == 404:
            raise NotFound(detail=body)
        raise PermissionDenied(detail=body)
