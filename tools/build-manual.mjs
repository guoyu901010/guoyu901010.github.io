#!/usr/bin/env node
/**
 * WINTOOLS · tools/build-manual.mjs
 * ---------------------------------------------------------------------------
 * 把唯一页面 index.html 以「打印媒体」渲染成 A4 手册 PDF：assets/manual.pdf
 *
 * 零依赖，只用 Node 内置模块：
 *   1. 起临时静态服务（或复用已在 127.0.0.1:8779 / :8781 上跑着、且经校验
 *      index.html / print.css / tailwind.css 与本地逐字节一致的服务）；
 *   2. 用 headless Chrome --print-to-pdf + --no-pdf-header-footer 渲染；
 *      默认不使用 --virtual-time-budget（当前 Chrome 在该参数下会卡死，
 *      去掉后 print-to-pdf 正常等待字体与文档加载，约 4s 出 PDF）；
 *   3. 读回 PDF 校验：%PDF 文件头、页数（数 "/Type /Page"）、A4 纵向 MediaBox；
 *   4. 页数在 1-14 之间且页面尺寸符合 A4 才用原子 rename 覆盖 assets/manual.pdf；
 *      失败时保留旧文件并以退出码 1 结束。可重复执行（幂等覆盖）。
 *
 * 用法：
 *   node tools/build-manual.mjs
 *   node tools/build-manual.mjs --json
 *   node tools/build-manual.mjs --port 8779 --virtual-time-budget 8000
 *
 * 环境变量：
 *   CHROME_PATH  覆盖 Chrome 可执行文件路径
 */
import { spawn } from 'node:child_process';
import { createServer, get as httpGet } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_SCHEMA, sha256File, sourceDigest, writeManifest } from './manual-source.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = 'index.html';
const OUT_PDF = join(ROOT, 'assets', 'manual.pdf');
const MIN_PAGES = 1;
const MAX_PAGES = 14;
const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const A4_TOLERANCE = 2;
const CHROME_TIMEOUT_MS = 180000;
const FILE_WAIT_MS = 10000;

const argv = process.argv.slice(2);
const wantJson = argv.indexOf('--json') >= 0;

function argValue(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const forcedPort = argValue('--port') ? Number(argValue('--port')) : null;
const virtualTimeBudget = Number(argValue('--virtual-time-budget') || 0);
const startedAt = Date.now();
const log = [];

function say(line) {
  log.push(line);
  if (!wantJson) process.stdout.write(line + '\n');
}

function fail(message) {
  if (wantJson) {
    process.stdout.write(JSON.stringify({ ok: false, error: message, log: log }) + '\n');
  } else {
    process.stderr.write('FAILED: ' + message + '\n');
  }
  process.exitCode = 1;
}

function formatBytes(bytes) {
  return bytes.toLocaleString('en-US') + ' bytes (' + (bytes / 1024).toFixed(1) + ' KiB)';
}

function toChromePath(p) {
  return p.replace(/\\/g, '/');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8'
};

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function startTempServer(port) {
  const server = createServer(function (req, res) {
    let pathname = '/';
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
    } catch (error) {
      res.writeHead(400);
      res.end('bad request');
      return;
    }
    const rel = pathname === '/' ? '/' + ENTRY : pathname;
    const file = normalize(join(ROOT, rel));
    const rootPrefix = ROOT.endsWith(sep) ? ROOT : ROOT + sep;
    if (!file.startsWith(rootPrefix)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    stat(file).then(function (info) {
      if (!info.isFile()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store'
      });
      createReadStream(file).pipe(res);
    }).catch(function () {
      res.writeHead(404);
      res.end('not found');
    });
  });
  return new Promise(function (resolveServer, rejectServer) {
    server.once('error', rejectServer);
    server.listen(port, '127.0.0.1', function () {
      const address = server.address();
      resolveServer({
        url: 'http://127.0.0.1:' + address.port,
        close: function () {
          return new Promise(function (done) { server.close(function () { done(); }); });
        }
      });
    });
  });
}

function fetchBuffer(url) {
  return new Promise(function (resolveFetch) {
    const req = httpGet(url, { timeout: 2500 }, function (res) {
      if (res.statusCode !== 200) {
        res.resume();
        resolveFetch(null);
        return;
      }
      const chunks = [];
      res.on('data', function (chunk) { chunks.push(chunk); });
      res.on('end', function () { resolveFetch(Buffer.concat(chunks)); });
      res.on('error', function () { resolveFetch(null); });
    });
    req.on('timeout', function () { req.destroy(); resolveFetch(null); });
    req.on('error', function () { resolveFetch(null); });
  });
}

