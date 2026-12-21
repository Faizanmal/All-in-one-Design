# Asset library and brand-kit application

## Current state

The `/brand-kit` route previously displayed the generic `FeatureWorkspace`. The project API already provides owner/collaborator checked reads and revision-checked `save_design`; the design-system API already provides owner-scoped systems and nested editable tokens. The editor stores editable Fabric JSON in `Project.design_data`; legacy documents generally have one root `objects` list, while the new workflow also supports a top-level `pages` array. The asset endpoint lists the current user's assets and can be filtered by project.

## Token catalog and application

`brand-kit-workflow.ts` defines the version 1 application envelope. It applies the selected system's token catalog to every page in a multi-page document or to the legacy root canvas. Pages store a reference and a copy of the token values, making the applied token catalog portable with the editable document. Fabric-like objects change only when they carry explicit `brandTokenBindings`, for example `{ "fill": "color.primary", "fontFamily": "typography.body" }`. Native text, vectors, page data, unrecognized metadata, and unbound elements remain editable and intact.

The Brand Kit page loads only the signed-in account's projects and design systems. On apply it fetches the selected project and its assets again, resolves the system's current token catalog, computes an immutable document update, then saves to that one project using its content revision. Concurrent edits produce the existing save-conflict path; repeated UI submissions are disabled while the action runs. The user can cancel during reads, retry a failed load or apply, and gets progress, result, missing-asset counts, and a trace reference on errors.

## Asset references

When a referenced asset ID is absent from the selected project's asset list, the document keeps its original `src`, ID, and dimensions, and records `asset_recovery.status = "missing"` with the original ID. A matching available ID changes a previous missing marker to `available`. This preserves enough information to restore or relink a deleted/replaced asset. Unknown assets are not downloaded or embedded, and no image is flattened to a screenshot.

## API, compatibility, privacy

No backend API, data model, or migration changed. `projectsAPI` gained optional AbortSignal parameters for reads and saves. The workflow uses the existing authenticated project, design-system, and asset endpoints. Existing generic brand records and enforcement tools remain available under the lazily mounted Advanced brand records and enforcement section. Legacy single-canvas data continues to work; the new `brandKit` page metadata and `asset_recovery` fields are additive and unknown-field preserving. Access is bounded by existing server permissions; the frontend never writes a different project ID than the selected project ID it re-fetches.

## Reproduction

Run `npx vitest run src/__tests__/unit/brand-kit-workflow.test.ts --reporter=dot` from `frontend` to check multi-page behavior, project isolation, asset recovery, legacy input, and malformed/cyclic input. In the running app, open `/brand-kit`, choose a design system and owned project, then click **Apply to project pages**. For multi-page documents, bind editable Fabric properties with `brandTokenBindings`; unbound artwork is intentionally unchanged. Existing server-side access checks can be exercised with the design-system and project permission tests in `backend/design_systems/test_design_systems.py` and `backend/projects/test_design_schema.py`.

## Rollback and limits

Rollback by restoring the old `/brand-kit` page component, removing `BrandKitWorkspace.tsx`, `brand-kit-workflow.ts`, the fixture/tests, and reverting the optional signal additions in `design-api.ts`. No database migration rollback or feature flag is required. The feature is additive and saves only the selected project.

The current canvas UI does not automatically add semantic bindings to existing objects; users or upstream template/component flows must author `brandTokenBindings`. If an old document contains only a raw `src` URL and no stable asset ID, the workflow preserves the URL but cannot prove the corresponding library entry was deleted. Real browser/API validation remains advisable before enabling this workflow for shared projects.
