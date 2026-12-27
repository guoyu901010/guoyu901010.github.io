#!/usr/bin/env node
/**
 * WINTOOLS release-fact sync - GitHub Releases -> index.html
 * =========================================================
 *
 * Rewrites every release-derived fact in the static page from the latest
 * PUBLISHED (non-draft, non-prerelease) release of each product repo:
 *   version labels, installer filenames, installer / headline sizes,
 *   download + release-page URLs, additional-asset rows, checksum-block
 *   asset names, JSON-LD SoftwareApplication entries and the spec table.
 *
 * It deliberately never touches SHA-256 hex values (tools/sync-sha.mjs owns
 * those) and never touches the English dictionary (var EN = { ... }); it only
 * rewrites ASCII / version-bearing tokens anchored by repo slug, asset-name
 * pattern and the visible version label. No line numbers are used.
 *
 * Usage:
 *   node tools/sync-releases.mjs                 # dry-run (default), read-only
 *   node tools/sync-releases.mjs --write         # rewrite the page
 *   node tools/sync-releases.mjs --check         # exit 1 when there is drift
 *   node tools/sync-releases.mjs --page verify/sync-fixture.html
 *   node tools/sync-releases.mjs --offline verify/sync-offline-real.json
 *   node tools/sync-releases.mjs --json verify/sync-report.json
 *
 * Exit codes: 0 = ok / no drift, 1 = drift with --check, 2 = safe abort
 * (missing/ambiguous anchor, API/asset error). Nothing is written on exit 2.
 *
 * Deploy order (tools/deploy.mjs):
 *   buildCss() -> syncReleases() -> syncSha() -> buildChangelog() -> sync()
 * sync-releases MUST run before sync-sha: sync-sha locates installers by the
 * filename currently in the page, so a renamed installer breaks its anchors
 * until this script has rewritten them.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'guoyu901010';
const API_ROOT = 'https://api.github.com';

/* ------------------------------------------------------------------ *
 * Product configuration: page ids + repo slug + asset name patterns.
 * Patterns are the anchors, not line numbers.
 * ------------------------------------------------------------------ */
const PRODUCTS = [
  {
    id: 'cdrivecleaner',
    name: 'CDriveCleaner',
    repo: 'CDriveCleaner-releases',
    installer: /^CDriveCleaner-Setup-.+\.exe$/i,
    headline: /^CDriveCleaner\.exe$/i,
    extras: [
      { key: 'portableExe', pattern: /^CDriveCleaner\.exe$/i },
      { key: 'zip', pattern: /^CDriveCleaner-.+-win-x64\.zip$/i },
      { key: 'sums', pattern: /^SHA256SUMS\.txt$/i, bytes: true },
    ],
  },
  {
    id: 'net-diagnostic',
    name: 'Net Diagnostic',
    repo: 'net-diagnostic-releases',
    installer: /^NetDiagnostic-.+-x64\.msi$/i,
    headline: /^net-diagnostic\.exe$/i,
    extras: [
      { key: 'portableExe', pattern: /^net-diagnostic\.exe$/i },
      { key: 'sums', pattern: /^SHA256SUMS\.txt$/i, bytes: true },
    ],
  },
  {
    id: 'windows-health-manager',
    name: 'Windows Health Manager',
    repo: 'windows-health-manager-releases',
    installer: /^WindowsHealthManager-Setup-.+\.exe$/i,
    headline: null,
    extras: [
      { key: 'portableZip', pattern: /^WindowsHealthManager-Portable-.+\.zip$/i },
    ],
  },
  {
    id: 'netops',
    name: 'NetOps',
    repo: 'NetOps',
    // NetOps publishes its installers as pre-releases (self-signed dev build);
    // publish the newest non-draft release even though it is flagged pre-release.
    acceptPrerelease: true,
    installer: /^NetOps-Setup\.exe$/i,
    headline: /^NetOps-v.+-win64\.zip$/i,
    extras: [
      { key: 'portableZip', pattern: /^NetOps-v.+-win64\.zip$/i },
      { key: 'sums', pattern: /^SHA256SUMS\.txt$/i, bytes: true },
    ],
  },
  {
    id: 'file-recovery',
    name: 'FileRecoveryTool',
    repo: 'FileRecoveryTool-releases',
    installer: /^FileRecoveryTool-.+-win-x64\.msi$/i,
    headline: /^FileRecoveryTool-.+-win-x64-portable\.zip$/i,
    extras: [
      { key: 'portableZip', pattern: /^FileRecoveryTool-.+-win-x64-portable\.zip$/i },
      { key: 'sums', pattern: /^SHA256SUMS\.txt$/i, bytes: true },
    ],
  },
  {
    id: 'appdata-analyzer',
    name: 'AppData Analyzer',
    repo: 'appdata-analyzer',
    downloadLabel: '下载程序',
    installer: /^AppDataAnalyzer\.exe$/i,
    headline: /^AppDataAnalyzer\.exe$/i,
    extras: [
      { key: 'sums', pattern: /^SHA256SUMS\.txt$/i, bytes: true },
    ],
  },
];

