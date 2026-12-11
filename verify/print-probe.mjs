#!/usr/bin/env node
/**
 * verify/print-probe.mjs — headless Chrome + CDP probe for assets/print.css
 *
 * Cross-platform (Windows / Linux / macOS), zero dependencies. The Chrome
 * executable is resolved from CHROME_BIN (or CHROME), then the usual Windows
 * install locations, then google-chrome / chromium on PATH.
 *
 * usage: node verify/print-probe.mjs [url] [out.pdf] [pngPrefix]
 *   defaults: http://127.0.0.1:8788/  verify/print-preview.pdf  verify/print
 *
 * steps:
 *   1. navigate, Emulation.setEmulatedMedia({media:'print'})
 *   2. ensure <link rel="stylesheet" href="/assets/print.css" media="print">, wait fonts
 *   3. DOM probe: geometry, hidden-but-visible leaks, overflow, clipping, font sizes,
 *      break rules, details/SHA visibility, body::before header, js-reveal opacity
 *   4. Page.printToPDF -> out.pdf (printBackground:false = real "no background graphics" print)
 *   5. Page.captureScreenshot x3 -> <prefix>-top.png / -mid.png / -end.png
 *   6. node-side PDF stats: page count, bytes, blank-page detection by inflating
 *      each page content stream and counting text ops
 *
 * stdout: exactly ONE machine-readable JSON line, e.g.
 *   { ok, url, pdf, pdfBytes, pageCount, blankPages:[], blankPageCount,
 *     pageSizeMm:{w,h}, cssApplied:{loaded,printMediaMatches,printSheet,...},
 *     link, chrome, screenshots:[], probe:{...}, pdfStats:{...} }
 * exit: 0 = probed, 1 = probe failed, 3 = Chrome not found (skipped)
 */
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, statSync, mkdirSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';

const URL_ = process.argv[2] || 'http://127.0.0.1:8788/';
const OUT_PDF = process.argv[3] || 'verify/print-preview.pdf';
const PNG_PREFIX = process.argv[4] || 'verify/print';
const PORT = 9400 + Math.floor(Math.random() * 300);
const startedAt = Date.now();

/* A4 content box with @page margin:16mm 14mm -> 182mm x 265mm @96dpi */
const CONTENT_W = Math.round((210 - 28) / 25.4 * 96);   // 688
const CONTENT_H = Math.round((297 - 32) / 25.4 * 96);   // 1001

function emit(obj) {
  console.log(JSON.stringify(obj));
}

/* ---------------- cross-platform Chrome discovery ---------------- */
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
    if (!looksLikePath(c.bin)) return { bin: c.bin, source: c.source }; // command name, resolved by PATH later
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
  for (const bin of platformCandidates) {
    if (existsSync(bin)) return { bin, source: 'platform-default' };
  }
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']) {
    const bin = whichSync(name);
    if (bin) return { bin, source: 'PATH:' + name };
  }
  return null;
}

const chromeInfo = findChrome();
if (!chromeInfo) {
  console.error('chrome not found: set CHROME_BIN (or CHROME) to a Chrome/Chromium executable');
  emit({
    ok: false,
    skipped: true,
    reason: 'chrome-not-found',
    url: URL_,
    pageCount: null,
    blankPages: null,
    pageSizeMm: null,
    cssApplied: null,
    chrome: null,
    durationMs: Date.now() - startedAt,
  });
  process.exit(3);
}
const CHROME = chromeInfo.bin;

if (typeof WebSocket === 'undefined') {
  console.error('node ' + process.version + ' has no global WebSocket — Node.js >= 22 is required');
  emit({ ok: false, skipped: true, reason: 'node-too-old', url: URL_, pageCount: null, blankPages: null, pageSizeMm: null, cssApplied: null });
  process.exit(3);
}

mkdirSync(dirname(OUT_PDF), { recursive: true });
mkdirSync(dirname(PNG_PREFIX), { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'chrome-print-probe-'));

const chromeFlags = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--window-size=' + CONTENT_W + ',' + CONTENT_H,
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

function round(n) { return Math.round(n * 10) / 10; }

