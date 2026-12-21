# Premium design system

## Source of truth

`frontend/src/app/globals.css` owns the `--ds-*` design tokens. Use semantic tokens for interface roles rather than hard-coded color values:

- Surfaces: `--ds-background`, `--ds-card`, `--ds-popover`
- Content: `--ds-foreground`, `--ds-card-foreground`, `--ds-muted-foreground`
- Actions: `--ds-primary`, `--ds-secondary`, `--ds-destructive` and their matching `*-foreground` tokens
- States and boundaries: `--ds-success`, `--ds-warning`, `--ds-border`, `--ds-input`, `--ds-focus`
- Layout and type: `--ds-space-*`, `--ds-radius-*`, `--ds-type-*`, `--ds-line-body`, `--ds-font-sans`, `--ds-font-mono`

Dark mode overrides semantic tokens under `.dark`; theme selection must follow the class managed by `next-themes`, not the operating-system preference after the user has made a choice. Existing product-specific legacy color tokens remain available while screens migrate.

## Component guidelines

- Prefer shared `Button`, `Input`, `Card`, `Badge`, and form primitives from `frontend/src/components/ui`.
- Use `bg-background text-foreground`, `bg-card text-card-foreground`, and the paired semantic foreground colors together. Do not use a foreground token against an unrelated surface.
- Use primary for the main action, secondary for a supporting action, and destructive only for destructive actions. Communicate success and warning with text or icons as well as color.
- Keep keyboard focus visible. Interactive controls should use the shared `focus-visible:ring-*` utilities; the global two-pixel outline uses `--ds-focus`.
- Use the established four-pixel spacing scale and `--ds-radius-*` values. Keep body text at the documented 16-pixel base and use caption text sparingly.
- Respect reduced-motion preferences. Avoid removing focus styles or disabling keyboard interaction for visual polish.
- When extending a component, preserve its DOM semantics, disabled state, accessible name, and editability of user content.

## Quality checks

From `frontend/` run:

- `npm test -- src/__tests__/design-system.test.tsx` for WCAG contrast and keyboard-focus behavior in both themes.
- `npm run test:visual-design` for the dual-theme design-token specimen comparison.
- `npm run test:visual-design -- --update` only after an intentional reviewed visual change; inspect the generated baseline before accepting it.

The raster file under `frontend/artifacts/design-system/` is a QA reference only. It never replaces an editable design or document.
