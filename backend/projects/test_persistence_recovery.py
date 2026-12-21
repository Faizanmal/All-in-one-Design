"""
06-data-integrity-and-recovery — concurrency, backup/restore, permissions.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from django.contrib.auth.models import User
from django.db import connection
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from projects.models import Project, ProjectVersion
from projects.persistence import (
    export_project_backup,
    restore_project_from_backup,
    save_design_atomic,
    soft_delete_project,
    undelete_project,
)


@override_settings(OPTIMISTIC_SAVE_CONCURRENCY=True, PROJECT_SOFT_DELETE=True)
class OptimisticSaveTests(TransactionTestCase):
    def setUp(self):
        self.user = User.objects.create_user('persist_u', 'p@ex.com', 'pass')
        self.project = Project.objects.create(
            user=self.user,
            name='Concurrency Project',
            project_type='graphic',
            design_data={'schema_version': 1, 'objects': [{'type': 'rect', 'id': 'a'}]},
            content_revision=0,
        )

    def test_parallel_saves_one_wins_other_conflicts(self):
        def attempt(i):
            return save_design_atomic(
                project_id=self.project.id,
                user=self.user,
                design_data={
                    'schema_version': 1,
                    'objects': [{'type': 'rect', 'id': f'obj-{i}'}],
                },
                base_revision=0,
                create_version=True,
            )

        if connection.vendor == 'sqlite':
            # Sequential simulation of stale base_revision
            r1 = attempt(1)
            r2 = attempt(2)
            results = [r1, r2]
        else:
            results = []
            with ThreadPoolExecutor(max_workers=4) as pool:
                futs = [pool.submit(attempt, i) for i in range(4)]
                for f in as_completed(futs):
                    results.append(f.result())

        ok = [r for r in results if r.ok]
        conflicted = [r for r in results if not r.ok and r.http_status == 409]
        self.assertGreaterEqual(len(ok), 1)
        self.assertGreaterEqual(len(conflicted), 1)
        for c in conflicted:
            self.assertEqual(c.error.get('code'), 'save_conflict')
            self.assertIn('resolution', c.error)
            self.assertIn('reload', c.error['resolution']['options'])

        self.project.refresh_from_db()
        self.assertGreaterEqual(self.project.content_revision, 1)
        # Winner is editable JSON — not a raster
        self.assertIsInstance(self.project.design_data, dict)
        self.assertIn('objects', self.project.design_data)

    def test_identical_resave_with_matching_revision_ok(self):
        r1 = save_design_atomic(
            project_id=self.project.id,
            user=self.user,
            design_data={'schema_version': 1, 'objects': [{'type': 'circle'}]},
            base_revision=0,
        )
        self.assertTrue(r1.ok)
        rev = r1.project.content_revision
        r2 = save_design_atomic(
            project_id=self.project.id,
            user=self.user,
            design_data={'schema_version': 1, 'objects': [{'type': 'circle'}]},
            base_revision=rev,
            create_version=False,
        )
        self.assertTrue(r2.ok)

    def test_force_overwrite_after_conflict(self):
        save_design_atomic(
            project_id=self.project.id,
            user=self.user,
            design_data={'schema_version': 1, 'objects': [{'type': 'a'}]},
            base_revision=0,
        )
        stale = save_design_atomic(
            project_id=self.project.id,
            user=self.user,
            design_data={'schema_version': 1, 'objects': [{'type': 'stale'}]},
            base_revision=0,
        )
        self.assertFalse(stale.ok)
        forced = save_design_atomic(
            project_id=self.project.id,
            user=self.user,
            design_data={'schema_version': 1, 'objects': [{'type': 'forced'}]},
            base_revision=0,
            force=True,
        )
        self.assertTrue(forced.ok)
        self.assertEqual(forced.project.design_data['objects'][0]['type'], 'forced')


@override_settings(OPTIMISTIC_SAVE_CONCURRENCY=True, PROJECT_SOFT_DELETE=True)
class BackupRestoreRecoveryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user('bak_u', 'b@ex.com', 'pass')
        self.other = User.objects.create_user('bak_o', 'o@ex.com', 'pass')
        self.project = Project.objects.create(
            user=self.user,
            name='Backup Project',
            project_type='graphic',
            design_data={
                'schema_version': 1,
                'objects': [{'type': 'text', 'text': 'keep-me'}],
                'vector_paths': [{'id': 'vp1'}],
            },
            content_revision=3,
        )
        self.client = APIClient()

    def test_backup_and_restore_corrupted_design(self):
        meta = export_project_backup(self.project)
        path = Path(meta['backup_path'])
        self.assertTrue(path.is_file())

        # Corrupt / wipe live design (simulates bad write)
        self.project.design_data = {'schema_version': 1, 'objects': []}
        self.project.save(update_fields=['design_data'])

        restored = restore_project_from_backup(path=path, user=self.user)
        self.assertIsInstance(restored.design_data, dict)
        self.assertEqual(restored.design_data['objects'][0]['text'], 'keep-me')
        self.assertEqual(restored.design_data['vector_paths'][0]['id'], 'vp1')
        self.assertIsNone(restored.deleted_at)

    def test_soft_delete_and_recover(self):
        soft_delete_project(self.project)
        self.project.refresh_from_db()
        self.assertIsNotNone(self.project.deleted_at)

        self.client.force_authenticate(user=self.user)
        # Hidden from list
        listed = self.client.get('/api/v1/projects/')
        self.assertEqual(listed.status_code, 200)
        payload = listed.json()
        rows = payload.get('results', payload) if isinstance(payload, dict) else payload
        ids = [r.get('id') for r in rows if isinstance(r, dict)]
        self.assertNotIn(self.project.id, ids)

        recover = self.client.post(f'/api/v1/projects/{self.project.id}/recover/')
        self.assertEqual(recover.status_code, 200)
        self.project.refresh_from_db()
        self.assertIsNone(self.project.deleted_at)

    def test_version_restore_recovers_prior_editable_state(self):
        ProjectVersion.objects.create(
            project=self.project,
            version_number=1,
            design_data={'schema_version': 1, 'objects': [{'type': 'old'}]},
            created_by=self.user,
        )
        self.project.design_data = {'schema_version': 1, 'objects': [{'type': 'new'}]}
        self.project.save()

        self.client.force_authenticate(user=self.user)
        resp = self.client.post(
            f'/api/v1/projects/{self.project.id}/restore_version/',
            {'version_number': 1},
            format='json',
        )
        self.assertEqual(resp.status_code, 200)
        self.project.refresh_from_db()
        self.assertEqual(self.project.design_data['objects'][0]['type'], 'old')

    def test_negative_permission_other_cannot_restore_backup(self):
        meta = export_project_backup(self.project)
        path = Path(meta['backup_path'])
        with self.assertRaises(PermissionError):
            restore_project_from_backup(path=path, user=self.other)

        self.client.force_authenticate(user=self.other)
        resp = self.client.post(
            '/api/v1/projects/restore_backup/',
            {'filename': meta['filename']},
            format='json',
        )
        self.assertIn(resp.status_code, (403, 404))

    def test_api_save_conflict_returns_409(self):
        self.client.force_authenticate(user=self.user)
        ok = self.client.post(
            f'/api/v1/projects/{self.project.id}/save_design/',
            {
                'design_data': {'schema_version': 1, 'objects': [{'type': 'x'}]},
                'base_revision': 3,
            },
            format='json',
        )
        self.assertEqual(ok.status_code, 200)
        conflict = self.client.post(
            f'/api/v1/projects/{self.project.id}/save_design/',
            {
                'design_data': {'schema_version': 1, 'objects': [{'type': 'y'}]},
                'base_revision': 3,
            },
            format='json',
        )
        self.assertEqual(conflict.status_code, 409)
        body = conflict.json()
        self.assertEqual(body.get('code'), 'save_conflict')
        self.assertIn('trace_id', body)

    def test_corrupt_save_rejected(self):
        self.client.force_authenticate(user=self.user)
        resp = self.client.post(
            f'/api/v1/projects/{self.project.id}/save_design/',
            {'design_data': 'corrupt', 'base_revision': 3},
            format='json',
        )
        self.assertEqual(resp.status_code, 400)


@override_settings(OPTIMISTIC_SAVE_CONCURRENCY=False)
class SoftConcurrencyFlagTests(TestCase):
    def test_flag_allows_stale_revision(self):
        user = User.objects.create_user('soft_c', 'sc@ex.com', 'pass')
        project = Project.objects.create(
            user=user,
            name='Flag',
            project_type='graphic',
            design_data={'schema_version': 1, 'objects': []},
            content_revision=5,
        )
        r = save_design_atomic(
            project_id=project.id,
            user=user,
            design_data={'schema_version': 1, 'objects': [{'type': 'z'}]},
            base_revision=0,
        )
        self.assertTrue(r.ok)
