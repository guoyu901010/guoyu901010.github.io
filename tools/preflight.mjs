#!/usr/bin/env node
/**
 * tools/preflight.mjs — WINTOOLS 部署前质量门禁（零依赖，Windows / ubuntu-latest 通用）
 *
 * usage:
 *   node tools/preflight.mjs [--skip-links] [--skip-print] [--skip-layout] [--json] [--help]
 *
 * checks (each independent, all run, non-zero exit if any fails):
 *   1. sha      node tools/sync-sha.mjs --check     校验值是否与 GitHub Releases 一致
 *   2. links    index.html 中全部 https:// href 的健康状态
 *               <400 通过 · 403/405 警告 · 404/5xx 失败（GET、跟随重定向、8s 超时、最多 3 次尝试）
 *               先做「主机可达性」预探：本机连不上某主机（如离线/被墙的 github.com）时，
 *               该主机的链接标记为「未校验」而不是逐条等超时 —— 本机降级为 WARN，
 *               CI（GITHUB_ACTIONS=true 或 --links-strict）则视为 FAIL，避免门禁形同虚设。
 *   3. print    临时静态服务器 + headless Chrome + CDP（verify/print-probe.mjs）
 *               pageCount <= 13 · blankPages == 0 · print.css 生效；无 Chrome 时 SKIP + warning
 *   4. static   SEO 元信息 / JSON-LD / print.css media=print / 第三方 host /
 *               robots.txt + sitemap.xml / feed.xml（Atom 1.0 良构且至少 1 条）/
 *               3D 懒加载资源
 *   5. manual   assets/manual.pdf 必须与 index.html + assets/print.css 的源指纹一致
 *               （tools/manual-source.mjs；过期/被替换/无清单都 FAIL，提示 build-manual）
 *   6. layout   临时静态服务器 + headless Chrome + CDP（verify/layout-probe.mjs）
 *               1440x900 + 390x844：无横向溢出 / section 顺序 / nav 8 / 分享按钮 11 /
 *               FAQ 7 / 统计 3 / 规格表 16 行 / 页脚标记 / 容器右边界；
 *               只断言结构·计数·溢出（不做像素 diff 与中文字体度量）；无 Chrome 时 SKIP + warning
 *
 * exit: 0 = 全部通过（warning/skip 不算失败）；1 = 有失败项；2 = 用法错误
 * env:  CHROME_BIN 指定 Chrome 可执行文件；GITHUB_TOKEN 透传给 sync-sha.mjs 提升 API 限额
 */
