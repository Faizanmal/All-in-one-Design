"""
Forward-compatible design_data schema helpers.

Canonical editable artifact is structured JSON (Fabric-like `objects`, optional
AI `components`, workspace keys). Raster exports are outputs — never the source
of truth. Unknown keys are retained so older/newer clients can coexist.
"""
from __future__ import annotations

from copy import deepcopy
import math
import re
import uuid
from typing import Any, Dict, List, Optional, Tuple

# Bump when introducing breaking shape changes. Loaders must accept 0..CURRENT.
CURRENT_SCHEMA_VERSION = 1
MAX_DESIGN_DEPTH = 64
MAX_DESIGN_NODES = 100_000
MAX_DESIGN_BYTES = 20 * 1024 * 1024
MAX_ASSET_REFERENCE_LENGTH = 4096
MAX_INLINE_ASSET_BYTES = 5 * 1024 * 1024

WORKSPACE_KEYS = ("vector_paths", "whiteboard_elements")
EDITABLE_ROOT_KEYS = (
    "objects",
    "components",
    "layers",  # legacy synonym seen in older fixtures/tests
    "background",
    "backgroundColor",
    "version",  # Fabric canvas version string
    "schema_version",
    *WORKSPACE_KEYS,
)


class DesignDataError(ValueError):
    """Raised when design_data cannot be accepted for persistence."""

    def __init__(self, code: str, message: str):
        self.code = code
        self.message = message
        super().__init__(message)


def is_blank_design(data: Any) -> bool:
    if not isinstance(data, dict):
        return True
    for key in ("objects", "components", "layers"):
        val = data.get(key)
        if isinstance(val, list) and len(val) > 0:
            return False
    for key in WORKSPACE_KEYS:
        val = data.get(key)
        if val:
            return False
    return True


