/**
 * Gemini Trace - Batch Delete Module
 * Dual-strategy DOM detection, multi-language bulk deletion, floating bar UI & Shift+Click
 * Inspired by reference open-source architecture
 */

(function () {
  'use strict';

  // State
  let selectedConversations = new Set();
  let isDeleteMode = false;
  let isDeleting = false;
  let lastCheckedIdx = -1;
  let mutationObserver = null;
  let debounceTimer = null;
  let cachedBarElements = null;
  let activeSidebar = null;

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, m =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  // Persistent, read-only trace of one batch run. Surfaces in the result dialog
  // so a failure is diagnosable without opening DevTools.
  let runTrace = [];
  function trace(step, detail) {
    runTrace.push(step + ': ' + (detail === undefined ? '' : String(detail).slice(0, 180)));
    if (runTrace.length > 60) runTrace.shift();
    console.log('[GT trace]', step, detail);
  }

  // ======================== Robust DOM Finder ========================

  function findSidebar() {
    if (window.GTUtils && typeof window.GTUtils.findSidebar === 'function') {
      const sb = window.GTUtils.findSidebar();
      if (sb) return sb;
    }
    return document.querySelector(
      'aside, [role="complementary"], mat-sidenav, mat-drawer, .side-nav-content, .sidebar-container, nav, .mat-drawer-inner-container'
    ) || document.body;
  }

  function getConversationItems() {
    // Centralised discovery lives in GTUtils so the entry injector and the
    // checkbox injector always agree on what a "conversation row" is.
    if (window.GTUtils && typeof window.GTUtils.findConversationItems === 'function') {
      return window.GTUtils.findConversationItems();
    }

    // Fallback for an older GTUtils build (legacy DOM only).
    const sidebar = findSidebar();
    if (!sidebar) return [];
    const menuBtns = Array.from(sidebar.querySelectorAll(
      'button[aria-label*="options" i], button[aria-label*="More" i], button[aria-label*="选项" i], button[aria-label*="更多" i], button[aria-haspopup="menu"], .mat-mdc-menu-trigger'
    )).filter(btn => (btn.offsetWidth > 0 || btn.offsetHeight > 0));
    let items = menuBtns.map(btn => btn.closest(
      'conversation-item-viewer, li, [role="listitem"], .mat-list-item, .conversation-item-container'
    ) || btn.parentElement?.parentElement).filter(Boolean);
    if (items.length === 0) {
      const anchors = Array.from(sidebar.querySelectorAll('a[href*="/app/"], a[href*="conversations"], [data-test-id*="conversation"]'));
      items = anchors.map(a => a.closest('conversation-item-viewer, li, [role="listitem"], .mat-list-item') || a);
    }
    return Array.from(new Set(items)).filter(item =>
      item && (item.offsetWidth > 0 || item.offsetHeight > 0) && (item.textContent || '').trim().length > 0);
  }

  function getConversationId(conv, index) {
    if (!conv) return 'conv_default';
    if (window.GTUtils && typeof window.GTUtils.getStableConvId === 'function') {
      return window.GTUtils.getStableConvId(conv, index);
    }
    // Legacy fallback
    const link = conv.querySelector('a[href*="/app/"]') ||
                 (conv.matches && conv.matches('a[href*="/app/"]') ? conv : null) ||
                 (conv.closest && conv.closest('a[href*="/app/"]')) || conv;
    const href = link.getAttribute('href') || link.dataset?.testId || link.getAttribute('data-test-id') || '';
    const match = href.match(/\/app\/(conversations\/)?([A-Za-z0-9_-]+)/);
    if (match) return match[2];
    return (conv.textContent || '').trim().substring(0, 30);
  }

  // ======================== Floating Bar UI ========================

  function isDark() {
    if (window.GTUtils && typeof window.GTUtils.isDark === 'function') {
      return window.GTUtils.isDark();
    }
    return document.getElementById('gcn-panel')?.getAttribute('data-gcn-theme') === 'dark';
  }

  function showFloatingBar() {
    if (document.getElementById('gt-batch-floating-bar')) return;

    const bar = document.createElement('div');
    bar.id = 'gt-batch-floating-bar';
    bar.className = 'gt-batch-floating-bar';
    if (isDark()) bar.setAttribute('data-gcn-theme', 'dark');

    bar.innerHTML = `
      <div class="gt-batch-bar-content">
        <span class="gt-batch-bar-title">⚡ Batch Select</span>
        <span class="gt-batch-bar-count">Selected: <strong id="gt-selected-count">0</strong></span>
        <span class="gt-batch-bar-diag" id="gt-batch-diag" style="color:#c0392b;font-size:11px;margin-left:4px"></span>
        <button class="gt-btn gt-batch-bar-select-all" id="gt-select-all-btn">Select All</button>
        <button class="gt-btn gt-btn-danger gt-batch-bar-delete" disabled>Delete Selected</button>
        <button class="gt-btn gt-batch-bar-cancel" title="Cancel">✕ Cancel</button>
      </div>
      <div class="gt-batch-progress" style="display: none;">
        <div class="gt-batch-progress-bar"><div class="gt-batch-progress-bar-fill"></div></div>
        <span class="gt-batch-progress-text">0/0</span>
      </div>
    `;

    document.body.appendChild(bar);

    cachedBarElements = {
      bar,
      countEl: bar.querySelector('#gt-selected-count'),
      deleteBtn: bar.querySelector('.gt-batch-bar-delete'),
      selectAllBtn: bar.querySelector('#gt-select-all-btn')
    };

    bar.querySelector('#gt-select-all-btn').addEventListener('click', toggleSelectAll);
    bar.querySelector('.gt-batch-bar-delete').addEventListener('click', startBatchDelete);
    bar.querySelector('.gt-batch-bar-cancel').addEventListener('click', exitBatchMode);

    updateCount();
  }

  let emptyDiscoveryWarned = false;

  function injectCheckboxes() {
    if (!isDeleteMode) return;
    const conversations = getConversationItems();

    const diagEl = document.getElementById('gt-batch-diag');
    if (diagEl) diagEl.textContent = conversations.length === 0 ? '⚠ 0 rows' : '';

    if (conversations.length === 0 && !emptyDiscoveryWarned) {
      emptyDiscoveryWarned = true;
      console.warn('[GT Batch Delete] No rows. sidebar=%o, dataTestId=%d, dataConvId=%d, appAnchors=%d',
        findSidebar(),
        document.querySelectorAll('[data-test-id="conversation"]').length,
        document.querySelectorAll('[data-conversation-id]').length,
        document.querySelectorAll('a[href*="/app/"]').length);
    } else if (conversations.length > 0) {
      emptyDiscoveryWarned = false;
    }

    conversations.forEach((conv, idx) => {
      const convId = getConversationId(conv, idx);
      // Pin the id on the row so later re-renders / shift-select keep the same key.
      try { conv.dataset.gtConvId = convId; } catch (e) { /* noop */ }
      const isSelected = selectedConversations.has(convId);
      let checkbox = conv.querySelector('.gt-conv-checkbox');

      if (!checkbox) {
        checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'gt-conv-checkbox';

        checkbox.addEventListener('change', (e) => {
          e.stopPropagation();
          handleCheckboxChange(conv, checkbox, e);
        });

        checkbox.addEventListener('click', (e) => {
          e.stopPropagation();
        });

        conv.style.position = 'relative';
        conv.style.display = 'flex';
        conv.style.alignItems = 'center';
        conv.style.paddingLeft = '36px';
        conv.insertBefore(checkbox, conv.firstChild);
      } else {
        if (conv.style.paddingLeft !== '36px') {
          conv.style.position = 'relative';
          conv.style.display = 'flex';
          conv.style.alignItems = 'center';
          conv.style.paddingLeft = '36px';
        }
      }

      checkbox.dataset.index = idx.toString();
      checkbox.checked = isSelected;

      if (isSelected) {
        conv.classList.add('gt-conv-selected');
      } else {
        conv.classList.remove('gt-conv-selected');
      }
    });

    updateCount();
  }

  function handleCheckboxChange(conv, checkbox, event) {
    const checkboxes = Array.from(document.querySelectorAll('.gt-conv-checkbox'));
    const currentIdx = checkboxes.indexOf(checkbox);
    if (currentIdx === -1) return;

    if (event.shiftKey && lastCheckedIdx !== -1 && lastCheckedIdx !== currentIdx && lastCheckedIdx < checkboxes.length) {
      const start = Math.min(lastCheckedIdx, currentIdx);
      const end = Math.max(lastCheckedIdx, currentIdx);
      const shouldCheck = checkbox.checked;

      for (let i = start; i <= end; i++) {
        const cb = checkboxes[i];
        if (!cb) continue;
        const item = cb.parentElement;
        if (!item) continue;
        const id = getConversationId(item);
        cb.checked = shouldCheck;

        if (shouldCheck) {
          selectedConversations.add(id);
          item.classList.add('gt-conv-selected');
        } else {
          selectedConversations.delete(id);
          item.classList.remove('gt-conv-selected');
        }
      }
    } else {
      const convId = getConversationId(conv);
      if (checkbox.checked) {
        selectedConversations.add(convId);
        conv.classList.add('gt-conv-selected');
      } else {
        selectedConversations.delete(convId);
        conv.classList.remove('gt-conv-selected');
      }
    }

    lastCheckedIdx = currentIdx;
    updateCount();
  }

  function toggleSelectAll() {
    const checkboxes = Array.from(document.querySelectorAll('.gt-conv-checkbox'));
    if (checkboxes.length === 0) return;

    const allChecked = checkboxes.every(cb => cb.checked);

    checkboxes.forEach(cb => {
      const conv = cb.parentElement;
      if (!conv) return;
      const id = getConversationId(conv);
      if (allChecked) {
        selectedConversations.delete(id);
        cb.checked = false;
        conv.classList.remove('gt-conv-selected');
      } else {
        selectedConversations.add(id);
        cb.checked = true;
        conv.classList.add('gt-conv-selected');
      }
    });

    updateCount();
  }

  function updateCount() {
    const countEl = cachedBarElements?.countEl || document.getElementById('gt-selected-count');
    const deleteBtn = cachedBarElements?.deleteBtn || document.querySelector('.gt-batch-bar-delete');
    const selectAllBtn = cachedBarElements?.selectAllBtn || document.querySelector('#gt-select-all-btn');
    const checkboxes = document.querySelectorAll('.gt-conv-checkbox');
    const totalCount = checkboxes.length;
    const allChecked = totalCount > 0 && Array.from(checkboxes).every(cb => cb.checked);

    if (countEl) countEl.textContent = selectedConversations.size.toString();
    if (deleteBtn) deleteBtn.disabled = selectedConversations.size === 0 || isDeleting;
    if (selectAllBtn) {
      selectAllBtn.textContent = allChecked ? 'Deselect All' : 'Select All';
    }
  }

  // ======================== Batch Delete Engine ========================

  async function startBatchDelete() {
    if (selectedConversations.size === 0 || isDeleting) return;

    const confirmed = await showConfirmDialog();
    if (!confirmed) return;

    isDeleting = true;
    updateCount();

    // Temporarily hide floating popup menus during automated batch deletion to avoid flashing
    let hideStyle = document.getElementById('gt-hide-batch-menus');
    if (!hideStyle) {
      hideStyle = document.createElement('style');
      hideStyle.id = 'gt-hide-batch-menus';
      hideStyle.textContent = `
        .cdk-overlay-container, [role="menu"], .mat-mdc-menu-panel, .cdk-overlay-pane,
        [role="dialog"], .cdk-overlay-backdrop, .mat-mdc-dialog-container {
          opacity: 0 !important;
          pointer-events: auto !important;
          transition: none !important;
        }
      `;
      document.head.appendChild(hideStyle);
    }

    try {
      const totalToProcess = selectedConversations.size;
      const progressBar = document.querySelector('.gt-batch-progress');
      const progressBarFill = document.querySelector('.gt-batch-progress-bar-fill');
      const progressText = document.querySelector('.gt-batch-progress-text');

      if (progressBar) progressBar.classList.add('active');
      if (progressText) progressText.textContent = `0/${totalToProcess}`;
      if (progressBarFill) progressBarFill.style.width = '0%';

      let deleted = 0;
      let failed = 0;
      const failureReasons = [];
      runTrace = [];
      trace('start', 'selected=' + selectedConversations.size);

      while (selectedConversations.size > 0) {
        const conversations = getConversationItems();
        const convToDelete = conversations.find(conv => {
          const id = getConversationId(conv);
          return selectedConversations.has(id);
        });

        if (!convToDelete) {
          break;
        }

        const convId = getConversationId(convToDelete);
        trace('row ' + (deleted + failed + 1), 'id=' + convId + ' title=' + (convToDelete.textContent || '').trim().slice(0, 40));
        try {
          await deleteConversation(convToDelete);
          deleted++;
        } catch (e) {
          console.error('[GT Batch Delete] Failed to delete item:', e);
          failureReasons.push((e && e.message) || String(e));
          failed++;
        } finally {
          selectedConversations.delete(convId);
        }

        const processed = deleted + failed;
        const percent = Math.min(100, (processed / totalToProcess) * 100);
        if (progressBarFill) progressBarFill.style.width = `${percent}%`;
        if (progressText) progressText.textContent = `${processed}/${totalToProcess}`;
      }

      showResultDialog(deleted, failed, failureReasons);
    } finally {
      // Dismiss all lingering Gemini-native overlay menus, dialogs, and backdrops
      // BEFORE removing the hiding CSS, so they don't flash on screen.
      dismissAllOverlays();
      // Small delay to let Gemini's own close animations settle
      await delay(200);
      document.getElementById('gt-hide-batch-menus')?.remove();
      isDeleting = false;
      exitBatchMode();
    }
  }

  /**
   * Dismiss all lingering Gemini-native overlay popups, menus, dialogs and backdrops.
   * NON-DESTRUCTIVE: Uses Angular's own dismissal mechanisms (Escape, backdrop click)
   * instead of forcibly removing DOM nodes, which would trigger Angular re-renders.
   */
  function dismissAllOverlays() {
    const escOpts = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };

    // 1. Press Escape ON EACH visible menu panel / dialog surface: CDK listens
    // for keydown on the overlay container and the panel itself, not document.
    document.querySelectorAll('.cdk-overlay-container, [role="menu"], .mat-mdc-menu-panel, [role="dialog"], mat-dialog-container').forEach((el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', escOpts));
    });
    document.body.dispatchEvent(new KeyboardEvent('keydown', escOpts));

    // 2. Click any visible backdrop overlays to dismiss them naturally
    document.querySelectorAll('.cdk-overlay-backdrop').forEach(backdrop => {
      if (backdrop.offsetWidth > 0 || backdrop.offsetHeight > 0) {
        backdrop.click();
      }
    });

    // 3. Send another Escape after backdrop clicks to ensure dialogs close
    setTimeout(() => {
      document.querySelectorAll('.cdk-overlay-container, [role="menu"], .mat-mdc-menu-panel, [role="dialog"], mat-dialog-container').forEach((el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', escOpts));
      });
      document.body.dispatchEvent(new KeyboardEvent('keydown', escOpts));
    }, 50);
  }

  const DELETE_KEYWORDS = [
    'delete', '删除', '刪除', '削除', 'löschen', 'eliminar', 'supprimer',
    'elimina', 'eliminare', 'excluir', 'deletar', 'apagar', '삭제', 'удалить',
    'удаление', 'हट', 'मिटा', 'حذف', 'sil', 'verwijderen', 'usuń', 'xóa', 'ลบ', 'hapus'
  ];
  const CANCEL_KEYWORDS = [
    'cancel', '取消', '취소', 'abbrechen', 'cancelar', 'annuler',
    'annulla', 'отмена', 'キャンセル', 'batal', 'hủy'
  ];
  const CONFIRM_KEYWORDS = [
    'confirm', '确认', '確認', '確定', 'delete', '删除', '刪除', '削除', 'löschen', 'eliminar', 'supprimer',
    'bestätigen', 'confirmar', 'confirmer', 'conferma', '확인', '삭제', 'подтвердить',
    'onayla', 'bevestigen', 'potwierdź', 'xác nhận', 'ยืนยัน', 'konfirmasi'
  ];
  const isCancel = (b) => CANCEL_KEYWORDS.some(kw =>
    ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).toLowerCase().includes(kw));
  const isDestructive = (b) => DELETE_KEYWORDS.concat(CONFIRM_KEYWORDS).some(kw =>
    ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).toLowerCase().includes(kw));

  /** True if a node is part of one of our own dialogs. */
  function isOwnUI(node) {
    return !!(node && node.closest && node.closest('.gt-dialog-overlay, #gt-batch-floating-bar'));
  }

  async function deleteConversation(conv) {
    const LOG = '[GT Batch Delete]';

    // ---- Step 1: wake + click the React actions-menu-button -----------------
    const menuBtn = (window.GTUtils && typeof window.GTUtils.wakeMenuTrigger === 'function'
      ? window.GTUtils.wakeMenuTrigger(conv)
      : null) || conv.querySelector(
      '[data-test-id="actions-menu-button"], button[aria-label*="options" i], button[aria-label*="More" i], button[aria-haspopup="menu"], gem-icon-button, .mat-mdc-menu-trigger'
    );
    if (!menuBtn) {
      trace('FAIL step1', 'no actions-menu-button inside row. rowHTML=' + conv.outerHTML.slice(0, 260));
      throw new Error('Menu button not found');
    }
    trace('step1', 'menuBtn=' + (menuBtn.getAttribute('data-test-id') || menuBtn.getAttribute('aria-label') || menuBtn.tagName));

    menuBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await delay(300);
    // React controls listen for pointerdown/pointerup, not only click.
    menuBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
    menuBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
    menuBtn.click();
    console.log(`${LOG} Step 1: clicked actions menu button`, menuBtn);

    // ---- Step 2: find the menu, then the Delete action ---------------------
    // New React menu may not expose role="menu"; it does expose
    // data-test-id="delete-button". Accept any of these surfaces.
    const menu = await waitFor(() => {
      // ONLY these selectors — proven by folders.js injecting Batch Select
      // into the very same panel. NEVER add [data-test-id*="actions-menu"]:
      // it matches the actions-menu-icon TRIGGER button, not the panel.
      const candidates = document.querySelectorAll(
        '[role="menu"], .mat-mdc-menu-panel, mat-menu-content, gem-menu'
      );
      const found = Array.from(candidates).find(m =>
        !isOwnUI(m) &&
        m !== menuBtn &&
        !menuBtn.contains(m) &&
        (m.offsetWidth > 0 || m.offsetHeight > 0) &&
        m.querySelectorAll('button, [role="menuitem"], [role="button"]').length > 0
      );
      if (found) return found;
      // Fallback: the delete button itself is a reliable menu fingerprint.
      const del = document.querySelector('[data-test-id="delete-button"], [data-testid="delete-button"]');
      return del && !isOwnUI(del) && (del.offsetWidth > 0 || del.offsetHeight > 0)
        ? (del.closest('[role="menu"], .mat-mdc-menu-panel, mat-menu-content, .cdk-overlay-pane') || del.parentElement)
        : null;
    }, 3000, 150);

    if (!menu) {
      const candidates = Array.from(document.querySelectorAll(
        '[role="menu"], .mat-mdc-menu-panel, mat-menu-content, gem-menu, [data-test-id*="menu" i]'
      )).map(m => m.tagName + '[' + (m.getAttribute('role') || m.getAttribute('data-test-id') || '') + ']');
      const delBtn = document.querySelector('[data-test-id="delete-button"], [data-testid="delete-button"]');
      trace('FAIL step2', 'no menu. candidates=' + candidates.slice(0, 12).join(',') +
        ' delete-button-in-DOM=' + !!delBtn);
      throw new Error('Menu not found after click');
    }
    trace('step2', 'menu=' + menu.tagName + '[' + (menu.getAttribute('data-test-id') || menu.getAttribute('role') || '') + ']');

    const menuOverlayPane = menu.closest('.cdk-overlay-pane');
    const deleteItem =
      menu.querySelector('[data-test-id="delete-button"], [data-testid="delete-button"]') ||
      Array.from(menu.querySelectorAll('[role="menuitem"], button, .mat-mdc-menu-item, [data-test-id*="delete" i]'))
        .find(item => !isCancel(item) && isDestructive(item));

    if (!deleteItem) {
      trace('FAIL step2b', 'menuHTML=' + menu.innerHTML.slice(0, 300));
      throw new Error('Delete option not found in menu');
    }
    trace('step2b', 'deleteItem=' + (deleteItem.getAttribute('data-test-id') || (deleteItem.textContent || '').trim().slice(0, 30)));

    console.log(`${LOG} Step 2: found delete action`, deleteItem);
    deleteItem.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
    deleteItem.click();
    console.log(`${LOG} Step 3: clicked delete action`);

    // ---- Step 3: confirmation dialog (CDK pane OR React portal) ------------
    await delay(400);

    const confirmBtn = await waitFor(() => {
      // Priority 1: any visible dialog surface, regardless of framework.
      const surfaces = Array.from(document.querySelectorAll(
        '.cdk-overlay-pane, [role="dialog"], [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container'
      )).filter(s => !isOwnUI(s) && (s.offsetWidth > 0 || s.offsetHeight > 0));

      for (const surface of surfaces) {
        const buttons = Array.from(surface.querySelectorAll('button, [role="button"], gem-button'))
          .filter(b => isVisible(b));
        if (!buttons.length) continue;
        const target = buttons.find(b => !isCancel(b) && isDestructive(b));
        if (target) return target;
        // Two-button dialog: Cancel + destructive action.
        const nonCancel = buttons.filter(b => !isCancel(b));
        if (nonCancel.length >= 1) return nonCancel[nonCancel.length - 1];
      }

      // Priority 2: a lone destructive button anywhere outside our own UI.
      const anyButtons = Array.from(document.querySelectorAll('button, [role="button"], gem-button'))
        .filter(b => !isOwnUI(b) && isVisible(b) && !isCancel(b) && isDestructive(b));
      return anyButtons.length ? anyButtons[anyButtons.length - 1] : null;
    }, 4000, 200);

    if (!confirmBtn) {
      const snapshot = Array.from(document.querySelectorAll('.cdk-overlay-pane, [role="dialog"], [role="alertdialog"]'))
        .filter(s => !isOwnUI(s))
        .map(s => (s.textContent || '').trim().slice(0, 160));
      trace('FAIL step3', 'dialogs=' + JSON.stringify(snapshot));
      console.error(`${LOG} Confirm button not found; visible dialogs:`, snapshot);
      throw new Error('Confirm button not found: ' + (snapshot.join(' | ') || 'no dialog surfaced'));
    }

    trace('step3', 'confirmBtn=' + (confirmBtn.textContent || '').trim().slice(0, 40));
    console.log(`${LOG} Step 4: confirming with`, confirmBtn);
    confirmBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
    confirmBtn.click();

    // ---- Step 5: verify the row actually leaves the DOM --------------------
    const isUnmounted = await waitFor(() => {
      return !document.body.contains(conv) || (conv.offsetWidth === 0 && conv.offsetHeight === 0);
    }, 5000, 200).then(() => true).catch(() => false);

    if (!isUnmounted) {
      trace('FAIL step4', 'conv still in DOM after confirm 5s');
      throw new Error('Conversation still in DOM after confirm');
    }

    trace('step4', 'unmounted OK');
    console.log(`${LOG} Step 5: ✅ deleted & verified`);
    await delay(200);
    dismissAllOverlays();
    await delay(200);
  }

  // ======================== Dialogs ========================

  function showConfirmDialog() {
    return new Promise(resolve => {
      let resolved = false;
      const overlay = document.createElement('div');
      overlay.className = 'gt-dialog-overlay';
      if (isDark()) overlay.setAttribute('data-gcn-theme', 'dark');

      overlay.innerHTML = `
        <div class="gt-dialog">
          <h3>🗑️ Confirm Batch Delete</h3>
          <p>You are about to permanently delete <strong>${selectedConversations.size}</strong> conversation(s).</p>
          <p class="gt-dialog-warning">This action cannot be undone.</p>

          <div class="gt-dialog-actions">
            <button class="gt-btn gt-dialog-cancel">Cancel</button>
            <button class="gt-btn gt-btn-danger gt-dialog-confirm">Confirm Delete (${selectedConversations.size})</button>
          </div>
        </div>
      `;

      let unmountObserver = null;

      function cleanup() {
        document.removeEventListener('keydown', handleKeyDown, true);
        if (unmountObserver) {
          unmountObserver.disconnect();
          unmountObserver = null;
        }
        if (overlay.parentNode) {
          overlay.remove();
        }
      }

      function finish(result) {
        if (resolved) return;
        resolved = true;
        cleanup();
        resolve(result);
      }

      function handleKeyDown(e) {
        if (e.key === 'Escape') {
          e.stopPropagation();
          finish(false);
        }
      }

      document.body.appendChild(overlay);

      unmountObserver = new MutationObserver(() => {
        if (!document.body.contains(overlay)) {
          finish(false);
        }
      });
      unmountObserver.observe(document.body, { childList: true });

      document.addEventListener('keydown', handleKeyDown, true);

      const confirmBtn = overlay.querySelector('.gt-dialog-confirm');
      const cancelBtn = overlay.querySelector('.gt-dialog-cancel');

      if (cancelBtn) {
        cancelBtn.focus();
        cancelBtn.addEventListener('click', () => finish(false));
      }

      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => finish(true));
      }
    });
  }

  function showResultDialog(deleted, failed, reasons) {
    const overlay = document.createElement('div');
    overlay.className = 'gt-dialog-overlay';
    if (isDark()) overlay.setAttribute('data-gcn-theme', 'dark');

    const uniqueReasons = Array.from(new Set(reasons || [])).slice(0, 3);
    const reasonHtml = uniqueReasons.length
      ? `<div class="gt-dialog-warning" style="max-height:100px;overflow:auto;text-align:left;font-size:12px">${uniqueReasons.map(r => '• ' + escapeHtml(r)).join('<br>')}</div>`
      : '';
    const traceText = runTrace.join('\n');

    overlay.innerHTML = `
      <div class="gt-dialog" style="min-width:340px">
        <h3>🎉 Batch Deletion Complete</h3>
        <p>✅ Successfully deleted: <strong>${deleted}</strong> conversation(s)</p>
        ${failed > 0 ? `<p class="gt-dialog-warning">❌ Failed to delete: <strong>${failed}</strong> conversation(s)</p>` : ''}
        ${reasonHtml}
        ${failed > 0 ? `<details style="text-align:left;font-size:11px;margin-top:8px"><summary>诊断日志 (点击展开)</summary><pre id="gt-trace-text" style="max-height:160px;overflow:auto;white-space:pre-wrap;word-break:break-all">${escapeHtml(traceText)}</pre></details>` : ''}
        <div class="gt-dialog-actions">
          ${failed > 0 ? '<button class="gt-btn gt-dialog-copy">复制诊断</button>' : ''}
          <button class="gt-btn gt-btn-primary gt-dialog-ok">OK</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const copyBtn = overlay.querySelector('.gt-dialog-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const text = 'GT Batch Delete trace\n' + traceText + '\n\nReasons:\n' + uniqueReasons.join('\n');
        try {
          await navigator.clipboard.writeText(text);
          copyBtn.textContent = '已复制 ✓';
        } catch (e) {
          const pre = overlay.querySelector('#gt-trace-text');
          if (pre) { const r = document.createRange(); r.selectNodeContents(pre); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
          copyBtn.textContent = '已选中，请 Ctrl+C';
        }
      });
    }
    overlay.querySelector('.gt-dialog-ok').addEventListener('click', () => {
      overlay.remove();
    });
  }

  // ======================== Mode Toggle ========================

  function handleSidebarScroll() {
    if (!isDeleteMode) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(injectCheckboxes, 50);
  }

  function enterBatchMode() {
    isDeleteMode = true;
    selectedConversations.clear();
    lastCheckedIdx = -1;

    showFloatingBar();
    injectCheckboxes();

    if (!mutationObserver) {
      mutationObserver = new MutationObserver(() => {
        if (!isDeleteMode) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(injectCheckboxes, 80);
      });

      activeSidebar = findSidebar();
      if (activeSidebar) {
        mutationObserver.observe(activeSidebar, { childList: true, subtree: true });
        activeSidebar.addEventListener('scroll', handleSidebarScroll, { passive: true });
      }
    }
  }

  function exitBatchMode() {
    isDeleteMode = false;
    selectedConversations.clear();
    lastCheckedIdx = -1;

    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }

    if (activeSidebar) {
      activeSidebar.removeEventListener('scroll', handleSidebarScroll);
      activeSidebar = null;
    }

    cachedBarElements = null;

    document.getElementById('gt-batch-floating-bar')?.remove();

    // Reset paddingLeft and inline styles on ALL conversation items
    document.querySelectorAll('.gt-conv-checkbox').forEach(cb => {
      const conv = cb.parentElement;
      if (conv) {
        conv.style.paddingLeft = '';
        conv.style.position = '';
        conv.style.display = '';
        conv.style.alignItems = '';
        conv.classList.remove('gt-conv-selected');
      }
      cb.remove();
    });

    document.querySelectorAll('.gt-conv-selected').forEach(el => {
      el.classList.remove('gt-conv-selected');
      el.style.paddingLeft = '';
    });
  }

  function isVisible(el) {
    if (!el) return false;
    return (el.offsetWidth > 0 || el.offsetHeight > 0);
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function waitFor(selector, timeout = 3000, interval = 150) {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      function check() {
        const result = typeof selector === 'function' ? selector() : document.querySelector(selector);
        if (result) {
          resolve(result);
          return;
        }
        if (Date.now() - startTime >= timeout) {
          reject(new Error('Timeout waiting for element'));
          return;
        }
        setTimeout(check, interval);
      }
      check();
    });
  }

  /**
   * Read-only self-check. If the floating bar shows but no checkboxes appear,
   * paste `GTBatchDelete.diagnose()` in the DevTools console and send the output.
   */
  function diagnose() {
    const items = getConversationItems();
    const sidebar = findSidebar();
    const result = {
      mode: isDeleteMode ? 'active' : 'idle',
      sidebar: sidebar ? { tag: sidebar.tagName.toLowerCase(), cls: String(sidebar.className).slice(0, 160) } : null,
      rows: items.length,
      checkboxes: document.querySelectorAll('.gt-conv-checkbox').length,
      anchorsInSidebar: (sidebar || document.body).querySelectorAll(
        (window.GTUtils && window.GTUtils.CONV_ANCHOR_SELECTOR) || 'a[href*="/app/"]'
      ).length,
      rowsDetail: items.slice(0, 8).map((row, i) => ({
        tag: row.tagName.toLowerCase(),
        id: getConversationId(row, i),
        text: (row.textContent || '').trim().slice(0, 60),
        hasTrigger: !!(window.GTUtils && typeof window.GTUtils.findMenuTriggerFor === 'function'
          ? window.GTUtils.findMenuTriggerFor(row)
          : row.querySelector('button, [aria-haspopup="menu"], gem-icon-button'))
      }))
    };
    console.table(result.rowsDetail);
    console.log('[GT Batch Delete] diagnose:', result);
    return result;
  }

  // Public API
  window.GTBatchDelete = {
    enter: enterBatchMode,
    exit: exitBatchMode,
    isActive: () => isDeleteMode,
    diagnose
  };

})();
