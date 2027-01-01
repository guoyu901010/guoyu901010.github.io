#!/usr/bin/env node
/**
 * WINTOOLS download-count sync - GitHub Releases -> index.html
 * ===========================================================
 *
 * Sums the REAL download counts of every release asset of the five product
 * release repos and writes the totals into the page placeholders:
 *
 *   <span data-dl-count="cdrivecleaner">...</span>
 *   <span data-dl-count="net-diagnostic">...</span>
 *   <span data-dl-count="windows-health-manager">...</span>
 *   <span data-dl-count="netops">...</span>
 *   <span data-dl-count="file-recovery">...</span>
 *   <span data-dl-total>...</span>            (all products combined)
 *
 * Every matching span is rewritten (the anchors may appear more than once).
 * Counts are formatted as plain integers with en-US thousands separators
 * ("1,234"); the surrounding whitespace of a span is preserved. When a repo
 * returns no data at all the span is left untouched and a warning is printed.
 *
 * Data: GET /repos/guoyu901010/<repo>/releases?per_page=100 (Link pagination is
 * followed), then sum assets[].download_count over ALL releases, including
 * pre-releases and older versions - but ONLY for program assets (installers,
 * portable zips, exe/msi/msix). SHA256SUMS.txt, manifest.json, LICENSE and other
 * text/metadata files are excluded, so one install is not counted 2-3 times.
 * That is the lifetime download count the page advertises. No client-side telemetry is involved: this runs at build /
 * CI time only.
 *
 * Usage:
 *   node tools/sync-downloads.mjs                    # dry-run (default), read-only
 *   node tools/sync-downloads.mjs --write            # rewrite the page
 *   node tools/sync-downloads.mjs --check            # exit 1 when the page has drift
 *   node tools/sync-downloads.mjs --json             # machine-readable report on stdout
 *   node tools/sync-downloads.mjs --json verify/refresh-stats-report.json
 *   node tools/sync-downloads.mjs --offline verify/dl-offline.json
 *   node tools/sync-downloads.mjs --page verify/dl-fixture.html
 *
 * Exit codes: 0 = ok / no data (skipped), 1 = drift with --check, 2 = safe
 * abort (missing/duplicated anchor, malformed payload/bundle, non-retryable
 * API status). Nothing is written on exit 2 and nothing is written unless
 * --write is given.
 *
 * A GitHub API/network failure (fetch error, 401/403/429/5xx) is NOT fatal:
 * the run warns and exits 0 with the page untouched, so a rate-limited CI job
 * never blocks or half-writes the site (same policy as tools/sync-sha.mjs and
 * tools/sync-releases.mjs).
 *
 * Env: GITHUB_TOKEN / GH_TOKEN adds an Authorization header (avoids rate limits).
 */
import { readFileSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'guoyu901010';
const DEFAULT_API_ROOT = 'https://api.github.com';
const USER_AGENT = 'wintools-site-download-sync';

/* ------------------------------------------------------------------ *
 * Product configuration: the data-dl-count value in the page + repo.
 * ------------------------------------------------------------------ */
const PRODUCTS = [
  { id: 'cdrivecleaner', name: 'CDriveCleaner', repo: 'CDriveCleaner-releases' },
  { id: 'net-diagnostic', name: 'Net Diagnostic', repo: 'net-diagnostic-releases' },
  { id: 'windows-health-manager', name: 'Windows Health Manager', repo: 'windows-health-manager-releases' },
  { id: 'netops', name: 'NetOps', repo: 'NetOps' },
  { id: 'file-recovery', name: 'FileRecoveryTool', repo: 'FileRecoveryTool-releases' },
  { id: 'appdata-analyzer', name: 'AppData Analyzer', repo: 'appdata-analyzer' },
];

class SyncError extends Error {}
/* GitHub API unreachable / rate limited: skip instead of failing the run. */
class UpstreamUnavailable extends Error {}

/**
 * True for assets a person actually downloads to run the product (exe / msi /
 * msix / zip ...). False for checksum lists, manifests, licences and any
 * text/markdown/json/signature file.
 */
export function isProgramAsset(name) {
  const n = String(name || '').trim();
  if (!n) return false;
  if (/^(SHA256SUMS|SHA512SUMS|manifest|LICENSE|COPYING|NOTICE|README)(\.[a-z0-9]+)?$/i.test(n)) return false;
  if (/\.(txt|md|json|sig|asc|sha256|sha512|sbom|yml|yaml|xml|pem|cer)$/i.test(n)) return false;
  return true;
}

function fail(message) {
  throw new SyncError(message);
}
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errText = (e) => (e && e.message ? e.message : String(e));

/* ------------------------------ format ------------------------------- */

/** 1234 -> "1,234" (en-US grouping, no locale dependency). */
function fmtCount(n) {
  if (!Number.isSafeInteger(n) || n < 0) fail('internal: refusing to format a non-integer count: ' + n);
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* ------------------------------- args -------------------------------- */

function printHelp() {
  console.log(
    [
      'WINTOOLS download-count sync',
      '',
      '  node tools/sync-downloads.mjs [options]',
      '',
      'Options:',
      '  --write              rewrite the page in place',
      '  --check              exit 1 if the page download counts are stale',
      '  --page <path>        page file to operate on (default index.html)',
      '  --offline <path>     replay releases from a local JSON bundle',
      '                       ({"repos":{"<repo-slug>":[releases...]}})',
      '  --json [path]        emit a machine-readable report on stdout,',
      '                       or write it to <path> when given',
      '  --api-base <url>     GitHub API root (test hook; default ' + DEFAULT_API_ROOT + ')',
      '  --timeout <ms>       per-request timeout (default 15000)',
      '  --help               show this help',
      '',
      'Modes: dry-run (default), --write, --check.',
      'Env: GITHUB_TOKEN / GH_TOKEN (optional, raises GitHub API rate limits).',
      'Exit: 0 ok/skipped, 1 drift with --check, 2 safe abort (nothing written).',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const has = (f) => argv.includes(f);
  const opt = (f) => {
    const i = argv.indexOf(f);
    if (i < 0) return undefined;
    const next = argv[i + 1];
    return next !== undefined && !String(next).startsWith('--') ? next : undefined;
  };
  if (has('--help') || has('-h')) return { help: true };
  if (has('--write') && has('--check')) fail('use either --write or --check, not both');
  const jsonPresent = has('--json');
  const jsonPath = jsonPresent ? opt('--json') : undefined;
  const timeout = Number(opt('--timeout') || 15000);
  if (!Number.isFinite(timeout) || timeout <= 0) fail('invalid --timeout value');
  return {
    mode: has('--write') ? 'write' : has('--check') ? 'check' : 'dry-run',
    page: opt('--page') || 'index.html',
    offline: opt('--offline'),
    apiBase: String(opt('--api-base') || DEFAULT_API_ROOT).replace(/\/+$/, ''),
    timeout,
    jsonPresent,
    jsonPath: jsonPath ? resolve(ROOT, jsonPath) : undefined,
    jsonStdout: jsonPresent && !jsonPath,
  };
}

/* ------------------------------ network ------------------------------ */

function authHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return {
    'User-Agent': USER_AGENT,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  };
}

function nextPageUrl(linkHeader) {
  if (!linkHeader) return null;
  for (const part of String(linkHeader).split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?([a-z]+)"?/i.exec(part.trim());
    if (m && m[2].toLowerCase() === 'next') return m[1];
  }
  return null;
}

async function fetchReleases(opts, repo) {
  const headers = authHeaders();
  const out = [];
  const seen = new Set();
  let url = opts.apiBase + '/repos/' + OWNER + '/' + repo + '/releases?per_page=100';
  for (let page = 0; url && page < 10; page += 1) {
    if (seen.has(url)) fail(repo + ': GitHub API pagination loop detected');
    seen.add(url);
    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(opts.timeout) });
    } catch (e) {
      throw new UpstreamUnavailable(repo + ': network error (' + errText(e) + ')');
    }
    const status = res.status;
    if (status === 401 || status === 403 || status === 429 || status >= 500) {
      throw new UpstreamUnavailable(
        repo +
          ': GitHub API ' +
          status +
          ' ' +
          res.statusText +
          (process.env.GITHUB_TOKEN || process.env.GH_TOKEN ? '' : ' (set GITHUB_TOKEN to raise the rate limit)'),
      );
    }
    if (!res.ok) fail(repo + ': GitHub API ' + status + ' ' + res.statusText + ' — ' + url);
    let body;
    try {
      body = await res.json();
    } catch (e) {
      fail(repo + ': GitHub API payload is not valid JSON (' + errText(e) + ')');
    }
    if (!Array.isArray(body)) fail(repo + ': unexpected GitHub API payload (expected an array of releases)');
    out.push(...body);
    url = nextPageUrl(res.headers.get('link'));
  }
  return out;
}