/* ---------------- browser-side probe (function source, no template literals) ---------------- */
function probeFn() {
  function px(n) { return Math.round(n * 10) / 10; }
  function shortSel(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
    if (cls.length) s += '.' + cls.join('.');
    return s.slice(0, 90);
  }
  var W = document.documentElement.clientWidth;
  var H = document.documentElement.scrollHeight;
  function vis(el) {
    var cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
  }
  var hiddenSelectors = [
    'header', '.skip-link', '.index-menu', '#read-progress', '#toast',
    '.inspect-overlay', '.stage-frame', '#play-btn', 'button', '.btn',
    '.copy-btn', '.footer-top', '#lang-toggle', '.stage-hud'
  ];
  var hiddenLeaks = [];
  hiddenSelectors.forEach(function (sel) {
    var els = document.querySelectorAll(sel);
    for (var i = 0; i < els.length; i++) {
      if (vis(els[i])) hiddenLeaks.push(sel + ' -> ' + els[i].tagName.toLowerCase() + (els[i].id ? '#' + els[i].id : ''));
    }
  });

  var overflow = [], clipped = [], bigScroll = [];
  var nodes = [].slice.call(document.querySelectorAll('main *, footer *, footer'));
  nodes.forEach(function (el) {
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') return;
    var r = el.getBoundingClientRect();
    if (r.width < 1 && r.height < 1) return;
    var over = Math.max(r.right - W, -r.left);
    if (over > 1.5) overflow.push({ sel: shortSel(el), left: px(r.left), right: px(r.right), width: px(r.width), over: px(over) });
    if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible') {
      bigScroll.push({ sel: shortSel(el), scrollW: el.scrollWidth, clientW: el.clientWidth });
    }
    if ((cs.overflow === 'hidden' || cs.overflowY === 'hidden') && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 0) {
      clipped.push({ sel: shortSel(el), scrollH: el.scrollHeight, clientH: el.clientHeight });
    }
  });
  overflow.sort(function (a, b) { return b.over - a.over; });

  function fs(sel) { var el = document.querySelector(sel); return el ? getComputedStyle(el).fontSize : null; }
  var fonts = {
    body: getComputedStyle(document.body).fontSize,
    bodyPt: px(parseFloat(getComputedStyle(document.body).fontSize) * 72 / 96),
    heroTitle: fs('.hero-title'),
    sectionH2: fs('#intro h2'),
    heroLead: fs('.hero-lead'),
    specTable: fs('.spec-table'),
    specTh: fs('.spec-table thead th'),
    footerMark: fs('.footer-mark')
  };

  function brk(sel, prop) { var el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null; }
  var sections = [].slice.call(document.querySelectorAll('main > section')).map(function (el) {
    var r = el.getBoundingClientRect();
    return { id: el.id || '(hero)', h: px(r.height), top: px(r.top + window.scrollY) };
  });

  var sha = [].slice.call(document.querySelectorAll('details')).map(function (d) {
    var code = d.querySelector('code');
    return {
      open: d.open,
      codeDisplay: code ? getComputedStyle(code).display : null,
      codeVisible: code ? code.getClientRects().length > 0 : false,
      codeHeight: code ? Math.round(code.getBoundingClientRect().height * 10) / 10 : null,
      detailsContentVisibility: (function () {
        try { return getComputedStyle(d, '::details-content').contentVisibility; } catch (e) { return 'unsupported'; }
      })(),
      codeText: code ? code.textContent.trim().slice(0, 12) : null
    };
  });

  var revealHidden = [].slice.call(document.querySelectorAll('.js-reveal')).filter(function (el) {
    return parseFloat(getComputedStyle(el).opacity) < 0.99;
  }).length;

  function deepCount(rules) {
    var n = 0;
    for (var i = 0; i < rules.length; i++) {
      n++;
      if (rules[i].cssRules) n += deepCount(rules[i].cssRules);
    }
    return n;
  }
  function deepPageRules(rules) {
    var n = 0;
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].type === 6) n++;
      if (rules[i].cssRules) n += deepPageRules(rules[i].cssRules);
    }
    return n;
  }
  var sheets = [].slice.call(document.styleSheets).map(function (s) {
    var rules = -1, deep = -1, pageRules = -1;
    try {
      rules = s.cssRules ? s.cssRules.length : -1;
      if (rules >= 0) { deep = deepCount(s.cssRules); pageRules = deepPageRules(s.cssRules); }
    } catch (e) { rules = -2; }
    return { href: s.href ? s.href.split('/').pop() : 'inline', media: s.media ? s.media.mediaText : '', rules: rules, deepRules: deep, pageRules: pageRules };
  });

  return {
    viewport: { W: W, H: H },
    docScrollWidth: document.documentElement.scrollWidth,
    cssApplied: {
      loaded: sheets.some(function (s) { return s.href === 'print.css' && s.rules > 0; }),
      printMediaMatches: window.matchMedia('print').matches,
      sheets: sheets,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      bodyColor: getComputedStyle(document.body).color,
      bodyBefore: getComputedStyle(document.body, '::before').content,
      bodyBeforeDisplay: getComputedStyle(document.body, '::before').display
    },
    hiddenLeaks: hiddenLeaks,
    overflow: overflow.slice(0, 12),
    overflowCount: overflow.length,
    clipped: clipped.slice(0, 8),
    bigScroll: bigScroll.slice(0, 8),
    fonts: fonts,
    breakRules: {
      h2BreakAfter: brk('#intro h2', 'breakAfter'),
      specTheadDisplay: brk('.spec-table thead', 'display'),
      specTrBreakInside: brk('.spec-table tbody tr', 'breakInside'),
      toolCardBreakInside: brk('.tool-card', 'breakInside'),
      sectionBreakInside: brk('main > section', 'breakInside')
    },
    sections: sections,
    sha: sha,
    revealHidden: revealHidden,
    visibleButtons: [].slice.call(document.querySelectorAll('button')).filter(vis).length,
    visibleHeader: document.querySelector('header') ? vis(document.querySelector('header')) : false
  };
}