async function probe(url) {
  // Only reuse a running preview server when it serves the SAME page and
  // print-relevant CSS as this workspace. A stale preview (e.g. an old
  // deploy-pages-https checkout on :8779) must never produce the PDF.
  for (const rel of [ENTRY, 'assets/print.css', 'assets/tailwind.css']) {
    const remote = await fetchBuffer(url + '/' + rel);
    if (!remote) return false;
    const local = await readFile(join(ROOT, rel));
    if (remote.length !== local.length || !remote.equals(local)) return false;
  }
  return true;
}

async function resolveBase() {
  const ports = forcedPort ? [forcedPort] : [8779, 8781];
  for (const port of ports) {
    const url = 'http://127.0.0.1:' + port;
    if (await probe(url)) {
      return { url: url, mode: 'reuse running server', close: function () { return Promise.resolve(); } };
    }
  }
  const temp = await startTempServer(forcedPort || 0);
  return { url: temp.url, mode: 'temporary static server', close: temp.close };
}

function runChrome(chrome, args) {
  return new Promise(function (resolveRun) {
    const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (error) {}
      resolveRun({ code: null, timedOut: true, stderr: stderr });
    }, CHROME_TIMEOUT_MS);
    child.stderr.on('data', function (chunk) {
      stderr += chunk.toString();
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
    });
    child.on('error', function (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ code: null, timedOut: false, stderr: String((error && error.message) || error) });
    });
    child.on('close', function (code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ code: code, timedOut: false, stderr: stderr });
    });
  });
}

async function waitForFile(file, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await stat(file).catch(function () { return null; });
    if (info && info.isFile() && info.size > 0) return info;
    await new Promise(function (done) { setTimeout(done, 150); });
  }
  return null;
}

function firstLines(text, count) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  return lines.slice(0, count || 3).join(' | ').slice(0, 500);
}

function inspectPdf(buffer) {
  const raw = buffer.toString('latin1');
  const header = buffer.subarray(0, 5).toString('latin1');
  const pageObjects = raw.match(/\/Type\s*\/Page(?![A-Za-z])/g) || [];
  let pages = pageObjects.length;
  let pageMethod = 'count of /Type /Page';
  if (pages === 0) {
    const counts = raw.match(/\/Count\s+(\d+)/g) || [];
    pages = counts.reduce(function (max, entry) {
      const value = Number(entry.replace(/[^\d]/g, ''));
      return value > max ? value : max;
    }, 0);
    pageMethod = 'fallback: max /Count';
  }
  const box = /\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/.exec(raw);
  const width = box ? Math.abs(Number(box[3]) - Number(box[1])) : null;
  const height = box ? Math.abs(Number(box[4]) - Number(box[2])) : null;
  return { header: header, pages: pages, pageMethod: pageMethod, width: width, height: height };
}

function verifyPdf(info) {
  if (info.header !== '%PDF-') throw new Error('missing %PDF file header (read "' + info.header + '")');
  if (info.pages < MIN_PAGES || info.pages > MAX_PAGES) {
    throw new Error('page count ' + info.pages + ' is outside the allowed ' + MIN_PAGES + '-' + MAX_PAGES);
  }
  if (info.width === null || info.height === null) throw new Error('no /MediaBox found in the PDF');
  const deltaWidth = Math.abs(info.width - A4_WIDTH);
  const deltaHeight = Math.abs(info.height - A4_HEIGHT);
  if (deltaWidth > A4_TOLERANCE || deltaHeight > A4_TOLERANCE) {
    throw new Error('page box ' + info.width.toFixed(2) + ' x ' + info.height.toFixed(2) + ' pt is not A4 (' + A4_WIDTH + ' x ' + A4_HEIGHT + ' pt)');
  }
}

