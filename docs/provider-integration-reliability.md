# Integration reliability matrix and secure sync pipeline

## Current state

The checkout has two integration APIs: legacy `/api/v1/integrations/` and newer `/api/v1/advanced-integrations/`. The newer API already had signed, short-lived OAuth state and user-scoped connections, but callback state could be consumed twice under a race. `sync_snapshot` fetched one page, saved raw provider records in connection metadata, and treated revoked access as a generic failed request. Existing provider-specific publish actions in `advanced_integrations/views.py` still contain placeholder responses and are not made real by this sync work.

## Reliability matrix

| Provider | Collection | Pagination | Revoked access | Retry |
| --- | --- | --- | --- | --- |
| Google Drive | `files` | `nextPageToken` → `pageToken` | Mark connection expired on 401/403; preserve previous snapshot | Retry timeout/connection errors and 429/5xx, at most 3 attempts |
| Slack | `conversations.list` | `response_metadata.next_cursor` → `cursor` | Same | Same |
| Notion | `search` | `has_more` + `next_cursor` → `start_cursor` | Same | Same |
| Dropbox | `files/list_folder` then `files/list_folder/continue` | `has_more` + `cursor` | Same | Same |
| Other configured providers | Known list fields | `next_cursor` or `nextPageToken` where present | Same | Same |

Each snapshot is capped at 500 distinct records and 20 pages. Duplicate records use provider identity (`id`, `file_id`, `channel_id`) or a deterministic content hash; the first copy wins. Stored records drop credential-like fields and oversized records are compacted. A successful sync replaces the prior snapshot atomically; a failed or revoked sync leaves the last good snapshot intact. Concurrent older runs do not overwrite a newer completed sync. Responses include a `sync_id`, `truncated`, and `stale` indicators; request middleware supplies `X-Request-ID` for tracing.

OAuth state is signed, expires after ten minutes, is cached server-side, and is atomically consumed once. The code exchange is server-to-server. The callback returns only a fixed frontend route; access and refresh tokens are stored in the server-side `UserIntegration` row and are excluded from its serializer. Refresh task results no longer include access tokens, and provider error bodies/request exception strings are not returned or logged. Provider refresh marks a successful reconnection as connected and bounds token expiry values.

## APIs and compatibility

No API/schema change or database migration was required. Existing connect and sync routes remain in place. Sync success adds `sync_id`, `truncated`, and `stale`; 401/403 provider responses now return 401 and set connection status to `expired`; other provider failures remain generic 502 responses. The token response never returns credentials to the client. `PROVIDER_SYNC_ENABLED=false` pauses sync with `503` and makes no provider request.

Authorization remains scoped by `UserIntegrationViewSet.get_queryset()` to the authenticated user. Provider URLs require HTTPS, and configured sync paths are checked to stay on the configured origin. The snapshot key filter is defense in depth; users should still connect only trusted providers and review stored imported metadata. The existing token columns remain unencrypted at the application layer; production deployments must protect database backups and volumes, with key-managed token-at-rest encryption as a follow-up. No design document or canvas data is rewritten by this integration flow.

## Tests and reproduction

`backend/advanced_integrations/test_provider_reliability.py` uses deterministic provider fixtures for pagination, duplicate IDs, token-field filtering, 401 revocation, timeout retry, malformed response recovery, OAuth invalid/expired/replayed state, origin escape rejection, other-user denial, and the rollout pause. `backend/integrations/test_oauth_refresh_reliability.py` confirms that legacy refresh task results and provider error logs do not include credentials. These tests check response and persisted connection/sync state, not only call counts.

The local Windows test run used the checked-in `backend.settings_provider_test` profile to avoid the existing Daphne startup hang, with SQLite in-memory database and migrations disabled:

```powershell
$env:DJANGO_SETTINGS_MODULE='backend.settings_provider_test'
python -m pytest backend/advanced_integrations/test_provider_reliability.py backend/integrations/test_oauth_refresh_reliability.py -q -s --no-migrations -o addopts=
```

In a normal CI environment, run `python -m pytest backend/advanced_integrations/test_provider_reliability.py backend/integrations/test_oauth_refresh_reliability.py -q` against the configured test database. The local SQLite run does not prove PostgreSQL `select_for_update` behavior or migrations. No live Google, Slack, Notion, Dropbox, Redis, or Celery endpoints were contacted.

## Demo and rollback

1. Configure provider OAuth URLs, HTTPS API base URLs, scopes, and server-only `{PROVIDER}_CLIENT_ID` / `{PROVIDER}_CLIENT_SECRET` values.
2. Open `/integrations-hub`, connect a configured provider, and approve its scope request.
3. Select **Refresh service data**. Confirm the result includes a sync ID and item count; repeated syncs do not retain duplicate IDs.
4. Revoke the provider grant and refresh again. The connection changes to expired, the last successful snapshot remains, and the UI offers reconnect through the connection flow.

Set `PROVIDER_SYNC_ENABLED=false` to pause provider reads while keeping existing snapshots available. Revert the code after disabling sync; there is no new database state to roll back. OAuth token rotation should not be disabled or reverted without checking provider grants already issued.

## Remaining risks

The generic adapter supports only the listed collection/cursor shapes; provider-specific filters, shared-drive flags, permission errors, and rate-limit semantics may require additional adapter configuration. The 500-item cap is deliberate; callers must honor `truncated=true`. PostgreSQL concurrency, browser redirect behavior with production proxy settings, and external provider fixture parity remain to be verified in CI/staging. Figma import and legacy asset endpoints are separate paths and are not covered by this pipeline. Tokens are excluded from API serialization and refresh task results but remain readable to database operators until a key-managed at-rest migration is implemented.
