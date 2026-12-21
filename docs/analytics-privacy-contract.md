# Product analytics and privacy contract

## Event boundary

`POST /api/v1/analytics/track/` accepts `activity_type`, optional bounded `duration_ms`, optional `idempotency_key`, and an event-specific `metadata` object. The schema lives in `backend/analytics/event_schema.py`. Events cover activation milestones, design saves, exports, editor error category/code, brand component reuse, and workspace return buckets. IDs and operation counts are recorded; document names, prompts, draft art, media and error stacks are not. Workspace project IDs are checked against current project permission and the workspace UUID is derived from the project; callers cannot substitute another tenant's workspace. Event metadata is limited to known scalar fields, 4 KiB, with nested sensitive keys rejected (prompts, content, names, URLs, tokens, IP addresses, user agents, and similar fields). Invalid scope returns 404; invalid or corrupted payloads return HTTP 400 with field details and request trace ID. A repeated request with the same account-scoped idempotency key returns the first record (200) rather than writing a duplicate. An opted-out account receives HTTP 202 with `accepted: false` and no new row.

Product event source mapping: project creation signals produce `project_create` and first-project activation; successful canvas saves produce `design_edit` and first-edit activation; export endpoints produce format-only `project_export`; design-system insert tracking produces `brand_component_reuse`; project search stores only search type and result count (never the query); login events produce a coarse retention bucket only after a prior activity gap. Save failure events retain only a safe category and bounded error code. Account-level event ingestion is also available for error/activation/retention telemetry without document content.

## Privacy choice

`PATCH /api/v1/auth/preferences/` accepts `product_analytics_opt_out`. The default is false for existing and new accounts (backward compatible). On true, optional activity events, daily rollups, project aggregates, feature/search records, activity logs, design-system usage events, report executions and realtime sessions are purged. Session child interactions/conversions cascade. Realtime generated report files are deleted and report state is reset. Report definitions remain as settings. AI usage metrics remain because they support billing, quotas and account usage totals; this distinction is exposed by the dashboard response. Before account deletion, the same purge runs while the account still exists, preventing `SET_NULL` analytics rows from becoming anonymous history.

`GET /api/v1/analytics/privacy/export/` returns the authenticated account's optional analytics as versioned JSON. It exports safe allowlisted event metadata and excludes other users, raw IP/user-agent data, prompts, and unknown legacy metadata. `DELETE /api/v1/analytics/privacy/data/` sets opt-out, purges optional rows, returns a deletion status and trace ID, and preserves billing usage.

Raw optional events, activity logs, search rows, design-system usage events and realtime sessions are retained for 90 days. Daily product-usage summaries are retained for 365 days. The existing Celery Beat cleanup task runs daily at 02:30 UTC. Account opt-out or account deletion purges this data immediately. Aggregated project analytics remain until opt-out, project deletion or account deletion.

The UI preference save calls the account endpoint; that view saves the preference in a transaction and purges optional state. The analytics export/delete routes require authentication and use the request user only. Event ingestion validates schema and project/workspace scope before a consent-locked write. First-party event writes use `run_with_product_analytics_consent`, serializing collection against opt-out purge with a preference row lock and transaction. Background daily/project aggregation and weekly digests exclude opted-out users. User deletion invokes the purge before the session and design-system usage foreign keys could anonymize the subject.

## Dashboard evidence

`GET /api/v1/analytics/dashboard/` returns projects/assets/AI usage from their live account-scoped sources, activity from saved events, and daily chart rows from daily rollups. Its `privacy` object reports opt-out state, source description and billing-retention behavior. The UI displays this status and distinguishes opted-out empty charts from data that has not been generated yet.

## Failure and compatibility

- Invalid event type, unknown metadata, sensitive fields, malformed values, or excessive metadata: 400; no event write.
- Opted out: 202; no event write. The preference remains reversible by saving false; collection resumes for new records only.
- Cross-account project analytics/session start: 404; no information disclosure or write.
- Dashboard request error: existing retry state remains available in the UI.

No API route was removed and the new preference field is additive. Migration `accounts.0002_userpreferences_product_analytics_opt_out` defaults existing rows to false. No project/document JSON is modified; `design_data` and its unknown fields remain untouched.

## Demo

1. Sign in and open Settings → Privacy.
2. Turn on “product analytics opt out” and save. The confirmation explains that optional history is cleared and billing usage remains.
3. Open Analytics. The page shows the privacy status and explains unavailable activity history while live project, asset, and billing usage totals remain.
4. Use **Export my analytics data** to download JSON or **Delete analytics data** to revoke collection and purge history. A valid event POST to `/api/v1/analytics/track/` then returns 202 and `accepted: false`. Save false in Settings to resume collection.

## Rollback and operational notes

To roll back code, revert the analytics consent gate, event schema, UI and privacy endpoint changes together. Keep the additive column until a later migration removes it; do not reverse the migration while deployed code still reads the field. No feature flag is needed because collection remains opt-in-compatible with the preexisting default and the new purge only runs after an explicit user choice.

Object-storage deletion for realtime report files depends on the configured storage backend and was not exercised against a remote provider. Production database row-lock semantics should be validated on PostgreSQL; the test profile uses SQLite. Legacy arbitrary event metadata is preserved in storage until opt-out, but export only includes current allowlisted metadata and opt-out purges those rows. No static product adoption/success counts were found in the app marketing pages searched; stock-library catalog-size descriptions are separate from product analytics claims.
