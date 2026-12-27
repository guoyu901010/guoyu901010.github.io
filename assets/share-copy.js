/*!
 * WINTOOLS · share-copy.js
 * Runtime "copy anchor link" buttons. Self-contained (style + buttons + handlers),
 * zero dependencies, idempotent. Never touches index.html markup: everything is
 * injected at runtime, so the page keeps working if any target section is absent.
 *
 * Targets:
 *   - section rails  #intro #family #benchmarks #specs #feedback #paper #faq
 *   - product cards  #product-cdrivecleaner #product-net-diagnostic #product-windows-health-manager
 *   - downloads head #downloads (.dl-head)
 *
 * Behaviour:
 *   - click copies location.origin + location.pathname + '#' + id
 *   - success: label becomes "COPIED ✓" for 1.6s
 *   - failure: execCommand('copy') fallback, then the site's #toast
 *   - type=button, aria-label="Copy link to <id>", keyboard focusable
 *   - prefers-reduced-motion: no transition / animation
 *   - double loading does not duplicate buttons (ids are checked first)
 *   - FAQ absent: silently skipped; injected later if it appears
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var STYLE_ID = 'share-copy-style';
  var BTN_ATTR = 'data-share-copy-id';
  var LABEL = 'COPY LINK';
  var COPIED = 'COPIED \u2713';
  var RESET_MS = 1600;
  var SECTIONS = ['intro', 'family', 'benchmarks', 'specs', 'feedback', 'paper', 'faq'];
var CARDS = ['product-cdrivecleaner', 'product-net-diagnostic', 'product-windows-health-manager', 'product-netops', 'product-file-recovery', 'product-appdata-analyzer'];
  var DOWNLOADS = 'downloads';
  var timers = {};
  var toastTimer = 0;
  var liveRegion = null;
  var installed = false;

  var CSS = [
    '.share-copy-btn{',
    '  -webkit-appearance:none;appearance:none;',
    '  display:inline-flex;align-items:center;justify-content:center;gap:6px;',
    '  margin:10px 0 0;padding:5px 8px 4px;',
    '  border:1px solid var(--line,rgba(16,18,20,.3));',
    '  background:transparent;color:rgba(16,18,20,.62);',
    "  font-family:var(--mono,'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace);",
    '  font-size:9.5px;font-weight:500;letter-spacing:.12em;line-height:1;',
    '  text-transform:uppercase;white-space:nowrap;cursor:pointer;',
    '  border-radius:0;transition:background-color .2s ease,color .2s ease,border-color .2s ease;',
    '}',
    '.share-copy-btn:hover{',
    '  background:var(--ink,#101214);border-color:var(--ink,#101214);color:var(--paper,#F1EFE9);',
    '  transition-delay:0s;',
    '}',
    '.share-copy-btn:focus-visible{',
    '  outline:1px solid var(--orange,#D9480F);outline-offset:2px;',
    '  background:var(--ink,#101214);border-color:var(--ink,#101214);color:var(--paper,#F1EFE9);',
    '}',
    '.share-copy-btn[data-state="copied"]{',
    '  background:var(--orange,#D9480F);border-color:var(--orange,#D9480F);color:#fff;',
    '}',
    '.share-copy-btn[data-state="error"]{',
    '  border-color:var(--orange,#D9480F);color:var(--orange,#D9480F);',
    '}',
    '.sec-rail > .share-copy-btn{margin-top:12px;}',
    '.tool-card .share-copy-btn{margin-top:8px;}',
    '.dl-head > .share-copy-btn{margin:0 0 1px auto;}',
    '.share-copy-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;',
    '  overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}',
    '@media (prefers-reduced-motion: reduce){',
    '  .share-copy-btn{transition:none;}',
    '}',
    '@media print{',
    '  .share-copy-btn,.share-copy-sr{display:none !important;}',
    '}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureLiveRegion() {
    if (liveRegion && liveRegion.isConnected) return liveRegion;
    liveRegion = document.createElement('div');
    liveRegion.id = 'share-copy-live';
    liveRegion.className = 'share-copy-sr';
    liveRegion.setAttribute('role', 'status');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    (document.body || document.documentElement).appendChild(liveRegion);
    return liveRegion;
  }

  function announce(message) {
    var el = ensureLiveRegion();
    el.textContent = '';
    // Force a new announcement even for repeated identical messages.
    setTimeout(function () { el.textContent = message; }, 30);
  }

  function showToast(message) {
    var el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2800);
  }

  function setLabel(btn, text) {
    var label = btn.querySelector('.share-copy-label');
    if (!label) { label = btn; }
    label.textContent = text;
  }

  function makeButton(id) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'share-copy-btn';
    btn.setAttribute('aria-label', 'Copy link to ' + id);
    btn.setAttribute(BTN_ATTR, id);
    btn.setAttribute('title', 'Copy link to #' + id);
    btn.setAttribute('data-mounted', '1');
    var label = document.createElement('span');
    label.className = 'share-copy-label';
    label.textContent = LABEL;
    btn.appendChild(label);
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      copyFor(btn, id);
    });
    return btn;
  }

  function alreadyMounted(id) {
    return !!document.querySelector('[' + BTN_ATTR + '="' + id + '"]');
  }

  function copyUrl(id) {
    return location.origin + location.pathname + '#' + id;
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.setAttribute('tabindex', '-1');
    area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none;';
    document.body.appendChild(area);
    var ok = false;
    try {
      area.focus();
      area.select();
      if (area.setSelectionRange) area.setSelectionRange(0, area.value.length);
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    if (area.parentNode) area.parentNode.removeChild(area);
    return ok;
  }

  function copyText(text) {
    return new Promise(function (resolve) {
      var settled = false;
      var settle = function (ok) { if (settled) return; settled = true; resolve(!!ok); };
      var fallback = function () { settle(legacyCopy(text)); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext !== false) {
          // A permission prompt (or a headless clipboard hang) must not leave the
          // button silent forever: fall back to execCommand after 1.2s.
          var guard = setTimeout(fallback, 1200);
          navigator.clipboard.writeText(text).then(
            function () { clearTimeout(guard); settle(true); },
            function () { clearTimeout(guard); fallback(); }
          );
          return;
        }
      } catch (error) { /* fall through to legacy */ }
      fallback();
    });
  }

  function markCopied(btn) {
    btn.setAttribute('data-state', 'copied');
    setLabel(btn, COPIED);
    var id = btn.getAttribute(BTN_ATTR);
    clearTimeout(timers[id]);
    timers[id] = setTimeout(function () {
      if (!btn.isConnected) return;
      btn.removeAttribute('data-state');
      setLabel(btn, LABEL);
    }, RESET_MS);
  }

  function markError(btn) {
    btn.setAttribute('data-state', 'error');
    var id = btn.getAttribute(BTN_ATTR);
    clearTimeout(timers[id]);
    timers[id] = setTimeout(function () {
      if (!btn.isConnected) return;
      btn.removeAttribute('data-state');
    }, RESET_MS);
  }

  function copyFor(btn, id) {
    var url = copyUrl(id);
    copyText(url).then(function (ok) {
      if (ok) {
        markCopied(btn);
        announce('Link copied: ' + url);
        return;
      }
      markError(btn);
      announce('Copy failed: ' + url);
      showToast('\u590d\u5236\u5931\u8d25\uff0c\u8bf7\u624b\u52a8\u590d\u5236\u5730\u5740\u680f\u94fe\u63a5');
    });
  }

  function injectRail(id) {
    if (alreadyMounted(id)) return 0;
    var section = document.getElementById(id);
    if (!section) return 0;
    var rail = section.querySelector('.sec-rail');
    if (!rail) return 0;
    rail.appendChild(makeButton(id));
    return 1;
  }

  function injectCard(id) {
    if (alreadyMounted(id)) return 0;
    var card = document.getElementById(id);
    if (!card) return 0;
    var title = card.querySelector('h3');
    if (!title || !title.parentElement) return 0;
    var mount = title.parentElement;
    var subtitle = title.nextElementSibling;
    var btn = makeButton(id);
    if (subtitle && subtitle.tagName === 'DIV') {
      mount.insertBefore(btn, subtitle.nextSibling);
    } else {
      mount.insertBefore(btn, title.nextSibling);
    }
    return 1;
  }

  function injectDownloads(id) {
    if (alreadyMounted(id)) return 0;
    var dl = document.getElementById(id);
    if (!dl) return 0;
    var head = dl.querySelector('.dl-head');
    if (!head) return 0;
    head.appendChild(makeButton(id));
    return 1;
  }

  function injectAll() {
    if (!document.body) return { added: 0, total: 0 };
    injectStyle();
    ensureLiveRegion();
    var added = 0;
    var i;
    for (i = 0; i < SECTIONS.length; i++) added += injectRail(SECTIONS[i]);
    for (i = 0; i < CARDS.length; i++) added += injectCard(CARDS[i]);
    added += injectDownloads(DOWNLOADS);
    document.documentElement.setAttribute('data-share-copy', 'on');
    return { added: added, total: document.querySelectorAll('.share-copy-btn').length };
  }

  function boot() {
    if (installed) return;
    installed = true;
    injectAll();
    // FAQ (or any late-added section) is still supported: one cheap idempotent retry.
    setTimeout(injectAll, 400);
  }

  if (window.__wintoolsShareCopy && window.__wintoolsShareCopy.__installed) {
    return; // loaded twice: keep exactly one set of buttons/listeners
  }

  window.__wintoolsShareCopy = {
    __installed: true,
    version: VERSION,
    inject: injectAll,
    reset: function () {
      var nodes = document.querySelectorAll('.share-copy-btn');
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
      }
      return nodes.length;
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