function loadOffline(opts) {
  const file = resolve(ROOT, opts.offline);
  if (!existsSync(file)) fail('offline bundle not found: ' + opts.offline);
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail('offline bundle is not valid JSON: ' + opts.offline + ' (' + errText(e) + ')');
  }
  const repos = data && typeof data === 'object' && data.repos ? data.repos : data;
  if (!repos || typeof repos !== 'object' || Array.isArray(repos)) {
    fail('offline bundle has no repo map ({"repos":{"<repo>":[releases...]}})');
  }
  const map = new Map();
  for (const [key, value] of Object.entries(repos)) {
    if (!Array.isArray(value)) fail('offline bundle: "' + key + '" is not an array of releases');
    map.set(key, value);
  }
  return map;
}

/* --------------------------- count releases -------------------------- */

function countDown(products, repos, sourceLabel) {
  const results = new Map();
  const warnings = [];
  for (const p of products) {
    if (!repos.has(p.repo)) fail(sourceLabel + ': no release data for repo ' + p.repo);
    const releases = repos.get(p.repo);
    if (!Array.isArray(releases)) fail(sourceLabel + ': release data for ' + p.repo + ' is not an array');
    let downloads = 0;
    let assets = 0;
    releases.forEach((rel, ri) => {
      if (!rel || typeof rel !== 'object') fail(p.repo + ': malformed release #' + ri + ' in ' + sourceLabel);
      const list = Array.isArray(rel.assets) ? rel.assets : [];
      list.forEach((asset, ai) => {
        if (!asset || typeof asset !== 'object') {
          fail(p.repo + ': malformed asset #' + ai + ' in release ' + (rel.tag_name || ri));
        }
        const n = asset.download_count;
        if (n === undefined || n === null) {
          fail(
            p.repo +
              ': asset ' +
              String(asset.name || '#' + ai) +
              ' has no download_count in ' +
              sourceLabel,
          );
        }
        if (!Number.isSafeInteger(n) || n < 0) {
          fail(
            p.repo + ': invalid download_count for asset ' + String(asset.name || '#' + ai) + ': ' + JSON.stringify(n),
          );
        }
        // Only real program downloads count: checksum lists, manifests, licences and
        // other text/metadata files are fetched by verifiers and bots, not users.
        if (!isProgramAsset(asset.name)) return;
        downloads += n;
        assets += 1;
      });
    });
    const noData = releases.length === 0;
    if (noData) {
      warnings.push(p.name + ': repo ' + p.repo + ' returned no releases — existing count left unchanged');
    }
    results.set(p.id, {
      id: p.id,
      name: p.name,
      repo: p.repo,
      releases: releases.length,
      assets,
      downloads,
      noData,
    });
  }
  return { results, warnings };
}

/* ------------------------------- anchors ----------------------------- */

const TOTAL_SPAN_RE = /<span(?=[^>]*\bdata-dl-total(?=[\s/>]))[^>]*>[\s\S]*?<\/span>/g;

function countSpanRe(id) {
  // Attribute order is irrelevant; single or double quotes are accepted.
  return new RegExp('<span(?=[^>]*\\bdata-dl-count\\s*=\\s*["\']' + esc(id) + '["\'])[^>]*>[\\s\\S]*?<\\/span>', 'g');
}

