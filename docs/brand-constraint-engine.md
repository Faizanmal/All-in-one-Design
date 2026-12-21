# Brand constraint engine

## Current state

The Brand Kit flow already applied catalog tokens only to explicitly bound editable objects and retained unknown project fields (`frontend/src/lib/brand-kit-workflow.ts`). It did not persist the enforcement flags alongside the applied catalog, inspect AI output before the renderer cleared the canvas, or inspect the saved project before export. The existing owner-scoped API exposes `lock_color_picker`, `lock_typography`, and `require_approval` (`backend/brand_kit/views.py`, `backend/brand_kit/serializers.py`). Saved artboards also opened at 1:1 even when their dimensions exceeded the viewport; the reopen browser regression now checks that rendered pixels are visible and `CanvasEditor` fits a loaded artboard into view.

The public `/brand-kit` workspace is `frontend/src/app/brand-kit/page.tsx` and `frontend/src/components/brand-kit/BrandKitWorkspace.tsx`. AI generation is wired through `frontend/src/components/canvas/AdvancedAIGenerateDialog.tsx` and `frontend/src/app/editor/page.tsx`; the renderer replaces canvas objects in `frontend/src/components/canvas/AdvancedCanvasRenderer.ts`. The editor export dialog is `frontend/src/components/export/ExportModal.tsx`.

## Contract and flow

1. Brand Kit fetches the user's design system, project, assets, and enforcement record. Applying the kit writes token metadata and enforcement flags into each page's `brandKit` metadata and only changes explicitly `brandTokenBindings`-bound properties. The save uses the existing project `content_revision` check.
2. The compiler accepts the stored document and token metadata. It produces normalized allowed colors and font families plus the lock and approval settings. Missing locked token values produce a blocking compile error.
3. Before sending an AI prompt, the dialog rejects explicit hex colors and quoted font families that contradict a locked catalog, explains the conflict, and makes no provider request. After generation, the editor audits every returned component before invoking the destructive canvas renderer. Violating results are not rendered; the panel identifies component ID/path, property, actual value, and allowed token values.
4. On export dialog open, the client reloads the authorized project and audits every page/object, including nested Fabric groups. An unreadable project or malformed locked catalog disables export and offers retry. Findings require acknowledgement if `require_approval` is off; if it is on, export is blocked pending a brand reviewer. An acknowledgement only permits export under the existing review policy; it does not alter the stored design or erase the findings.

Failure categories are invalid/missing policy tokens, AI prompt conflict, generated-output violation, export violation requiring review, export approval required, and project read denied/timed out. API error trace IDs are shown when available.

## Changes and compatibility

- `frontend/src/lib/brand-policy.ts` is the deterministic policy compiler and auditor. It is read-only and imposes bounded recursive traversal.
- `frontend/src/lib/brand-kit-workflow.ts` writes enforcement metadata next to the versioned token catalog without replacing Fabric data, `vector_paths`, `whiteboard_elements`, or unknown fields.
- `frontend/src/components/brand-kit/BrandKitWorkspace.tsx` obtains the existing authenticated enforcement API record.
- `frontend/src/components/brand-kit/BrandViolationPanel.tsx` displays exact findings with accessible alert semantics.
- `frontend/src/components/canvas/AdvancedAIGenerateDialog.tsx` handles literal prompt contradictions; `frontend/src/app/editor/page.tsx` rejects violating output before canvas replacement.
- `frontend/src/components/export/ExportModal.tsx` adds project-read preflight, retry, precise findings, review acknowledgement, and approval blocking.
- Deterministic tests are in `frontend/src/lib/brand-policy.test.ts`, `frontend/src/components/canvas/AdvancedAIGenerateDialog.test.tsx`, `frontend/src/components/export/ExportModal.brand-policy.test.tsx`, and the existing `frontend/src/__tests__/unit/brand-kit-workspace.test.tsx`.
- `frontend/src/components/canvas/CanvasEditor.tsx` fits a loaded artboard without changing its document geometry. `frontend/e2e/editor-release.spec.ts` asserts actual canvas pixels intersect the visible editor viewport after reload and captures the editor and exported SVG artifacts.
- `backend/brand_kit/test_brand_kit.py` includes a cross-account enforcement-record denial test for the existing owner-scoped endpoint.

