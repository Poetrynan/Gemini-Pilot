# Gemini DOM Compatibility Layer

Gemini's frontend changes frequently. This document explains how Gemini Pilot keeps the sidebar batch tools working across DOM generations, and how to debug a regression when Google ships another redesign.

## Why a compatibility layer exists

The batch-delete feature has three independent stages:

| Stage | Code | Failure symptom |
| :--- | :--- | :--- |
| 1. Menu entry injection | `modules/folders.js` | `Batch Select` never appears in the three-dots menu |
| 2. Conversation-row discovery | `modules/utils.js` → `GTUtils.findConversationItems()` | Floating bar appears, but **no checkboxes** |
| 3. Per-row deletion | `modules/batch-delete.js` | Checkboxes work, but deletion fails mid-run |

Keeping these stages separate matters: a symptom in stage 2 says nothing about stage 1. In the 2026-11-29 incident, stage 1 was healthy (the menu entry was visibly injected) while stage 2 returned zero rows.

## DOM generations

| | Legacy (Angular Material) | Current (React island) |
| :--- | :--- | :--- |
| Conversation row | `<conversation-item-viewer>` / `<li role="listitem">` | `<div data-test-id="conversation" data-conversation-id="<id>">` |
| Three-dots trigger | `<button aria-label="More options…">` | `<button data-test-id="actions-menu-button">` |
| Title | text content | `data-test-id="conversation-title"` |
| Navigation link | `a[href*="/app/"]` | `/app/$conversationId` template (not always an anchor) |
| Menu panel | `.mat-mdc-menu-panel` / `[role="menu"]` | React menu with `role="menu"` |

The authoritative markers for the current generation were recovered from the shipped island bundle `islands/assets/sidenav-D9b9p_Gh.js`.

## Discovery chain

`GTUtils.findConversationItems()` tries three strategies in descending confidence:

1. **Menu triggers → closest row.** Visible `[data-test-id="actions-menu-button"]` / `aria-label*="options|More"` nodes are walked up at most six levels to a recognised row.
2. **Conversation anchors → closest row.** Used when triggers are hidden until hover.
3. **Row candidates containing a conversation anchor.** Last resort.

If the guessed sidebar shell (`side-navigation-v2`, `aside`, `nav`, …) yields no rows, the whole page is scanned instead. A wrong shell guess therefore degrades to a slower scan rather than a silent no-op.

## Stable IDs

`GTUtils.getStableConvId()` resolves IDs in this order:

1. `data-conversation-id` on the row (or its first descendant) — authoritative in the React island.
2. `href` parsed by `getConversationIdFromHref()` — legacy.
3. Framework `data-test-id` / `id` attribute.
4. Normalised text + index.

Results are cached in a `WeakMap`, so re-renders and Shift-range selection never drift to a different key.

## Deletion flow across frameworks

The per-row deletion engine must survive two menu implementations:

| Step | Legacy CDK | Current React island |
| :--- | :--- | :--- |
| Trigger | `button[aria-label*="options"]` | `[data-test-id="actions-menu-button"]` (hover-gated) |
| Open menu | `.click()` | `pointerdown` + `pointerup` + `.click()` |
| Menu surface | `[role="menu"]`, `.mat-mdc-menu-panel` | `[data-test-id*="actions-menu"]`, or the `delete-button` itself as a fingerprint |
| Delete action | `[role="menuitem"]` with delete text | `[data-test-id="delete-button"]` first, text match as fallback |
| Confirm dialog | `.cdk-overlay-pane` with `[role="dialog"]` | any visible dialog surface / React portal, then a page-wide destructive-button scan |

`GTUtils.wakeMenuTrigger()` simulates pointer entry on the row so the React actions button is rendered before it is clicked. Failure reasons from each row are collected and shown in the result dialog, making a stalled run diagnosable without DevTools.

## Custom-element click trap

Clicking a custom-element host with a synthetic `.click()` does not reliably reach the inner `<button>` that owns the menu trigger. `findMenuTriggerFor()` therefore prefers the real `<button>` inside `[data-test-id="actions-menu-button"]`, and falls back to the legacy labelled button.

## Built-in diagnostics

- `GTBatchDelete.diagnose()` — read-only; reports the sidebar tag/class, row count, checkboxes, per-row ID and trigger presence, plus the number of anchors in the sidebar.
- The floating bar shows `⚠ 0 rows` next to the selected count when discovery fails.
- Console warning on the first empty discovery includes `dataTestId` / `dataConvId` / `appAnchors` hit counts.

## Debugging a future Gemini change

1. Identify the failing stage from the symptom (see the table above).
2. If checkboxes are missing, run `GTBatchDelete.diagnose()` in DevTools and read the row count and `⚠ 0 rows` indicator.
3. Fetch the current frontend bundle:

   ```bash
   curl -sL https://gemini.google.com/app -o gemini-app.html
   grep -oE 'https://[^"\\ ]+\.js' gemini-app.html | sort -u
   ```

4. The island module manifest lives in `islands/assets/islands-*.js`; it maps entries such as `./__generated__/sidenav` to a versioned chunk (e.g. `sidenav-D9b9p_Gh.js`). Download that chunk and grep for `data-test-id`, `data-conversation-id` and `actions-menu-button` to recover the current row markup.
5. Update `CONV_ROW_SELECTOR`, `MENU_TRIGGER_SELECTOR` and `CONV_ANCHOR_SELECTOR` in `modules/utils.js`. Keep legacy markers in the list so a partial rollout cannot break either generation.
6. Verify with `node --check modules/utils.js && node --check modules/batch-delete.js`, then reload the extension at `chrome://extensions` — **editing files on disk has no effect until the extension is reloaded**.

## Design rule

Prefer structural markers (`data-*`, `role`) over visual attributes (`aria-label`, CSS classes): Google changes labels and styling far more often than it changes the underlying row identity.
