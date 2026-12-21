# Components and deterministic auto layout

## Current state

The editor previously had component-set and auto-layout API clients, but the visible `ComponentLibrary` inserted a generic Fabric rectangle/text group without a stable definition identity. The canvas had no deterministic local auto-layout action. The existing service endpoints remain available for project-backed component sets and responsive overrides.

## Local editable schema

`component-graph.ts` defines schema version 1: definitions carry a version and property map; instances refer to definitions and hold effective properties plus explicit overrides. Definition propagation returns a new graph. It applies updated values only to non-overridden keys and preserves unrelated instances, document metadata, and opaque fields. Parent references are validated for missing parents and cycles.

Fabric groups inserted from the starter library carry `component_instance` metadata with a definition ID, definition version, effective properties, and overrides. Each inserted group extends its own `toObject` result with this field, so it is stored alongside normal editable child objects without changing global Fabric serialization state; no bitmap or screenshot replacement occurs.

## Layout rules

`deterministic-auto-layout.ts` schema version 1 accepts editable child boxes and a fixed parent size. It supports row/column direction, non-negative gap and padding, start/center/end/stretch alignment, start/center/end/space-between justification, and min-width responsive overrides. Stable source order is preserved. The same document/rule/viewport inputs produce the same coordinates. Inputs are bounded to one million design pixels and reject empty, duplicate, malformed, negative-size, or non-finite values.

The canvas exposes keyboard-operable “Arrange row” and “Arrange column” actions for two or more selected Fabric objects. It changes object coordinates through Fabric, records the edit through the existing canvas history/autosave event path, reports completion through a polite live status, and reports invalid state with a trace reference.

## Compatibility and limits

No backend endpoint, database migration, or permission scope changed. Existing component and layout APIs remain unchanged. Legacy canvas JSON with no `component_instance` continues to load as before. Newly inserted groups gain additive metadata; consumers that do not understand it can ignore it. Responsive breakpoints are represented by the pure versioned rule and validated in fixtures/tests; the current canvas buttons apply a one-time arrangement and do not persist an active responsive constraint group or automatically reflow a canvas on artboard resize. Component property propagation is exposed as a pure graph operation; there is not yet a library UI to select a definition and push changes to all persisted project instances.

## Reproduction

From `frontend`, run `npx vitest run src/__tests__/unit/components-autolayout.test.ts --reporter=dot`. In the running editor, multi-select at least two objects and use the accessible Arrange row/column buttons above the canvas. Insert a component from `ComponentLibrary` and save/reopen the document JSON to inspect its `component_instance` data. Run the full frontend Vitest, ESLint, TypeScript, and production build checks before release.

## Rollback

Remove the two new pure utility modules, their test/fixture and this document, remove the component custom property registration/assignment, and remove the canvas auto-layout actions/import/state. No migration rollback or remote data repair is required. This is additive, local editor behavior and does not need a feature flag.
