# Safe asset processing pipeline

**Slice:** 02-upload-and-asset-safety  
**Module:** `backend/assets/safe_pipeline.py`  
**Upload:** `POST /api/v1/assets/upload/`  
**Authorized bytes:** `GET /api/v1/assets/assets/{id}/content/`  
**Flag:** `ASSET_SAFE_UPLOAD` (default `True`)

## Pipeline stages

1. **Filename sanitize** — strip paths; block `..`, null bytes, separators.  
2. **Size gate** — `ASSET_MAX_FILE_BYTES` (default 10 MiB).  
3. **User quota** — count (`ASSET_MAX_COUNT_PER_USER`) + bytes (`ASSET_MAX_USER_BYTES`).  
4. **Magic sniff** — PNG/JPEG/GIF/WEBP/SVG/ZIP/PDF/HTML.  
5. **Polyglot reject** — image+zip/pdf/html headers or embedded `PK\x03\x04` / `<script` / `<html`.  
6. **Zip bomb heuristic** — entry count, uncompressed size, compression ratio.  
7. **SVG deny-list** — `script`, event handlers, `foreignObject`, `javascript:` URLs, ENTITY abuse.  
8. **Raster re-encode** — Pillow decode + PNG rewrite (strips tails); dimension caps.  
9. **Store** — UUID-prefixed basename under `media/assets/{type}/` (local) or S3; no client path control.

## Quotas (env)

| Setting | Default |
| --- | --- |
| `ASSET_MAX_FILE_BYTES` | 10485760 |
| `ASSET_MAX_USER_BYTES` | 209715200 |
| `ASSET_MAX_COUNT_PER_USER` | 500 |
| `ASSET_MAX_IMAGE_EDGE` | 8192 |
| `ASSET_MAX_IMAGE_PIXELS` | 16777216 |
| `ASSET_MAX_ZIP_ENTRIES` | 64 |
| `ASSET_MAX_ZIP_RATIO` | 100 |

## Authz

- List/detail queryset: **owner only**.  
- `content` action: owner **or** viewer of linked project (`object_access.view`). Other accounts → **404** (no byte leak).  
- Upload with `project_id` requires project **edit**.

## Editability

Uploads never replace `Project.design_data`. Rejected files are not stored. Errors include `code`, `trace_id`, and honest `limits`.

## Malicious fixtures (tests)

Generated in `assets/test_safe_upload.py`: malicious SVG, JPEG+ZIP polyglot, oversized PNG, zip bomb, traversal names, corrupt PNG.

## Rollback

```bash
ASSET_SAFE_UPLOAD=False
```

Restores legacy passthrough upload (not recommended).

## Honest residual risks

- Serving `/media/` directly in DEBUG can bypass the `content` gate if URLs leak — prefer authenticated `content` in production and private buckets.  
- SVG deny-list is not a full SVG sandbox.  
- Video/audio are size/magic checked only (no transcode) in this slice.