async function main() {
  if (!existsSync(join(ROOT, ENTRY))) throw new Error('entry file not found: ' + ENTRY);
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome executable not found; set CHROME_PATH');

  const sourceStat = await stat(join(ROOT, ENTRY));
  say('WINTOOLS · build-manual');
  say('  source    ' + ENTRY + '  (' + formatBytes(sourceStat.size) + ')');
  say('  chrome    ' + chrome);

  const base = await resolveBase();
  say('  server    ' + base.mode + '  (' + base.url + ')');
  say('  render    headless Chrome, --print-to-pdf' + (virtualTimeBudget > 0 ? ', --virtual-time-budget=' + virtualTimeBudget + ' ms' : ' (no virtual time budget)'));

  const stamp = Date.now() + '-' + process.pid;
  const assetsDir = join(ROOT, 'assets');
  const tmpPdf = join(assetsDir, '.manual-' + stamp + '.pdf');
  const profileDir = join(tmpdir(), 'wintools-manual-chrome-' + stamp);
  await mkdir(assetsDir, { recursive: true });
  await rm(tmpPdf, { force: true });

  let inspect = null;
  let buffer = null;
  let renderMs = 0;
  try {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--mute-audio',
    // The printed artifact is static; keep 3D/canvas animation from delaying print layout.
    '--disable-javascript',
    '--no-pdf-header-footer',
      ...(virtualTimeBudget > 0 ? ['--virtual-time-budget=' + virtualTimeBudget] : []),
      '--print-to-pdf=' + toChromePath(tmpPdf),
      '--user-data-dir=' + toChromePath(profileDir),
      base.url + '/' + ENTRY
    ];
    const renderStart = Date.now();
    const run = await runChrome(chrome, args);
    renderMs = Date.now() - renderStart;
    if (run.timedOut) throw new Error('Chrome timed out after ' + CHROME_TIMEOUT_MS + ' ms');
    if (run.code !== 0) throw new Error('Chrome exited with code ' + run.code + (run.stderr ? ' (' + firstLines(run.stderr, 2) + ')' : ''));
    const rendered = await waitForFile(tmpPdf, FILE_WAIT_MS);
    if (!rendered) throw new Error('Chrome did not produce a PDF' + (run.stderr ? ' (' + firstLines(run.stderr, 2) + ')' : ''));
    buffer = await readFile(tmpPdf);
    inspect = inspectPdf(buffer);
    verifyPdf(inspect);
  } finally {
    if (inspect === null) await rm(tmpPdf, { force: true }).catch(function () {});
    await rm(profileDir, { recursive: true, force: true }).catch(function () {});
    await base.close().catch(function () {});
  }

  const previous = await stat(OUT_PDF).catch(function () { return null; });
  await rename(tmpPdf, OUT_PDF);
  const outputStat = await stat(OUT_PDF);

  // 把「这份 PDF 对应哪一版页面」写进清单，deploy / preflight 都靠它判断是否过期。
  const source = sourceDigest(ROOT);
  writeManifest(ROOT, {
    schema: MANIFEST_SCHEMA,
    generator: 'tools/build-manual.mjs',
    builtAt: new Date().toISOString(),
    sourceSha: source.digest,
    sources: source.sources,
    pdf: 'assets/manual.pdf',
    bytes: outputStat.size,
    pdfSha: sha256File(OUT_PDF),
    pages: inspect.pages,
  });
  say('  manifest  assets/manual.manifest.json  (source ' + source.digest.slice(0, 12) + ')');

  say('  pages     ' + inspect.pages + '  (' + inspect.pageMethod + '; allowed ' + MIN_PAGES + '-' + MAX_PAGES + ')');
  say('  page box  ' + inspect.width.toFixed(2) + ' x ' + inspect.height.toFixed(2) + ' pt  (A4 portrait)');
  say('  bytes     ' + formatBytes(outputStat.size));
  say('  output    assets/manual.pdf' + (previous ? '  (replaced ' + previous.size.toLocaleString('en-US') + ' bytes)' : '  (new file)'));
  say('  render    ' + (renderMs / 1000).toFixed(1) + ' s');
  say('  result    OK  (' + ((Date.now() - startedAt) / 1000).toFixed(1) + ' s total)');

  if (wantJson) {
    process.stdout.write(JSON.stringify({
      ok: true,
      output: 'assets/manual.pdf',
      bytes: outputStat.size,
      pages: inspect.pages,
      pageBox: { width: Number(inspect.width.toFixed(2)), height: Number(inspect.height.toFixed(2)), unit: 'pt' },
      header: inspect.header,
      manifest: 'assets/manual.manifest.json',
      sourceSha: source.digest,
      renderMs: renderMs,
      log: log
    }) + '\n');
  }
}

main().catch(function (error) {
  fail((error && error.message) ? error.message : String(error));
});
