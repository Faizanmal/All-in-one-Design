# Test matrix and CI evidence

This matrix names the behavior suites that protect the editor's highest-risk user journeys. The CI workflow runs the complete backend and frontend suites; these focused suites are useful for local reproduction and diagnosis.

| Contract | Behavior evidence | Local command |
| --- | --- | --- |
| Cross-account access, revoked collaborator, nested resources and export denial | `backend/projects/test_object_permissions.py` | `python -m pytest projects/test_object_permissions.py -q` |
| Editable PNG/SVG/PDF output, invalid scale, expired artifact, repeated export | `backend/projects/test_export_pipeline.py` | `python -m pytest projects/test_export_pipeline.py -q` |
| Concurrent/stale revision saves, backup restore, recovery, malformed save, other-account restore | `backend/projects/test_persistence_recovery.py` | `python -m pytest projects/test_persistence_recovery.py -q` |
| Sensitive/bogus event rejection, idempotent retries, opt-out/delete privacy and account isolation | `backend/analytics/test_privacy_contract.py` | `python -m pytest analytics/test_privacy_contract.py -q` |
| Create → edit/render → save → reopen → export, including empty snapshot rejection | `frontend/src/__tests__/e2e/core-editor-loop.test.tsx` | `npm test -- src/__tests__/e2e/core-editor-loop.test.tsx` |
| Real-browser first-project path, text editing, save/reopen, SVG download, visual diff, timeout retry and private-project denial | `frontend/e2e/editor-release.spec.ts` | `npm run test:e2e:browser` |
| Real editable export format and downloaded artifact permissions | `frontend/src/app/export/page.test.tsx`, `backend/projects/test_export_pipeline.py` | `npm test -- src/app/export/page.test.tsx` |
| Worker death after artifact write, broker enqueue failure, concurrent/repeated delivery, no billing duplicate, retry permission and AI timeout trace persistence | `backend/projects/test_job_lifecycle.py` | `python -m pytest projects/test_job_lifecycle.py -q` |
| User-visible export job trace, recovery retry, status refresh and authenticated artifact download | `frontend/src/components/export/ExportDialog.test.tsx` | `npm test -- src/components/export/ExportDialog.test.tsx` |
| AI timeout recovery guidance and support trace shown to the creator | `frontend/src/components/canvas/AdvancedAIGenerateDialog.test.tsx` | `npm test -- src/components/canvas/AdvancedAIGenerateDialog.test.tsx` |

The backend permission suite includes both denied requests and persistence assertions: attempts by another account, a public viewer, or a revoked collaborator cannot mutate the owner’s document or download private exports. The persistence suite verifies that corrupt input is rejected, backup restore retains editable JSON including `vector_paths`, and stale revisions do not silently overwrite newer edits. Export tests inspect actual image dimensions/pixels, SVG elements, PDF page geometry, authenticated ownership, quotas and expired downloads.

## CI gates and artifacts

`.github/workflows/ci.yml` runs on pushes to `main`, `master`, and `develop`, pull requests to `main` and `master`, and manual dispatch. Backend CI checks migrations, runs the full pytest suite with coverage, and uploads JUnit XML plus `coverage.xml`. A zero-test pytest run exits nonzero. Frontend CI runs lint, TypeScript, all Vitest behavior tests, performance budgets and the production build; it uploads the Vitest JSON summary and performance dashboard. A separate Windows browser job installs the pinned Playwright Chromium and runs the app against deterministic API fixtures. Browser tests compare the editor toolbar to a committed screenshot baseline and save primary-flow, failure-state, download, video/trace and JUnit/HTML evidence. The build and deploy jobs depend on the browser job. Missing reports fail the artifact step instead of silently producing an empty evidence artifact. Codecov upload remains advisory; the Actions artifact is the durable CI evidence.

## Manual reproduction

From `backend/`, configure the test settings and run the four backend commands above. From `frontend/`, run `npm run test:e2e:browser` for the Playwright scenarios, then run the Vitest commands above. In the app, create a project, edit an object, save, reload it, and export SVG or PNG. For the negative permission path, sign in as a second account and request the first account’s private project/export route; expect 404/403 with no document data. For recovery, submit malformed design JSON, confirm it is rejected, then restore the previously saved backup and confirm its objects and vector paths remain editable.

The local Windows SQLite profile stalled in `test_tampered_room_project_id`, which bridges an async database wrapper with `async_to_sync`. The local persistence run also left out `test_parallel_saves_one_wins_other_conflicts`; SQLite does not establish PostgreSQL row-lock behavior. CI uses PostgreSQL and retains both tests in the full suite. These are local-platform limitations, not skips in CI.
