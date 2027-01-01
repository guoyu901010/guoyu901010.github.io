#!/usr/bin/env node
/**
 * tools/health-check.mjs — WINTOOLS 线上健康巡检（零依赖，Node >= 20）
 *
 * 用途：GitHub Pages 发布后对线上站点做冒烟巡检；任一检查失败 exit 1，
 *      在 GitHub Actions 中可自动开 issue（标题带固定 dedupe 前缀，最多 1 条 open）。
 *
 * usage:
 *   node tools/health-check.mjs [--json] [--issue] [--site <url>] [--help]
 *
 * checks（逐项独立 GET，带 UA、20s 超时、最多 2 次重试）：
 *   home                    /                        200 + id="index-menu" + <title> 含 WINTOOLS
 *   changelog               /changelog/              200 + 正文含 WINTOOLS
 *   cdrivecleaner           /cdrivecleaner/          200 + 正文含 #product-
 *   net-diagnostic          /net-diagnostic/         200 + 正文含 #product-
 *   windows-health-manager  /windows-health-manager/ 200 + 正文含 #product-
 *   og-card                 /assets/og/og-card.png   200 + Content-Type image/*
 *   print-css               /assets/print.css        200
 *   robots                  /robots.txt              200
 *   sitemap                 /sitemap.xml             200
 *
 * exit: 0 = 全部通过；1 = 有失败项；2 = 用法错误
 *
 * env:
 *   GITHUB_TOKEN         有 token + --issue 时用于创建 issue；无 token 只打印失败详情
 *   HEALTH_OPEN_ISSUE=1  等价于 --issue
 *   HEALTH_SITE_URL      覆盖站点根地址（等价 --site，本地/预发验证用）
 *   GITHUB_REPOSITORY    issue 目标仓库（默认 guoyu901010/guoyu901010.github.io）
 *   GITHUB_API_URL       GitHub REST 基地址（默认 https://api.github.com，Actions 内自动提供）
 */

const DEFAULT_SITE = 'https://wintools-8mm.pages.dev';
const DEFAULT_REPO = 'guoyu901010/guoyu901010.github.io';
const ISSUE_TITLE_PREFIX = '[health] 站点巡检失败';
const UA = 'Mozilla/5.0 (compatible; wintools-health/1.0; +' + DEFAULT_SITE + '/)';
const TIMEOUT_MS = 20000;
const MAX_RETRIES = 2;
const RETRY_DELAYS_MS = [1000, 3000];
const API_TIMEOUT_MS = 15000;

let JSON_MODE = false;

function log(msg) {
  if (JSON_MODE) console.error(msg);
  else console.log(msg);
}

/* ---------------- CLI ---------------- */
function parseArgs(argv) {
  const opts = { json: false, issue: false, help: false, site: '', error: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--issue') opts.issue = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--site') {
      const v = argv[++i];
      if (!v) { if (!opts.error) opts.error = '--site 需要一个 URL 参数'; break; }
      opts.site = v;
    } else if (a.indexOf('--site=') === 0) opts.site = a.slice('--site='.length);
    else if (!opts.error) opts.error = '未知参数：' + a;
  }
  if (opts.site && !/^https?:\/\//i.test(opts.site) && !opts.error) opts.error = '--site 必须是 http(s) URL：' + opts.site;
  if (process.env.HEALTH_OPEN_ISSUE === '1') opts.issue = true;
  return opts;
}

