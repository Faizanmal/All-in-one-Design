# Design critique engine

## Current state

The repository already has an AI critique page, accessibility audits, and a persisted Design QA report workflow. Those flows do not provide deterministic rule evidence in the canvas editor. The persisted QA `auto_fix` endpoint writes directly to a project; this panel does not call it.

## Implemented scope

The editor panel reads its current serialized canvas snapshot locally. Ruleset `canvas-quality` version 1 reports small text, low contrast for solid hex colors, root elements outside canvas bounds, empty text, missing image alt text, and unsupported contrast colors. Each finding includes rule/version, observed value, expected value, and measurement basis. It is deterministic and does not upload canvas contents to an AI provider.

Only small-text size, solid-hex foreground color, and root-element position can receive automatic fix suggestions. Each operation declares its expected prior value, so stale findings are rejected. The canvas adapter rejects locked elements and unsupported properties. Accepted fixes dispatch through the normal editor local-change event, which records undo history and stages autosave. Undo restores the prior document state. Fixes do not rewrite copy or alter unrelated elements.

## Limits

Contrast analysis supports solid 3/6 digit hex only, treats all text as needing 4.5:1, and does not evaluate gradients, opacity compositing, text weight/size exceptions, font rendering, overlap, or browser output. Nested children are excluded from canvas-bound checks because their positions are parent-relative. This is an explainable heuristic review, not WCAG certification. The current server-side Design QA fixer is separate and remains outside this panel.

## Rollback and compatibility

No API, document schema, database migration, or feature flag was added. Roll back by removing `DesignCritiquePanel`, `design-critique.ts`, their tests, and the `CanvasEditor`/editor-page integration. Existing document fields are read as-is; critique metadata is ephemeral and is not serialized into the design.

## Demo

Open an editable project in `/editor`, use **Design critique → Run**, expand **Rule evidence**, apply a suggested fix, then use **Undo last fix** or the editor undo shortcut. To verify a locked case, lock a layer before running critique; it remains report-only and has no fix button.
