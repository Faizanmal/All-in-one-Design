# Export pipeline (current implementation)

## User workflow

Open `/export`, choose an owned project and PNG, SVG, or PDF, then download the returned artifact. Saved export profiles can be listed, created, and reused against the selected project via the authenticated export-template API. The editor remains the canonical editable source; PNG is explicitly a flattened preview/output. The page reports loading, empty, error, cancel, retry, progress, trace IDs, and completion states using live status text.

## Endpoints and controls

SVG and PDF use the authenticated `ProjectViewSet.export_svg` / `export_pdf` actions. PNG uses `ProjectViewSet.export_png`; it validates scale, caps output at 40 million pixels, checks serialized design size, and acquires the existing account export concurrency slot when abuse controls are enabled. Export job downloads are owner-scoped and expire after 24 hours (HTTP 410 after expiry); cross-account access resolves through the owner's queryset and returns no artifact. No migration or public signed-link format was added.

Batch `ExportJob` records now retry through a deterministic storage key and recover valid ZIPs left after a worker dies before database commit. Completed duplicate deliveries are no-ops; queue/worker failures expose a safe message and trace ID. `POST /api/v1/projects/export-jobs/{id}/retry/` returns 202 for an owned failed job, 409 if it is not currently failed, and 404 for unknown or other-account jobs. Serialized `file_url` values point to the authenticated download action, never directly to object storage. See `docs/runbooks/celery-jobs.md` for status transitions and fault drills.

## Fidelity and limitations

`projects/fixtures/export_golden_minimal.json` and `test_export_pipeline.py` assert PNG pixel geometry/dimensions, SVG element geometry/editable text, PDF structural validity/page bounds/text content, PNG endpoint authorization, scaling, repeated requests, pixel quotas, and expired download denial. Poppler `pdfinfo` parsed the generated PDF and `pdftoppm` rendered it at 72 dpi; the rendered output's golden geometry pixels match the PNG. The current renderer consumes a legacy `components` representation and supports a limited set of element types. Canonical Fabric objects and advanced effects/assets/fonts are not yet fidelity-equivalent across formats; the renderer should be extended before claiming general export fidelity. The browser-use policy rejected local `file://` navigation and no standalone SVG renderer is installed, so real-viewer SVG validation remains outstanding.

## Rollback and compatibility

No database migration or document schema change. Rollback the `export_png` action and frontend API/page changes to restore the prior export screen. The 24-hour download expiry can be reverted independently in `ExportJobViewSet.download`; existing export jobs older than a day will return 410 while the change is active. No feature flag is present; enablement is via the existing route and normal deployment rollback.
