"""
Version-safe project persistence: optimistic concurrency + recovery helpers.

Conflict taxonomy (client-visible):
  save_conflict          — base_revision / If-Match / updated_at stale (HTTP 409)
  design_data_missing    — empty payload (HTTP 400)
  design_data_*          — schema validation (HTTP 400)
  recovery_not_found     — backup / version missing (HTTP 404)
  recovery_forbidden     — other account (HTTP 403/404)
"""
from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone as dt_timezone
from pathlib import Path
from typing import Any, Optional

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from .design_schema import DesignDataError, normalize_design_data
from .models import Project, ProjectVersion


def optimistic_save_enabled() -> bool:
    return getattr(settings, "OPTIMISTIC_SAVE_CONCURRENCY", True) is not False


def soft_delete_enabled() -> bool:
    return getattr(settings, "PROJECT_SOFT_DELETE", True) is not False


@dataclass
class SaveResult:
    ok: bool
    project: Optional[Project] = None
    version_created: Optional[int] = None
    error: Optional[dict] = None
    http_status: int = 200


def _parse_client_revision(request_data: dict, headers: dict) -> tuple[Optional[int], Optional[datetime]]:
    """Extract expected revision and/or updated_at precondition from body or headers."""
    base_rev = request_data.get("base_revision", request_data.get("expected_revision"))
    if base_rev is None:
        if_match = headers.get("If-Match") or headers.get("HTTP_IF_MATCH")
        if if_match:
            raw = str(if_match).strip().strip('"')
            if raw.startswith("rev-"):
                raw = raw[4:]
            try:
                base_rev = int(raw)
            except (TypeError, ValueError):
                base_rev = None
    try:
        base_rev_i = int(base_rev) if base_rev is not None else None
    except (TypeError, ValueError):
        base_rev_i = None

    base_updated = request_data.get("base_updated_at") or request_data.get("expected_updated_at")
    parsed = parse_datetime(base_updated) if isinstance(base_updated, str) else None
    if parsed and timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed, dt_timezone.utc)
    return base_rev_i, parsed


def conflict_body(project: Project, *, message: str = "Design was modified elsewhere") -> dict:
    trace_id = str(uuid.uuid4())
    return {
        "error": "save_conflict",
        "code": "save_conflict",
        "message": message,
        "retryable": True,
        "resolution": {
            "action": "reload_then_merge_or_overwrite",
            "options": [
                "reload",  # fetch server design_data + content_revision
                "overwrite",  # resubmit with force=true (explicit)
                "restore_version",  # pick a ProjectVersion
            ],
            "hint": "Reload the project, merge your edits, then save with the new content_revision.",
        },
        "server": {
            "content_revision": project.content_revision,
            "updated_at": project.updated_at.isoformat() if project.updated_at else None,
            "etag": f'rev-{project.content_revision}',
        },
        "trace_id": trace_id,
    }


def save_design_atomic(
    *,
    project_id: int,
    user,
    design_data: Any,
    create_version: bool = True,
    base_revision: Optional[int] = None,
    base_updated_at: Optional[datetime] = None,
    force: bool = False,
) -> SaveResult:
    """
    Persist design_data with select_for_update + optional optimistic check.
    force=True bypasses revision check (explicit overwrite after conflict UX).
    """
    if design_data is None or design_data == "":
        return SaveResult(
            ok=False,
            http_status=400,
            error={
                "error": "design_data is required",
                "code": "design_data_missing",
                "trace_id": str(uuid.uuid4()),
            },
        )

    with transaction.atomic():
        try:
            project = (
                Project.objects.select_for_update()
                .get(pk=project_id)
            )
        except Project.DoesNotExist:
            return SaveResult(
                ok=False,
                http_status=404,
                error={"error": "not_found", "code": "not_found", "trace_id": str(uuid.uuid4())},
            )

        if getattr(project, "deleted_at", None) is not None:
            return SaveResult(
                ok=False,
                http_status=404,
                error={
                    "error": "project_deleted",
                    "code": "project_deleted",
                    "message": "Project is deleted; restore it before saving",
                    "trace_id": str(uuid.uuid4()),
                },
            )

        enforce = optimistic_save_enabled() and not force
        if enforce and base_revision is not None:
            if int(base_revision) != int(project.content_revision):
                return SaveResult(
                    ok=False,
                    http_status=409,
                    project=project,
                    error=conflict_body(project),
                )
        if enforce and base_updated_at is not None and project.updated_at:
            # Allow small clock skew (1s) — compare to seconds
            server_ts = project.updated_at
            if abs((server_ts - base_updated_at).total_seconds()) > 1 and base_revision is None:
                # Only use updated_at when revision not provided (legacy clients)
                return SaveResult(
                    ok=False,
                    http_status=409,
                    project=project,
                    error=conflict_body(
                        project,
                        message="Design timestamp mismatch — reload before saving",
                    ),
                )

        try:
            normalized = normalize_design_data(
                design_data,
                previous=project.design_data if isinstance(project.design_data, dict) else None,
            )
        except DesignDataError as exc:
            return SaveResult(
                ok=False,
                http_status=400,
                error={
                    "error": exc.message,
                    "code": exc.code,
                    "trace_id": str(uuid.uuid4()),
                },
            )

        version_created = None
        previous_design = project.design_data if isinstance(project.design_data, dict) else {}
        previous_content = {key: value for key, value in previous_design.items() if key != 'schema_version'}
        normalized_content = {key: value for key, value in normalized.items() if key != 'schema_version'}
        if create_version and previous_design and previous_content != normalized_content:
            latest = project.versions.order_by("-version_number").first()
            next_version = (latest.version_number + 1) if latest else 1
            if project.versions.count() >= 50:
                oldest = project.versions.order_by("version_number").first()
                if oldest:
                    oldest.delete()
            ProjectVersion.objects.create(
                project=project,
                version_number=next_version,
                design_data=project.design_data,
                created_by=user,
            )
            version_created = next_version

        project.design_data = normalized
        project.content_revision = int(project.content_revision or 0) + 1
        project.save()
        return SaveResult(
            ok=True,
            project=project,
            version_created=version_created,
            http_status=200,
        )


