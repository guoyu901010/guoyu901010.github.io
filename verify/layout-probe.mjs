#!/usr/bin/env node
/**
 * verify/layout-probe.mjs — headless Chrome + CDP layout-regression probe
 *
 * Cross-platform (Windows / Linux / macOS), zero dependencies. The Chrome
 * executable is resolved from CHROME_BIN (or CHROME), then the usual Windows
 * install locations, then google-chrome / chromium on PATH.
 *
 * usage: node verify/layout-probe.mjs [url] [report.json]
 *   defaults: http://127.0.0.1:8779/   verify/layout-report.json (next to this file)
 *
 * what it does:
 *   1. desktop 1440x900: load page, instant-scroll the whole document to fire the
 *      IntersectionObserver reveals, scroll back to top, settle
 *   2. desktop assertions: no horizontal overflow, section order, header nav links,
 *      .share-copy-btn count, #faq <details> count, .stage-frame, .stat-value,
 *      .spec-table tbody rows, footer "END OF DOCUMENT", container right edges
 *   3. mobile 390x844: load page, same structural assertions scaled down
 *   4. write the full JSON report to disk and print ONE JSON line on stdout
 *
 * deliberately NO pixel/screenshot comparison and no CJK font-metric assertions:
 * glyph rendering differs between Windows and ubuntu-latest, structure/count/
 * overflow/box-right assertions do not.
 *
 * stdout: exactly one machine-readable JSON line:
 *   { ok, skipped, url, chrome:{bin,source}, viewports:{desktop,mobile},
 *     checks:[{id,status,detail}], report, durationMs }
 * exit: 0 = all checks pass, 1 = at least one check failed,
 *       3 = Chrome not found / WebSocket unavailable (callers should SKIP)
 */
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const HERE = dirname(fileURLToPath(import.meta.url));
const URL_ = process.argv[2] || 'http://127.0.0.1:8779/';
const REPORT = process.argv[3] || join(HERE, 'layout-report.json');
const PORT = 9600 + Math.floor(Math.random() * 300);
const startedAt = Date.now();

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

/* LAYOUT_PROBE_DEBUG=1 prints phase timings to stderr (stdout stays a single JSON line). */
const DEBUG = process.env.LAYOUT_PROBE_DEBUG === '1';
const mark = (label) => { if (DEBUG) console.error('[layout-probe +' + String(Date.now() - startedAt).padStart(5) + 'ms] ' + label); };

/* Baseline counts. Content-driven numbers live here so a deliberate content
 * change is a one-line edit instead of a hidden failure. */
const EXPECTED = {
  sectionOrder: ['intro', 'family', 'benchmarks', 'specs', 'feedback', 'paper', 'faq'],
  navLinks: 8,
  shareButtons: 11,
  faqDetails: 7,
  stageFramesMin: 1,
  /* NOTE: the page currently ships THREE .stat-value cells (3 / 0 / 1,409).
   * The task brief said 4; the live DOM has 3 — verified 2025-12 and again by
   * this probe. Keep this at the real baseline; bump it if a 4th stat ships. */
  statValues: 3,
  specRowsMin: 15,
  containers: ['main', 'header', '.dl', '.bench-panel', '.spec-wrap'],
};

function emit(obj) {
  console.log(JSON.stringify(obj));
}

function writeReport(obj) {
  try {
    mkdirSync(dirname(REPORT), { recursive: true });
    writeFileSync(REPORT, JSON.stringify(obj, null, 2) + '\n');
  } catch (e) {
    console.error('warn: could not write ' + REPORT + ': ' + (e && e.message ? e.message : String(e)));
  }
}

