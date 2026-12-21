# Editable templates and responsive variants

## Template cloning

The template gallery uses the slug-based `/api/v1/marketplace/templates/{slug}/use/` route. It requires authentication, an approved template, and a completed purchase when the template is paid. It creates a new project owned by the user with deep-copied editable JSON and canvas dimensions; subsequent edits do not modify the template. The enhanced `/api/v1/projects/enhanced-templates/{id}/use/` endpoint follows the same copy contract for the first-party design-template catalog.

Template clone handling carries dimensions, canvas background, palette, and suggested fonts. Invalid project types/names and oversized canvas dimensions are rejected. No database migration or serialized document schema change is needed; existing documents continue to be interpreted by the canonical document normalizer.

## Responsive adaptation

`MagicResizeService` supports smart, scale, center, and fill strategies. Fabric `width`/`height` are kept as base geometry when `scaleX`/`scaleY` are present, preventing double scaling. Previews preserve all content and metadata, and return warnings for overlap, clipping, nested groups, and vector paths the current adapter does not transform. The editor's Responsive Variants action opens an accessible panel; users preview the first selected format, inspect warnings, and create independent project copies.

Preview APIs can take a project ID, which requires export scope, or design data for unaffiliated local tools. Persisted resize operations enforce object access, cap a request at 12 unique formats, and save successful copies in one database transaction. Per-format adaptation errors are returned alongside successful outputs, so callers can report a partial batch clearly; a database write failure rolls back the whole batch.

## Limits and rollback

The current geometry adapter is axis-aligned and does not reflow nested groups or vector paths. Overlap warnings are conservative and can include intentional overlaps. It does not measure text with loaded fonts, so line wrapping and typographic overflow may need manual correction. Project copies are on-demand and do not introduce a background job or feature flag.

Rollback the scoped template view, resize service/view, editor entry point, and MagicResize UI changes. No migration is required. Template projects already created remain normal editable projects; removing the feature does not delete or alter them.
