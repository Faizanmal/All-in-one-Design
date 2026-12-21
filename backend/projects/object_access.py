"""
Object-level access policy for Project and nested resources.

Roles (effective):
  - owner: Project.user
  - collaborator: in Project.collaborators
  - public_viewer: authenticated user on is_public=True (view/export only)
  - none: no access → callers should respond 404 (no existence leak)

Honest limits:
  - Access JWTs are not re-checked for role mid-request beyond DB state at
    evaluation time; revoked collaborator fails on the *next* request/WS message.
  - Granular page-level roles (granular_permissions app) are optional overlay;
    core studio uses this module as source of truth for Project CRUD/export/WS.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

from django.conf import settings
from django.db.models import Q, QuerySet

Role = Literal["owner", "admin", "editor", "commenter", "viewer", "collaborator", "public_viewer", "none"]
Action = Literal[
    "view",
    "edit",
    "delete",
    "export",
    "manage_collaborators",
    "join_room",
    "edit_room",
    "comment",
]


@dataclass(frozen=True)
class AccessDecision:
    allowed: bool
    role: Role
    action: Action
    code: str
    message: str
    trace_hint: str = "object_access"

    def as_error_body(self, trace_id: str | None = None) -> dict:
        body = {
            "error": self.message,
            "code": self.code,
            "role": self.role,
            "action": self.action,
            "limits": (
                "Denied actions never return project design_data. "
                "Other-account private projects use 404 to avoid existence leaks."
            ),
        }
        if trace_id:
            body["trace_id"] = trace_id
        return body


def strict_object_permissions() -> bool:
    """Feature flag — default True. Set OBJECT_PERMISSIONS_STRICT=False to roll back."""
    return getattr(settings, "OBJECT_PERMISSIONS_STRICT", True) is not False


def project_owner_id(project) -> Optional[int]:
    """Support both Project.user and legacy owner_id naming."""
    if hasattr(project, "user_id") and project.user_id is not None:
        return project.user_id
    if hasattr(project, "owner_id") and project.owner_id is not None:
        return project.owner_id
    owner = getattr(project, "user", None) or getattr(project, "owner", None)
    return getattr(owner, "id", None) if owner is not None else None


def resolve_role(user, project) -> Role:
    if user is None or not getattr(user, "is_authenticated", False):
        return "none"
    workspace_id = getattr(project, "workspace_id", None)
    if workspace_id:
        from teams.models import WorkspaceMembership
        membership = WorkspaceMembership.objects.filter(
            workspace_id=workspace_id, workspace__is_active=True,
            user_id=user.id, is_active=True,
        ).values_list('role', flat=True).first()
        return membership if membership in ('owner', 'admin', 'editor', 'commenter', 'viewer') else 'none'
    if project_owner_id(project) == user.id:
        return "owner"
    # collaborators M2M — avoid extra query if prefetched
    collab = getattr(project, "collaborators", None)
    if collab is not None and collab.filter(id=user.id).exists():
        return "collaborator"
    if getattr(project, "is_public", False):
        return "public_viewer"
    return "none"


_ROLE_ACTIONS: dict[Role, set[Action]] = {
    "owner": {
        "view",
        "edit",
        "delete",
        "export",
        "manage_collaborators",
        "join_room",
        "edit_room",
        "comment",
    },
    "admin": {
        "view", "edit", "delete", "export", "manage_collaborators",
        "join_room", "edit_room", "comment",
    },
    "editor": {"view", "edit", "export", "join_room", "edit_room", "comment"},
    "commenter": {"view", "join_room", "comment"},
    "viewer": {"view", "export", "join_room"},
    "collaborator": {
        "view",
        "edit",
        "export",
        "join_room",
        "edit_room",
    },
    "public_viewer": {
        "view",
        "export",
        "join_room",  # presence / observe only
    },
    "none": set(),
}


def decide(user, project, action: Action) -> AccessDecision:
    role = resolve_role(user, project)
    allowed = action in _ROLE_ACTIONS.get(role, set())

    if allowed:
        return AccessDecision(
            allowed=True,
            role=role,
            action=action,
            code="access_granted",
            message="OK",
        )

    if role == "none":
        return AccessDecision(
            allowed=False,
            role=role,
            action=action,
            code="object_not_found",
            message="Not found",
        )

    return AccessDecision(
        allowed=False,
        role=role,
        action=action,
        code="permission_denied",
        message=f"Role '{role}' cannot perform '{action}'",
    )


def can(user, project, action: Action) -> bool:
    if not strict_object_permissions():
        # Legacy: owner | collaborator | public for any action (unsafe) — rollback only
        role = resolve_role(user, project)
        return role != "none"
    return decide(user, project, action).allowed


def visible_projects_q(user) -> Q:
    """Queryset filter for list/retrieve visibility (view)."""
    if user is None or not getattr(user, "is_authenticated", False):
        return Q(pk__in=[])
    personal_visibility = Q(workspace__isnull=True) & (Q(user=user) | Q(is_public=True) | Q(collaborators=user))
    workspace_visibility = Q(
        workspace__is_active=True,
        workspace__memberships__user=user,
        workspace__memberships__is_active=True,
    )
    return personal_visibility | workspace_visibility


def editable_projects_q(user) -> Q:
    """Projects the user may mutate (not public-only)."""
    if user is None or not getattr(user, "is_authenticated", False):
        return Q(pk__in=[])
    personal_edit = Q(workspace__isnull=True) & (Q(user=user) | Q(collaborators=user))
    workspace_edit = Q(
        workspace__is_active=True,
        workspace__memberships__user=user,
        workspace__memberships__is_active=True,
        workspace__memberships__role__in=('owner', 'admin', 'editor'),
    )
    return personal_edit | workspace_edit


def exportable_projects_q(user) -> Q:
    """Projects from which the active account may currently download/export."""
    if user is None or not getattr(user, "is_authenticated", False):
        return Q(pk__in=[])
    personal_export = Q(workspace__isnull=True) & (Q(user=user) | Q(collaborators=user) | Q(is_public=True))
    workspace_export = Q(
        workspace__is_active=True,
        workspace__memberships__user=user,
        workspace__memberships__is_active=True,
        workspace__memberships__role__in=('owner', 'admin', 'editor', 'viewer'),
    )
    return personal_export | workspace_export


def filter_visible_projects(qs: QuerySet, user, *, include_deleted: bool = False) -> QuerySet:
    qs = qs.filter(visible_projects_q(user))
    if not include_deleted and hasattr(qs.model, "deleted_at"):
        qs = qs.filter(deleted_at__isnull=True)
    return qs.distinct()


def filter_editable_projects(qs: QuerySet, user, *, include_deleted: bool = False) -> QuerySet:
    qs = qs.filter(editable_projects_q(user))
    if not include_deleted and hasattr(qs.model, "deleted_at"):
        qs = qs.filter(deleted_at__isnull=True)
    return qs.distinct()


def denial_http_status(decision: AccessDecision) -> int:
    """404 for none (no leak); 403 for authenticated but insufficient role."""
    if decision.role == "none":
        return 404
    return 403
