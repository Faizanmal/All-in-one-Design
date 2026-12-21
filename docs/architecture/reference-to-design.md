# Reference to editable design

## Current scope

The app had AI layout generation and editable canvas rendering, but no reference-image import/reconstruction flow. This slice adds local contrast-based region suggestions and manual reconstruction at `/reference-to-design`. Suggestions are bounded to a 160 px maximum preview edge, labeled low-confidence, and can be corrected or removed. They are not OCR, object detection, or semantic model output: creators must enter text and choose region types themselves.

## Privacy and format

The source image is decoded in the browser and used as a temporary visual guide. Only editable text and rectangle components plus provenance metadata are sent when the creator creates a project. The original image is not uploaded or embedded. Metadata records the source filename, manual low-confidence status, and the non-embedding/provenance statement.

## Try it

1. Open `/reference-to-design` while signed in.
2. Choose an image and inspect low-confidence contrast suggestions; if none are found, draw regions or add one centered region.
3. Select a region, correct its type or text, and delete unwanted suggestions. To change a box's location/size, delete it and draw the corrected bounds.
4. Choose **Open editable reconstruction**. The project opens in the canvas editor and remains subject to normal project permission/quota checks.

## Rollback and known limits

Revert `frontend/src/app/reference-to-design/page.tsx`, `frontend/src/lib/reference-reconstruction.ts`, their tests, and this document. There is no database migration or feature flag. This first version has no OCR or semantic detection, does not reproduce image pixels or styling, supports editable text/rectangles only, and does not persist a reference image or correction overlay. Contrast suggestions are coarse and need creator review. Project creation is authenticated by the existing API client; authorization still must be verified against the running backend.