import { readFileSync, writeFileSync, appendFileSync, existsSync, statSync, mkdirSync, readdirSync, createReadStream } from 'node:fs';
import { join, dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { manualStatus } from './manual-source.mjs';
import { validateAtomFeed } from './build-feed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = join(ROOT, 'index.html');
const SITE_HOST = 'wintools-8mm.pages.dev';
const ALLOWED_ASSET_HOSTS = new Set([SITE_HOST]);
const UA = 'Mozilla/5.0 (compatible; wintools-preflight/1.0; +https://' + SITE_HOST + '/)';

/* ---------------- CLI ---------------- */
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const help = has('--help') || has('-h');
const opts = {
  skipLinks: has('--skip-links'),
  skipPrint: has('--skip-print'),
  skipLayout: has('--skip-layout'),
  linksStrict: has('--links-strict'),
  json: has('--json'),
};
const knownArgs = new Set(['--skip-links', '--skip-print', '--skip-layout', '--links-strict', '--json', '--help', '-h']);
const unknown = argv.filter((a) => !knownArgs.has(a));

if (help) {
  const lines = [
    'WINTOOLS preflight — 部署前质量门禁',
    '',
    'usage: node tools/preflight.mjs [--skip-links] [--skip-print] [--skip-layout] [--json]',
    '',
    '  --skip-links   整体跳过外链健康检查（现在一般不需要：连不上的主机会自动降级为 WARN）',
    '  --links-strict 主机不可达也判定为失败（CI 默认开启；本机想模拟 CI 时用）',
    '  --skip-print   跳打印预算检查（无 Chrome 或 CI 调试时用）',
    '  --skip-layout  跳布局回归检查（无 Chrome 或 CI 调试时用）',
    '  --json         只输出机器可读 JSON（不打印人类日志）',
    '  --help, -h     显示帮助',
    '',
    'env:',
    '  CHROME_BIN     Chrome/Chromium 可执行文件路径（不设则自动探测）',
    '  GITHUB_TOKEN   透传给 tools/sync-sha.mjs，避免 GitHub API 限流',
    '',
    'exit: 0 通过 · 1 有失败项 · 2 用法错误',
  ];
  console.log(lines.join('\n'));
  process.exit(0);
}
if (unknown.length) {
  console.error('unknown argument(s): ' + unknown.join(' '));
  console.error('try: node tools/preflight.mjs --help');
  process.exit(2);
}

/* ---------------- tiny helpers ---------------- */
const sleepMs = (ms) => sleep(ms);
const fmtMs = (ms) => (ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's');
const dedupe = (arr) => [...new Set(arr)];
const lastLines = (text, n = 3) => String(text || '').trim().split(/\r?\n/).filter(Boolean).slice(-n).join(' | ');

function runProcess(cmd, args, { cwd = ROOT, env = process.env, timeoutMs = 120000, maxBytes = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let child;
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr: stderr + (error ? '\n' + String(error) : ''), timedOut, durationMs: Date.now() - started });
    };
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      finish(-1, null, e);
      return;
    }
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
      try { child.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    child.stdout.on('data', (d) => { if (stdout.length < maxBytes) stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (stderr.length < maxBytes) stderr += d.toString('utf8'); });
    child.on('error', (e) => finish(-1, null, e));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/* ---------------- Chrome discovery (mirrors verify/print-probe.mjs) ---------------- */
function whichSync(cmd) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('where', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out.split(/\r?\n/).filter(Boolean)[0] || null;
    }
    const out = execFileSync('sh', ['-c', 'command -v ' + cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch { return null; }
}

function findChrome() {
  const looksLikePath = (p) => /[\\/]/.test(p) || /^[A-Za-z]:/.test(p);
  for (const pair of [[process.env.CHROME_BIN, 'CHROME_BIN'], [process.env.CHROME, 'CHROME']]) {
    const bin = pair[0];
    const source = pair[1];
    if (!bin) continue;
    if (!looksLikePath(bin)) return { bin, source };
    if (existsSync(bin)) return { bin, source };
  }
  const candidates = [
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
  for (const bin of candidates) if (existsSync(bin)) return { bin, source: 'platform-default' };
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']) {
    const bin = whichSync(name);
    if (bin) return { bin, source: 'PATH:' + name };
  }
  return null;
}

/* ---------------- 1) checksums ---------------- */
async function checkSha() {
  const started = Date.now();
  const script = join(ROOT, 'tools', 'sync-sha.mjs');
  if (!existsSync(script)) return { status: 'fail', durationMs: 0, detail: 'tools/sync-sha.mjs 不存在' };
  const r = await runProcess(process.execPath, [script, '--check'], { timeoutMs: 120000 });
  const dur = Date.now() - started;
  const tail = lastLines(r.stdout + '\n' + r.stderr, 3);
  if (r.timedOut) return { status: 'fail', durationMs: dur, detail: 'sync-sha.mjs --check 超时（120s）；' + tail };
  // sync-sha 在 API 不可达/限流时会 exit 0 并打印 skip/warn —— 那不是"校验通过"，
  // 不能报 PASS，否则门禁会悄悄空转。
  if (r.code === 0) {
    const skipped = /(^|\s)(skip|warn):/.test(tail);
    return { status: skipped ? 'warn' : 'pass', durationMs: dur, detail: tail || 'checksums up to date' };
  }
  const hint = process.env.GITHUB_TOKEN ? '' : '（未设置 GITHUB_TOKEN，GitHub API 可能限流）';
  return { status: 'fail', durationMs: dur, detail: 'sync-sha.mjs --check 退出码 ' + r.code + '：' + (tail || 'no output') + hint };
}

/* ---------------- 2) external links ---------------- */
const LINK_TIMEOUT_MS = 8000;
const LINK_MAX_ATTEMPTS = 3;         // 5xx 这类服务端抖动值得多试两次
const LINK_NETWORK_ATTEMPTS = 2;     // 连不上/超时属于网络问题，多试只是白等
const HOST_PROBE_TIMEOUT_MS = 4000;

const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
const isNetworkError = (e) => {
  const name = e && e.name;
  return name === 'TimeoutError' || name === 'AbortError' || !!(e && e.cause && e.cause.code);
};

// 主机级预探：本机连不上某主机时，不必为它名下的每条链接各等 8s x 3。
async function probeHost(host) {
  const started = Date.now();
  try {
    const res = await fetch('https://' + host + '/', {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(HOST_PROBE_TIMEOUT_MS),
    });
    try { await res.body?.cancel(); } catch {}
    return { host, reachable: true, ms: Date.now() - started };
  } catch (e) {
    const reason = isNetworkError(e)
      ? (e && e.cause && e.cause.code ? e.cause.code : (e && e.name) || 'network error')
      : (e && e.message ? e.message : String(e));
    return { host, reachable: false, ms: Date.now() - started, error: reason };
  }
}

function extractExternalHrefs(html) {
  const urls = [];
  for (const m of html.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)) urls.push(m[1].replace(/&amp;/g, '&'));
  return dedupe(urls);
}

async function probeUrl(url) {
  let last = null;
  for (let attempt = 1; attempt <= LINK_MAX_ATTEMPTS; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/octet-stream,*/*;q=0.8' },
        signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
      });
      const status = res.status;
      const finalUrl = res.url;
      try { await res.body?.cancel(); } catch {}
      const ms = Date.now() - started;
      const base = { url, status, finalUrl, attempts: attempt, ms };
      if (status < 400) return { ...base, level: 'pass' };
      if (status === 403 || status === 405) return { ...base, level: 'warn' };
      if (status >= 500 && attempt < LINK_MAX_ATTEMPTS) {
        last = { ...base, level: 'fail' };
        await sleepMs(800 * attempt);
        continue;
      }
      return { ...base, level: 'fail' };
    } catch (e) {
      const network = isNetworkError(e);
      const reason = network
        ? (e && e.name === 'TimeoutError' || e && e.name === 'AbortError' ? 'timeout ' + LINK_TIMEOUT_MS + 'ms' : (e && e.cause && e.cause.code ? e.cause.code : 'network error'))
        : (e && e.message ? e.message : String(e));
      last = { url, status: null, error: reason, attempts: attempt, level: 'fail', ms: Date.now() - started };
      if (network && attempt >= LINK_NETWORK_ATTEMPTS) return last;
      if (attempt < LINK_MAX_ATTEMPTS) await sleepMs(500 * attempt);
    }
  }
  return last || { url, status: null, error: 'unknown', attempts: LINK_MAX_ATTEMPTS, level: 'fail', ms: 0 };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function checkLinks() {
  const started = Date.now();
  let html;
  try {
    html = readFileSync(INDEX, 'utf8');
  } catch (e) {
    return { status: 'fail', durationMs: Date.now() - started, detail: '无法读取 index.html：' + e.message };
  }
  const urls = extractExternalHrefs(html).filter((u) => {
    let parsed;
    try { parsed = new URL(u); } catch { return false; }
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  });
  if (!urls.length) return { status: 'fail', durationMs: Date.now() - started, detail: 'index.html 中未找到任何外部 https 链接（提取规则是否失效？）' };

  // 先判断各主机在「本机」是否可达，再把连不上的主机的链接标记为「未校验」。
  // 这样离线的机器不会把门禁拖成 15 条超时，也不会假装全部通过。
  const hosts = dedupe(urls.map(hostOf).filter(Boolean));
  const probeResults = await Promise.all(hosts.map(probeHost));
  const unreachable = new Map(probeResults.filter((p) => !p.reachable).map((p) => [p.host, p]));
  const strict = opts.linksStrict || process.env.GITHUB_ACTIONS === 'true';

  const rows = await mapLimit(urls, 6, async (url) => {
    const host = hostOf(url);
    if (unreachable.has(host)) {
      return { url, level: 'unverified', host, error: unreachable.get(host).error, attempts: 0, ms: 0 };
    }
    return probeUrl(url);
  });
  const shortUrl = (u) => { try { const p = new URL(u); return p.origin + p.pathname; } catch { return u; } };
  const items = rows.map((r) => {
    if (r.level === 'unverified') {
      return { id: r.url, status: 'unverified', detail: '主机 ' + r.host + ' 在本机不可达（' + r.error + '），未校验' };
    }
    if (r.error) {
      // Timeout / reset / DNS error on a host that answered its pre-probe: the
      // local network is flaky (e.g. release-assets.githubusercontent.com).
      // Do not call this a dead link; mark unverified (strict mode still fails).
      return { id: r.url, status: 'unverified', detail: '网络层失败（' + r.error + '），本机未校验 (' + fmtMs(r.ms) + (r.attempts > 1 ? ', ' + r.attempts + ' attempts' : '') + ')' };
    }
    const where = r.finalUrl && r.finalUrl !== r.url ? ' -> ' + shortUrl(r.finalUrl) : '';
    const note = String(r.status ?? '?');
    return { id: r.url, status: r.level, detail: note + where + ' (' + fmtMs(r.ms) + (r.attempts > 1 ? ', ' + r.attempts + ' attempts' : '') + ')' };
  });
  const failed = items.filter((i) => i.status === 'fail');
  const warned = items.filter((i) => i.status === 'warn');
  const unverified = items.filter((i) => i.status === 'unverified');
  const passed = items.length - failed.length - warned.length - unverified.length;

  const counts = urls.length + ' 个外链：' + passed + ' 通过' + (warned.length ? ' · ' + warned.length + ' 警告' : '') +
    (unverified.length ? ' · ' + unverified.length + ' 未校验' : '') + ' · ' + failed.length + ' 失败';

  let status = 'pass';
  if (failed.length) status = 'fail';
  else if (unverified.length && strict) status = 'fail';
  else if (warned.length || unverified.length) status = 'warn';

  let detail = counts;
  if (unverified.length) {
    const which = dedupe(urls.filter((u, i) => rows[i].level === 'unverified' || rows[i].error).map(hostOf)).join('、');
    detail += strict
      ? '；严格模式：主机不可达/网络失败视为失败（' + which + '）'
      : '；本机连不上 ' + which + ' 或网络层失败，这些链接未校验（CI runner 会完整校验；想在这里也严格：--links-strict）';
  }
  return { status, durationMs: Date.now() - started, detail, items };
}

/* ---------------- 3) print budget ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.exe': 'application/octet-stream',
  '.msi': 'application/octet-stream',
};

function startStaticServer(rootDir) {
  const root = resolve(rootDir);
  const server = createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end('method not allowed'); return; }
      const parsed = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(parsed.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const file = resolve(root, '.' + pathname);
      if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); res.end('forbidden'); return; }
      if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found: ' + pathname); return; }
      const stat = statSync(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('server error: ' + e.message);
    }
  });
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolvePromise({
        url: 'http://127.0.0.1:' + port + '/',
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function parseLastJsonLine(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try { return JSON.parse(line); } catch {}
  }
  return null;
}

async function checkPrint() {
  const started = Date.now();
  const probeScript = join(ROOT, 'verify', 'print-probe.mjs');
  if (!existsSync(probeScript)) return { status: 'fail', durationMs: Date.now() - started, detail: 'verify/print-probe.mjs 不存在' };

  const chrome = findChrome();
  if (!chrome) {
    return {
      status: 'skip',
      durationMs: Date.now() - started,
      detail: '未找到 Chrome/Chromium — 打印预算检查已跳过（设置 CHROME_BIN 可启用）',
      items: [{ id: 'chrome', status: 'warn', detail: 'Chrome not found (CHROME_BIN unset)' }],
    };
  }

  const pdf = join(ROOT, 'verify', 'preflight-print.pdf');
  const prefix = join(ROOT, 'verify', 'preflight-print');
  mkdirSync(dirname(pdf), { recursive: true });

  let server;
  try {
    server = await startStaticServer(ROOT);
  } catch (e) {
    return { status: 'fail', durationMs: Date.now() - started, detail: '无法启动临时静态服务器：' + (e.message || e) };
  }

  try {
    const r = await runProcess(process.execPath, [probeScript, server.url, pdf, prefix], {
      timeoutMs: 180000,
      env: { ...process.env, CHROME_BIN: chrome.bin },
    });
    const summary = parseLastJsonLine(r.stdout);
    const stderrTail = lastLines(r.stderr, 3);
    const base = { durationMs: Date.now() - started, chrome: chrome.bin, pdf };
    if (r.timedOut) return { ...base, status: 'fail', detail: '打印探针超时（180s）' + (stderrTail ? '；' + stderrTail : '') };
    if (summary && summary.skipped) {
      return { ...base, status: 'skip', detail: '打印探针跳过：' + (summary.reason || 'unknown'), items: [{ id: 'chrome', status: 'warn', detail: summary.reason || 'skipped' }] };
    }
    if (r.code !== 0 || !summary || summary.ok === false) {
      return { ...base, status: 'fail', detail: '打印探针失败（exit ' + r.code + '）：' + (summary && summary.error ? summary.error : stderrTail || 'no JSON summary') };
    }

    const items = [];
    const pageCount = Number(summary.pageCount ?? 0);
    items.push({
      id: 'pageCount',
      status: pageCount >= 1 && pageCount <= 13 ? 'pass' : 'fail',
      detail: 'pageCount=' + pageCount + '（上限 13，下限 1）',
    });
    const blankCount = Number(summary.blankPageCount ?? 0);
    items.push({
      id: 'blankPages',
      status: blankCount === 0 ? 'pass' : 'fail',
      detail: 'blankPages=' + blankCount + (Array.isArray(summary.blankPages) && summary.blankPages.length ? ' [' + summary.blankPages.join(',') + ']' : ''),
    });
    const css = summary.cssApplied || {};
    const sheet = css.printSheet || null;
    items.push({
      id: 'printCss',
      status: css.loaded ? 'pass' : 'fail',
      detail: 'print.css loaded=' + !!css.loaded + (sheet ? ' rules=' + sheet.rules + ' media="' + sheet.media + '"' : '（未命中 print.css 样式表）'),
    });
    if (css.loaded && sheet && !/print/.test(sheet.media || '')) {
      items.push({ id: 'printCssMedia', status: 'warn', detail: 'print.css sheet media="' + sheet.media + '" 不是 print' });
    } else if (sheet) {
      items.push({ id: 'printCssMedia', status: 'pass', detail: 'media="' + sheet.media + '"' });
    }
    const ps = summary.pageSizeMm;
    if (ps && typeof ps.w === 'number' && typeof ps.h === 'number') {
      const isA4 = Math.abs(ps.w - 210) <= 3 && Math.abs(ps.h - 297) <= 3;
      items.push({ id: 'pageSize', status: isA4 ? 'pass' : 'warn', detail: ps.w + 'x' + ps.h + 'mm（A4=210x297）' });
    } else {
      items.push({ id: 'pageSize', status: 'warn', detail: '无法从 PDF 读取页面尺寸' });
    }
    items.push({
      id: 'sheetLink',
      status: summary.link === 'loaded' ? 'pass' : 'warn',
      detail: 'print.css link onload=' + (summary.link || 'unknown') + ' · screenshots=' + (summary.screenshots || []).length,
    });

    const fails = items.filter((i) => i.status === 'fail');
    const warns = items.filter((i) => i.status === 'warn');
    const status = fails.length ? 'fail' : warns.length ? 'warn' : 'pass';
    return {
      ...base,
      status,
      detail: 'pages=' + pageCount + ' blank=' + blankCount + ' css=' + (css.loaded ? 'ok' : 'missing') + ' · chrome=' + chrome.source,
      items,
    };
  } finally {
    await server.close();
  }
}

/* ---------------- 4) static checks ---------------- */
function findFirstExisting(relativePaths) {
  for (const rel of relativePaths) {
    const p = join(ROOT, rel);
    if (existsSync(p) && statSync(p).isFile()) return rel;
  }
  return null;
}

function checkStatic() {
  const started = Date.now();
  const items = [];
  const add = (id, status, detail) => items.push({ id, status, detail });

  let html;
  try {
    html = readFileSync(INDEX, 'utf8');
  } catch (e) {
    return { status: 'fail', durationMs: Date.now() - started, detail: '无法读取 index.html：' + e.message, items: [] };
  }

  // canonical
  const canonicalTag = (html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i) || [])[0];
  const canonicalHref = canonicalTag ? (canonicalTag.match(/\bhref=["']([^"']+)["']/i) || [])[1] : null;
  add('canonical', canonicalHref ? 'pass' : 'fail', canonicalHref || '缺少 link rel=canonical');

  // meta description
  const descTag = (html.match(/<meta\b[^>]*\bname=["']description["'][^>]*>/i) || [])[0];
  const desc = descTag ? (descTag.match(/\bcontent=["']([^"']*)["']/i) || [])[1] : null;
  add('metaDescription', desc && desc.trim().length >= 20 ? 'pass' : 'fail', desc ? desc.trim().length + ' chars' : '缺少 meta name=description');

  // og:image (+ local asset existence)
  const ogTag = (html.match(/<meta\b[^>]*\bproperty=["']og:image["'][^>]*>/i) || [])[0];
  const og = ogTag ? (ogTag.match(/\bcontent=["']([^"']+)["']/i) || [])[1] : null;
  if (!og) add('ogImage', 'fail', '缺少 meta property=og:image');
  else {
    const local = og.startsWith('https://' + SITE_HOST + '/') ? join(ROOT, og.slice(('https://' + SITE_HOST + '/').length)) : null;
    if (!local) add('ogImage', 'warn', og + '（非本站绝对 URL，无法核对本地文件）');
    else if (existsSync(local)) add('ogImage', 'pass', og + ' -> ' + local.slice(ROOT.length + 1));
    else add('ogImage', 'fail', og + ' 指向的文件不存在：' + local.slice(ROOT.length + 1));
  }

  // twitter:card
  const twTag = (html.match(/<meta\b[^>]*\bname=["']twitter:card["'][^>]*>/i) || [])[0];
  const tw = twTag ? (twTag.match(/\bcontent=["']([^"']+)["']/i) || [])[1] : null;
  add('twitterCard', tw ? 'pass' : 'fail', tw || '缺少 meta name=twitter:card');

  // JSON-LD
  const ldBlocks = [...html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  if (!ldBlocks.length) add('jsonLd', 'fail', '缺少 application/ld+json');
  else {
    const types = [];
    let bad = null;
    for (const raw of ldBlocks) {
      try {
        const parsed = JSON.parse(raw.trim());
        const nodes = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
        for (const n of nodes) if (n && n['@type']) types.push([].concat(n['@type']).join('+'));
      } catch (e) { bad = e.message; break; }
    }
    add('jsonLd', bad ? 'fail' : 'pass', bad ? 'JSON.parse 失败：' + bad : ldBlocks.length + ' block(s), @type=' + dedupe(types).join(','));
  }

  // print.css linked with media=print
  const linkTags = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const printLink = linkTags.find((t) => /\bhref=["'][^"']*print\.css["']/i.test(t)) || null;
  const printMedia = printLink ? (printLink.match(/\bmedia=["']([^"']+)["']/i) || [])[1] : null;
  if (!printLink) add('printCssLink', 'fail', 'index.html 未引用 assets/print.css');
  else if (!printMedia || !/print/i.test(printMedia)) add('printCssLink', 'fail', 'assets/print.css 未以 media="print" 挂载（当前 media=' + (printMedia || '无') + '）');
  else if (!existsSync(join(ROOT, 'assets', 'print.css'))) add('printCssLink', 'fail', 'assets/print.css 文件不存在');
  else add('printCssLink', 'pass', 'assets/print.css media="' + printMedia + '"');

  // third-party asset hosts
  const hosts = new Set();
  const assetRe = /<(?:script|link|img)\b[^>]*\b(?:src|href)=["'](https?:\/\/[^"']+)["']/gi;
  for (const m of html.matchAll(assetRe)) {
    try { hosts.add(new URL(m[1]).host); } catch {}
  }
  const thirdParty = [...hosts].filter((h) => !ALLOWED_ASSET_HOSTS.has(h));
  add('thirdPartyHosts', thirdParty.length ? 'fail' : 'pass', thirdParty.length ? '发现第三方资源 host：' + thirdParty.join(', ') : '无第三方资源 host（' + hosts.size + ' 个允许 host）');

  // robots.txt + sitemap.xml (page root files live in extras/ and are synced by deploy.mjs)
  const robots = findFirstExisting(['robots.txt', 'extras/robots.txt', 'deploy-pages-https/robots.txt']);
  const sitemap = findFirstExisting(['sitemap.xml', 'extras/sitemap.xml', 'deploy-pages-https/sitemap.xml']);
  if (robots && sitemap) add('robotsSitemap', 'pass', robots + ' + ' + sitemap);
  else add('robotsSitemap', 'fail', '缺少：' + [!robots ? 'robots.txt' : null, !sitemap ? 'sitemap.xml' : null].filter(Boolean).join(', '));

  // Atom feed（工作区在 extras/feed.xml，部署仓库/CI 在根 feed.xml，由 tools/build-feed.mjs 生成）
  const feed = findFirstExisting(['feed.xml', 'extras/feed.xml', 'deploy-pages-https/feed.xml']);
  if (!feed) {
    add('feedXml', 'fail', '缺少 feed.xml（运行 node tools/build-feed.mjs 生成）');
  } else {
    try {
      const xml = readFileSync(join(ROOT, feed), 'utf8');
      const report = validateAtomFeed(xml);
      if (!report.ok) add('feedXml', 'fail', feed + ' 不是良构的 Atom feed：' + report.errors.slice(0, 3).join('；'));
      else add('feedXml', 'pass', feed + '：Atom 1.0 · ' + report.entryCount + ' 条 · ' + Buffer.byteLength(xml, 'utf8') + ' B');
    } catch (e) {
      add('feedXml', 'fail', feed + ' 无法读取：' + (e && e.message ? e.message : e));
    }
  }

  // IndexNow 密钥：extras/<hex>.txt，内容必须等于文件名去掉 .txt。
  // 不一致时 API 会回 403 而不会被谁发现，所以在这里钉住。
  const keyDir = [join(ROOT, 'extras'), join(ROOT, 'deploy-pages-https', 'extras')].find((d) => existsSync(d)) || null;
  const keyFiles = keyDir
    ? readdirSync(keyDir).filter((n) => /^[a-f0-9]{8,128}\.txt$/i.test(n))
    : [];
  if (!keyFiles.length) {
    add('indexnowKey', 'warn', '未配置 IndexNow 密钥（extras/<hex>.txt）：主动提交不可用，只能等爬虫');
  } else {
    const broken = keyFiles.filter((n) => readFileSync(join(keyDir, n), 'utf8').trim() !== n.replace(/\.txt$/i, ''));
    if (broken.length) add('indexnowKey', 'fail', '密钥文件内容与文件名不一致（提交会 403）：' + broken.join(', '));
    else add('indexnowKey', 'pass', keyFiles.length + ' 个密钥文件，内容与文件名一致：' + keyFiles[0]);
  }

  // 3D lazy-load wiring
  const heroRef = /(?:import\s*\(\s*['"]|src=["']|\s)\.?\/?assets\/hero3d\.js/.test(html);
  const readyRef = /__wintools3dReady/.test(html);
  const heroExists = existsSync(join(ROOT, 'assets', 'hero3d.js'));
  const threeExists = existsSync(join(ROOT, 'assets', 'three.module.js'));
  const threeCoreExists = existsSync(join(ROOT, 'assets', 'three.core.js'));
  const heroProblems = [];
  if (!heroRef) heroProblems.push('index.html 未引用 assets/hero3d.js');
  if (!heroExists) heroProblems.push('assets/hero3d.js 不存在');
  if (!threeExists) heroProblems.push('assets/three.module.js 不存在');
  if (!threeCoreExists) heroProblems.push('assets/three.core.js 不存在（r188 的 three.module.js 依赖它）');
  if (!readyRef) heroProblems.push('缺少 __wintools3dReady 就绪标记');
  add('hero3dLazy', heroProblems.length ? 'fail' : 'pass', heroProblems.length ? heroProblems.join('；') : 'hero3d.js 懒加载 + three.module.js/three.core.js + __wintools3dReady 就绪标记齐全');

  const fails = items.filter((i) => i.status === 'fail');
  const warns = items.filter((i) => i.status === 'warn');
  const status = fails.length ? 'fail' : warns.length ? 'warn' : 'pass';
  return {
    status,
    durationMs: Date.now() - started,
    detail: items.length + ' 项静态检查：' + (items.length - fails.length - warns.length) + ' 通过 · ' + warns.length + ' 警告 · ' + fails.length + ' 失败',
    items,
  };
}

/* ---------------- 5) layout regression ---------------- */
async function checkLayout() {
  const started = Date.now();
  const probeScript = join(ROOT, 'verify', 'layout-probe.mjs');
  if (!existsSync(probeScript)) return { status: 'fail', durationMs: Date.now() - started, detail: 'verify/layout-probe.mjs 不存在' };

  const chrome = findChrome();
  if (!chrome) {
    return {
      status: 'skip',
      durationMs: Date.now() - started,
      detail: '未找到 Chrome/Chromium — 布局回归检查已跳过（设置 CHROME_BIN 可启用）',
      items: [{ id: 'chrome', status: 'warn', detail: 'Chrome not found (CHROME_BIN unset)' }],
    };
  }

  const report = join(ROOT, 'verify', 'layout-report.json');
  mkdirSync(dirname(report), { recursive: true });

  let server;
  try {
    server = await startStaticServer(ROOT);
  } catch (e) {
    return { status: 'fail', durationMs: Date.now() - started, detail: '无法启动临时静态服务器：' + (e.message || e) };
  }

  try {
    const r = await runProcess(process.execPath, [probeScript, server.url], {
      timeoutMs: 180000,
      env: { ...process.env, CHROME_BIN: chrome.bin },
    });
    const summary = parseLastJsonLine(r.stdout);
    const stderrTail = lastLines(r.stderr, 3);
    const base = { durationMs: Date.now() - started, chrome: chrome.bin, report };

    if (r.timedOut) return { ...base, status: 'fail', detail: '布局探针超时（180s）' + (stderrTail ? '；' + stderrTail : '') };
    if (r.code === 3 || (summary && summary.skipped)) {
      const reason = (summary && summary.reason) || 'chrome-not-found';
      return { ...base, status: 'skip', detail: '布局探针跳过：' + reason, items: [{ id: 'chrome', status: 'warn', detail: reason }] };
    }

    const probeChecks = summary && Array.isArray(summary.checks) ? summary.checks : [];
    const items = probeChecks.map((c) => ({
      id: String(c.id),
      status: c.status === 'fail' ? 'fail' : c.status === 'warn' ? 'warn' : 'pass',
      detail: String(c.detail || ''),
    }));
    if (r.code !== 0 || !summary || summary.ok === false) {
      const failedIds = items.filter((i) => i.status === 'fail').map((i) => i.id);
      const why = failedIds.length ? failedIds.join(', ') : (summary && summary.error ? summary.error : stderrTail || 'no JSON summary');
      return { ...base, status: 'fail', detail: '布局探针失败（exit ' + r.code + '）：' + why, items };
    }

    const fails = items.filter((i) => i.status === 'fail');
    const warns = items.filter((i) => i.status === 'warn');
    const status = fails.length ? 'fail' : warns.length ? 'warn' : 'pass';
    const vp = (summary && summary.viewports) || {};
    const d = vp.desktop || {};
    const m = vp.mobile || {};
    return {
      ...base,
      status,
      detail: items.length + ' 项布局断言 · 桌面 ' + (d.width || '?') + 'x' + (d.height || '?') + ' + 移动 ' + (m.width || '?') + 'x' + (m.height || '?') +
        ' · ' + (items.length - fails.length - warns.length) + ' 通过 · ' + warns.length + ' 警告 · ' + fails.length + ' 失败 · chrome=' + chrome.source,
      items,
    };
  } finally {
    await server.close();
  }
}

/* ---------------- 5) manual pdf consistency ---------------- */
const MANUAL_REASONS = {
  'pdf-missing': 'assets/manual.pdf 不存在',
  'manifest-missing': '缺 assets/manual.manifest.json（手册还没用带指纹的流程构建过）',
  'manifest-invalid': 'assets/manual.manifest.json 内容无法识别',
  'manifest-schema': 'assets/manual.manifest.json 的 schema 版本不匹配',
  'stale-source': '页面源文件已改动，手册是旧的',
  'pdf-drift': 'assets/manual.pdf 与清单记录的哈希不符（被手工替换或截断？）',
};

async function checkManual() {
  const started = Date.now();
  const st = manualStatus(ROOT);
  const dur = Date.now() - started;
  const fix = '（修复：node tools/build-manual.mjs）';
  if (st.fresh) {
    const m = st.manifest;
    return {
      status: 'pass',
      durationMs: dur,
      detail: 'assets/manual.pdf ' + Number(m.bytes || 0).toLocaleString('en-US') + ' B · ' + m.pages + ' 页 · 源指纹 ' + st.digest.slice(0, 12) + '… 一致（构建于 ' + m.builtAt + '）',
    };
  }
  const why = (MANUAL_REASONS[st.reason] || ('未知原因：' + st.reason)) + (st.changed && st.changed.length ? '：' + st.changed.join(' / ') : '');
  return { status: 'fail', durationMs: dur, detail: why + fix };
}

/* ---------------- report ---------------- */
function printCheck(index, total, id, title, result) {
  console.log('[' + index + '/' + total + '] ' + id.padEnd(7) + result.status.toUpperCase().padEnd(5) + ' ' + fmtMs(result.durationMs) + '  ' + title);
  if (result.detail) console.log('        ' + result.detail);
  for (const item of result.items || []) {
    if (item.status === 'pass') continue;
    console.log('        ' + (item.status === 'fail' ? 'x' : '!') + ' ' + item.id + ': ' + item.detail);
  }
}

async function main() {
  const grandStart = Date.now();
  if (!opts.json) {
    console.log('WINTOOLS preflight · ' + new Date().toISOString() + ' · root=' + ROOT);
    console.log('');
  }

  const checks = [];
  checks.push({ id: 'sha', title: '校验值（tools/sync-sha.mjs --check）', run: checkSha });
  if (opts.skipLinks) checks.push({ id: 'links', title: '外链健康（已跳过）', skip: true });
  else checks.push({ id: 'links', title: '外链健康（index.html 全部 https href）', run: checkLinks });
  if (opts.skipPrint) checks.push({ id: 'print', title: '打印预算（已跳过）', skip: true });
  else checks.push({ id: 'print', title: '打印预算（headless Chrome + CDP）', run: checkPrint });
  checks.push({ id: 'static', title: '静态体检（SEO / JSON-LD / 资源 / robots）', run: checkStatic });
  checks.push({ id: 'manual', title: '手册一致性（assets/manual.pdf 与源指纹）', run: checkManual });
  if (opts.skipLayout) checks.push({ id: 'layout', title: '布局回归（已跳过）', skip: true });
  else checks.push({ id: 'layout', title: '布局回归（headless Chrome + CDP，1440×900 / 390×844）', run: checkLayout });

  const results = [];
  for (let i = 0; i < checks.length; i++) {
    const c = checks[i];
    let result;
    if (c.skip) {
      result = { status: 'skip', durationMs: 0, detail: '按 --skip 参数跳过' };
    } else {
      try {
        result = await c.run();
      } catch (e) {
        result = { status: 'fail', durationMs: 0, detail: '检查抛出异常：' + (e && e.message ? e.message : String(e)) };
      }
    }
    result.id = c.id;
    result.title = c.title;
    results.push(result);
    if (!opts.json) printCheck(i + 1, checks.length, c.id, c.title, result);
  }

  const failures = results.filter((r) => r.status === 'fail');
  const warnings = results.filter((r) => r.status === 'warn');
  const skipped = results.filter((r) => r.status === 'skip');
  const durationMs = Date.now() - grandStart;
  const ok = failures.length === 0;

  if (opts.json) {
    console.log(JSON.stringify({ ok, durationMs, results, failures: failures.map((f) => f.id), warnings: warnings.map((w) => w.id), skipped: skipped.map((s) => s.id) }));
  } else {
    console.log('');
    console.log('─'.repeat(64));
    const verdict = ok ? 'PREFLIGHT PASS' : 'PREFLIGHT FAIL';
    console.log(verdict + ' — ' + fmtMs(durationMs) + ' · ' + failures.length + ' 失败 · ' + warnings.length + ' 警告 · ' + skipped.length + ' 跳过');
    for (const f of failures) console.log('  FAIL ' + f.id + ': ' + (f.detail || ''));
    for (const w of warnings) console.log('  WARN ' + w.id + ': ' + (w.detail || ''));
    for (const s of skipped) console.log('  SKIP ' + s.id + ': ' + (s.detail || ''));
  }
  // Machine-readable report + CI annotations/summary (visible without log access).
  try {
    writeFileSync(join(ROOT, 'verify', 'preflight-report.json'), JSON.stringify({ ok, durationMs, results, failures: failures.map((f) => f.id), warnings: warnings.map((w) => w.id), skipped: skipped.map((s) => s.id), at: new Date().toISOString() }, null, 2) + '\n');
  } catch (e) {
    console.warn('warn: could not write preflight-report.json: ' + (e && e.message));
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const f of failures) {
      const extra = (f.items || []).filter((i) => i.status === 'fail').map((i) => i.id + '=' + i.detail).join('; ');
      const msg = String(f.detail || '') + (extra ? ' | ' + extra : '');
      console.log('::error title=preflight FAIL ' + f.id + '::' + msg.replace(/\r?\n/g, ' ').slice(0, 900));
    }
    for (const w of warnings) {
      console.log('::warning title=preflight WARN ' + w.id + '::' + String(w.detail || '').replace(/\r?\n/g, ' ').slice(0, 500));
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = ['## WINTOOLS preflight ' + (ok ? 'PASS' : 'FAIL'), '', '| check | status | detail |', '| --- | --- | --- |'];
    for (const r of results) md.push('| ' + r.id + ' | ' + r.status + ' | ' + String(r.detail || '').replace(/\|/g, '\\|') + ' |');
    for (const f of failures) for (const i of (f.items || []).filter((x) => x.status === 'fail')) md.push('', '- **' + f.id + '/' + i.id + '**: ' + i.detail);
    try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n') + '\n'); } catch {}
  }
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error('preflight crashed:', e);
  process.exitCode = 2;
});