function printHelp() {
  const lines = [
    'WINTOOLS health-check — 线上站点巡检',
    '',
    'usage: node tools/health-check.mjs [--json] [--issue] [--site <url>]',
    '',
    '  --json         只输出机器可读 JSON（进度/issue 日志走 stderr）',
    '  --issue        失败且有 GITHUB_TOKEN 时创建 issue（无 token 只打印）',
    '  --site <url>   覆盖站点根地址（默认 ' + DEFAULT_SITE + '；也可用 HEALTH_SITE_URL）',
    '  --help, -h     显示帮助',
    '',
    'checks: home（id="index-menu" + WINTOOLS title）· changelog · 3 个短链（#product-）',
    '        og-card（image/*）· print.css · robots.txt · sitemap.xml',
    '',
    'env:',
    '  GITHUB_TOKEN       创建 issue 用；未设置时只打印失败详情',
    '  HEALTH_OPEN_ISSUE  设为 1 等价于 --issue',
    '  HEALTH_SITE_URL    等价于 --site',
    '  GITHUB_REPOSITORY  issue 目标仓库（默认 ' + DEFAULT_REPO + '）',
    '  GITHUB_API_URL     GitHub REST 基地址（默认 https://api.github.com）',
    '',
    'exit: 0 全部通过 · 1 有失败项 · 2 用法错误',
  ];
  console.log(lines.join('\n'));
}

/* ---------------- helpers ---------------- */
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function fmtMs(ms) { return ms < 1000 ? Math.round(ms) + 'ms' : (ms / 1000).toFixed(1) + 's'; }
function toSite(s) { return String(s || '').replace(/\/+$/, ''); }

function describeFetchError(e) {
  if (!e) return 'unknown error';
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'timeout ' + TIMEOUT_MS + 'ms';
  if (e.cause && e.cause.code) return String(e.cause.code);
  return e.message ? String(e.message) : String(e);
}

function lastSnippet(res) {
  return String((res && (res.text || JSON.stringify(res.json || ''))) || '').replace(/\s+/g, ' ').slice(0, 200);
}

/* ---------------- single URL GET with retries ---------------- */
async function httpGet(url, options) {
  const readBody = options.readBody;
  const accept = options.accept;
  const startedAll = Date.now();
  const attemptsLog = [];
  let last = null;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': UA, Accept: accept, 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const contentType = res.headers.get('content-type') || '';
      let body = '';
      if (readBody) {
        body = await res.text();
      } else {
        try { await res.body?.cancel(); } catch (e) {}
      }
      const ms = Date.now() - started;
      last = { httpStatus: res.status, contentType, body, finalUrl: res.url || url, error: null, attempt };
      attemptsLog.push({ attempt, httpStatus: res.status, durationMs: ms });
      const retryable = res.status >= 500 || res.status === 429;
      if (!retryable || attempt > MAX_RETRIES) {
        return Object.assign({}, last, { attempts: attempt, attemptsLog, durationMs: Date.now() - startedAll });
      }
    } catch (e) {
      const reason = describeFetchError(e);
      attemptsLog.push({ attempt, error: reason, durationMs: Date.now() - started });
      last = { httpStatus: null, contentType: '', body: '', finalUrl: url, error: reason, attempt };
      if (attempt > MAX_RETRIES) {
        return Object.assign({}, last, { attempts: attempt, attemptsLog, durationMs: Date.now() - startedAll });
      }
    }
    await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
  }
  return Object.assign({}, last, { attempts: MAX_RETRIES + 1, attemptsLog, durationMs: Date.now() - startedAll });
}

/* ---------------- checks ---------------- */
const HTML_ACCEPT = 'text/html,application/xhtml+xml,*/*;q=0.8';

function productCheck(id, path) {
  return {
    id: id,
    title: path + ' 200 + 独立落地页（WINTOOLS + JSON-LD + SHA）',
    path: path,
    type: 'html',
    accept: HTML_ACCEPT,
    passNote: 'WINTOOLS + SoftwareApplication + sha-val ✓',
    validate: function (res) {
      const problems = [];
      if (res.body.indexOf('WINTOOLS') < 0) problems.push('正文不含 WINTOOLS');
      if (res.body.indexOf('SoftwareApplication') < 0) problems.push('缺少 SoftwareApplication JSON-LD');
      if (res.body.indexOf('sha-val') < 0) problems.push('缺少 SHA 校验块');
      return problems;
    },
  };
}

