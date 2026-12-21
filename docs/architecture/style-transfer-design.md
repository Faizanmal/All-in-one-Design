# Style transfer design

## Current state

The frontend already included an AI variants generator (`frontend/src/components/ai/AIVariantsGenerator.tsx`) and style controls in AI generation, but those paths produce generated variants and do not provide a deterministic, in-place editable style transformation with a semantic diff and exact revert. The editor stores Fabric objects as structured editable document data and records local changes in its bounded command history before staging autosave.

## Implementation

`frontend/src/lib/style-transfer.ts` defines ten local design styles, validates supported editable documents, skips locked objects and image assets, and changes only presentation properties on editable text and vector elements. Every changed property is reported with a structural path, before/after value, and an exact semantic revert helper. Text content, object order, geometry, images, and unknown metadata are preserved. Text font changes update the versioned `text_style.font_family` while retaining its other metadata.

`frontend/src/components/canvas/StyleTransferPanel.tsx` exposes the style picker, status/error state, cancel/retry controls, view-only behavior, semantic diff, and undo. `CanvasEditor.tsx` applies the style to Fabric objects and dispatches one editor local-change event so normal undo and autosave handle the transaction. The editor page integrates the panel in the left sidebar.

This is a local palette and font variation tool. It does not analyze a reference image, replace assets, change text, adjust layout, or promise that chosen colors meet accessibility contrast targets. It sends no document data to an AI provider.

## Validation and compatibility

No API, document schema, database migration, or feature flag was added. Existing document metadata is retained, and only existing presentation fields (`fill`, existing `stroke`, `fontFamily`, and existing text-style font metadata) are updated. Undo uses the existing editor snapshot history. Tests exercise all ten styles, locked/image preservation, text/structure retention, nested style metadata, exact serialized revert, stale receipts, malformed input, panel errors, cancellation, view-only mode, and undo.

## Rollback and demo

Remove `StyleTransferPanel`, its test, `style-transfer.ts` and its test, then remove the editor-page and CanvasEditor integration (`applyDesignStyle` and its API type). No persisted schema or backend changes need rollback.

Demo: open an editable design at `/editor`, choose **Style variations**, select any of the ten styles, apply it, inspect **Semantic diff**, then choose **Undo style** or use the editor undo shortcut. Lock an element before applying to confirm it remains unchanged. View-only projects disable the apply button.
