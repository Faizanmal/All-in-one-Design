"""Behavior tests for rollback migration policy, release gating and rollback recovery."""
from __future__ import annotations

import os
import gzip
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
import sys

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.backup import backup_database

MIGRATION_CHECK = ROOT / "scripts" / "check_rollback_compatible_migrations.py"
REMOTE_DEPLOY = ROOT / "scripts" / "remote-release-deploy.sh"
CI_DEPLOY = ROOT / "scripts" / "ci-deploy-api.sh"


def run(command: list[str], cwd: Path, **kwargs) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(command, cwd=cwd, text=True, capture_output=True, **kwargs)
    if result.returncode:
        raise AssertionError(f"Command failed ({result.returncode}): {command!r}\n{result.stderr}")
    return result


class MigrationRollbackPolicyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        run(["git", "init", "-q", "-b", "main"], self.root)
        run(["git", "config", "user.email", "release-tests@example.invalid"], self.root)
        run(["git", "config", "user.name", "Release tests"], self.root)
        migration = self.root / "backend" / "sample" / "migrations"
        migration.mkdir(parents=True)
        (migration / "0001_initial.py").write_text("from django.db import migrations\noperations = []\n")
        run(["git", "add", "."], self.root)
        run(["git", "commit", "-qm", "base"], self.root)
        self.base = run(["git", "rev-parse", "HEAD"], self.root).stdout.strip()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def check(self, operation: str) -> subprocess.CompletedProcess[str]:
        migration = self.root / "backend" / "sample" / "migrations" / "0002_release.py"
        migration.write_text(f"from django.db import migrations\noperations = [migrations.{operation}]\n")
        run(["git", "add", "."], self.root)
        run(["git", "commit", "-qm", "release"], self.root)
        head = run(["git", "rev-parse", "HEAD"], self.root).stdout.strip()
        return subprocess.run(
            [sys.executable, str(MIGRATION_CHECK), "--base", self.base, "--head", head, "--repo-root", str(self.root)],
            cwd=ROOT,
            text=True,
            capture_output=True,
        )

    def test_additive_migration_keeps_previous_release_compatible(self) -> None:
        result = self.check("AddField(model_name='project', name='revision', field=None)")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("1 changed migration file", result.stdout)

    def test_destructive_and_data_migrations_block_release(self) -> None:
        for operation in ("RemoveField(model_name='project', name='legacy')", "RunPython(forward)"):
            with self.subTest(operation=operation):
                result = self.check(operation)
                self.assertEqual(result.returncode, 1)
                self.assertIn("rollback compatibility gate failed", result.stderr.lower())


class ReleaseWorkflowGateTests(unittest.TestCase):
    def test_build_and_deploy_require_every_release_gate(self) -> None:
        workflow = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
        jobs = workflow["jobs"]
        required = {"backend-test", "frontend-test", "browser-e2e", "security-scan"}
        self.assertTrue(required.issubset(set(jobs["build"]["needs"])))
        required.add("build")
        required.add("release-dispatch-policy")
        self.assertTrue(required.issubset(set(jobs["deploy"]["needs"])))
        self.assertTrue(required.issubset(set(jobs["deploy-staging"]["needs"])))
        self.assertEqual(jobs["staging-load-probe"]["needs"], ["deploy-staging"])
        self.assertIn("inputs.deploy_staging", jobs["staging-load-probe"]["if"])
        self.assertIn("inputs.run_staging_load_probe", jobs["staging-load-probe"]["if"])
        self.assertIn("workflow_dispatch", str(workflow.get("on", workflow.get(True, {}))))


