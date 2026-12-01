/**
 * Gemini Trace - Shared Utility Module
 * Exposes window.GTUtils
 */

(function () {
  'use strict';

  /**
   * Escapes HTML characters (&, <, >, ", ').
   * @param {string} str
   * @returns {string}
   */
  const _escMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => _escMap[m]);
  }

  /**
   * Trims and normalizes whitespace in a string.
   * @param {string} str
   * @returns {string}
   */
  function cleanText(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/\s+/g, ' ').trim();
  }

  /**
   * Truncates a string with an ellipsis if it exceeds maxLen.
   * @param {string} str
   * @param {number} maxLen
   * @returns {string}
   */
  function truncate(str, maxLen) {
    const clean = cleanText(str);
    if (typeof maxLen !== 'number' || maxLen <= 0) return clean;
    return clean.length > maxLen ? clean.slice(0, maxLen) + '…' : clean;
  }

  /**
   * Standard debounce function returning a debounced wrapper with a .cancel() method.
   * @param {Function} fn
   * @param {number} delay
   * @returns {Function}
   */
  function debounce(fn, delay) {
    let timer = null;
    const debounced = function (...args) {
      const context = this;
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        fn.apply(context, args);
      }, delay);
    };
    debounced.cancel = function () {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return debounced;
  }

  /**
   * Parses conversation ID from Gemini URL href using /^\/app\/(conversations\/)?([A-Za-z0-9_-]+)/.
   * @param {string} href
   * @returns {string|null}
   */
  function getConversationIdFromHref(href) {
    if (!href || typeof href !== 'string') return null;
    let path = href;
    const appIdx = path.indexOf('/app/');
    if (appIdx !== -1) {
      path = path.slice(appIdx);
    }
    const regex = /^\/app\/(conversations\/)?([A-Za-z0-9_-]+)/;
    const match = path.match(regex);
    if (match && match[2]) {
      return match[2];
    }
    return null;
  }

  /**
   * Queries and returns Gemini sidebar container.
   * New Gemini UI uses <side-navigation-v2> / <bard-sidenav>; legacy UI uses
   * <aside> / <nav>. Prefer the newest known shell, then fall back.
   * @returns {Element|null}
   */
  function findSidebar() {
    return document.querySelector(
      'side-navigation-v2, bard-sidenav, mat-sidenav, [role="complementary"], aside, nav, [role="navigation"], .sidebar-container, .side-nav-content, .mat-drawer-inner-container'
    ) || null;
  }

  // ======================== Conversation row discovery ========================
  // Gemini has shipped several sidebar DOM generations:
  //   legacy : <conversation-item-viewer> / <li role="listitem"> + <button aria-label="More options">
  //   current: <gem-list-item role="listitem"> / <gem-icon-button aria-label="More options for ...">
  // These selectors intentionally cover BOTH so a partial rollout cannot break us.

  // Current UI is a React island (verified from sidenav-D9b9p_Gh.js):
  //   row   -> <... data-test-id="conversation" data-conversation-id="...">
  //   dots  -> <button data-test-id="actions-menu-button">
  //   title -> <... data-test-id="conversation-title">
  const CONV_ROW_SELECTOR = [
    '[data-test-id="conversation"]',
    '[data-conversation-id]',
    '[data-testid="conversation"]',
    'conversation-item-viewer',
    '[data-test-id*="conversation-item"]',
    'gem-list-item',
    'li',
    '[role="listitem"]',
    '[role="option"]',
    '.mat-list-item',
    '.conversation-item-container'
  ].join(', ');

  const MENU_TRIGGER_SELECTOR = [
    '[data-test-id="actions-menu-button"]',
    '[data-testid="actions-menu-button"]',
    'button[aria-label*="options" i]',
    'button[aria-label*="More" i]',
    'button[aria-label*="选项" i]',
    'button[aria-label*="更多" i]',
    'button[aria-haspopup="menu"]',
    '[aria-haspopup="menu"]',
    '.mat-mdc-menu-trigger',
    'gem-icon-button',
    '[data-test-id*="more" i]',
    '[data-testid*="more" i]',
    '[data-test-id*="option" i]'
  ].join(', ');

  const CONV_ANCHOR_SELECTOR =
    'a[href*="/app/"], a[href*="conversation"], [data-conversation-id], [data-test-id="conversation"], [data-test-id*="conversation"]';

  /** Cheap visibility test that works for custom elements too. */
  function isVisibleEl(el) {
    if (!el || typeof el !== 'object' || !('nodeType' in el)) return false;
    return (el.offsetWidth > 0 || el.offsetHeight > 0) && (el.textContent || '').trim().length > 0;
  }

  /** Guard against accidentally treating the whole list container as one row. */
  function looksLikeRow(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (!isVisibleEl(el)) return false;
    const anchors = el.querySelectorAll ? el.querySelectorAll(CONV_ANCHOR_SELECTOR) : [];
    return anchors.length <= 3;
  }

  /** Walk up at most 6 levels from a trigger/anchor to its conversation row. */
  function closestRow(node) {
    let cur = node;
    for (let i = 0; cur && i < 6; i++) {
      if (cur.matches && cur.matches(CONV_ROW_SELECTOR) && looksLikeRow(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  /**
   * Find conversation rows in the sidebar across all known DOM generations.
   * Three strategies, in order of confidence:
   *   1. three-dots menu triggers -> closest row
   *   2. conversation anchors     -> closest row
   *   3. row candidates that actually contain a conversation anchor
   * @returns {Element[]}
   */
  function findConversationItems() {
    function collect(container) {
      let rows = [];

      Array.from(container.querySelectorAll(MENU_TRIGGER_SELECTOR)).forEach((trigger) => {
        if (!isVisibleEl(trigger)) return;
        const row = closestRow(trigger);
        if (row) rows.push(row);
      });

      if (rows.length === 0) {
        Array.from(container.querySelectorAll(CONV_ANCHOR_SELECTOR)).forEach((anchor) => {
          const row = closestRow(anchor) ||
            anchor.closest('li, [role="listitem"], gem-list-item, .mat-list-item') ||
            (looksLikeRow(anchor.parentElement) ? anchor.parentElement : null);
          if (row) rows.push(row);
        });
      }

      if (rows.length === 0) {
        Array.from(container.querySelectorAll(CONV_ROW_SELECTOR)).forEach((row) => {
          if (looksLikeRow(row) && row.querySelector(CONV_ANCHOR_SELECTOR)) rows.push(row);
        });
      }

      return Array.from(new Set(rows.filter(looksLikeRow)));
    }

    const sidebar = findSidebar() || document.body;
    let rows = collect(sidebar);
    // If the guessed shell container is wrong (Google rolls out yet another
    // wrapper), never silently return zero — fall back to a page-wide scan.
    if (rows.length === 0 && sidebar !== document.body) rows = collect(document.body);

    return rows.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
  }

  /** Locate the three-dots trigger inside a conversation row (any DOM generation). */
  function findMenuTriggerFor(row) {
    if (!row) return null;
    const preferred = row.querySelector(
      '[data-test-id="actions-menu-button"], [data-testid="actions-menu-button"]'
    ) || row.querySelector('[data-test-id*="actions-menu" i]');
    if (preferred) {
      // The React actions button is a real <button> but only renders when the
      // row is hovered. Wake it up before returning so callers can click it.
      if (isVisibleEl(preferred)) return preferred;
      const btn = preferred.tagName === 'BUTTON' ? preferred : preferred.querySelector('button');
      if (btn) return btn;
      return preferred;
    }
    const labelled = row.querySelector(
      '[aria-label*="options" i], [aria-label*="More" i], [aria-label*="选项" i], [aria-label*="更多" i], [aria-label*="option" i]'
    );
    const trigger = labelled || row.querySelector(MENU_TRIGGER_SELECTOR);
    if (!trigger) return null;
    // A custom-element host (gem-icon-button) does not reliably forward a
    // synthetic .click() to its inner <button>. Click the real button instead.
    if (trigger.matches && trigger.matches('gem-icon-button, gem-menu-item')) {
      const inner = trigger.querySelector('button');
      if (inner) return inner;
    }
    return trigger;
  }

  /**
   * React actions buttons are conditionally rendered on hover. Simulate a
   * pointer entry so the trigger exists before we try to click it.
   */
  function wakeMenuTrigger(row) {
    if (!row) return null;
    let trigger = findMenuTriggerFor(row);
    if (trigger) return trigger;
    const opts = { bubbles: true, cancelable: true, composed: true };
    row.dispatchEvent(new PointerEvent('pointerenter', { ...opts, pointerType: 'mouse' }));
    row.dispatchEvent(new MouseEvent('mouseover', opts));
    row.dispatchEvent(new MouseEvent('mouseenter', opts));
    trigger = findMenuTriggerFor(row);
    return trigger || null;
  }

  const _convIdCache = new WeakMap();

  /**
   * Stable per-row id: href first, then framework test id, then normalized text.
   * Cached so repeated calls during batch delete never drift.
   * @param {Element} row
   * @param {number} [index]
   * @returns {string}
   */
  function getStableConvId(row, index) {
    if (!row) return 'conv_default';
    if (_convIdCache.has(row)) return _convIdCache.get(row);

    let id = null;
    // React island puts the real id directly on the row. Prefer it over href.
    if (row.getAttribute) {
      id = row.getAttribute('data-conversation-id') || null;
    }
    if (!id && row.querySelector) {
      const owned = row.querySelector('[data-conversation-id]');
      if (owned) id = owned.getAttribute('data-conversation-id');
    }
    if (!id) {
      const anchor = row.querySelector ? row.querySelector(CONV_ANCHOR_SELECTOR) : null;
      if (anchor) id = getConversationIdFromHref(anchor.getAttribute('href') || '');
    }
    if (!id) {
      const own = row.getAttribute && (row.getAttribute('data-test-id') || row.getAttribute('data-testid') || row.id);
      if (own && own.length < 120) id = own;
    }
    if (!id) {
      const text = cleanText(row.textContent || '').slice(0, 80);
      id = text ? text + '#' + (index || 0) : 'conv_' + (index || 0);
    }

    _convIdCache.set(row, id);
    return id;
  }

  /**
   * Determines dark mode by checking #gcn-panel[data-gcn-theme] or localStorage.getItem('gcn-theme-dark')
   * without calling expensive getComputedStyle.
   * @returns {boolean}
   */
  function isDark() {
    const panel = document.getElementById('gcn-panel');
    if (panel && panel.hasAttribute('data-gcn-theme')) {
      return panel.getAttribute('data-gcn-theme') === 'dark';
    }
    try {
      const ls = localStorage.getItem('gcn-theme-dark');
      if (ls === 'true' || ls === 'false') {
        return ls === 'true';
      }
    } catch (e) { /* ignore localStorage error */ }

    if (document.documentElement.getAttribute('data-theme') === 'dark' ||
        document.body?.getAttribute('data-theme') === 'dark' ||
        document.documentElement.classList.contains('dark-theme') ||
        document.body?.classList.contains('dark-theme')) {
      return true;
    }
    return false;
  }

  /**
   * DOM element creator helper.
   * @param {string} tag
   * @param {Object} [attrs={}]
   * @param {Array|Node|string|number} [children=[]]
   * @returns {HTMLElement}
   */
  function createEl(tag, attrs = {}, children = []) {
    const el = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      Object.entries(attrs).forEach(([key, value]) => {
        if (value === undefined || value === null) return;
        if (key === 'class' || key === 'className') {
          el.className = value;
        } else if (key === 'text' || key === 'textContent') {
          el.textContent = value;
        } else if (key === 'html' || key === 'innerHTML') {
          el.innerHTML = value;
        } else if (key === 'style' && typeof value === 'object') {
          Object.assign(el.style, value);
        } else if (key === 'style' && typeof value === 'string') {
          el.style.cssText = value;
        } else if (key === 'dataset' && typeof value === 'object') {
          Object.entries(value).forEach(([dk, dv]) => {
            if (dv !== undefined && dv !== null) {
              el.dataset[dk] = dv;
            }
          });
        } else if (key.startsWith('on') && typeof value === 'function') {
          const eventName = key.slice(2).toLowerCase();
          el.addEventListener(eventName, value);
        } else {
          el.setAttribute(key, value);
        }
      });
    }
    if (children) {
      const childArray = Array.isArray(children) ? children : [children];
      childArray.filter(Boolean).forEach((child) => {
        if (typeof child === 'string' || typeof child === 'number') {
          el.appendChild(document.createTextNode(String(child)));
        } else if (typeof Node !== 'undefined' && child instanceof Node) {
          el.appendChild(child);
        } else if (child && typeof child === 'object') {
          el.appendChild(child);
        }
      });
    }
    return el;
  }

  /**
   * Promise wrapper for chrome.storage.local.get.
   * @param {string|Array|Object|null} keys
   * @returns {Promise<Object>}
   */
  function storageGet(keys) {
    const promise = new Promise((resolve, reject) => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get(keys, (result) => {
            if (chrome.runtime && chrome.runtime.lastError) {
              reject(chrome.runtime.lastError);
            } else {
              resolve(result || {});
            }
          });
        } else if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
          browser.storage.local.get(keys).then(resolve, reject);
        } else {
          resolve({});
        }
      } catch (e) {
        reject(e);
      }
    });
    promise.catch((err) => console.warn('GTUtils.storageGet failed:', err));
    return promise;
  }

  /**
   * Promise wrapper for chrome.storage.local.set.
   * @param {Object} payload
   * @returns {Promise<void>}
   */
  function storageSet(payload) {
    const promise = new Promise((resolve, reject) => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set(payload, () => {
            if (chrome.runtime && chrome.runtime.lastError) {
              reject(chrome.runtime.lastError);
            } else {
              resolve();
            }
          });
        } else if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
          browser.storage.local.set(payload).then(resolve, reject);
        } else {
          resolve();
        }
      } catch (e) {
        reject(e);
      }
    });
    promise.catch((err) => console.warn('GTUtils.storageSet failed:', err));
    return promise;
  }

  let pendingStoragePayload = {};
  let storageDebounceTimer = null;
  let pendingResolvers = [];
  let pendingRejecters = [];

  /**
   * Debounced chrome.storage.local.set helper.
   * @param {Object} payload
   * @param {number} [delay=300]
   * @returns {Promise<void>}
   */
  function debouncedStorageSet(payload, delay = 300) {
    const promise = new Promise((resolve, reject) => {
      if (payload && typeof payload === 'object') {
        Object.assign(pendingStoragePayload, payload);
      }
      pendingResolvers.push(resolve);
      pendingRejecters.push(reject);

      if (storageDebounceTimer !== null) {
        clearTimeout(storageDebounceTimer);
      }

      storageDebounceTimer = setTimeout(() => {
        const dataToSave = pendingStoragePayload;
        const resolvers = pendingResolvers;
        const rejecters = pendingRejecters;

        pendingStoragePayload = {};
        pendingResolvers = [];
        pendingRejecters = [];
        storageDebounceTimer = null;

        storageSet(dataToSave)
          .then(() => {
            resolvers.forEach((r) => r());
          })
          .catch((err) => {
            console.warn('GTUtils: storageSet failed in debouncedStorageSet:', err);
            rejecters.forEach((rej) => rej(err));
          });
      }, delay);
    });
    promise.catch((err) => console.warn('GTUtils.debouncedStorageSet failed:', err));
    return promise;
  }

  const GTUtils = {
    escapeHtml,
    cleanText,
    truncate,
    debounce,
    getConversationIdFromHref,
    findSidebar,
    findConversationItems,
    findMenuTriggerFor,
    wakeMenuTrigger,
    getStableConvId,
    isVisibleEl,
    MENU_TRIGGER_SELECTOR,
    CONV_ROW_SELECTOR,
    CONV_ANCHOR_SELECTOR,
    isDark,
    createEl,
    storageGet,
    storageSet,
    debouncedStorageSet,
  };

  window.GTUtils = GTUtils;
})();