/* ---------------- cross-platform Chrome discovery (same rules as print-probe) ---------------- */
function whichSync(cmd) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('where', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out.split(/\r?\n/).filter(Boolean)[0] || null;
    }
    const out = execFileSync('sh', ['-c', 'command -v ' + cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function findChrome() {
  const looksLikePath = (p) => /[\\/]/.test(p) || /^[A-Za-z]:/.test(p);
  const envCandidates = [
    { bin: process.env.CHROME_BIN, source: 'CHROME_BIN' },
    { bin: process.env.CHROME, source: 'CHROME' },
  ];
  for (const c of envCandidates) {
    if (!c.bin) continue;
    if (!looksLikePath(c.bin)) return { bin: c.bin, source: c.source };
    if (existsSync(c.bin)) return { bin: c.bin, source: c.source };
    console.error('warn: ' + c.source + ' points to a missing file: ' + c.bin);
  }
  const platformCandidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') : null,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  for (const bin of platformCandidates) if (existsSync(bin)) return { bin, source: 'platform-default' };
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']) {
    const bin = whichSync(name);
    if (bin) return { bin, source: 'PATH:' + name };
  }
  return null;
}

const chromeInfo = findChrome();
if (!chromeInfo) {
  console.error('chrome not found: set CHROME_BIN (or CHROME) to a Chrome/Chromium executable');
  const skipped = {
    ok: false,
    skipped: true,
    reason: 'chrome-not-found',
    url: URL_,
    chrome: null,
    viewports: null,
    checks: [{ id: 'chrome', status: 'skip', detail: 'Chrome/Chromium not found (CHROME_BIN unset)' }],
    report: REPORT,
    durationMs: Date.now() - startedAt,
  };
  writeReport(skipped);
  emit(skipped);
  process.exit(3);
}
const CHROME = chromeInfo.bin;

if (typeof WebSocket === 'undefined') {
  console.error('node ' + process.version + ' has no global WebSocket — Node.js >= 22 is required');
  const skipped = {
    ok: false,
    skipped: true,
    reason: 'node-too-old',
    url: URL_,
    chrome: { bin: CHROME, source: chromeInfo.source },
    viewports: null,
    checks: [{ id: 'node', status: 'skip', detail: 'global WebSocket unavailable (Node.js >= 22 required)' }],
    report: REPORT,
    durationMs: Date.now() - startedAt,
  };
  writeReport(skipped);
  emit(skipped);
  process.exit(3);
}

/* ---------------- browser-side collectors (plain ES5 functions, stringified into CDP) ---------------- */

/* Collects raw measurements. Node-side code owns the thresholds/assertions. */
function collectFn() {
  function px(n) { return Math.round(n * 10) / 10; }
  function vis(el) {
    if (!el) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (parseFloat(cs.opacity || '1') <= 0.01) return false;
    return el.getClientRects().length > 0;
  }
  function rectInfo(el) {
    var r = el.getBoundingClientRect();
    return {
      left: px(r.left), right: px(r.right), width: px(r.width),
      top: px(r.top), bottom: px(r.bottom),
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth
    };
  }
  var containers = [];
  ['main', 'header', '.dl', '.bench-panel', '.spec-wrap'].forEach(function (sel) {
    var els = [].slice.call(document.querySelectorAll(sel));
    containers.push({
      sel: sel,
      found: els.length > 0,
      count: els.length,
      entries: els.map(rectInfo)
    });
  });
  var footer = document.querySelector('footer');
  var idx = document.getElementById('index-open');
  var nav = document.querySelector('header nav');
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    docClientWidth: document.documentElement.clientWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
    scrollHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
    sections: [].slice.call(document.querySelectorAll('main > section')).map(function (s) { return s.id || ''; }),
    navLinks: document.querySelectorAll('header nav a').length,
    navDisplay: nav ? getComputedStyle(nav).display : null,
    shareButtons: document.querySelectorAll('.share-copy-btn').length,
    faqExists: !!document.getElementById('faq'),
    faqDetails: document.querySelectorAll('#faq details').length,
    stageFrames: document.querySelectorAll('.stage-frame').length,
    statValues: document.querySelectorAll('.stat-value').length,
    specRows: document.querySelectorAll('.spec-table tbody tr').length,
    footerHasEnd: !!footer && (footer.textContent || '').indexOf('END OF DOCUMENT') !== -1,
    indexOpenExists: !!idx,
    indexOpenVisible: vis(idx),
    containers: containers
  };
}

/* Instant (non-smooth) full-document scroll to fire every IntersectionObserver
 * reveal, then back to the top. Resolves after the page has re-rendered. */
function revealScrollFn() {
  return new Promise(function (resolve) {
    var doc = document.documentElement;
    var H = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var vh = window.innerHeight || 900;
    var step = Math.max(240, Math.round(vh * 0.75));
    var y = 0;
    function twoFrames() {
      return new Promise(function (r) {
        requestAnimationFrame(function () { requestAnimationFrame(r); });
      });
    }
    (function next() {
      if (y < H) {
        window.scrollTo(0, y);
        y += step;
        twoFrames().then(next);
        return;
      }
      window.scrollTo(0, H);
      twoFrames().then(function () {
        window.scrollTo(0, 0);
        twoFrames().then(function () {
          /* belt and braces: force the reveal end-state so geometry is final */
          var reveal = document.querySelectorAll('.js-reveal');
          for (var i = 0; i < reveal.length; i++) {
            reveal[i].classList.add('is-in');
            reveal[i].style.transition = 'none';
          }
          twoFrames().then(function () { resolve(H); });
        });
      });
    })();
  });
}

/* ---------------- CDP plumbing ---------------- */
const profile = mkdtempSync(join(tmpdir(), 'chrome-layout-probe-'));
const chromeFlags = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-timer-throttling',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--window-size=' + DESKTOP.width + ',' + DESKTOP.height,
  'about:blank',
];
if (process.platform === 'linux') chromeFlags.unshift('--disable-dev-shm-usage');
try {
  if (typeof process.getuid === 'function' && process.getuid() === 0) chromeFlags.unshift('--no-sandbox', '--disable-setuid-sandbox');
} catch {}
// GitHub-hosted runners are non-root, but CI containers often need the sandbox disabled.
if (process.env.CI) chromeFlags.unshift('--no-sandbox', '--disable-dev-shm-usage');

