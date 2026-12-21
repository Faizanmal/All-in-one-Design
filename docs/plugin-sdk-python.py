"""Minimal Python consumer example for the documented plugin REST contract."""
import requests


def execute_plugin(api_base, access_token, installation_id, function="main", args=None):
    response = requests.post(
        f"{api_base.rstrip('/')}/api/v1/plugins/installations/{installation_id}/execute/",
        headers={"Authorization": f"Bearer {access_token}"},
        json={"function": function, "args": args or {}}, timeout=15,
    )
    if response.status_code == 501:
        # Honest capability boundary: do not treat an unavailable operation as success.
        raise RuntimeError(response.json().get("code", "plugin_runtime_unavailable"))
    response.raise_for_status()
    return response.json()
