# Product positioning — All-in-one-Design

**Slice:** 02-product-positioning  
**Date:** 2026-11-24  
**Status:** Achievable positioning grounded in verified source (not aspirational surface area)

> Gate files `AGENTS.md`, `MASTER_PROMPT.md`, `reference/REPOSITORY_SPOT_CHECK.md`, and `reference/QUALITY_GATES.md` are **absent** from this checkout. Positioning uses `README.md`, `WORKSPACE_COMPLETION.md`, `docs/audit/*`, `docs/development/LOCAL_SETUP.md`, and inspected source instead.

---

## 1. One-sentence promise

**For solo founders and indie creators who need usable brand and marketing visuals fast, All-in-one-Design is an AI-assisted design studio that drafts editable layouts and logos you can refine on a real canvas and export — without locking work into a non-editable image.**

---

## 2. Primary customer (chosen)

| Segment | Fit to current code | Decision |
| --- | --- | --- |
| **Solo founders / indie creators** | Strong: `graphic` / `logo` / `ui_ux` project types, prompt→layout, Fabric edit, PNG/SVG/PDF export, JWT projects | **Primary** |
| Agencies / white-label | Partial: `whitelabel`, agency portal, Enterprise gating in `WORKSPACE_COMPLETION.md` — experimental / config-heavy | Secondary later |
| Product / design teams | Weak today: design systems, branching, live collab exist as modules but are incomplete vs Figma; home redirects to login/dashboard, not a team workspace pitch | Not primary |
| Social publishers | Partial: social scheduler / publishing apps mounted but experimental | Not primary |

**Demand hypothesis (testable):** Solo founders will complete “prompt → edit → export” in one session more often than they abandon after AI draft, if the draft is editable JSON/Fabric objects and failures are honest when AI keys fail.

---

## 3. Product taxonomy (do not conflate)

| Layer | What it is | Verified / honest status |
| --- | --- | --- |
| **Editor (core)** | Fabric.js canvas on `/editor`, save `design_data`, versions, export | **Shipped** (API + unit/e2e evidence) |
| **AI draft** | Multi-provider gateway → structured components into canvas | **Shipped with deps** (keys required; 503 when none) |
| **Templates** | Template list / marketplace routes | Present; treat as **supported if configured**, not the core promise |
| **Prototype / 3D / animation** | Studio 3D, animation timeline, interactive | **Experimental** |
| **Brand system** | Brand kit, design tokens, QA rules | Partial / workspace-backed; **not** the primary promise |
| **Collab agency stack** | Comments, guest share, white-label, Slack/Teams | **Experimental** unless actively operated |

README already warns: additional apps “treat them as experimental unless you are actively using them.”

---

## 4. Jobs-to-be-done (primary segment)

1. **Draft a visual from a sentence** — “Make a logo / landing hero / social graphic for X.”
2. **Keep control** — Move, restyle, undo; never accept a final raster as the only artifact.
3. **Ship a file** — Export PNG/SVG/PDF for decks, sites, print, or ads.
4. **Return later** — Reopen the same project with objects intact (`design_data`).
5. **Know when AI is down** — Explicit error; manual editing still works.

---

## 5. Activation path & value moment

```
/login or /signup
  → /projects (or /dashboard)
    → New Project → /editor?project=<id>
      → (optional) AI Generate
        → Edit on canvas
          → Save / autosave
            → Export  ← VALUE MOMENT
```

**First value moment:** Exported file (or saved editable project) after ≤15 minutes in a first session.  
AI is an accelerator, not a gate — blank-canvas edit → export still counts.

---

## 6. Competitive frame (positioning, not feature parity)

- **vs generative image tools:** We optimize for **editability** (Fabric/`design_data`), not one-shot pixels.
- **vs full design systems (Figma):** We optimize for **speed-to-asset** for founders, not multiplayer product design.
- **vs template marketplaces alone:** Templates may exist, but the wedge is **prompt → editable studio**.

---

## 7. Non-goals (this phase)

- Replacing Figma for large product orgs
- Guaranteeing WCAG certification or conversion prediction from QA scores (`WORKSPACE_COMPLETION.md`)
- Claiming live multiplayer cursors on whiteboard (explicitly not implemented)
- Shipping every mounted `/api/v1/*` experimental app as “product”
- Offline-first full editor without network (offline_pwa is registration/queue oriented)

---

## 8. Evidence anchors (file:behavior)

| Claim | Evidence |
| --- | --- |
| Core project types | `backend/projects/models.py` `PROJECT_TYPES` graphic/ui_ux/logo |
| Editable persistence | `Project.design_data` JSON; `save_design` in `projects/views.py` |
| Preserve workspace keys | `projects/workspace_data.py` retains `vector_paths`, `whiteboard_elements` |
| AI failover order | `ai_services/resilient_gateway.py` Groq→…→Anthropic |
| Honest AI failure | 503 + `metadata.status=fallback` when unconfigured (`test_local_reproducibility.py`) |
| Owner isolation | Other account GET/SAVE → 404 |
| Entry UX | `frontend/src/app/page.tsx` → login or dashboard |
| Editor save/export | `frontend/src/app/editor/page.tsx` `handleSave`, export modal/toolbar |

---

## 9. Messaging do / don’t

**Do say:** “AI drafts you can edit and export.”  
**Don’t say:** “Complete Figma replacement,” “fully offline design suite,” or list experimental modules as launched product pillars.
