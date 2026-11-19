# Working feature pages

The feature workspaces use authenticated API requests and persisted records. They include server-backed lists, validated create/edit forms, relation selectors, pagination, action results, and retryable errors. Alias pages open the same working implementations for agencies, assets, analytics, integrations, and templates.

Vector paths and whiteboard elements are saved inside the selected project's `design_data`, under `vector_paths` and `whiteboard_elements`. Saving preserves the other project data. Whiteboards support notes, shapes, text, arrows, drawing, pan, dragging, erasing, voting, a timer, undo/redo, JSON export, and project links. Project access still governs who can open a link; this page does not implement live cursor synchronization.

Settings loads and saves the current account, notification preferences, theme/editor preferences, and password changes. Simulated saves, sample account details, fabricated sessions, and inactive security controls have been removed.

QA and optimization inspect the saved project canvas and components. Their scores describe static design checks; they do not measure runtime speed, certify WCAG compliance, or predict conversion rates. QA supports saved color, font, type-scale, spacing, naming, and required/equality property rules. Enabled rules from the user's active rule sets run alongside the built-in checks. Safe text-size fixes update the project itself.

Animation endpoints use the current model fields and save projects, compositions, layers, tracks, and keyframes. Duplication copies compositions, layer relationships, effects, tracks, keyframes, and sequences. Lottie export supports solid/null layers, static transforms, and opacity/rotation animation. Other layer types, animated properties, effects, and custom blend modes return an explicit validation error.

## Service configuration

An administrator must configure each integration provider's OAuth URLs, API base URL, and scopes in the provider catalog. Set `<PROVIDER_SLUG>_CLIENT_ID` and `<PROVIDER_SLUG>_CLIENT_SECRET` on the backend, uppercasing the slug and replacing hyphens with underscores. For example, Google Drive uses `GOOGLE_DRIVE_CLIENT_ID` and `GOOGLE_DRIVE_CLIENT_SECRET`. Register the backend callback `/api/v1/advanced-integrations/oauth/callback/<provider-slug>/` with that provider.

The connection flow exchanges real authorization codes with signed, expiring, single-use state. Refreshing service data imports an actual provider snapshot and records the returned item count. Built-in data endpoints cover Google Drive, Slack, Notion, and Dropbox. Other configured services need a relative `sync_path` in the connection settings. Provider credentials and access scopes must be valid before a connection can work.

Agency creation follows the existing Enterprise subscription requirement. Custom domains require DNS configuration and verification. Offline management operates on server registrations and queued operations; it does not by itself make the entire editor usable without a network connection. AI features, file storage, email, billing, and deployment retain their existing service configuration requirements.

## Verification

Frontend regressions cover shared workspace create/edit flows, pagination, API failures, actual Settings saves, and saved whiteboard content. Backend regressions cover the configured feature list/form contracts, saved animation and variant data, branch snapshots, QA rules and fixes, deterministic reports, timer history, OAuth state and real provider responses, nested brand/agency resources, account persistence, and project/role access checks.

Run frontend checks from `frontend`: `npm test`, `npx eslint src --quiet`, and `npm run build`. Run backend feature checks from `backend`: `python -m pytest test_feature_workspaces.py --nomigrations --reuse-db -o addopts=''`. Deployment credentials and live third-party services require environment-specific verification.
