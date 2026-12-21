# Semantic edit agent

## Current state

The editor already had a local deterministic design critique with a narrow, allowlisted fix API and undo history (`frontend/src/lib/design-critique.ts`, `frontend/src/components/canvas/DesignCritiquePanel.tsx`, `frontend/src/components/canvas/CanvasEditor.tsx`). It did not accept a semantic instruction, preview its diff, or quantify the untouched-node scope. The editor's `canvas-local-change` event already feeds command history/autosave; project authorization and denial remain in the existing project API.

## Contract and control flow

1. The user enters one instruction in the editor's Semantic edit panel.
2. `planSemanticEdit` parses only the documented grammar and reads the current editable document snapshot. It resolves one unique target by exact ID, name, or text and rejects missing, ambiguous, locked, malformed, stale, or unsupported targets.
3. The UI shows target ID, property before/after values, and counts of total, targeted, and untouched nodes. Apply requires an explicit user action.
4. `CanvasEditor.applySemanticEdit` revalidates the one-property plan against a fresh serialized snapshot, verifies the node path and ID against Fabric, changes only the allowlisted property, requests a render, and dispatches the normal local-change event. Existing undo history, editable JSON, and autosave handle the result.
5. `readOnly` is set for uneditable compatibility documents and after autosave permission denial. Project API authorization remains the persistence boundary.

Supported examples:

```text
set Title font size to 32
set Logo color to #123456
change Headline text to "Summer launch"
```

This is a deterministic local semantic editor, not a general-purpose LLM agent. It does not make network requests or interpret text as executable code. It accepts one property per preview. Colors must be solid hex, font size is 1–512 px, text is limited to 300 characters, instruction length to 500 characters, and traversal is limited to 5,000 nodes / 32 levels. Unsupported requests fail closed with a visible explanation; users can cancel a preview, retry with a supported instruction, or undo an applied change.

## Files changed and compatibility

- `frontend/src/lib/semantic-edit-agent.ts`: typed grammar, failure taxonomy, safe scoped preview/apply helper, and isolation counts.
- `frontend/src/components/canvas/SemanticEditPanel.tsx`: keyboard accessible instruction field, diff, cancel/apply/undo controls, progress/status and error states.
- `frontend/src/components/canvas/CanvasEditor.tsx`: fresh-state validation and one-target Fabric mutation through existing history/autosave.
- `frontend/src/app/editor/page.tsx`: mounts the panel and propagates view-only/access-blocked state.
- `frontend/src/lib/semantic-edit-agent.test.ts`, `frontend/src/components/canvas/SemanticEditPanel.test.tsx`: deterministic corpus, 30-edit isolation, malformed/stale/locked/unsafe/read-only/cancel and apply/undo behavior.
- `frontend/e2e/editor-release.spec.ts`: browser diff/isolation journey. Existing lifecycle and cross-account denial journeys were rerun alongside it.
- `docs/semantic-edit-agent.md`: contract, limits, evidence, demo and rollback.

No API or schema changes and no migrations. The document stays in Fabric JSON and unknown document fields, `vector_paths`, and `whiteboard_elements` remain untouched by the pure scoped edit. No creative content is uploaded or sent to an AI provider. Existing authorized project save endpoints remain responsible for rejecting writes from unauthorized accounts.

## Validation evidence

Run in `frontend`:

```powershell
npm run lint -- src --quiet
npx tsc --noEmit
npm test -- --reporter=dot
$env:PLAYWRIGHT_PORT='3137'; npm run test:e2e:browser -- --grep "creates, edits, saves, reopens and exports an editable project|semantic edit previews a one-node diff|does not reveal a project to an account" --reporter=line
npm run build
```

Observed results: ESLint passed; TypeScript passed; Vitest **70 files / 347 tests passed**; Playwright Chromium **3 tests passed** (semantic edit, create/edit/save/reopen/export, and cross-account project denial); production build compiled and generated **72 static pages**. The semantic browser test's fixture created two objects and confirmed one target change while the rectangle remained byte-for-byte equivalent in its serialized object. Its screenshot and browser trace are in `frontend/test-results/editor-release-semantic-ed-348c5-rves-sibling-canvas-objects-chromium/`.

The full Vitest suite emits existing React `act(...)`, Radix dialog-description, timeout-fixture, and jsdom navigation warnings. Browser tests log WebSocket errors because the local collaboration server is not running; collaboration is not required for this local semantic edit. Live backend authorization is not exercised by the fixture browser; server project access remains enforced by existing APIs and the cross-account not-found UI journey is covered.

## Demo

Open an editable project. In the Semantic edit panel, enter `set Title font size to 32`, review the target ID and before/after values plus untouched-node count, then apply. Observe the existing canvas object update and save status. Use the panel's Undo edit button to restore the previous value. Try `run arbitrary code` or `change my role to admin` to see the safe refusal; open a locked node by exact ID to see its lock refusal.

## Rollback and risks

Rollback by removing the Semantic edit panel mount and reverting the semantic planner/panel/API callback/test files. No stored schema migration needs reversal; applied edits are ordinary editable document changes and can be undone or restored using version history. No feature flag is needed for this local-only, explicit-apply flow.

The grammar intentionally supports only color, text size, and literal text edits; semantic ambiguity is rejected. The UI guard complements, but does not replace, backend object authorization. Next, if broader transformations are wanted, add a versioned operation contract and stage each multi-object plan through the same explicit diff and fresh-state validation.