/* ---------------- node-side PDF analysis ---------------- */
function analyzePdf(file) {
  const buf = readFileSync(file);
  const s = buf.toString('latin1');
  const pageCountRe = (s.match(/\/Type\s*\/Page[^s]/g) || []).length;
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,200}?\/Count\s+(\d+)/g)].map((m) => +m[1]);
  const objs = new Map();
  const objRe = /(\d+)\s+0\s+obj([\s\S]*?)endobj/g;
  let m;
  while ((m = objRe.exec(s))) objs.set(+m[1], m[2]);
  const pages = [];
  for (const entry of objs) {
    const num = entry[0], body = entry[1];
    if (!/\/Type\s*\/Page\b/.test(body)) continue;
    let refs = [];
    const arr = body.match(/\/Contents\s*\[([^\]]*)\]/);
    if (arr) refs = [...arr[1].matchAll(/(\d+)\s+0\s+R/g)].map((x) => +x[1]);
    else { const one = body.match(/\/Contents\s+(\d+)\s+0\s+R/); if (one) refs = [+one[1]]; }
    let textOps = 0, bytes = 0;
    for (const r of refs) {
      const b = objs.get(r);
      if (!b) continue;
      const sm = b.match(/\bstream\r?\n([\s\S]*?)\r?\nendstream/);
      if (!sm) continue;
      let raw = Buffer.from(sm[1], 'latin1');
      try { raw = inflateSync(raw); } catch (e) {}
      const txt = raw.toString('latin1');
      bytes += txt.length;
      textOps += (txt.match(/\bT[jJ]\b/g) || []).length;
    }
    pages.push({ num: num, bytes: bytes, textOps: textOps });
  }
  pages.sort((a, b) => a.num - b.num);
  const blank = pages.map((p, i) => ({ p: p, i: i })).filter((x) => x.p.textOps === 0 && x.p.bytes < 80).map((x) => x.i + 1);
  const mb = s.match(/\/MediaBox\s*\[([^\]]*)\]/);
  const mbox = mb ? mb[1].trim().split(/\s+/).map(Number) : null;
  return {
    bytes: buf.length,
    mediaBoxPt: mbox,
    pageSizeMm: mbox && mbox.length === 4 ? { w: Math.round((mbox[2] - mbox[0]) / 72 * 25.4 * 10) / 10, h: Math.round((mbox[3] - mbox[1]) / 72 * 25.4 * 10) / 10 } : null,
    pageCount: pageCountRe,
    pageTreeCount: counts,
    pageObjects: pages.length,
    blankPageObjects: blank.length,
    blankPages: blank,
    textOpsTotal: pages.reduce((a, p) => a + p.textOps, 0),
    perPage: pages.map((p, i) => ({ page: i + 1, bytes: p.bytes, textOps: p.textOps }))
  };
}

