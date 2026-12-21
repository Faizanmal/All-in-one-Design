"""Validation helpers for the public plugin intent boundary.

Plugin execution is deliberately unavailable until an isolated runtime is
implemented. These validators keep malformed or scope-expanding requests from
reaching that boundary in the meantime.
"""
import re


MAX_INTENT_BYTES = 64 * 1024
FUNCTION_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
ALLOWED_EVENTS = frozenset({
    "project.open", "project.save", "element.select", "element.create",
    "element.update", "element.delete", "export.start", "export.complete",
    "ai.generate", "canvas.click", "shortcut",
})


def validate_plugin_intent(data):
    """Return a stable public error string, or None for a well-shaped intent."""
    if not isinstance(data, dict):
        return "Request body must be a JSON object"
    if len(str(data).encode("utf-8")) > MAX_INTENT_BYTES:
        return "Request body exceeds the 64 KiB limit"
    function_name = data.get("function", "main")
    if not isinstance(function_name, str) or not FUNCTION_NAME.fullmatch(function_name):
        return "Invalid plugin function name"
    args = data.get("args", {})
    if not isinstance(args, dict):
        return "Plugin args must be a JSON object"
    event_name = data.get("event")
    if event_name is not None and event_name not in ALLOWED_EVENTS:
        return "Unsupported plugin event"
    permissions = data.get("permissions")
    if permissions is not None:
        return "Permissions cannot be supplied by an execution request"
    return None
