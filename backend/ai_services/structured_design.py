"""Editable text-to-design evaluation and targeted regeneration helpers."""
from __future__ import annotations

from copy import deepcopy
from typing import Any


class TargetedRegenerationError(ValueError):
    pass


def _element_key(element: dict[str, Any]) -> str | None:
    value = element.get("id", element.get("uuid"))
    return str(value) if value is not None else None


def _is_user_protected(element: dict[str, Any]) -> bool:
    metadata = element.get("metadata") if isinstance(element.get("metadata"), dict) else {}
    return any((
        element.get("locked") is True,
        element.get("is_locked") is True,
        element.get("manually_adjusted") is True,
        element.get("user_modified") is True,
        element.get("isModified") is True,
        metadata.get("manually_adjusted") is True,
        metadata.get("user_modified") is True,
    ))


def _collection_key(document: dict[str, Any]) -> str:
    for key in ("components", "objects", "elements"):
        if key in document:
            return key
    raise TargetedRegenerationError("Document has no editable component collection")


def prepare_targeted_regeneration(document: Any, target_ids: list[str]) -> dict[str, Any]:
    """Return a model context containing only eligible targets, preserving metadata."""
    if not isinstance(document, dict):
        raise TargetedRegenerationError("Current design must be an object")
    if not isinstance(target_ids, list) or not target_ids or any(not isinstance(v, str) or not v for v in target_ids):
        raise TargetedRegenerationError("target_ids must be a non-empty list of element ids")
    if len(set(target_ids)) != len(target_ids):
        raise TargetedRegenerationError("target_ids must be unique")
    key = _collection_key(document)
    elements = document.get(key)
    if not isinstance(elements, list) or any(not isinstance(item, dict) for item in elements):
        raise TargetedRegenerationError("Editable component collection is malformed")
    by_id = {_element_key(item): item for item in elements if _element_key(item) is not None}
    missing = [item for item in target_ids if item not in by_id]
    if missing:
        raise TargetedRegenerationError("One or more target elements no longer exist")
    protected = [item for item in target_ids if _is_user_protected(by_id[item])]
    editable = [item for item in target_ids if item not in protected]
    if not editable:
        raise TargetedRegenerationError(
            "Selected elements are locked or manually edited; select an editable element."
        )
    context = {k: deepcopy(v) for k, v in document.items() if k != key}
    context[key] = [deepcopy(by_id[item]) for item in editable]
    context["_target_ids"] = editable
    context["_preserved_protected_ids"] = protected
    return context


def merge_targeted_regeneration(
    document: Any,
    generated: Any,
    target_ids: list[str],
) -> dict[str, Any]:
    """Replace only selected, unprotected elements; retain the editable document.

    Generated entries with ids must match selected targets. Entries without ids
    map to eligible targets in request order. Missing outputs retain originals.
    Unknown keys, unrelated elements, locked layers, and manual edits survive.
    """
    context = prepare_targeted_regeneration(document, target_ids)
    if not isinstance(generated, dict):
        raise TargetedRegenerationError("Generated design must be a structured object")
    target_key = _collection_key(document)
    generated_key = target_key if target_key in generated else next(
        (key for key in ("components", "objects", "elements") if key in generated), None
    )
    incoming = generated.get(generated_key) if generated_key else None
    if not isinstance(incoming, list) or any(not isinstance(item, dict) for item in incoming):
        raise TargetedRegenerationError("Generated editable elements are malformed")

    original = deepcopy(document)
    original_elements = original[target_key]
    editable_ids = context["_target_ids"]
    protected_ids = set(context["_preserved_protected_ids"])
    replacement_by_id: dict[str, dict[str, Any]] = {}
    unkeyed: list[dict[str, Any]] = []
    for item in incoming:
        item_id = _element_key(item)
        if item_id is None:
            unkeyed.append(deepcopy(item))
        elif item_id in editable_ids:
            replacement_by_id[item_id] = deepcopy(item)
        else:
            raise TargetedRegenerationError("Generated element id is outside the requested target scope")
    for item_id, item in zip(editable_ids, unkeyed):
        replacement_by_id.setdefault(item_id, item)

    for index, element in enumerate(original_elements):
        item_id = _element_key(element)
        if item_id in replacement_by_id and item_id not in protected_ids:
            replacement = replacement_by_id[item_id]
            replacement["id"] = item_id
            original_elements[index] = replacement
    return original


def editable_geometry_score(design: Any) -> dict[str, int | bool]:
    """Measure structured geometry coverage for fixture/evaluation reporting."""
    if not isinstance(design, dict):
        return {"editable": False, "components": 0, "geometry_complete": 0}
    key = next((k for k in ("components", "objects", "elements") if isinstance(design.get(k), list)), None)
    items = design.get(key, []) if key else []
    complete = sum(
        isinstance(item, dict)
        and isinstance(item.get("position"), dict)
        and isinstance(item.get("size"), dict)
        and all(axis in item["position"] for axis in ("x", "y"))
        and all(axis in item["size"] for axis in ("width", "height"))
        for item in items
    )
    return {"editable": bool(items) and complete == len(items), "components": len(items), "geometry_complete": complete}


def visible_overlap_count(design: dict[str, Any]) -> int:
    """Count partial overlaps between editable text/content elements.

    Geometric marks and backgrounds intentionally layer; this metric focuses
    on text, buttons, and input labels where collisions harm legibility.
    Fully-contained child text inside a control is treated as intentional.
    """
    key = next((k for k in ("components", "objects", "elements") if isinstance(design.get(k), list)), None)
    items = design.get(key, []) if key else []
    boxes = []
    for item in items:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("type") or "").lower()
        subtype = str(item.get("subtype") or "").lower()
        if kind not in {"text", "textbox", "button", "input", "textarea"} and subtype not in {"copy", "wordmark", "tagline", "cta"}:
            continue
        pos, size = item.get("position") or {}, item.get("size") or {}
        try:
            x, y = float(pos["x"]), float(pos["y"])
            w, h = float(size["width"]), float(size["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if w <= 0 or h <= 0:
            continue
        boxes.append((x, y, x+w, y+h))
    count = 0
    for i, a in enumerate(boxes):
        for b in boxes[i+1:]:
            ix = min(a[2], b[2]) - max(a[0], b[0])
            iy = min(a[3], b[3]) - max(a[1], b[1])
            if ix <= 0 or iy <= 0:
                continue
            contained = (
                (a[0] <= b[0] and a[1] <= b[1] and a[2] >= b[2] and a[3] >= b[3])
                or (b[0] <= a[0] and b[1] <= a[1] and b[2] >= a[2] and b[3] >= a[3])
            )
            if not contained:
                count += 1
    return count