let ws;
try {
  ws = new WebSocket(await targetWs());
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
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expression, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expression, awaitPromise: !!awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.text || 'exception'));
    return r.result ? r.result.value : undefined;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setEmulatedMedia', { media: 'print', features: [] });
  await send('Emulation.setDeviceMetricsOverride', {
    width: CONTENT_W, height: CONTENT_H, deviceScaleFactor: 1, mobile: false
  });
  await send('Page.navigate', { url: URL_ });
  await sleep(2600);

  const link = await evaluate("new Promise(function (res) { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/assets/print.css'; l.media = 'print'; l.onload = function () { res('loaded'); }; l.onerror = function () { res('error'); }; document.head.appendChild(l); })", true);
  await sleep(300);
  await evaluate('document.fonts.ready.then(function () { return true; })', true);
  await sleep(400);

  const probe = await evaluate('(' + probeFn.toString() + ')()', false);

  const pdf = await send('Page.printToPDF', {
    printBackground: false,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
    scale: 1
  });
  writeFileSync(OUT_PDF, Buffer.from(pdf.data, 'base64'));

  const dims = await evaluate('({ h: document.documentElement.scrollHeight, w: document.documentElement.scrollWidth })', false);
  const shots = [];
  const pageH = CONTENT_H;
  const midY = Math.round((dims.h / 2) / pageH) * pageH;
  const offs = [0, midY, Math.max(0, Math.round(dims.h) - pageH)];
  const names = ['top', 'mid', 'end'];
  for (let i = 0; i < offs.length; i++) {
    const f = PNG_PREFIX + '-' + names[i] + '.png';
    await sleep(120);
    let shot;
    try {
      shot = await send('Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: true,
        clip: { x: 0, y: offs[i], width: CONTENT_W, height: pageH, scale: 1 },
      });
    } catch (e) {
      shot = await send('Page.captureScreenshot', { format: 'png' });
    }
    writeFileSync(f, Buffer.from(shot.data, 'base64'));
    shots.push({ file: f, scrollY: offs[i], bytes: statSync(f).size });
  }
  await evaluate('window.scrollTo(0, 0); true', false);

  const pdfStats = analyzePdf(OUT_PDF);
  const printSheet = (probe.cssApplied.sheets || []).find((x) => x.href === 'print.css') || null;
  emit({
    ok: true,
    skipped: false,
    url: URL_,
    pdf: OUT_PDF,
    pdfBytes: pdfStats.bytes,
    pageCount: pdfStats.pageCount,
    blankPages: pdfStats.blankPages,
    blankPageCount: pdfStats.blankPageObjects,
    pageSizeMm: pdfStats.pageSizeMm,
    cssApplied: {
      loaded: probe.cssApplied.loaded,
      printMediaMatches: probe.cssApplied.printMediaMatches,
      printSheet: printSheet,
      bodyBg: probe.cssApplied.bodyBg,
      bodyColor: probe.cssApplied.bodyColor,
      bodyBefore: probe.cssApplied.bodyBefore,
      bodyBeforeDisplay: probe.cssApplied.bodyBeforeDisplay,
    },
    link: link,
    chrome: { bin: CHROME, source: chromeInfo.source },
    screenshots: shots,
    durationMs: Date.now() - startedAt,
    probe: probe,
    pdfStats: pdfStats,
  });
} catch (e) {
  const msg = e && e.message ? e.message : String(e);
  console.error('ERR', msg);
  emit({
    ok: false,
    skipped: false,
    url: URL_,
    error: msg,
    chrome: { bin: CHROME, source: chromeInfo.source },
    pageCount: null,
    blankPages: null,
    pageSizeMm: null,
    cssApplied: null,
    durationMs: Date.now() - startedAt,
  });
  process.exitCode = 1;
} finally {
  try { ws && ws.close(); } catch (e) {}
  try { chrome.kill(); } catch (e) {}
  await sleep(400);
  try { rmSync(profile, { recursive: true, force: true }); } catch (e) {}
}