There are no backend, public API, database schema, or migration changes. Existing project JSON remains backward compatible; documents without `brandKit.enforcement` have no active constraints. The enforcement API remains owner-scoped and authenticated. No new personal data is collected and no audit log is written by this client feature. The compatibility risk is that older clients will ignore the extra `brandKit.enforcement` metadata.

## Validation and known limits

Run from `frontend`:

```powershell
npx vitest run src/lib/brand-policy.test.ts src/components/canvas/AdvancedAIGenerateDialog.test.tsx src/components/export/ExportModal.brand-policy.test.tsx src/__tests__/unit/brand-kit-workspace.test.tsx --reporter=dot
npx eslint src/lib/brand-policy.ts src/lib/brand-policy.test.ts src/components/brand-kit/BrandKitWorkspace.tsx src/components/brand-kit/BrandViolationPanel.tsx src/components/canvas/AdvancedAIGenerateDialog.tsx src/app/editor/page.tsx src/components/export/ExportModal.tsx --quiet
npx tsc --noEmit
```

### Validation run (2026-12-02)

- The Vitest command above plus `src/__tests__/e2e/core-editor-loop.test.tsx`: **5 files passed, 26 tests passed**. Includes malformed catalog/page input, deep nesting, conflicting color/font values, preservation of `vector_paths` and `whiteboard_elements`, denied-project-read 404 behavior, review acknowledgement, approval block, and a simulated create → AI render → save → reload → export canvas regression.
- The exact Playwright UI journey in `frontend/e2e/editor-release.spec.ts` passed: `$env:PLAYWRIGHT_PORT='3137'; npm run test:e2e:browser -- --grep "creates, edits, saves, reopens and exports an editable project" --reporter=line` → **1 browser test passed**. It asserted 1,387 dark pixels for the saved text, all inside the viewport (canvas box x=288, y=255, width=640, height=360 after fit). The fixture-backed browser flow saved a reopened screenshot and editable SVG under `frontend/test-results/`.
- Targeted ESLint: passed. `npx tsc --noEmit`: passed. `git diff --check`: passed (Git printed existing LF/CRLF normalization warnings on unrelated modified files).
- `npx next build --webpack`: **passed** when rerun with write permission for generated `.next` output; webpack compiled, TypeScript completed, and all **72 static pages** generated. The default sandbox attempt had failed with `EPERM` while creating `.next` output.
- Backend `python -m pytest -vv --nomigrations brand_kit/test_brand_kit.py`: **9 passed, 2 warnings** using the repo's isolated SQLite test settings, including the cross-account 404 case. The regular migration-backed run did not complete in the available test environment; this feature adds no migrations or backend implementation.

Literal prompt checks can recognize explicit hex colors and quoted font names; natural-language color requests (for example, “make it red”) are not semantically classified before the AI call. Generated component values are still audited before render. The feature is client-side defense-in-depth: direct API clients that bypass the web editor are not blocked by this change. Admin assignment/workflow for `require_approval` is not implemented here; current UI safely blocks export when the flag is active and violations exist. Export format adapters may omit unsupported editable layers independently of this policy check.

## Demo and rollback

In the running app, open a project and `/brand-kit`, select a design system with color/typography lock flags enabled, and apply it. Bind an object to a token or deliberately set an off-palette value. In the editor, ask AI for a conflicting literal hex color and observe the explanation; alternatively return an off-palette AI component and verify that the old canvas is not cleared. Open Export, inspect the named node/property, then either acknowledge the review (when policy permits) or verify the approval-required block.

Rollback by reverting the listed frontend files and tests. Since metadata is additive and optional, no data migration is needed; removing enforcement metadata from a document is not necessary for older clients. No feature flag is required for the additive client guard. Before relying on this as an organization-wide security boundary, move enforcement to server-side AI/export paths and test role-aware approval against the staging database.