def project_backup_dir() -> Path:
    base = Path(getattr(settings, "BASE_DIR", Path.cwd()))
    path = base / "backups" / "projects"
    path.mkdir(parents=True, exist_ok=True)
    return path


def export_project_backup(project: Project) -> dict:
    """Write a verified JSON backup of one project (editable design_data preserved)."""
    payload = {
        "format": "aid_project_backup_v1",
        "exported_at": timezone.now().isoformat(),
        "project": {
            "id": project.id,
            "name": project.name,
            "description": project.description,
            "project_type": project.project_type,
            "canvas_width": project.canvas_width,
            "canvas_height": project.canvas_height,
            "canvas_background": project.canvas_background,
            "design_data": project.design_data,
            "content_revision": getattr(project, "content_revision", 0),
            "ai_prompt": project.ai_prompt,
            "color_palette": project.color_palette,
            "suggested_fonts": project.suggested_fonts,
            "is_public": project.is_public,
            "updated_at": project.updated_at.isoformat() if project.updated_at else None,
            "user_id": project.user_id,
        },
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    checksum = hashlib.sha256(raw).hexdigest()
    payload["checksum_sha256"] = checksum

    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"project_{project.id}_{ts}.json"
    path = project_backup_dir() / filename
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    # Verify round-trip
    verify = json.loads(path.read_text(encoding="utf-8"))
    verify_copy = dict(verify)
    stored_sum = verify_copy.pop("checksum_sha256", None)
    recalc = hashlib.sha256(
        json.dumps(verify_copy, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    if stored_sum != recalc:
        raise RuntimeError("backup_checksum_mismatch")

    return {
        "backup_path": str(path),
        "filename": filename,
        "checksum_sha256": checksum,
        "project_id": project.id,
        "content_revision": project.content_revision,
    }


def restore_project_from_backup(
    *,
    path: Path,
    user,
    create_if_missing: bool = True,
) -> Project:
    """Restore project fields from a backup file. Ownership must match user unless staff."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("format") != "aid_project_backup_v1":
        raise ValueError("unsupported_backup_format")
    stored = data.get("checksum_sha256")
    body = {k: v for k, v in data.items() if k != "checksum_sha256"}
    recalc = hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    if stored and stored != recalc:
        raise ValueError("backup_checksum_invalid")

    proj = data.get("project") or {}
    design = proj.get("design_data")
    if design is not None:
        design = normalize_design_data(design, previous=None)

    project_id = proj.get("id")
    with transaction.atomic():
        existing = Project.objects.filter(pk=project_id).first() if project_id else None
        if existing:
            if existing.user_id != user.id and not user.is_staff:
                raise PermissionError("recovery_forbidden")
            existing.name = proj.get("name") or existing.name
            existing.description = proj.get("description") or ""
            existing.project_type = proj.get("project_type") or existing.project_type
            existing.canvas_width = proj.get("canvas_width") or existing.canvas_width
            existing.canvas_height = proj.get("canvas_height") or existing.canvas_height
            existing.canvas_background = proj.get("canvas_background") or existing.canvas_background
            existing.design_data = design if design is not None else existing.design_data
            existing.content_revision = int(existing.content_revision or 0) + 1
            existing.deleted_at = None
            existing.save()
            return existing

        if not create_if_missing:
            raise FileNotFoundError("project_missing")

        owner_id = proj.get("user_id")
        if owner_id and int(owner_id) != int(user.id) and not user.is_staff:
            raise PermissionError("recovery_forbidden")

        return Project.objects.create(
            user=user,
            name=proj.get("name") or "Restored project",
            description=proj.get("description") or "",
            project_type=proj.get("project_type") or "graphic",
            canvas_width=proj.get("canvas_width") or 1920,
            canvas_height=proj.get("canvas_height") or 1080,
            canvas_background=proj.get("canvas_background") or "#FFFFFF",
            design_data=design or {},
            content_revision=1,
            deleted_at=None,
        )


def soft_delete_project(project: Project) -> Project:
    # Snapshot before delete for recovery
    try:
        export_project_backup(project)
    except Exception:
        pass
    project.deleted_at = timezone.now()
    project.save(update_fields=["deleted_at", "updated_at"])
    return project


def undelete_project(project: Project) -> Project:
    project.deleted_at = None
    project.content_revision = int(project.content_revision or 0) + 1
    project.save(update_fields=["deleted_at", "content_revision", "updated_at"])
    return project
