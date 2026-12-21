# Editable vector path engine

## Scope and data contract

Vector paths are stored in `design_data.vector_paths` as JSON geometry (`id`, `closed`, and ordered points with optional incoming/outgoing handles). The vector editing helpers validate finite, bounded coordinates and affine matrices, transform vertices and handles, and convert the supported M/L/C/Z SVG subset. Unsupported SVG commands fail explicitly so importing them cannot silently flatten or alter authored geometry.

`replaceVectorLayer` changes only the vector layer and retains other document metadata and element arrays. `VectorWorkspace` persists through the revision-aware `saveDesign` API; SVG rendering shares the conversion helper, including an in-progress single-point pen preview.

## Validation and compatibility

Existing documents without `vector_paths` remain valid and render as an empty vector layer. This introduces no backend schema migration or API shape change. SVG roundtrip is intentionally limited to paths representable by M/L/C/Z; arcs, quadratic commands, and SVG style/transform attributes are outside the current adapter and must be preserved by a higher-level import flow or reported unsupported.

## Rollback

Revert `frontend/src/lib/vector-geometry.ts`, its tests, and the two vector editor/workspace integrations. Remove this note. No feature flag or data migration is required; removing the editing UI leaves saved `vector_paths` metadata intact in `design_data`.
