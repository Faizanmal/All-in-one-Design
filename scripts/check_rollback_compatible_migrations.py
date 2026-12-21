#!/usr/bin/env python3
"""Fail releases that remove or reshape schema required by the last release.

Use an expand/contract rollout: add nullable/new schema and dual-read/write first;
remove old schema only in a later release after the rollback window has closed.
"""
from __future__ import annotations

import argparse
import ast
import re
import subprocess
import sys
from pathlib import Path

BREAKING_OPERATIONS = {
    "AlterField",
    "DeleteModel",
    "RemoveField",
    "RenameField",
    "RenameModel",
    "RunSQL",
    "RunPython",
    "SeparateDatabaseAndState",
}
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def git(root: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(root), *args],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def changed_migrations(root: Path, base: str, head: str) -> list[Path]:
    names = git(
        root,
        "diff",
        "--name-only",
        "--diff-filter=ACM",
        base,
        head,
        "--",
        "backend",
    ).splitlines()
    return [
        root / name
        for name in names
        if name.endswith(".py")
        and "/migrations/" in name.replace("\\", "/")
        and not name.endswith("/migrations/__init__.py")
    ]


def breaking_operations(path: Path) -> list[tuple[int, str]]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    issues = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        function = node.func
        name = function.attr if isinstance(function, ast.Attribute) else ""
        if name in BREAKING_OPERATIONS:
            issues.append((node.lineno, name))
    return issues


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--repo-root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    root = args.repo_root.resolve()

    for label, sha in (("base", args.base), ("head", args.head)):
        if not SHA_RE.fullmatch(sha):
            print(f"Invalid {label} commit SHA", file=sys.stderr)
            return 2

    try:
        files = changed_migrations(root, args.base, args.head)
        problems = [
            (path, line, operation)
            for path in files
            for line, operation in breaking_operations(path)
        ]
    except (subprocess.CalledProcessError, SyntaxError, OSError) as exc:
        print(f"Could not inspect release migrations: {exc}", file=sys.stderr)
        return 2

    if problems:
        print("Rollback compatibility gate failed. Use an expand/contract migration:", file=sys.stderr)
        for path, line, operation in problems:
            print(f"{path.relative_to(root)}:{line}: {operation} can break the previous release", file=sys.stderr)
        return 1

    print(f"Rollback compatibility gate passed ({len(files)} changed migration file(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