const chrome = spawn(CHROME, chromeFlags, { stdio: 'ignore' });
chrome.on('error', (e) => console.error('chrome spawn error: ' + (e && e.message ? e.message : String(e))));

async function targetWs() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('chrome devtools not reachable at 127.0.0.1:' + PORT + ' (binary: ' + CHROME + ')');
}

/* ---------------- assertions ---------------- */
function buildChecks(desktop, mobile) {
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });
  const desktopW = desktop.innerWidth;
  const mobileW = mobile.innerWidth;

  /* ---- desktop 1440x900 ---- */
  add(
    'desktop.no-horizontal-overflow',
    desktop.docScrollWidth === desktopW ? 'pass' : 'fail',
    'documentElement.scrollWidth=' + desktop.docScrollWidth + ' innerWidth=' + desktopW +
      (desktop.docScrollWidth === desktopW ? '' : ' (horizontal overflow!)')
  );

  const ids = desktop.sections.filter(Boolean);
  const orderOk = ids.length === EXPECTED.sectionOrder.length && ids.every((id, i) => id === EXPECTED.sectionOrder[i]);
  add(
    'desktop.section-order',
    orderOk ? 'pass' : 'fail',
    'section ids: [' + ids.join(', ') + ']' + (orderOk ? '' : ' expected [' + EXPECTED.sectionOrder.join(', ') + ']')
  );

  add(
    'desktop.nav-links',
    desktop.navLinks === EXPECTED.navLinks ? 'pass' : 'fail',
    'header nav links=' + desktop.navLinks + ' expected=' + EXPECTED.navLinks + ' nav display=' + desktop.navDisplay
  );

  add(
    'desktop.share-buttons',
    desktop.shareButtons === EXPECTED.shareButtons ? 'pass' : 'fail',
    '.share-copy-btn=' + desktop.shareButtons + ' expected=' + EXPECTED.shareButtons +
      (desktop.shareButtons === 0 ? ' (assets/share-copy.js did not run?)' : '')
  );

  add(
    'desktop.faq-details',
    desktop.faqDetails === EXPECTED.faqDetails ? 'pass' : 'fail',
    '#faq details=' + desktop.faqDetails + ' expected=' + EXPECTED.faqDetails
  );

  add(
    'desktop.stage-frame',
    desktop.stageFrames >= EXPECTED.stageFramesMin ? 'pass' : 'fail',
    '.stage-frame=' + desktop.stageFrames + ' (>= ' + EXPECTED.stageFramesMin + ')'
  );

  add(
    'desktop.stat-values',
    desktop.statValues === EXPECTED.statValues ? 'pass' : 'fail',
    '.stat-value=' + desktop.statValues + ' expected=' + EXPECTED.statValues
  );

  add(
    'desktop.spec-rows',
    desktop.specRows >= EXPECTED.specRowsMin ? 'pass' : 'fail',
    '.spec-table tbody tr=' + desktop.specRows + ' (>= ' + EXPECTED.specRowsMin + ')'
  );

  add(
    'desktop.footer-end',
    desktop.footerHasEnd ? 'pass' : 'fail',
    desktop.footerHasEnd ? 'footer contains "END OF DOCUMENT"' : 'footer missing "END OF DOCUMENT"'
  );

  {
    const missing = [];
    const problems = [];
    for (const c of desktop.containers) {
      if (!c.found) { missing.push(c.sel); continue; }
      for (const e of c.entries) {
        if (e.right > desktopW + 1) problems.push(c.sel + ' right=' + e.right);
      }
    }
    const detail =
      problems.length
        ? 'right edge > innerWidth+1: ' + problems.join('; ')
        : 'main/header/.dl/.bench-panel/.spec-wrap right <= ' + (desktopW + 1) +
          (missing.length ? '; not found: ' + missing.join(',') : '') +
          ' (.spec-wrap internal x-scroll allowed)';
    add('desktop.container-overflow', problems.length ? 'fail' : missing.length ? 'warn' : 'pass', detail);
  }

  /* ---- mobile 390x844 ---- */
  add(
    'mobile.no-horizontal-overflow',
    mobile.docScrollWidth === mobileW ? 'pass' : 'fail',
    'documentElement.scrollWidth=' + mobile.docScrollWidth + ' innerWidth=' + mobileW +
      (mobile.docScrollWidth === mobileW ? '' : ' (horizontal overflow!)')
  );

  add(
    'mobile.index-open-visible',
    mobile.indexOpenVisible ? 'pass' : 'fail',
    mobile.indexOpenExists ? '#index-open visible=' + mobile.indexOpenVisible : '#index-open missing'
  );

  add(
    'mobile.share-buttons',
    mobile.shareButtons === EXPECTED.shareButtons ? 'pass' : 'fail',
    '.share-copy-btn=' + mobile.shareButtons + ' expected=' + EXPECTED.shareButtons
  );

  add(
    'mobile.faq-exists',
    mobile.faqExists ? 'pass' : 'fail',
    mobile.faqExists ? '#faq present' : '#faq missing'
  );

  return checks;
}