class SyncError extends Error {}
/* GitHub API unreachable / rate limited: skip instead of blocking a deploy. */
class UpstreamUnavailable extends Error {}
function fail(message) {
  throw new SyncError(message);
}
const esc = (s) => s.replace(/[.*+?^${()|[\]\\]/g, '\\$&');

/* ------------------------------- sizes ------------------------------- */

function trimZero(s) {
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}
function fmtMiB(bytes) {
  const mib = bytes / 1048576;
  return mib >= 10 ? mib.toFixed(1) : mib.toFixed(2);
}
function fmtCardMb(bytes) {
  const mib = bytes / 1048576;
  return mib >= 100 ? String(Math.round(mib)) : trimZero(mib.toFixed(1));
}
function fmtBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const kib = bytes / 1024;
  if (kib < 1024) return trimZero(kib.toFixed(1)) + ' KiB';
  return fmtMiB(bytes) + ' MiB';
}

/* ------------------------------- args -------------------------------- */

function printHelp() {
  console.log(
    [
      'WINTOOLS release sync',
      '',
      '  node tools/sync-releases.mjs [options]',
      '',
      'Options:',
      '  --dry-run            print planned changes only (default)',
      '  --write              rewrite the page in place',
      '  --check              exit 1 if the page has drift',
      '  --page <path>        page file to operate on (default index.html)',
      '  --offline <path>     read releases from a local JSON bundle instead of the API',
      '  --json <path>        write a machine-readable run report',
      '  --help               show this help',
      '',
      'Env: GITHUB_TOKEN / GH_TOKEN adds an Authorization header.',
    ].join('\n'),
  );
}

function parseArgs() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const opt = (f) => {
    const i = args.indexOf(f);
    if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
    return undefined;
  };
  if (has('--help') || has('-h')) {
    printHelp();
    return null;
  }
  if (has('--write') && has('--check')) fail('use either --write or --check, not both');
  return {
    mode: has('--write') ? 'write' : has('--check') ? 'check' : 'dry-run',
    page: opt('--page') || 'index.html',
    offline: opt('--offline'),
    jsonOut: opt('--json'),
  };
}

/* ---------------------------- release data --------------------------- */

async function loadReleases(opts) {
  if (opts.offline) {
    const file = resolve(ROOT, opts.offline);
    if (!existsSync(file)) fail('offline bundle not found: ' + opts.offline);
    let data;
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      fail('offline bundle is not valid JSON: ' + opts.offline + ' (' + e.message + ')');
    }
    const repos = data && typeof data.repos === 'object' && data.repos ? data.repos : data;
    if (!repos || typeof repos !== 'object') fail('offline bundle has no repo map');
    return { source: 'offline:' + opts.offline, repos };
  }
  const headers = {
    'User-Agent': 'wintools-site-release-sync',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = 'Bearer ' + token;
  const entries = await Promise.all(
    PRODUCTS.map(async (p) => {
      const url = API_ROOT + '/repos/' + OWNER + '/' + p.repo + '/releases?per_page=10';
      let res;
      try {
        res = await fetch(url, { headers });
      } catch (e) {
        throw new UpstreamUnavailable(p.repo + ': network error (' + e.message + ')');
      }
      if (!res.ok) {
        const message = p.repo + ': GitHub API ' + res.status + ' ' + res.statusText + ' (set GITHUB_TOKEN or use --offline)';
        if (res.status === 403 || res.status === 429 || res.status >= 500) throw new UpstreamUnavailable(message);
        fail(message);
      }
      const body = await res.json();
      if (!Array.isArray(body)) fail(p.repo + ': unexpected GitHub API payload');
      return [p.repo, body];
    }),
  );
  return { source: 'live:' + API_ROOT, repos: Object.fromEntries(entries) };
}