def validate_design_data(data: Any) -> Dict[str, Any]:
    """
    Validate inbound design_data for save.
    Accepts empty dict (blank canvas) and legacy shapes; rejects scalars/lists.
    """
    if data is None:
        raise DesignDataError("design_data_missing", "design_data is required")
    if isinstance(data, (str, bytes, bytearray)):
        raise DesignDataError(
            "design_data_invalid_type",
            "design_data must be a JSON object, not a string or raster payload",
        )
    if isinstance(data, list):
        raise DesignDataError(
            "design_data_invalid_type",
            "design_data must be a JSON object, not an array",
        )
    if not isinstance(data, dict):
        raise DesignDataError(
            "design_data_invalid_type",
            f"design_data must be a JSON object (got {type(data).__name__})",
        )

    seen: set[int] = set()
    nodes = 0

    def walk(value: Any, path: str, depth: int) -> None:
        nonlocal nodes
        nodes += 1
        if nodes > MAX_DESIGN_NODES or depth > MAX_DESIGN_DEPTH:
            raise DesignDataError("design_data_limit_exceeded", f"{path} exceeds schema limits")
        if isinstance(value, (dict, list)):
            identity = id(value)
            if identity in seen:
                raise DesignDataError("design_data_cycle", f"{path} contains a cycle")
            seen.add(identity)
            if isinstance(value, dict):
                for key, child in value.items():
                    if not isinstance(key, str):
                        raise DesignDataError("design_data_invalid_value", f"{path} has a non-string key")
                    child_path = f"{path}.{key}"
                    if key in ("transformMatrix", "transform_matrix") and child is not None:
                        valid = (isinstance(child, (list, tuple)) and len(child) in (6, 9)
                                 and all(isinstance(n, (int, float)) and not isinstance(n, bool)
                                         and math.isfinite(n) for n in child))
                        if not valid:
                            raise DesignDataError("design_data_invalid_transform", f"{child_path} must contain 6 or 9 finite numbers")
                    if key.lower() in {"src", "url", "uri", "href", "asset_url", "asset_data"} and isinstance(child, str):
                        if len(child) > MAX_ASSET_REFERENCE_LENGTH:
                            raise DesignDataError("design_data_asset_too_large", f"{child_path} exceeds the asset reference limit")
                        if child.startswith("data:"):
                            match = re.match(r"^data:[^,]*;base64,(.*)$", child, flags=re.DOTALL)
                            if match and len(match.group(1)) * 3 // 4 > MAX_INLINE_ASSET_BYTES:
                                raise DesignDataError("design_data_asset_too_large", f"{child_path} exceeds the inline asset limit")
                    walk(child, child_path, depth + 1)
            else:
                for index, child in enumerate(value):
                    walk(child, f"{path}[{index}]", depth + 1)
            seen.remove(identity)
        elif isinstance(value, float) and not math.isfinite(value):
            raise DesignDataError("design_data_invalid_value", f"{path} must be finite")
        elif not (value is None or isinstance(value, (str, int, float, bool))):
            raise DesignDataError("design_data_invalid_value", f"{path} is not a JSON value")

    walk(data, "design_data", 0)
    try:
        import json
        if len(json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")) > MAX_DESIGN_BYTES:
            raise DesignDataError("design_data_limit_exceeded", "design_data exceeds the maximum encoded size")
    except (TypeError, ValueError) as exc:
        if isinstance(exc, DesignDataError):
            raise
        raise DesignDataError("design_data_invalid_value", "design_data contains a malformed JSON value") from exc

    for key in ("objects", "components", "layers"):
        if key in data and data[key] is not None and not isinstance(data[key], list):
            raise DesignDataError(
                "design_data_invalid_field",
                f"design_data.{key} must be an array when present",
            )

    version = data.get("schema_version")
    if version is not None:
        try:
            if isinstance(version, bool) or not isinstance(version, int):
                raise TypeError
            version_int = version
        except (TypeError, ValueError) as exc:
            raise DesignDataError(
                "design_data_invalid_version",
                "schema_version must be an integer",
            ) from exc
        if version_int > CURRENT_SCHEMA_VERSION:
            # Forward-compatible: keep data but callers may warn.
            pass
        if version_int < 0:
            raise DesignDataError(
                "design_data_invalid_version",
                "schema_version must be >= 0",
            )

    return data


def legacy_to_canonical(data: Any) -> Dict[str, Any]:
    """Adapt supported pre-v1 layer documents into the v1 editable shape."""
    validated = validate_design_data(data)
    result = deepcopy(validated)
    if "objects" not in result and isinstance(result.get("layers"), list):
        converted = []
        for layer in result["layers"]:
            if not isinstance(layer, dict):
                raise DesignDataError("design_data_invalid_field", "legacy layers must contain objects")
            item = deepcopy(layer)
            if "content" in item and "text" not in item:
                item["text"] = item["content"]
            if "x" in item and "left" not in item:
                item["left"] = item["x"]
            if "y" in item and "top" not in item:
                item["top"] = item["y"]
            converted.append(item)
        result["objects"] = converted
    version = result.get("schema_version")
    # Preserve forward-versioned documents; this adapter must never downgrade them.
    if version is None or version < CURRENT_SCHEMA_VERSION:
        result["schema_version"] = CURRENT_SCHEMA_VERSION
    return result


def editor_to_canonical(editor_data: Any, *, source: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Combine a Fabric editor snapshot with the source document's unknown metadata."""
    editor = validate_design_data(editor_data)
    merged = deepcopy(source) if isinstance(source, dict) else {}
    merged.update(deepcopy(editor))
    merged["schema_version"] = CURRENT_SCHEMA_VERSION
    return validate_design_data(merged)


def normalize_design_data(
    data: Any,
    *,
    previous: Optional[Dict[str, Any]] = None,
    stamp_version: bool = True,
) -> Dict[str, Any]:
    """
    Normalize for persistence:
    - validate type/shape
    - deep-copy to avoid mutating request payloads
    - retain unknown keys
    - merge workspace keys from previous when omitted
    - stamp schema_version when missing
    """
    from .workspace_data import preserve_workspace_data

    validated = validate_design_data(data)
    normalized = deepcopy(validated)

    if previous:
        normalized = preserve_workspace_data(previous, normalized)

    if stamp_version and "schema_version" not in normalized:
        normalized["schema_version"] = CURRENT_SCHEMA_VERSION

    return normalized


def load_design_for_editor(data: Any) -> Tuple[Dict[str, Any], List[str]]:
    """
    Prepare stored design_data for the editor / reopen path.
    Returns (payload, warnings). Never converts to a raster.
    """
    warnings: List[str] = []
    if data is None or data == "":
        return {"schema_version": CURRENT_SCHEMA_VERSION, "objects": []}, [
            "empty_design_defaulted"
        ]

    if not isinstance(data, dict):
        raise DesignDataError(
            "design_data_corrupt",
            "Stored design_data is corrupted and cannot be loaded as editable JSON",
        )

    payload = deepcopy(data)
    version = payload.get("schema_version")
    if version is None:
        payload["schema_version"] = 0  # legacy unmarked
        warnings.append("legacy_unversioned")
    else:
        try:
            if int(version) > CURRENT_SCHEMA_VERSION:
                warnings.append("newer_schema_version")
        except (TypeError, ValueError):
            warnings.append("invalid_schema_version_coerced")
            payload["schema_version"] = 0

    # Lift legacy layer geometry into editable Fabric-like objects while retaining layers.
    if (
        isinstance(payload.get("layers"), list)
        and not payload.get("objects")
        and not payload.get("components")
    ):
        warnings.append("legacy_layers_shape")
        payload = legacy_to_canonical(payload)

    return payload, warnings


def describe_compatibility(data: Any) -> Dict[str, Any]:
    """Introspection helper for audits / admin."""
    try:
        payload, warnings = load_design_for_editor(data)
        compatibility = {
            "ok": True,
            "schema_version": payload.get("schema_version"),
            "blank": is_blank_design(payload),
            "has_objects": bool(payload.get("objects")),
            "has_components": bool(payload.get("components")),
            "has_workspace_keys": any(k in payload for k in WORKSPACE_KEYS),
            "warnings": warnings,
            # Do not let an older editor overwrite semantics it cannot validate.
            "editable": not any(
                warning in warnings
                for warning in ("newer_schema_version", "invalid_schema_version_coerced")
            ),
        }
        if not compatibility["editable"]:
            compatibility["trace_id"] = str(uuid.uuid4())
        return compatibility
    except DesignDataError as exc:
        return {
            "ok": False,
            "error": exc.code,
            "message": exc.message,
            "editable": False,
        }
