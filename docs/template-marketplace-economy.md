# Template marketplace, moderation and license policy

## Current behavior and decisions

- Marketplace browse/detail/use/download/purchase paths live at `/api/v1/marketplace/`; the editor gallery is `/templates`.
- Only `approved` templates are discoverable or eligible for new copies. `pending`, `rejected`, and `suspended` templates stay out of browse results. Review, approval, rejection, suspension and reinstatement are administrator actions; reinstatement returns to `pending` for a fresh review.
- A free template copy creates a native, editable `Project` owned by the requesting user. The creator does not need to be logged in or remain active. Deleting a creator account now leaves the published template with a `Former creator` label.
- Each created copy records a versioned license snapshot. `GET /api/v1/marketplace/licenses/` lists only the current user’s grants. A repeated request with the same UUID `Idempotency-Key` returns the original project; reusing that key for another template returns 409.
- Takedown blocks new installs. Existing projects, purchase records and license grants remain. License grants and purchases protect templates from hard deletion; administrators should suspend a template instead.
- New license choices are personal, commercial and extended; `standard` is retained as a legacy value. Existing purchase rows keep blank snapshots because the original terms cannot be reconstructed safely. New free-copy grants snapshot terms version 1 and the commercial-use flag.
- Paid checkout currently has no verified payment-provider handoff. The API returns `503 template_checkout_unavailable` and creates no purchase or entitlement. The gallery explains this and disables checkout for users without an existing purchase. Existing completed purchase history remains visible and keeps its saved license terms.

## Moderation workflow

1. Creator submits a draft; it enters `pending`.
2. Marketplace staff use the Django admin actions to approve or reject. Each status transition stores moderator, old/new status, action, title snapshot and reason in `TemplateModerationEvent`.
3. Staff can suspend/take down an approved or pending listing. New copies then return 404 because the public queryset no longer exposes it.
4. Reinstatement returns a suspended listing to `pending`; it never republishes automatically.

The current admin actions use fixed audit reasons. A follow-up should add a required staff-entered reason form and appeal/notice flow before operating a public marketplace.

## License model and compatibility

`TemplateLicenseGrant` records the user, source template, resulting project, template title, license type, commercial-use value, terms version and terms snapshot. `TemplatePurchase` has parallel snapshot fields for prior and future paid entitlements. A null purchase snapshot means the historical terms are unknown, not that use is granted or denied.

The new `licenses/` endpoint and `Idempotency-Key` are additive. Existing `use/` requests without that header still create editable copies with a grant record. The paid-purchase API intentionally changes from falsely recording a completed purchase to a safe 503 until payment verification is integrated. No project/design JSON is rasterized or rewritten; template data is deep-copied into the editable project.

## Privacy and operations

License grants are account-scoped; project data remains owned by the installing user. Moderation history stores a title snapshot and nullable moderator reference. Creator deletion preserves marketplace listings by nulling the publisher reference. Deleting a user still cascades that user’s own license grants and purchases, consistent with existing account deletion behavior.

## Demo and rollback

1. Open `/templates`, preview a free template and review its license/commercial-use terms.
2. Use it; confirm the new editable project opens in the editor and a grant appears from `GET /api/v1/marketplace/licenses/`.
3. Retry the same copy with the same UUID `Idempotency-Key`; confirm the same project is returned. Change template slug with that key and confirm 409.
4. In Django admin, suspend the source template. Confirm a fresh use is unavailable while the existing project and license record remain.
5. Preview a paid listing without a completed purchase; checkout is marked unavailable. No test payment is accepted or entitlement created.

Rollback by reverting `template_marketplace/migrations/0002_*` and the related model/view/serializer/admin/UI files together. Before reversing the migration, inspect and export `TemplateLicenseGrant`, moderation events and the new purchase snapshot fields; the migration is destructive if reversed after use. There is no feature flag. Do not re-enable the previous fake paid purchase behavior.

## Known risks and next work

- Version 1 license language is a product policy and needs legal review before it is represented as legal advice or used for real sales.
- Paid checkout and payment-provider webhook verification remain unavailable; integrate them before accepting money.
- Moderator-entered reasons, creator appeal, template content scanning and user-facing takedown notices are not implemented.
- The migration was locally applied against the SQLite test profile. PostgreSQL migration/locking and real payment systems were not tested.
