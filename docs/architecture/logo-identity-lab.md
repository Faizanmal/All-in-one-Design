# Logo and identity lab

Logo generation returns editable component JSON composed from vector shapes
and live text. The logo composer reports `asset_kind: editable_vector`,
`fallback_used`, `font_embedded`, `font_license_status`, and
`trademark_clearance`. A provider fallback has no generated components and is
marked `asset_kind: none`; it is never presented as a logo asset.

The lab generates modern/style variants in parallel with a shared abort
signal. It reports progress, supports cancellation, exposes a retry path after
failure, and leaves the existing project unchanged until the user opens a
selected concept in the editor. The creator's optional vision text now reaches
the API and generation prompt.

The preview renders the component geometry as SVG rather than substituting a
text-only mockup. Each concept includes symbol-only checks at 16, 24, and 32
pixels; the UI labels these as symbols and reserves the full live wordmark for
larger placements. Explicit light/dark contexts adjust fills when contrast is
below 3:1 for shapes or 4.5:1 for text. Transparent export preserves source
colors and should be checked against the intended background. SVG supports
text, circles, rectangles, and triangles. Unsupported layers are omitted and
counted in the export status. Editable JSON remains available for complete
component data.

SVG metadata states that fonts are not embedded, the SVG bundles no font file,
and trademark clearance is not included. These are provenance disclosures,
not legal determinations. Generated brand names and marks still need creator
review before commercial use.

Run focused checks:

```powershell
cd backend
python -m pytest -p no:django ai_services/test_logo_identity.py -q --confcutdir=ai_services -o addopts=

cd ../frontend
npm test -- --run src/lib/logo-identity.test.ts src/app/ai-logo-designer/page.test.tsx
```

In the running app, open `/ai-logo-designer`, enter a company and optional
vision, generate concepts, change the preview/export background, inspect the
symbol checks, then export SVG or editable JSON. Use **Edit** to create an
editable project. Rollback by reverting the logo identity helper/tests, lab UI,
logo metadata and vision serializer/service/view changes. No migration is
required. External provider output and actual font metrics vary by runtime;
the 16–32 px tests verify vector symbol construction and contrast adaptation,
not human-rated recognition or every browser/font combination.