const CHECKS = [
  {
    id: 'home',
    title: '首页 200 + id="index-menu" + WINTOOLS 标题',
    path: '/',
    type: 'html',
    accept: HTML_ACCEPT,
    passNote: 'id="index-menu" ✓ · title 含 WINTOOLS ✓',
    validate: function (res) {
      const problems = [];
      if (!/id\s*=\s*["']index-menu["']/.test(res.body)) problems.push('缺少 id="index-menu"');
      const m = res.body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = m ? m[1].replace(/\s+/g, ' ').trim() : '';
      if (!/WINTOOLS/i.test(title)) problems.push('title 不含 WINTOOLS' + (title ? '（实际：' + title.slice(0, 100) + '）' : '（未找到 <title>）'));
      return problems;
    },
  },
  {
    id: 'changelog',
    title: '/changelog/ 200 + 正文含 WINTOOLS',
    path: '/changelog/',
    type: 'html',
    accept: HTML_ACCEPT,
    passNote: '正文含 WINTOOLS ✓',
    validate: function (res) {
      return res.body.indexOf('WINTOOLS') >= 0 ? [] : ['正文不含 WINTOOLS'];
    },
  },
  {
    id: 'compare',
    title: '/compare/ 200 + 正文含 WINTOOLS',
    path: '/compare/',
    type: 'html',
    accept: HTML_ACCEPT,
    passNote: '正文含 WINTOOLS ✓',
    validate: function (res) {
      return res.body.indexOf('WINTOOLS') >= 0 ? [] : ['正文不含 WINTOOLS'];
    },
  },
  productCheck('cdrivecleaner', '/cdrivecleaner/'),
  productCheck('net-diagnostic', '/net-diagnostic/'),
  productCheck('windows-health-manager', '/windows-health-manager/'),
  productCheck('netops', '/netops/'),
  productCheck('file-recovery', '/file-recovery/'),
  productCheck('appdata-analyzer', '/appdata-analyzer/'),
  {
    id: 'og-card',
    title: '/assets/og/og-card.png 200 + image/*',
    path: '/assets/og/og-card.png',
    type: 'binary',
    accept: 'image/*,*/*;q=0.8',
    passNote: 'Content-Type image/* ✓',
    validate: function (res) {
      return /^image\//i.test(res.contentType) ? [] : ['Content-Type 不是 image/*：' + (res.contentType || '缺失')];
    },
  },
  {
    id: 'print-css',
    title: '/assets/print.css 200',
    path: '/assets/print.css',
    type: 'head',
    accept: 'text/css,*/*;q=0.8',
    passNote: '',
    validate: null,
  },
  {
    id: 'robots',
    title: '/robots.txt 200',
    path: '/robots.txt',
    type: 'head',
    accept: 'text/plain,*/*;q=0.8',
    passNote: '',
    validate: null,
  },
  {
    id: 'sitemap',
    title: '/sitemap.xml 200',
    path: '/sitemap.xml',
    type: 'head',
    accept: 'application/xml,text/xml,*/*;q=0.8',
    passNote: '',
    validate: null,
  },
  {
    id: 'latest-json',
    title: '/data/latest.json 200 + 6 款产品 JSON',
    path: '/data/latest.json',
    type: 'html',
    accept: 'application/json,*/*;q=0.8',
    passNote: 'JSON schema + 6 products ✓',
    validate: function (res) {
      try {
        const data = JSON.parse(res.body);
        const count = data && data.products ? Object.keys(data.products).length : 0;
        return count === 6 ? [] : ['products 数量不是 6（实际：' + count + '）'];
      } catch (e) {
        return ['JSON 解析失败：' + (e.message || e)];
      }
    },
  },
];

let SITE = DEFAULT_SITE;

async function runCheck(def) {
  const url = SITE + def.path;
  const res = await httpGet(url, { readBody: def.type === 'html', accept: def.accept });
  const problems = [];
  if (res.error) {
    problems.push('请求失败：' + res.error);
  } else if (res.httpStatus !== 200) {
    problems.push('HTTP ' + res.httpStatus + '（期望 200）');
  }
  if (!problems.length && typeof def.validate === 'function') {
    const more = def.validate(res);
    if (more && more.length) problems.push.apply(problems, more);
  }
  const status = problems.length ? 'fail' : 'pass';
  const attemptNote = res.attempts > 1 ? ' · ' + res.attempts + ' 次尝试' : '';
  let detail;
  if (status === 'pass') {
    detail = 'HTTP ' + res.httpStatus + ' · ' + (res.contentType || '无 content-type') + (def.passNote ? ' · ' + def.passNote : '') + attemptNote;
  } else {
    detail = problems.join('；') + ' · ' + (res.attempts || 1) + ' 次尝试';
  }
  return {
    id: def.id,
    title: def.title,
    url: url,
    status: status,
    httpStatus: res.httpStatus,
    contentType: res.contentType || '',
    attempts: res.attempts || 1,
    durationMs: res.durationMs,
    detail: detail,
    problems: problems,
  };
}

/* ---------------- GitHub issue on failure ---------------- */
function ghHeaders(token) {
  return {
    'User-Agent': UA,
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function ghFetch(url, token, init) {
  const base = init || {};
  const headers = Object.assign({}, ghHeaders(token), base.headers || {});
  const res = await fetch(url, {
    method: base.method || 'GET',
    headers: headers,
    body: base.body,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) {}
  return { status: res.status, json: json, text: text };
}

function issueTitle(failures, now) {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return ISSUE_TITLE_PREFIX + '（' + failures.length + ' 项 · ' + stamp + '）';
}

function mdCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function issueBody(report) {
  const lines = [];
  lines.push('## WINTOOLS 线上健康巡检失败');
  lines.push('');
  lines.push('- 站点：' + report.site);
  lines.push('- 时间：' + report.startedAt + '（UTC）');
  lines.push('- 总耗时：' + fmtMs(report.durationMs));
  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID && process.env.GITHUB_REPOSITORY
    ? process.env.GITHUB_SERVER_URL + '/' + process.env.GITHUB_REPOSITORY + '/actions/runs/' + process.env.GITHUB_RUN_ID
    : '';
  if (runUrl) lines.push('- 运行记录：' + runUrl);
  if (process.env.GITHUB_SHA) lines.push('- 提交：' + process.env.GITHUB_SHA);
  lines.push('');
  lines.push('| 检查项 | 状态 | HTTP | 尝试 | 耗时 | 详情 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const f of report.failures) {
    lines.push('| ' + f.id + ' | FAIL | ' + (f.httpStatus == null ? '-' : f.httpStatus) + ' | ' + f.attempts + ' | ' + fmtMs(f.durationMs) + ' | ' + mdCell(f.detail) + ' |');
  }
  lines.push('');
  lines.push('全部检查项：');
  for (const c of report.checks) {
    lines.push('- ' + (c.status === 'pass' ? 'PASS' : 'FAIL') + ' ' + c.id + ' — ' + c.detail);
  }
  lines.push('');
  lines.push('本 issue 由 tools/health-check.mjs 自动创建；标题前缀「' + ISSUE_TITLE_PREFIX + '」用于去重，同一时间最多 1 条 open。巡检恢复全绿后可手动关闭。');
  return lines.join('\n');
}

async function handleIssue(report, opts) {
  if (!opts.issue) return { requested: false, action: 'none', message: '未启用 --issue，跳过' };
  if (report.ok) return { requested: true, action: 'none', message: '巡检全部通过，无需创建 issue' };
  const token = String(process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    log('GITHUB_TOKEN 未设置 — 跳过 issue 创建，失败详情仅打印到日志');
    return { requested: true, action: 'skipped-no-token', message: '无 GITHUB_TOKEN，未创建 issue（失败详情见上方日志）' };
  }
  const repo = String(process.env.GITHUB_REPOSITORY || DEFAULT_REPO).trim();
  const api = String(process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  if (!/^[^/]+\/[^/]+$/.test(repo)) {
    return { requested: true, action: 'error', message: 'GITHUB_REPOSITORY 格式非法：' + repo };
  }
  const base = api + '/repos/' + repo + '/issues';
  try {
    const list = await ghFetch(base + '?state=open&per_page=100&sort=created&direction=desc', token);
    if (list.status !== 200) throw new Error('查询 open issues 失败：HTTP ' + list.status + ' ' + lastSnippet(list));
    const open = Array.isArray(list.json) ? list.json : [];
    const dup = open.find(function (it) {
      return it && !it.pull_request && typeof it.title === 'string' && it.title.indexOf(ISSUE_TITLE_PREFIX) === 0;
    });
    if (dup) {
      const msg = '已存在同前缀 open issue #' + dup.number + '，不重复创建';
      log(msg);
      return { requested: true, action: 'deduped', number: dup.number, url: dup.html_url || '', message: msg };
    }
    const created = await ghFetch(base, token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: issueTitle(report.failures, new Date()), body: issueBody(report) }),
    });
    if (created.status !== 201) throw new Error('创建 issue 失败：HTTP ' + created.status + ' ' + lastSnippet(created));
    const number = created.json && created.json.number;
    const url = (created.json && created.json.html_url) || '';
    const msg = '已创建 issue #' + number + (url ? ' ' + url : '');
    log(msg);
    return { requested: true, action: 'created', number: number, url: url, message: msg };
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    log('issue 处理失败（不影响巡检退出码）：' + msg);
    return { requested: true, action: 'error', message: msg };
  }
}

/* ---------------- main ---------------- */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { printHelp(); process.exitCode = 0; return; }
  if (opts.error) {
    console.error(opts.error);
    console.error('try: node tools/health-check.mjs --help');
    process.exitCode = 2;
    return;
  }
  JSON_MODE = opts.json;
  SITE = toSite(opts.site || process.env.HEALTH_SITE_URL || DEFAULT_SITE);
  const startedAt = new Date();
  log('WINTOOLS health-check · ' + startedAt.toISOString() + ' · site=' + SITE);
  log('');

  const checks = [];
  for (let i = 0; i < CHECKS.length; i++) {
    const def = CHECKS[i];
    let result;
    try {
      result = await runCheck(def);
    } catch (e) {
      result = {
        id: def.id,
        title: def.title,
        url: SITE + def.path,
        status: 'fail',
        httpStatus: null,
        contentType: '',
        attempts: 1,
        durationMs: 0,
        detail: '检查抛出异常：' + (e && e.message ? e.message : String(e)),
        problems: [],
      };
    }
    checks.push(result);
    log('[' + (i + 1) + '/' + CHECKS.length + '] ' + result.id.padEnd(24) + result.status.toUpperCase().padEnd(5) + fmtMs(result.durationMs).padStart(7) + '  ' + result.detail);
  }

  const durationMs = Date.now() - startedAt.getTime();
  const failures = checks.filter(function (c) { return c.status === 'fail'; });
  const report = {
    ok: failures.length === 0,
    site: SITE,
    startedAt: startedAt.toISOString(),
    durationMs: durationMs,
    totals: { total: checks.length, passed: checks.length - failures.length, failed: failures.length },
    failures: failures,
    checks: checks,
  };

  const issue = await handleIssue(report, opts);
  report.issue = issue;

  if (!JSON_MODE) {
    console.log('');
    console.log(new Array(79).join('─'));
    if (report.ok) {
      console.log('HEALTH PASS — ' + checks.length + '/' + checks.length + ' 项通过 · ' + fmtMs(durationMs));
    } else {
      console.log('HEALTH FAIL — ' + (checks.length - failures.length) + '/' + checks.length + ' 项通过 · ' + failures.length + ' 项失败 · ' + fmtMs(durationMs));
      for (const f of failures) console.log('  FAIL ' + f.id + '：' + f.detail);
    }
  } else {
    console.log(JSON.stringify({
      ok: report.ok,
      site: report.site,
      startedAt: report.startedAt,
      durationMs: report.durationMs,
      totals: report.totals,
      failedIds: failures.map(function (f) { return f.id; }),
      checks: report.checks,
      issue: issue,
    }, null, 2));
  }
  process.exitCode = report.ok ? 0 : 1;
}

main().catch(function (e) {
  console.error('health-check crashed:', e);
  process.exitCode = 2;
});