/** Returns { spans: [...], totalSpans: [...] } for the given page text. */
function findAnchors(html, products) {
  const spans = new Map();
  const seen = new Set();
  for (const p of products) {
    const re = countSpanRe(p.id);
    const matches = [...html.matchAll(re)];
    if (matches.length === 0) fail('anchor: no <span data-dl-count="' + p.id + '"> found on the page');
    for (const m of matches) {
      const key = m.index + ':' + m[0].length;
      if (seen.has(key)) fail('anchor: duplicate span detected for ' + p.id + ' at offset ' + m.index);
      seen.add(key);
    }
    spans.set(p.id, matches);
  }
  const totalSpans = [...html.matchAll(TOTAL_SPAN_RE)];
  if (totalSpans.length === 0) fail('anchor: no <span data-dl-total> found on the page');
  return { spans, totalSpans };
}

/** Rewrite the inner text of a matched span, preserving surrounding whitespace. */
function rewriteSpan(match, value) {
  const open = match[0].indexOf('>');
  const close = match[0].length - '</span>'.length;
  const body = match[0].slice(open + 1, close);
  const lead = (body.match(/^\s*/) || [''])[0];
  const rest = body.slice(lead.length);
  const trail = (rest.match(/\s*$/) || [''])[0];
  return match[0].slice(0, open + 1) + lead + value + trail + '</span>';
}

/* ------------------------------- report ------------------------------ */

function buildPlan(html, products, results, warnings) {
  const anchors = findAnchors(html, products);
  const replacements = [];
  const byProduct = [];
  let matchedSpans = 0;
  let changedSpans = 0;
  let totalMatched = 0;
  let totalChanged = 0;

  for (const p of products) {
    const result = results.get(p.id);
    const matches = anchors.spans.get(p.id);
    matchedSpans += matches.length;
    let updated = 0;
    if (!result.noData) {
      const value = fmtCount(result.downloads);
      for (const m of matches) {
        const next = rewriteSpan(m, value);
        replacements.push({ start: m.index, end: m.index + m[0].length, text: next });
        if (next !== m[0]) updated += 1;
      }
    }
    changedSpans += updated;
    byProduct.push({
      id: p.id,
      name: p.name,
      repo: p.repo,
      releases: result.releases,
      assets: result.assets,
      downloads: result.noData ? null : result.downloads,
      noData: result.noData,
      spans: matches.length,
      updated,
    });
  }

  const withData = products.filter((p) => !results.get(p.id).noData);
  const missing = products.filter((p) => results.get(p.id).noData);
  const totalDownloads = withData.reduce((sum, p) => sum + results.get(p.id).downloads, 0);
  const totalValue = missing.length === 0 ? fmtCount(totalDownloads) : null;
  if (missing.length > 0) {
    warnings.push(
      'total span left unchanged because ' + missing.map((p) => p.name).join(', ') + ' returned no data',
    );
  }
  totalMatched = anchors.totalSpans.length;
  if (totalValue !== null) {
    for (const m of anchors.totalSpans) {
      const next = rewriteSpan(m, totalValue);
      replacements.push({ start: m.index, end: m.index + m[0].length, text: next });
      if (next !== m[0]) totalChanged += 1;
    }
  }

  replacements.sort((a, b) => b.start - a.start);
  let nextHtml = html;
  for (const r of replacements) {
    nextHtml = nextHtml.slice(0, r.start) + r.text + nextHtml.slice(r.end);
  }

  return {
    html: nextHtml,
    changed: nextHtml !== html,
    report: {
      products: byProduct,
      totals: {
        downloads: missing.length === 0 ? totalDownloads : null,
        productsWithData: withData.length,
        productsNoData: missing.map((p) => p.id),
      },
      spans: {
        matched: matchedSpans + totalMatched,
        changed: changedSpans + totalChanged,
        unchanged: matchedSpans + totalMatched - changedSpans - totalChanged,
        productSpans: matchedSpans,
        totalSpans: totalMatched,
        productSpansChanged: changedSpans,
        totalSpansChanged: totalChanged,
      },
    },
  };
}

/* ------------------------------ writing ------------------------------ */

/* Single in-memory render, then an atomic replace: a crash can never leave a
 * half-written index.html behind. */
function writeAtomic(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {}
    throw e;
  }
}

