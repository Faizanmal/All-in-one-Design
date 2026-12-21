# Typography schema and font workflow

## Canonical text style

`text_style_schema_version: 1` marks documents written by the current editor. Each editable Fabric text object carries a structured `text_style` with `font_family`, `font_size_px`, `font_weight`, `font_style`, `text_align`, `line_height`, `letter_spacing`, `direction`, and text decorations. Existing Fabric fields (`fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `textAlign`, `lineHeight`, `charSpacing`, `direction`, and decoration flags) remain the renderer-compatible representation. `text-style-schema.ts` migrates legacy documents into both representations, validates bounded values, recurses through groups, and preserves unrelated document/object properties.

The selected family remains the requested family even when unavailable. The editor checks the browser FontFaceSet and reports missing families in an accessible warning. Browser fallback glyphs remain live text; they are not replaced with paths or raster content. The warning offers a recheck and directs the creator to choose another family from the Text properties. Loading completion/error events recheck availability and clear the warning when the font becomes available.

## Export behavior

SVG export continues to use Fabric `<text>` nodes, with a structured `<metadata id="editable-text-style-schema">` block recording the v1 style contract. The metadata does not replace the text nodes. Font files are not embedded: viewers without the requested font use their own fallback, so cross-device metrics can still differ. PDF export goes through the existing backend endpoint and was not changed by this slice.

## Visual fixtures and reproduction

`src/lib/text-layout-fixtures.json` covers Latin/Arial, Devanagari/Nirmala UI, Arabic/Arial with RTL direction, and Simplified Chinese/Microsoft YaHei. The Node visual check renders each case once to Fabric's canvas and once from Fabric SVG via Sharp, compares rendered pixels, and asserts the SVG keeps editable text plus the selected family.

```powershell
cd frontend
npm run test:typography-visual -- --artifacts
npx vitest run src/lib/text-style-schema.test.ts src/components/canvas/PropertiesPanel.test.tsx src/__tests__/e2e/canvas-precision.test.tsx src/__tests__/e2e/core-editor-loop.test.tsx
```

The visual script registers known local Windows fonts when present; elsewhere it uses the platform sans-serif fallback and still checks same-environment canvas/SVG parity. Pixel mismatch tolerance is 2% to absorb small rasterizer antialiasing differences. The resulting side-by-side canvas/SVG snapshot is `frontend/artifacts/typography/typography-layout-comparison.png`.

## Privacy, compatibility and rollback

Font availability checks are local and read-only. This change does not fetch font URLs, access account data, modify the existing credentialed Font Assets API, or add a server/database migration. Older documents are adapted in memory and retain native Fabric fields, so older clients continue to see editable text. New metadata is additive; older clients can ignore it. Revert `text-style-schema.ts`, its fixture/tests/script, the CanvasEditor/PropertiesPanel/editor-page integration, package script, docs, and visual artifact to roll back. No feature flag is required.

## Known limits

FontFaceSet cannot prove that every platform has the same glyph coverage or metrics, and the editor does not embed font binaries or check license terms. A fallback warning leaves the requested font in the document and text editable, but a recipient may see different line breaks until the requested font is installed or changed. Current visual evidence covers same-host browser-independent Node renderers, not Chrome/Firefox/Safari output. PDF font fidelity still needs backend fixtures.
