# Precision canvas interactions

## Interaction matrix

| Interaction | Coordinate space | Expected behavior | Coverage |
| --- | --- | --- | --- |
| Smart snap while dragging | Screen-pixel threshold converted to scene units | Snap radius remains visually stable across CSS display scale and Fabric viewport zoom | `src/lib/canvas-geometry.test.ts`, `src/components/canvas/AlignmentGuides.tsx` |
| Dragging an object in a transformed group | Scene delta inverse-mapped into parent coordinates | Object aligns to scene guide without group rotation/scale drift | `sceneDeltaToParent` transform test and AlignmentGuides integration |
| Inspector X/Y edit | Scene bounds to object parent coordinates | Position field denotes visible scene bounds, including nested transforms | `src/__tests__/e2e/canvas-precision.test.tsx` and `PropertiesPanel.test.tsx` |
| Inspector width/height edit | Visible scaled dimensions | Changes object scale while retaining structured geometry | `PropertiesPanel.test.tsx` |
| Undo/redo after inspector edit | Structured Fabric JSON | Reopens exact prior/next editable position and retains root metadata | `src/__tests__/e2e/canvas-precision.test.tsx` |
| Keyboard/touch canvas access | DOM focus and pointer surface | Canvas is tab-focusable and pointer gestures are not intercepted by browser touch scrolling | `src/__tests__/e2e/canvas-precision.test.tsx` |
| No selected object | Inspector empty state | Explains how to proceed | `PropertiesPanel.test.tsx` |
| Invalid numeric transform | Finite positive geometry | Invalid values do not enter Fabric state; editor surfaces an actionable command error | finite/bounds guards in `CanvasEditor.tsx`; inspector rejects empty numeric input |

## Coordinate contract

Canvas-local screen coordinates are relative to the rendered artboard origin. `screenToScene` removes the CSS display scale and inverts Fabric's affine viewport transform. Scene deltas are transformed by the inverse linear portion of an object's parent matrix before changing nested `left`/`top`. Snap tolerance is specified in screen pixels and divided by effective zoom. Transform inputs reject non-finite values and singular matrices.

## Performance trace

Diagnostic run from this workspace:

```text
npx vitest run src/lib/canvas-geometry.performance.test.ts --reporter=verbose --silent=false
[canvas-perf] snap candidates=20000 matched=100 elapsed_ms=28.19
```

This measures pure snap-candidate math in Vitest/jsdom (about 0.0014 ms per candidate in this run). It is a diagnostic, not a hard budget or an end-to-end Fabric frame-time claim. Browser rendering cost with production-size canvases still needs profiling in a real browser.

## Compatibility and rollback

No persistence schema, network API, or database migration changed. Documents remain Fabric JSON with their structured objects and root metadata intact. Roll back by reverting `canvas-geometry.ts`, `AlignmentGuides.tsx`, the `CanvasEditor.tsx` and `PropertiesPanel.tsx` changes, and the precision tests/docs. No feature flag is required for this local interaction fix.