/* ------------------------------- main -------------------------------- */

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const t0 = Date.now();
  const log = opts.jsonStdout ? (...a) => console.error(...a) : (...a) => console.log(...a);
  const warn = (msg) => log('warn: ' + msg);

  const pagePath = resolve(ROOT, opts.page);
  if (!existsSync(pagePath)) fail('page not found: ' + opts.page);
  const pageIn = readFileSync(pagePath, 'utf8');
  if (!pageIn.length) fail('page is empty: ' + opts.page);

  // Anchors are validated before any network I/O so a broken page aborts fast.
  findAnchors(pageIn, PRODUCTS);
  if (opts.jsonPath && !existsSync(dirname(opts.jsonPath))) {
    fail('report directory not found: ' + dirname(opts.jsonPath));
  }

  let source;
  let repos;
  const warnings = [];
  try {
    if (opts.offline) {
      source = 'offline:' + opts.offline;
      repos = loadOffline(opts);
    } else {
      source = 'live:' + opts.apiBase;
      repos = new Map();
      for (const p of PRODUCTS) repos.set(p.repo, await fetchReleases(opts, p.repo));
    }
  } catch (e) {
    if (e instanceof UpstreamUnavailable) {
      warn(e.message);
      log(
        'skip: no download data available (GitHub API unreachable or rate limited); page left unchanged — set GITHUB_TOKEN to raise limits, or use --offline <bundle>',
      );
      return;
    }
    throw e;
  }

  const counted = countDown(PRODUCTS, repos, source);
  warnings.push(...counted.warnings);
  const plan = buildPlan(pageIn, PRODUCTS, counted.results, warnings);
  const drift = plan.report.spans.changed;
  const report = {
    tool: 'tools/sync-downloads.mjs',
    generatedAt: new Date().toISOString(),
    mode: opts.mode,
    page: opts.page,
    pageBytesIn: Buffer.byteLength(pageIn),
    pageBytesOut: Buffer.byteLength(plan.html),
    source,
    owner: OWNER,
    ...plan.report,
    changed: plan.changed,
    written: false,
    warnings,
    elapsedMs: Date.now() - t0,
  };

  if (opts.mode === 'write' && plan.changed) {
    writeAtomic(pagePath, plan.html);
    report.written = true;
  }

  log('WINTOOLS download sync - ' + opts.mode);
  log('page:   ' + pagePath);
  log('source: ' + source);
  for (const p of report.products) {
    log(
      '  ' +
        (p.name + '                              ').slice(0, 30) +
        (p.downloads === null ? '(no data)' : fmtCount(p.downloads) + ' downloads') +
        '  releases=' +
        p.releases +
        ' assets=' +
        p.assets +
        ' spans=' +
        p.spans +
        ' updates=' +
        p.updated,
    );
  }
  log(
    'total:  ' +
      (report.totals.downloads === null ? '(no data)' : fmtCount(report.totals.downloads) + ' downloads') +
      ' (' +
      report.totals.productsWithData +
      ' products)  spans=' +
      report.spans.matched +
      ' updates=' +
      report.spans.changed,
  );
  warnings.forEach(warn);

  if (opts.mode === 'check' && drift > 0) {
    console.error('DRIFT: ' + drift + ' download-count span(s) are stale');
    process.exitCode = 1;
  } else if (opts.mode === 'write' && drift === 0) {
    log('OK: page download counts already up to date (nothing written)');
  } else if (opts.mode === 'write') {
    log('wrote ' + report.pageBytesOut + ' bytes to ' + pagePath + ' (' + drift + ' span(s) updated)');
  } else if (drift > 0) {
    log('dry-run: ' + drift + ' span(s) would change; re-run with --write to apply');
  } else {
    log('OK: page download counts already up to date (0 drift, nothing written)');
  }
  log('done in ' + report.elapsedMs + ' ms');

  if (opts.jsonPath) {
    writeFileSync(opts.jsonPath, JSON.stringify(report, null, 2) + '\n');
    log('report: ' + opts.jsonPath);
  }
  if (opts.jsonStdout) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  }
}

main().catch((error) => {
  const message =
    error instanceof SyncError ? error.message : String((error && error.stack) || error);
  console.error('error: ' + message);
  process.exitCode = 2;
});
