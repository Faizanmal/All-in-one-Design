"""
Backlog / release-gate doc integrity:
- P0/P1 tasks declare owner, regression_test, acceptance_gate
- No unverified vulnerability severity claims
"""
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
IMPL = ROOT / "docs" / "implementation"
BACKLOG = IMPL / "BACKLOG.md"
GATES = IMPL / "RELEASE_GATES.md"

TASK_BLOCK = re.compile(
    r"<!--\s*TASK\s*(.*?)\s*-->",
    re.DOTALL | re.IGNORECASE,
)

FIELD = re.compile(
    r"^(id|priority|owner|status|regression_test|acceptance_gate)\s*:\s*(.+)$",
    re.IGNORECASE | re.MULTILINE,
)

REQUIRED = ("id", "priority", "owner", "status", "regression_test", "acceptance_gate")

# Phrases that assert unverified exploitability / CVE theater
BANNED_CLAIM = re.compile(
    r"("
    r"confirmed\s+rce|"
    r"critical\s+remote\s+code\s+execution|"
    r"actively\s+exploited\s+in\s+this\s+app|"
    r"CVE-\d{4}-\d+\s+is\s+exploitable\s+here|"
    r"unpatched\s+zero[- ]day"
    r")",
    re.IGNORECASE,
)


def _parse_tasks(text: str):
    tasks = []
    for block in TASK_BLOCK.findall(text):
        data = {}
        for match in FIELD.finditer(block):
            data[match.group(1).lower()] = match.group(2).strip()
        tasks.append(data)
    return tasks


@pytest.mark.unit
def test_implementation_docs_exist():
    assert BACKLOG.is_file()
    assert GATES.is_file()


@pytest.mark.unit
def test_every_p0_p1_task_has_required_fields():
    text = BACKLOG.read_text(encoding="utf-8")
    tasks = _parse_tasks(text)
    assert tasks, "BACKLOG.md must contain <!-- TASK --> blocks"
    p0_p1 = [t for t in tasks if t.get("priority", "").upper() in ("P0", "P1")]
    assert p0_p1, "Expected at least one P0/P1 task"
    for task in p0_p1:
        missing = [f for f in REQUIRED if not task.get(f)]
        assert not missing, f"Task {task.get('id', '?')} missing fields: {missing}"
        assert task["status"].lower() in ("done", "open")
        assert task["regression_test"]
        assert task["acceptance_gate"]
        assert task["owner"]


@pytest.mark.unit
def test_done_p0_tasks_reference_existing_regression_paths():
    """Done P0 items should point at tests that exist in the repo."""
    text = BACKLOG.read_text(encoding="utf-8")
    tasks = _parse_tasks(text)
    for task in tasks:
        if task.get("priority", "").upper() != "P0":
            continue
        if task.get("status", "").lower() != "done":
            continue
        ref = task["regression_test"]
        # Allow pytest node ids and semicolon-separated lists
        path_parts = [p.split("::")[0].strip() for p in re.split(r"[;]", ref) if p.strip()]
        for path_part in path_parts:
            candidates = [
                ROOT / "backend" / path_part,
                ROOT / path_part,
                ROOT / "frontend" / path_part,
            ]
            assert any(c.exists() for c in candidates), (
                f"{task['id']} regression_test path not found: {path_part}"
            )


@pytest.mark.unit
def test_backlog_has_no_unverified_vuln_claims():
    combined = BACKLOG.read_text(encoding="utf-8") + "\n" + GATES.read_text(encoding="utf-8")
    match = BANNED_CLAIM.search(combined)
    assert match is None, f"Unverified vuln claim found: {match.group(0)}"
    # Positive honesty markers
    lowered = combined.lower()
    assert "no unverified vulnerability" in lowered or "unverified vulnerability claims" in lowered


@pytest.mark.unit
def test_release_gates_cover_core_loop_and_authz():
    text = GATES.read_text(encoding="utf-8").lower()
    for needle in (
        "create",
        "save",
        "reopen",
        "export",
        "404",
        "503",
        "design_data",
        "health",
    ):
        assert needle in text, f"RELEASE_GATES missing: {needle}"