function buildFacts(products, repos) {
  const facts = [];
  for (const p of products) {
    const all = repos[p.repo];
    if (!Array.isArray(all)) fail('no release data for ' + p.repo);
    const published = all.filter(
      (r) => r && !r.draft && (!r.prerelease || p.acceptPrerelease) && typeof r.tag_name === 'string' && r.tag_name.length > 0,
    );
    if (!published.length) fail(p.repo + ': no published (non-draft, non-prerelease) release');
    const rel = published[0];
    const tag = rel.tag_name;
    if (!/^v?\d+(?:\.\d+){1,3}$/.test(tag)) fail(p.repo + ': unsupported release tag format: ' + tag);
    const version = tag.replace(/^v/i, '');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];

    const pick = (pattern, label, required) => {
      const hits = assets.filter((a) => a && typeof a.name === 'string' && pattern.test(a.name));
      if (hits.length > 1) {
        fail(p.repo + ': "' + label + '" pattern is ambiguous in ' + tag + ': ' + hits.map((h) => h.name).join(', '));
      }
      if (!hits.length) {
        if (required) fail(p.repo + ': no "' + label + '" asset in release ' + tag);
        return null;
      }
      const asset = hits[0];
      const size = Number(asset.size);
      if (!Number.isFinite(size) || size < 0) fail(p.repo + ': invalid size for asset ' + asset.name);
      return { name: asset.name, size };
    };

    const installer = pick(p.installer, 'main installer', true);
    const headline = p.headline ? pick(p.headline, 'headline artifact', true) : installer;
    const extras = p.extras.map((slot) => ({
      key: slot.key,
      bytes: Boolean(slot.bytes),
      asset: pick(slot.pattern, 'additional asset "' + slot.key + '"', false),
    }));

    facts.push({
      product: p,
      tag,
      version,
      publishedAt: rel.published_at || null,
      installer,
      headline,
      extras,
      installerUrl:
        'https://github.com/' + OWNER + '/' + p.repo + '/releases/download/' + tag + '/' + installer.name,
      releaseUrl: 'https://github.com/' + OWNER + '/' + p.repo + '/releases/tag/' + tag,
    });
  }
  return facts;
}

/* --------------------------- page facts ------------------------------ */

function cardSlice(p) {
  return (html) => {
    const marker = 'id="product-' + p.id + '"';
    const at = html.indexOf(marker);
    if (at < 0) fail('anchor: product card ' + p.id + ' not found');
    const start = html.lastIndexOf('<article', at);
    const close = html.indexOf('</article>', at);
    if (start < 0 || close < 0) fail('anchor: card boundaries for ' + p.id + ' not found');
    return { start, end: close + '</article>'.length };
  };
}

function dlRowSlice(p) {
  return (html) => {
    const marker = 'id="dl-' + p.id + '"';
    const at = html.indexOf(marker);
    if (at < 0) fail('anchor: downloads row #dl-' + p.id + ' not found');
    const start = html.lastIndexOf('<div', at);
    if (start < 0) fail('anchor: downloads row #dl-' + p.id + ' has no opening <div>');
    const searchFrom = at + marker.length;
    const ends = [];
    const nextRow = html.indexOf('class="dl-row', searchFrom);
    if (nextRow >= 0) ends.push(html.lastIndexOf('<div', nextRow));
    const dlExt = html.indexOf('<div class="dl-ext"', searchFrom);
    if (dlExt >= 0) ends.push(dlExt);
    const end = ends.length ? Math.min.apply(null, ends) : html.length;
    if (end <= start) fail('anchor: downloads row #dl-' + p.id + ' boundaries are invalid');
    return { start, end };
  };
}

function readPageFacts(html, products) {
  const facts = {};
  for (const p of products) {
    const hero = new RegExp(
      '<a class="hero-index-row" href="#dl-' +
        esc(p.id) +
        '"><span>' +
        esc(p.name) +
        '</span><span class="hi-meta">v([0-9][^ <]*) · ([0-9.]+) MB</span>',
      'g',
    );
    const hits = [...html.matchAll(hero)];
    if (hits.length !== 1) {
      fail('anchor: hero release row for ' + p.name + ' matched ' + hits.length + ' time(s), expected 1');
    }
    const slice = cardSlice(p)(html);
    const card = html.slice(slice.start, slice.end);
    const inst = /<div class="font-mono text-\[10px\] text-manual-ink\/55 mt-3 truncate" title="([^"]*)">[^<]*<\/div>/.exec(card);
    if (!inst) fail('anchor: card installer filename for ' + p.name + ' not found');
    facts[p.id] = { version: hits[0][1], headline: hits[0][2], installer: inst[1] };
  }
  return facts;
}

/* --------------------------- transform state ------------------------- */

const state = {
  changes: [],
  checks: [],
  warnings: [],
  keptRows: [],
  keptShaLines: [],
  renames: [],
  oldTokens: new Set(),
};

function rewriteOnce(html, label, field, productId, re, build) {
  let count = 0;
  let before = null;
  let after = null;
  const out = html.replace(re, (...args) => {
    const groups = args.slice(0, -2);
    count += 1;
    if (count > 1) return groups[0];
    before = groups[0];
    after = build(groups);
    return after;
  });
  if (count !== 1) fail('anchor missing or duplicated (' + count + ' match(es), expected 1): ' + label);
  state.checks.push({ product: productId || 'shared', field });
  if (before !== after) state.changes.push({ product: productId || 'shared', field, before, after });
  return out;
}

