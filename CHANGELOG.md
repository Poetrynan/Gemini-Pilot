# Changelog

All notable changes to this project are documented in this file.

## Unreleased

### Fixed — Batch Select checkboxes missing after Gemini sidebar update (2026-11-29)

- **Root cause**: Gemini migrated its conversation list from Angular Material components to a React island. The legacy selector `conversation-item-viewer` no longer appears anywhere in the shipped frontend bundle. Conversation rows are now marked with `data-test-id="conversation"` and `data-conversation-id="<id>"`, and the three-dots trigger is `<button data-test-id="actions-menu-button">`.
- **Symptom**: the floating batch bar appeared and the `Batch Select` menu entry injected correctly, but **zero checkboxes** were inserted into the sidebar, because conversation-row discovery returned an empty list.
- **Fix**:
  - Centralised multi-strategy row discovery in `GTUtils.findConversationItems()` with the React-island markers as first-class selectors, plus a page-wide fallback if the guessed sidebar shell is wrong.
  - Stable conversation IDs now read `data-conversation-id` directly (cached in a `WeakMap`) instead of being inferred from the href.
  - `GTUtils.findMenuTriggerFor()` returns the real `<button>` behind `actions-menu-button`; dispatching `.click()` on a custom-element host would not open the native menu.
  - Deletion flow now also recognises `gem-menu` panels when resolving the native Delete action.

### Fixed — deletion stalled at 0/N after confirmation (2026-12-01)

- **Root cause**: `deleteConversation()` mixed up two DOM generations. A real run trace showed `GEM-ICON-BUTTON[actions-menu-icon]` being detected as the menu panel, because `[data-test-id*="actions-menu"]` had been added to the menu selector and matched the trigger button itself. Every row then failed with `Delete option not found in menu`.
- **Key finding**: the sidebar is **hybrid** — conversation rows are a React island, but the three-dots menu and confirmation dialog remain Angular Material / CDK overlays. The menu selectors already proven by `folders.js` (`[role="menu"]`, `.mat-mdc-menu-panel`, `mat-menu-content`) are the correct ones.
- **Fix**: menu detection now uses only those proven selectors; the trigger is resolved by `aria-label*="More options"`; clicks dispatch `pointerdown` + `pointerup` + `click`; the Delete action prefers `data-test-id="delete-button"`; confirmation supports CDK panes with a page-wide fallback. A per-step `runTrace[]` with a copy button is shown in the result dialog.
- **Verified**: user confirmed all four selected conversations deleted successfully after this fix.

### Added

- `GTBatchDelete.diagnose()` — a read-only self-check that reports the detected sidebar, row count, IDs and trigger status.
- A visible `⚠ 0 rows` indicator on the floating bar whenever row discovery fails, so the failure is no longer silent.
- `docs/DOM_COMPATIBILITY.md` — technical reference for the selector compatibility layer and a runbook for future Gemini DOM changes.

## 1.0.0

- Initial release: prompt-turn trace navigation, sidebar folders, multi-language batch deletion, export to Markdown / JSON, and the milk-white glassmorphism theme system.
