# Browser E2E and visual release report

**Status:** PASS for the locally executed browser and regression gates. The GitHub Actions workflow has been configured but was not run on a hosted runner in this task.

## Browser evidence

- Command: `cd frontend; $env:PLAYWRIGHT_PORT='3135'; npm run test:e2e:browser`
- Runtime: Playwright Chromium against the local Next.js app.
- Result: 3 passed, 0 failed (32.9 seconds).
- JUnit: `frontend/test-results/junit.xml` (3 tests, 0 failures, 0 errors).
- HTML report: `frontend/playwright-report/index.html`.
- Visual snapshot baseline: `frontend/e2e/editor-release.spec.ts-snapshots/editor-toolbar.png`.
- Screenshots: `frontend/test-results/**/primary-flow-editor.png`, `primary-flow-reopened.png`, `project-timeout-recovery.png`, `project-timeout-recovered.png`, and `private-project-denied.png`.
- Editable export: `frontend/test-results/**/editable-design.svg`.

The primary journey creates a project, adds and edits text, saves, reloads, confirms the edit remains in the canvas, and downloads SVG. Separate browser cases reproduce a 504 and verify the retry/trace feedback, then verify that a 404 private-project response does not disclose project data. The toolbar screenshot is compared against a committed visual baseline.

The browser suite routes HTTP API calls to an isolated in-memory fixture. It proves client workflow behavior but does not replace the database-backed permission tests. A WebSocket collaboration server is not started by the browser test; expected connection errors appear in the local dev log.

## Related checks

- `npx eslint src --quiet`: passed.
- `npx vitest run src/lib/text-style-schema.test.ts src/__tests__/dashboard.test.tsx src/__tests__/e2e/core-editor-loop.test.tsx --reporter=dot`: 19 passed across 3 files.
- `npx tsc --noEmit`: passed.
- Backend permission/export/persistence regressions: 40 passed, 1 known async-to-sync test deselected under the local Windows SQLite profile. The full PostgreSQL-backed CI suite remains authoritative for that case.

## CI wiring

`.github/workflows/ci.yml` adds a Windows `browser-e2e` job after `frontend-test`, installs Chromium, runs `npm run test:e2e:browser`, and uploads the HTML report and test-results directory with missing artifacts treated as an error. Deployment jobs require this browser gate. Hosted workflow execution and artifact upload were not observed locally.

## Reproduction

From `frontend`, run `npm ci`, `npx playwright install chromium`, then `npm run test:e2e:browser`. Set `PLAYWRIGHT_PORT` if the default port 3100 is occupied. Open `frontend/playwright-report/index.html` for the HTML report; inspect `frontend/test-results` for JUnit, screenshots, and the SVG export.

## Notes

The first browser runs exposed and fixed duplicate project creation from nested click handlers and rejection of Fabric's optional `undefined` fields during design validation. The test asserts a single create request and successful save/reopen. Rollback of the test gate is to remove the `browser-e2e` workflow job/dependency and the Playwright config/spec/dependency; the two runtime fixes should be reverted only if their own behavior is intentionally changed and covered elsewhere.