function rewriteInBlock(html, slice, label, field, productId, re, build) {
  const { start, end } = slice(html);
  const block = html.slice(start, end);
  const next = rewriteOnce(block, label, field, productId, re, build);
  return html.slice(0, start) + next + html.slice(end);
}

function productByRepo(products, repo) {
  const p = products.find((x) => x.repo === repo);
  if (!p) fail('unknown repo slug in page URL: ' + repo);
  return p;
}

function repoFromUrl(url) {
  const m = /github\.com\/guoyu901010\/([^/]+)\/releases\//.exec(url);
  return m ? m[1] : null;
}

function assetNameFromHref(href) {
  const m = /\/releases\/download\/[^/]+\/([^/?#]+)$/.exec(href);
  if (!m) fail('cannot parse asset filename from URL: ' + href);
  return m[1];
}

function replaceExact(text, oldValue, newValue, what) {
  const at = text.indexOf(oldValue);
  if (at < 0) fail('internal: cannot locate ' + what + ' while rewriting additional-asset row');
  return text.slice(0, at) + newValue + text.slice(at + oldValue.length);
}

/* ------------------------ structured rewrites ------------------------ */

function syncProduct(html, fact) {
  const p = fact.product;
  const version = fact.version;
  const inst = fact.installer;
  const headline = fact.headline;
  const instUrl = fact.installerUrl;
  const tagUrl = fact.releaseUrl;
  const card = cardSlice(p);
  const dl = dlRowSlice(p);

  html = rewriteOnce(
    html,
    p.name + ' JSON-LD SoftwareApplication',
    'json-ld',
    p.id,
    new RegExp(
      '(\\{"@type":"SoftwareApplication","name":"' +
        esc(p.name) +
        '","softwareVersion":")[^"]*("(?:[^}]*?)"downloadUrl":")[^"]*(")',
      'g',
    ),
    (g) => g[1] + version + g[2] + instUrl + g[3],
  );

  html = rewriteOnce(
    html,
    p.name + ' hero release row',
    'hero',
    p.id,
    new RegExp(
      '(<a class="hero-index-row" href="#dl-' +
        esc(p.id) +
        '"><span>' +
        esc(p.name) +
        '</span><span class="hi-meta">)v[0-9][^ <]*( · )[0-9.]+( MB</span>)',
      'g',
    ),
    (g) => g[1] + 'v' + version + g[2] + fmtMiB(headline.size) + g[3],
  );

  html = rewriteInBlock(
    html,
    card,
    p.name + ' card version',
    'card.version',
    p.id,
    /(<dt class="text-manual-ink\/60">版本<\/dt>\s*<dd class="text-manual-ink font-medium">)[^<]*(<\/dd>)/g,
    (g) => g[1] + 'v' + version + g[2],
  );
  html = rewriteInBlock(
    html,
    card,
    p.name + ' card weight size',
    'card.weightSize',
    p.id,
    /(<dt class="text-manual-ink\/60">权重体积<\/dt>\s*<dd class="text-manual-ink font-medium">)[0-9.]+( MB<\/dd>)/g,
    (g) => g[1] + fmtMiB(headline.size) + g[2],
  );
  html = rewriteInBlock(
    html,
    card,
    p.name + ' card installer filename',
    'card.installerName',
    p.id,
    /(<div class="font-mono text-\[10px\] text-manual-ink\/55 mt-3 truncate" title=")[^"]*(">)[^<]*(<\/div>)/g,
    (g) => g[1] + inst.name + g[2] + inst.name + g[3],
  );
  html = rewriteInBlock(
    html,
    card,
    p.name + ' card download button',
    'card.downloadHref',
    p.id,
    /(<a class="[^"]*solid-box[^"]*" href=")[^"]*("[^>]*>\s*<span>)([^<]*?)(<\/span>\s*<span class="text-\[10px\] opacity-70">)([A-Z]+ · )[0-9.]+( MB<\/span>)/g,
    (g) => g[1] + instUrl + g[2] + g[3] + g[4] + g[5] + fmtCardMb(inst.size) + g[6],
  );
  html = rewriteInBlock(
    html,
    card,
    p.name + ' card release-page link',
    'card.releaseHref',
    p.id,
    /(<a class="mt-2 inline-flex[^"]*" href=")[^"]*("[^>]*>\s*<span>发布页 \/ SHA-256<\/span>)/g,
    (g) => g[1] + tagUrl + g[2],
  );

  html = rewriteInBlock(
    html,
    dl,
    p.name + ' downloads version label',
    'downloads.version',
    p.id,
    /(<span class="font-mono text-\[10px\] font-medium text-manual-ink\/50">)v[0-9][^ <]*( · )([^<]*)(<\/span>)/g,
    (g) => g[1] + 'v' + version + g[2] + g[3] + g[4],
  );
  html = rewriteInBlock(
    html,
    dl,
    p.name + ' downloads installer file + size',
    'downloads.installer',
    p.id,
    /(<span class="text-manual-ink\/80">)[^<]*(<\/span><br><span>)([A-Z]+ · )[0-9.]+( MiB · [^<]*<\/span>)/g,
    (g) => g[1] + inst.name + g[2] + g[3] + fmtMiB(inst.size) + g[4],
  );
  html = rewriteInBlock(
    html,
    dl,
    p.name + ' downloads installer href',
    'downloads.downloadHref',
    p.id,
    /(<a class="inline-flex items-center gap-2 px-3 py-2 bg-manual-ink[^"]*" href=")[^"]*(")/g,
    (g) => g[1] + instUrl + g[2],
  );
  html = rewriteInBlock(
    html,
    dl,
    p.name + ' downloads release-page href',
    'downloads.releaseHref',
    p.id,
    /(<a class="font-mono text-\[10px\] text-manual-ink\/55 hover:text-primary underline underline-offset-2" href=")[^"]*("[^>]*>发布页 \/ 校验值<\/a>)/g,
    (g) => g[1] + tagUrl + g[2],
  );

  return html;
}

/* --------------------- additional-distribution rows ------------------- */

function syncExtras(html, fact) {
  const p = fact.product;
  const rowRe =
    /<a class="flex items-baseline[^"]*" href="([^"]*)"[^>]*>\s*<span class="truncate min-w-0">([^<]*)<\/span>\s*<span class="shrink-0 text-manual-ink\/50">([^<]*)<\/span>\s*<\/a>/g;
  const rows = [];
  let m;
  while ((m = rowRe.exec(html))) {
    rows.push({ index: m.index, text: m[0], href: m[1], label: m[2], size: m[3] });
  }
  if (!rows.length) fail('anchor: additional-asset rows not found');

  const updates = [];
  for (const slot of p.extras) {
    const slotFact = fact.extras.find((e) => e.key === slot.key);
    if (!slotFact) fail('internal: extra slot not resolved: ' + slot.key);
    const hits = rows.filter((r) => repoFromUrl(r.href) === p.repo && slot.pattern.test(assetNameFromHref(r.href)));
    if (hits.length === 0) {
      fail('anchor: additional-asset row for ' + p.name + ' / ' + slot.key + ' not found');
    }
    if (hits.length > 1) {
      fail('anchor: additional-asset row for ' + p.name + ' / ' + slot.key + ' is ambiguous (' + hits.length + ')');
    }
    const row = hits[0];
    const oldName = assetNameFromHref(row.href);
    const suffix = row.label.startsWith(oldName) ? row.label.slice(oldName.length) : row.label;
    const field = 'extras.' + slot.key;
    state.checks.push({ product: p.id, field });

    const asset = slotFact.asset;
    if (!asset) {
      state.warnings.push(
        p.name +
          ': release ' +
          fact.tag +
          ' has no "' +
          slot.key +
          '" asset - kept existing row unchanged (' +
          row.label +
          ')',
      );
      state.keptRows.push(row.text);
      state.oldTokens.add(oldName);
      continue;
    }

    const newLabel = asset.name + suffix;
    const newSize = slot.bytes ? fmtBytes(asset.size) : fmtMiB(asset.size) + ' MiB';
    const newHref =
      'https://github.com/' + OWNER + '/' + p.repo + '/releases/download/' + fact.tag + '/' + asset.name;

    let after = row.text;
    after = replaceExact(after, row.href, newHref, 'asset href');
    after = replaceExact(after, row.label, newLabel, 'asset label');
    after = replaceExact(after, row.size, newSize, 'asset size');

    if (after !== row.text) {
      updates.push({ index: row.index, text: after, original: row.text.length });
      state.changes.push({ product: p.id, field, before: row.text, after });
    }
    if (newLabel !== row.label) {
      state.renames.push({ product: p.id, key: slot.key, oldName, newName: asset.name });
      state.oldTokens.add(oldName);
    }
  }

  updates.sort((a, b) => b.index - a.index);
  for (const u of updates) {
    html = html.slice(0, u.index) + u.text + html.slice(u.index + u.original);
  }
  return html;
}

/* ----------------------- checksum asset labels ----------------------- */

function shaBlock(html) {
  const marker = 'SHA-256 · ALL ADDITIONAL ASSETS';
  const markerAt = html.indexOf(marker);
  if (markerAt < 0) fail('anchor: additional-asset checksum block not found');
  const codeOpen = html.indexOf('<code', markerAt);
  if (codeOpen < 0) fail('anchor: checksum block <code> not found');
  const bodyStart = html.indexOf('>', codeOpen) + 1;
  const bodyEnd = html.indexOf('</code>', bodyStart);
  if (bodyEnd < 0) fail('anchor: checksum block is not closed');
  return { start: bodyStart, end: bodyEnd };
}

function syncShaLabels(html) {
  const block = shaBlock(html);
  let body = html.slice(block.start, block.end);
  state.checks.push({ product: 'shared', field: 'checksum.block' });
  const lines = body.split('\n');

  for (const r of state.renames) {
    const lineRe = new RegExp('^([ \\t]*)' + esc(r.oldName) + '(?=\\s+[a-f0-9]{64}$)');
    let matched = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const next = lines[i].replace(lineRe, '$1' + r.newName);
      if (next !== lines[i]) {
        matched += 1;
        state.checks.push({ product: r.product, field: 'checksum.' + r.key });
        state.changes.push({ product: r.product, field: 'checksum.' + r.key, before: lines[i], after: next });
        lines[i] = next;
      }
    }
    if (matched === 0) {
      state.warnings.push(
        'checksum block has no line for ' + r.oldName + ' (it will not be refreshed until sync-sha sees the new name)',
      );
    }
    if (matched > 1) fail('checksum block contains duplicate label lines for ' + r.oldName);
  }

  for (const kept of state.keptRows) {
    const labelMatch = /<span class="truncate min-w-0">([^<]*)<\/span>/.exec(kept);
    if (!labelMatch) continue;
    const name = labelMatch[1].split(' · ')[0];
    for (const line of lines) {
      if (new RegExp('^[ \\t]*' + esc(name) + '(?=\\s+[a-f0-9]{64}$)').test(line)) {
        state.keptShaLines.push(line);
        state.warnings.push('checksum line for kept asset left unchanged: ' + line.trim().split(/\s+/)[0]);
      }
    }
  }

  body = lines.join('\n');
  return html.slice(0, block.start) + body + html.slice(block.end);
}

/* ---------------------------- spec table ----------------------------- */

function specRow(html, key) {
  const cell = '<td class="p-4 text-manual-ink/70">' + key + '</td>';
  const at = html.indexOf(cell);
  if (at < 0) fail('anchor: spec table row "' + key + '" not found');
  const start = html.lastIndexOf('<tr>', at);
  const end = html.indexOf('</tr>', at);
  if (start < 0 || end < 0) fail('anchor: spec table row "' + key + '" boundaries not found');
  return { start, end: end + '</tr>'.length };
}

function syncSpecTable(html, facts) {
  // One product cell per entry in PRODUCTS (page order must match). Rows are
  // regenerated from the release facts instead of being regex-patched per
  // product, so adding a product only needs its column cells in the page.
  const rewriteRow = (input, key, field, buildCell) => {
    const { start, end } = specRow(input, key);
    const row = input.slice(start, end);
    const cells = [...row.matchAll(/<td class="p-4 hairline-l">([\s\S]*?)<\/td>/g)];
    if (cells.length !== facts.length) {
      fail('anchor: spec table row "' + key + '" has ' + cells.length + ' product cell(s), expected ' + facts.length);
    }
    state.checks.push({ product: 'shared', field });
    let out = '';
    let cursor = 0;
    cells.forEach((m, i) => {
      out += row.slice(cursor, m.index) + '<td class="p-4 hairline-l">' + buildCell(facts[i], m[1]) + '</td>';
      cursor = m.index + m[0].length;
    });
    out += row.slice(cursor);
    if (out !== row) state.changes.push({ product: 'shared', field, before: row, after: out });
    return input.slice(0, start) + out + input.slice(end);
  };

  html = rewriteRow(html, '版本', 'spec.version', (f) => 'v' + f.version);
  html = rewriteRow(html, '占用', 'spec.occupancy', (f) => fmtMiB(f.headline.size) + ' MB');
  html = rewriteRow(
    html,
    '安装包',
    'spec.installer',
    (f) => f.installer.name + '<br><span class="text-manual-ink/50">' + fmtMiB(f.installer.size) + ' MiB</span>',
  );
  html = rewriteRow(
    html,
    '下载',
    'spec.downloadHref',
    (f) =>
    '<a class="text-primary hover:underline" href="' + f.installerUrl + '" target="_blank" rel="noopener noreferrer">' + (f.product.downloadLabel || '下载安装包') + ' ↗</a>',
  );
  return html;
}

/* ----------------------- SHA-256 guide code samples ------------------- */
// The "how to verify" section shows three copy-paste commands that embed the
// CDriveCleaner installer filename. Without rewriting them here they would go
// stale on the next release (the sync-test leftover guard catches exactly this).
function syncShaGuide(html, facts) {
  const cd = facts.find((f) => f.product.id === 'cdrivecleaner');
  if (!cd) return html;
  for (const id of ['sha-cmd-ps', 'sha-cmd-ps-eq', 'sha-cmd-cer']) {
    const re = new RegExp('(<code id="' + id + '">)([\\s\\S]*?)(</code>)');
    const m = re.exec(html);
    if (!m) fail('anchor: sha guide code #' + id + ' not found');
    const field = 'sha-guide.' + id;
    state.checks.push({ product: 'shared', field });
    const next = m[2].replace(/CDriveCleaner-Setup-[^\s\\"]+\.exe/g, () => cd.installer.name);
    if (next !== m[2]) {
      const after = m[1] + next + m[3];
      state.changes.push({ product: 'shared', field, before: m[0], after });
      html = html.slice(0, m.index) + after + html.slice(m.index + m[0].length);
    }
  }
  return html;
}

/* --------------------------- leftover guard -------------------------- */

function enRange(html) {
  const start = html.indexOf('var EN = {');
  const end = html.indexOf('var ATTR_EN = {');
  if (start < 0 || end <= start) fail('anchor: English dictionary region not found');
  return { start, end };
}

function lineNumberAt(html, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < html.length; i += 1) if (html.charCodeAt(i) === 10) line += 1;
  return line;
}

function occurrenceInside(html, idx, snippets) {
  for (const s of snippets) {
    let p = 0;
    while ((p = html.indexOf(s, p)) >= 0) {
      if (idx >= p && idx < p + s.length) return true;
      p += 1;
    }
  }
  return false;
}

function scanLeftovers(html, facts, oldFacts) {
  const en = enRange(html);
  const allowed = state.keptRows.concat(state.keptShaLines);
  const tokens = new Set();

  for (const fact of facts) {
    const old = oldFacts[fact.product.id];
    if (!old) fail('internal: missing page facts for ' + fact.product.id);
    if (old.version !== fact.version) {
      if (fact.version.includes(old.version) || old.version.includes(fact.version)) {
        state.warnings.push(
          'leftover scan skipped for version ' + old.version + ' (ambiguous substring of ' + fact.version + ')',
        );
      } else {
        tokens.add(old.version);
      }
    }
    if (old.installer && old.installer !== fact.installer.name) tokens.add(old.installer);
  }
  for (const t of state.oldTokens) if (t) tokens.add(t);

  const unexpected = [];
  for (const token of tokens) {
    let at = 0;
    while ((at = html.indexOf(token, at)) >= 0) {
      if (at < en.start || at >= en.end) {
        if (!occurrenceInside(html, at, allowed)) {
          const ctx = html.slice(Math.max(0, at - 60), at + token.length + 60).replace(/\s+/g, ' ');
          unexpected.push('line ' + lineNumberAt(html, at) + ': ...' + ctx + '...');
        }
      }
      at += token.length;
    }
  }
  if (unexpected.length) {
    fail(
      'anchor gap: stale release facts remain outside the covered anchors (' +
        unexpected.length +
        ' occurrence(s)):\n  ' +
        unexpected.slice(0, 8).join('\n  '),
    );
  }

  const enStale = [];
  for (const token of tokens) {
    let at = 0;
    let count = 0;
    let firstLine = 0;
    while ((at = html.indexOf(token, at)) >= 0) {
      if (at >= en.start && at < en.end) {
        count += 1;
        if (!firstLine) firstLine = lineNumberAt(html, at);
      }
      at += token.length;
    }
    if (count) {
      enStale.push({ token, occurrences: count, firstLine });
      state.warnings.push(
        'English dictionary still contains "' +
          token +
          '" (' +
          count +
          'x, first at line ' +
          firstLine +
          '); not modified by policy',
      );
    }
  }
  return enStale;
}

/* ------------------------------ report ------------------------------- */

function categoryOf(field) {
  if (field.startsWith('json-ld')) return 'json-ld';
  if (field === 'hero') return 'hero';
  if (field.startsWith('card.')) return 'card';
  if (field.startsWith('downloads.')) return 'downloads';
  if (field.startsWith('extras.')) return 'extra-assets';
  if (field.startsWith('checksum.')) return 'checksum-labels';
  if (field.startsWith('spec.')) return 'spec-table';
  return 'other';
}

function categoryCounts(entries) {
  const out = {};
  for (const e of entries) {
    const c = categoryOf(e.field);
    out[c] = (out[c] || 0) + 1;
  }
  return out;
}

function snippet(text, max) {
  const value = String(text).replace(/\s+/g, ' ');
  return value.length <= max ? value : value.slice(0, max) + '...';
}

/* ------------------------------- main -------------------------------- */

async function main() {
  const opts = parseArgs();
  if (!opts) return;
  const pagePath = resolve(ROOT, opts.page);
  if (!existsSync(pagePath)) fail('page not found: ' + opts.page);
  const pageIn = readFileSync(pagePath, 'utf8');
  if (!pageIn.length) fail('page is empty: ' + opts.page);

  const oldFacts = readPageFacts(pageIn, PRODUCTS);
  let loaded;
  try {
    loaded = await loadReleases(opts);
  } catch (e) {
    if (e instanceof UpstreamUnavailable) {
      console.warn('skip: ' + e.message);
      console.warn('release sync skipped (GitHub API unavailable or rate limited); page left unchanged — set GITHUB_TOKEN to raise limits, or use --offline <bundle>');
      return;
    }
    throw e;
  }
  const facts = buildFacts(PRODUCTS, loaded.repos);

  let html = pageIn;
  for (const fact of facts) {
    const old = oldFacts[fact.product.id];
    if (old.version !== fact.version) {
      state.warnings.push(
        fact.product.name +
          ': page advertises v' +
          old.version +
          ' but latest published release is ' +
          fact.tag +
          ' - page will be updated',
      );
    }
    html = syncProduct(html, fact);
    html = syncExtras(html, fact);
  }
  html = syncShaGuide(html, facts);
  html = syncShaLabels(html);
  html = syncSpecTable(html, facts);
  const enStale = scanLeftovers(html, facts, oldFacts);

  const drift = state.changes.length;
  const anchors = state.checks.length;
  const report = {
    tool: 'tools/sync-releases.mjs',
    generatedAt: new Date().toISOString(),
    mode: opts.mode,
    page: opts.page,
    pageBytesIn: Buffer.byteLength(pageIn),
    pageBytesOut: Buffer.byteLength(html),
    source: loaded.source,
    products: facts.map((f) => ({
      id: f.product.id,
      repo: f.product.repo,
      tag: f.tag,
      version: f.version,
      publishedAt: f.publishedAt,
      installer: f.installer,
      headline: f.headline,
      extras: f.extras.map((e) => ({ key: e.key, asset: e.asset })),
      pageVersionBefore: oldFacts[f.product.id].version,
      pageInstallerBefore: oldFacts[f.product.id].installer,
    })),
    anchors: { total: anchors, byCategory: categoryCounts(state.checks) },
    drift,
    changedByCategory: categoryCounts(state.changes),
    changes: state.changes,
    warnings: state.warnings,
    enDictStale: enStale,
  };

  if (opts.jsonOut) {
    const outPath = resolve(ROOT, opts.jsonOut);
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  }

  console.log('WINTOOLS release sync - ' + opts.mode);
  console.log('page:   ' + pagePath);
  console.log('source: ' + loaded.source);
  for (const f of facts) {
    console.log(
      '  ' +
        (f.product.name + '                        ').slice(0, 23) +
        'v' +
        f.version +
        '  installer ' +
        f.installer.name +
        ' (' +
        fmtMiB(f.installer.size) +
        ' MiB)',
    );
  }
  console.log('anchors: ' + anchors + ' checked ' + JSON.stringify(categoryCounts(state.checks)));
  console.log('drift:   ' + drift + ' change(s)');
  for (const c of state.changes) {
    console.log('  - [' + c.product + '] ' + c.field + ': ' + snippet(c.before, 110) + ' -> ' + snippet(c.after, 110));
  }
  for (const w of state.warnings) console.log('warn: ' + w);

  if (drift === 0) {
    console.log('OK: page already matches the latest published GitHub releases (0 drift, nothing written)');
  } else if (opts.mode === 'write') {
    writeFileSync(pagePath, html);
    console.log(
      'wrote ' +
        Buffer.byteLength(html) +
        ' bytes to ' +
        pagePath +
        ' (' +
        drift +
        ' release field(s) synced); run tools/sync-sha.mjs next',
    );
  } else if (opts.mode === 'check') {
    console.error('DRIFT: ' + drift + ' release field(s) are stale');
    process.exitCode = 1;
  } else {
    console.log('dry-run: ' + drift + ' change(s) pending; re-run with --write to apply');
  }
}

main().catch((error) => {
  const message = error instanceof SyncError ? error.message : String((error && error.stack) || error);
  console.error('error: ' + message);
  process.exitCode = 2;
});
