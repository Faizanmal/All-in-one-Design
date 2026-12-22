#!/usr/bin/env python
"""
05-security-configuration CI entrypoint.

Runs:
  1) django check --deploy under backend.settings_prod (security posture)
  2) bandit (high/medium) when installed
  3) pip-audit / safety when installed (advisory — non-fatal unless --strict-vuln)

Exit non-zero on deploy-check failure or bandit HIGH findings.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]


def run(cmd: list[str], env: dict | None = None) -> int:
    print('+', ' '.join(cmd), flush=True)
    completed = subprocess.run(cmd, cwd=str(BACKEND), env=env)
    return int(completed.returncode)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--strict-vuln', action='store_true', help='Fail on advisory scanners')
    args = parser.parse_args()

    env = os.environ.copy()
    env['DJANGO_SETTINGS_MODULE'] = 'backend.settings_prod'
    env.setdefault('DEBUG', 'False')
    env.setdefault('FORCE_HTTPS', 'True')
    env.setdefault(
        'SECRET_KEY',
        'ci-only-prod-check-secret-key-replace-in-real-deploy-32b',
    )
    env.setdefault('ALLOWED_HOSTS', 'localhost,127.0.0.1,testserver,example.com')
    env.setdefault('CSRF_TRUSTED_ORIGINS', 'https://example.com')
    env.setdefault('CORS_ALLOWED_ORIGINS', 'https://example.com')
    env['TESTING'] = 'False'

    rc = run([sys.executable, 'manage.py', 'check', '--deploy'], env=env)
    if rc != 0:
        print('FAIL: manage.py check --deploy', flush=True)
        return rc

    # Tag-scoped security check (extra clarity in logs)
    rc2 = run([sys.executable, 'manage.py', 'check', '--deploy', '--tag', 'security'], env=env)
    if rc2 != 0:
        print('FAIL: security-tagged deploy check', flush=True)
        return rc2

    bandit_rc = 0
    try:
        import bandit  # noqa: F401
    except ImportError:
        print('bandit not installed — skip (pip install bandit)', flush=True)
    else:
        # High severity only for gate; medium remains advisory in CI logs
        bandit_rc = run([
            sys.executable, '-m', 'bandit', '-r', '.',
            '-x', './tests,./.venv,./venv,./migrations',
            '-lll',  # high
            '-f', 'txt',
        ])
        if bandit_rc != 0:
            print('FAIL: bandit HIGH findings', flush=True)
            return bandit_rc

    vuln_rc = 0
    for mod, tool in (
        ('pip_audit', [sys.executable, '-m', 'pip_audit', '-r', 'requirements.txt']),
        ('safety', [sys.executable, '-m', 'safety', 'check', '-r', 'requirements.txt']),
    ):
        try:
            __import__(mod if mod != 'pip_audit' else 'pip_audit')
        except ImportError:
            print(f'{mod} not installed — skip', flush=True)
            continue
        code = run(tool)
        if code != 0:
            vuln_rc = code
            print(f'advisory scanner exit {code}: {" ".join(tool)}', flush=True)
            break

    if args.strict_vuln and vuln_rc != 0:
        return vuln_rc

    print('PASS: security configuration checks', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