class ReleaseBackupValidationTests(unittest.TestCase):
    def test_valid_dump_is_preserved_and_corrupt_dump_blocks_backup(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            backup_dir = Path(directory)
            valid = gzip.compress(b"CREATE TABLE projects_project (id integer);\n")
            with patch("scripts.backup.run", side_effect=lambda _cmd, stdout: stdout.write(valid)):
                path = backup_database("docker-compose.yml", backup_dir, "valid")
            with gzip.open(path, "rb") as archive:
                self.assertIn(b"projects_project", archive.read())

            with patch("scripts.backup.run", side_effect=lambda _cmd, stdout: stdout.write(b"truncated")):
                with self.assertRaises((OSError, EOFError)):
                    backup_database("docker-compose.yml", backup_dir, "corrupt")


class StagingRollbackBehaviorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.origin = self.root / "origin.git"
        self.seed = self.root / "seed"
        self.deploy = self.root / "staging-checkout"
        self.bin = self.root / "bin"
        self.bin.mkdir()
        run(["git", "init", "-q", "--bare", str(self.origin)], self.root)
        run(["git", "init", "-q", "-b", "main", str(self.seed)], self.root)
        run(["git", "-C", str(self.seed), "config", "user.email", "release-tests@example.invalid"], self.root)
        run(["git", "-C", str(self.seed), "config", "user.name", "Release tests"], self.root)

        scripts = self.seed / "scripts"
        scripts.mkdir()
        shutil.copy2(REMOTE_DEPLOY, scripts / REMOTE_DEPLOY.name)
        (self.seed / ".env").write_text("staging-test-only\n")
        (scripts / "backup.py").write_text(
            "import os\nfrom pathlib import Path\nPath(os.environ['BACKUP_MARKER']).write_text('database-and-media-backup')\n"
        )
        self.state = self.root / "running-release.txt"
        self.data = self.root / "persisted-project.txt"
        self.data.write_text("editable-design-revision-17")
        self.backup_marker = self.root / "backup-created.txt"
        self.observed_data = self.root / "observed-data.txt"
        deploy_script = scripts / "deploy-gcp.sh"
        deploy_script.write_text(self.release_script("previous"))
        run(["git", "-C", str(self.seed), "add", "."], self.root)
        run(["git", "-C", str(self.seed), "commit", "-qm", "previous healthy release"], self.root)
        self.previous = run(["git", "-C", str(self.seed), "rev-parse", "HEAD"], self.root).stdout.strip()
        self.deploy.mkdir()
        run(["git", "init", "-q", "-b", "main", str(self.deploy)], self.root)
        shutil.copytree(self.seed / "scripts", self.deploy / "scripts")
        shutil.copy2(self.seed / ".env", self.deploy / ".env")
        shutil.copytree(self.seed / ".git" / "objects", self.deploy / ".git" / "objects", dirs_exist_ok=True)
        run(["git", "-C", str(self.deploy), "config", "user.email", "release-tests@example.invalid"], self.root)
        run(["git", "-C", str(self.deploy), "config", "user.name", "Release tests"], self.root)
        run(["git", "-C", str(self.deploy), "update-ref", "refs/heads/main", self.previous], self.root)
        run(["git", "-C", str(self.deploy), "remote", "add", "origin", str(self.origin)], self.root)
        (self.deploy / "scripts" / "deploy-gcp.sh").write_text(self.release_script("candidate"))
        run(["git", "-C", str(self.deploy), "add", "."], self.root)
        run(["git", "-C", str(self.deploy), "commit", "-qm", "candidate"], self.root)
        self.candidate = run(["git", "-C", str(self.deploy), "rev-parse", "HEAD"], self.root).stdout.strip()
        run(["git", "-C", str(self.deploy), "checkout", "--detach", self.previous], self.root)

        docker = self.bin / "docker"
        docker.write_text(
            "#!/usr/bin/env bash\n"
            "state=$(cat \"$RELEASE_STATE_FILE\" 2>/dev/null || true)\n"
            "if [[ \"$*\" == *'/health/ready/'* && \"${FAIL_CANDIDATE_HEALTH:-false}\" == true && \"$state\" == candidate ]]; then exit 1; fi\n"
            "[[ -f \"$PERSISTENT_DATA_FILE\" ]] || exit 1\n"
            "exit 0\n"
        )
        docker.chmod(0o755)
        self.state.write_text("previous")
        self.environment = os.environ.copy()
        self.environment.update({
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "RELEASE_STATE_FILE": str(self.state),
            "PERSISTENT_DATA_FILE": str(self.data),
            "BACKUP_MARKER": str(self.backup_marker),
            "OBSERVED_DATA_FILE": str(self.observed_data),
            "DEPLOY_HEALTH_TIMEOUT_SECONDS": "1",
        })

    def release_script(self, release: str) -> str:
        return (
            "#!/usr/bin/env bash\nset -euo pipefail\n"
            f"printf '%s\\n' '{release}' > \"$RELEASE_STATE_FILE\"\n"
            "cat \"$PERSISTENT_DATA_FILE\" > \"$OBSERVED_DATA_FILE\"\n"
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def deploy_candidate(self, *, force_rollback: bool, fail_health: bool = False) -> subprocess.CompletedProcess[str]:
        environment = self.environment.copy()
        environment["FAIL_CANDIDATE_HEALTH"] = "true" if fail_health else "false"
        return subprocess.run(
            ["bash", "scripts/remote-release-deploy.sh", str(self.deploy), self.candidate, "staging", str(force_rollback).lower()],
            cwd=self.deploy,
            env=environment,
            text=True,
            capture_output=True,
            timeout=30,
        )

    def assert_previous_release_restored(self) -> None:
        self.assertEqual(self.state.read_text().strip(), "previous")
        self.assertEqual((self.deploy / ".git").exists(), True)
        self.assertEqual(run(["git", "-C", str(self.deploy), "rev-parse", "HEAD"], self.root).stdout.strip(), self.previous)
        self.assertEqual(self.data.read_text(), "editable-design-revision-17")
        self.assertEqual(self.observed_data.read_text(), "editable-design-revision-17")
        self.assertTrue(self.backup_marker.exists())

    def test_production_cannot_request_forced_rollback_or_open_ssh(self) -> None:
        ssh_marker = self.root / "ssh-was-called.txt"
        fake_ssh = self.bin / "ssh"
        fake_ssh.write_text(f"#!/usr/bin/env bash\nprintf called > '{ssh_marker}'\n")
        fake_ssh.chmod(0o755)
        environment = self.environment.copy()
        environment.update({
            "DEPLOY_HOST": "deploy.example.invalid",
            "DEPLOY_USER": "releasebot",
            "DEPLOY_PATH": "/srv/app",
            "DEPLOY_SSH_KEY": "test-only-private-key",
            "DEPLOY_KNOWN_HOSTS": "deploy.example.invalid ssh-ed25519 AAAATEST",
            "GITHUB_SHA": "a" * 40,
            "DEPLOY_ENVIRONMENT": "production",
            "DEPLOY_FORCE_ROLLBACK": "true",
        })
        result = subprocess.run(
            ["bash", str(CI_DEPLOY)],
            cwd=ROOT,
            env=environment,
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("staging-only", result.stderr)
        self.assertFalse(ssh_marker.exists())

    def test_staging_rollback_drill_restores_code_and_preserves_persisted_design(self) -> None:
        result = self.deploy_candidate(force_rollback=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("STAGING_ROLLBACK_DRILL_OK", result.stdout)
        self.assert_previous_release_restored()

    def test_unhealthy_candidate_fails_release_after_recovering_previous_build(self) -> None:
        result = self.deploy_candidate(force_rollback=False, fail_health=True)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("failed readiness checks", result.stdout + result.stderr)
        self.assert_previous_release_restored()


if __name__ == "__main__":
    unittest.main(verbosity=2)