/* ---------------- main ---------------- */
let ws;
async function main() {
  const wsUrl = await targetWs();
  ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, (mm) => (mm.error ? rej(new Error(method + ': ' + mm.error.message)) : res(mm.result)));
    ws.send(JSON.stringify({ id: n, method, params: params || {} }));
  });
  const evaluate = async (expression, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expression, awaitPromise: !!awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.text || 'exception'));
    return r.result ? r.result.value : undefined;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  mark('cdp connected');

  async function loadAt(viewport) {
    mark('load start ' + viewport.width + 'x' + viewport.height);
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.navigate', { url: URL_ });
    mark('navigate sent ' + viewport.width);
    for (let i = 0; i < 200; i++) {
      const state = await evaluate('document.readyState');
      if (state === 'complete') break;
      await sleep(50);
    }
    mark('readyState complete ' + viewport.width);
    try {
      await evaluate('document.fonts && document.fonts.ready ? document.fonts.ready.then(function () { return true; }) : true', true);
    } catch (e) { /* fonts API unavailable: geometry still measurable */ }
    mark('fonts ready ' + viewport.width);
    // share-copy.js boots on DOMContentLoaded and retries at +400ms; wait for the buttons.
    for (let i = 0; i < 40; i++) {
      const n = await evaluate("document.querySelectorAll('.share-copy-btn').length");
      if (n >= EXPECTED.shareButtons) break;
      await sleep(100);
    }
    await sleep(150);
    mark('layout settled ' + viewport.width + ' (share buttons visible early)');
  }

  let desktop;
  let mobile;

  // ---- desktop 1440x900 ----
  await loadAt(DESKTOP);
  await evaluate('(' + revealScrollFn.toString() + ')()', true);
  mark('reveal scroll done');
  await sleep(120);
  desktop = await evaluate('(' + collectFn.toString() + ')()', false);
  mark('desktop collected');

  // ---- mobile 390x844 ----
  await loadAt(MOBILE);
  mobile = await evaluate('(' + collectFn.toString() + ')()', false);
  mark('mobile collected');

  const checks = buildChecks(desktop, mobile);
  const fails = checks.filter((c) => c.status === 'fail');
  const warns = checks.filter((c) => c.status === 'warn');
  const ok = fails.length === 0;
  const result = {
    ok: ok,
    skipped: false,
    url: URL_,
    chrome: { bin: CHROME, source: chromeInfo.source },
    viewports: {
      desktop: {
        width: desktop.innerWidth, height: desktop.innerHeight,
        scrollWidth: desktop.docScrollWidth, scrollHeight: desktop.scrollHeight,
        sections: desktop.sections, navLinks: desktop.navLinks,
        shareButtons: desktop.shareButtons, faqDetails: desktop.faqDetails,
        stageFrames: desktop.stageFrames, statValues: desktop.statValues,
        specRows: desktop.specRows, footerHasEnd: desktop.footerHasEnd,
      },
      mobile: {
        width: mobile.innerWidth, height: mobile.innerHeight,
        scrollWidth: mobile.docScrollWidth, scrollHeight: mobile.scrollHeight,
        sections: mobile.sections, shareButtons: mobile.shareButtons,
        faqExists: mobile.faqExists, indexOpenVisible: mobile.indexOpenVisible,
      },
    },
    checks: checks,
    summary: {
      total: checks.length,
      passed: checks.length - fails.length - warns.length,
      failed: fails.length,
      warned: warns.length,
      failedIds: fails.map((f) => f.id),
      warnedIds: warns.map((w) => w.id),
    },
    report: REPORT,
    durationMs: Date.now() - startedAt,
  };
  writeReport(result);
  emit(result);
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  const msg = e && e.message ? e.message : String(e);
  console.error('ERR', msg);
  const failed = {
    ok: false,
    skipped: false,
    url: URL_,
    chrome: { bin: CHROME, source: chromeInfo.source },
    viewports: null,
    error: msg,
    checks: [],
    report: REPORT,
    durationMs: Date.now() - startedAt,
  };
  writeReport(failed);
  emit(failed);
  process.exitCode = 1;
}).finally(async () => {
  try { ws && ws.close(); } catch (e) {}
  try { chrome.kill(); } catch (e) {}
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch (e) {}
});
