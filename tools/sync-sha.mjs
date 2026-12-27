#!/usr/bin/env node
/**
 * Refresh SHA-256 values in index.html from the GitHub Releases API.
 *
 * Usage:
 *   node tools/sync-sha.mjs           # rewrite index.html in place
 *   node tools/sync-sha.mjs --check   # exit 1 if any checksum is stale
 *
 * Only published (non-draft, non-prerelease) releases are considered.
 * Asset digests are SHA-256 values supplied by GitHub ("sha256:...").
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(ROOT, 'index.html');
const checkOnly = process.argv.includes('--check');
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const UA = {
  'User-Agent': 'wintools-site-sha-sync',
  Accept: 'application/vnd.github+json',
  ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}),
};

/** repo slug + the installer asset pattern for each product (version-agnostic on purpose:
 *  tools/sync-releases.mjs runs first and rewrites page version/filenames to the latest release). */
const REPOS = [
  { repo: 'CDriveCleaner-releases', label: 'CDriveCleaner', installerRe: /^CDriveCleaner-Setup-.*\.exe$/ },
  { repo: 'net-diagnostic-releases', label: 'Net Diagnostic', installerRe: /^NetDiagnostic-.*-x64\.msi$/ },
  { repo: 'windows-health-manager-releases', label: 'Windows Health Manager', installerRe: /^WindowsHealthManager-Setup-.*\.exe$/ },
  { repo: 'NetOps', label: 'NetOps', allowPrerelease: true, installerRe: /^NetOps-Setup\.exe$/ },
  { repo: 'FileRecoveryTool-releases', label: 'FileRecoveryTool', installerRe: /^FileRecoveryTool-.*-win-x64\.msi$/ },
  { repo: 'appdata-analyzer', label: 'AppData Analyzer', installerRe: /^AppDataAnalyzer\.exe$/ },
];

async function api(url) {
  let res;
  try {
    res = await fetch(url, { headers: UA });
  } catch (e) {
    throw new Error('network error: ' + (e && e.message ? e.message : String(e)) + ' — ' + url);
  }
  if (res.status === 401 || res.status === 403) {
    const hints = [res.status === 401 ? 'unauthorized' : 'forbidden'];
    if (res.headers.get('x-ratelimit-remaining') === '0') hints.push('GitHub API rate limit exhausted (resets at ' + (res.headers.get('x-ratelimit-reset') || '?') + ')');
    if (!TOKEN) hints.push('set GITHUB_TOKEN (read-only token is enough) to raise the limit and authenticate');
    throw new Error('GitHub API ' + res.status + ' — ' + hints.join('; ') + ' — ' + url);
  }
  if (!res.ok) throw new Error('GitHub API ' + res.status + ' ' + res.statusText + ' — ' + url);
  return res.json();
}

const byName = new Map();
const sumsByLabel = new Map();
const warnings = [];

const resolved = new Map();
for (const entry of REPOS) {
  let releases;
  try {
    releases = await api('https://api.github.com/repos/guoyu901010/' + entry.repo + '/releases?per_page=10');
  } catch (e) {
    warnings.push('release lookup failed for ' + entry.repo + ': ' + (e && e.message ? e.message : String(e)));
    continue;
  }
  const published = releases.filter((r) => !r.draft && (!r.prerelease || entry.allowPrerelease));
  const rel = published[0];
  if (!rel) { warnings.push('no published release for ' + entry.repo); continue; }
  const installer = (rel.assets || []).find((a) => entry.installerRe.test(a.name));
  if (!installer) {
    warnings.push('no installer matching ' + entry.installerRe + ' in ' + entry.repo + ' ' + rel.tag_name);
  } else {
    resolved.set(entry.label, installer.name);
  }
  for (const asset of rel.assets || []) {
    if (!asset.digest || !asset.digest.startsWith('sha256:')) continue;
    const hex = asset.digest.slice(7);
    if (asset.name === 'SHA256SUMS.txt') sumsByLabel.set(entry.label, hex);
    else byName.set(asset.name, hex);
  }
}

if (byName.size === 0 && sumsByLabel.size === 0) {
  warnings.forEach((w) => console.warn('warn: ' + w));
  console.warn('skip: no release digests available (GitHub API unreachable or rate limited) — checksum verification skipped' + (TOKEN ? '' : ' (tip: set GITHUB_TOKEN to raise API limits)'));
  process.exit(0);
}

let html = readFileSync(FILE, 'utf8');
const before = html;
let updates = 0;

for (const entry of REPOS) {
  const installer = resolved.get(entry.label);
  if (!installer) continue;
  const hex = byName.get(installer);
  if (!hex) { warnings.push('no digest for ' + installer); continue; }
  const filename = installer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(<span class="text-manual-ink/80">' + filename + '</span>[\\s\\S]{0,900}?<code[^>]*>)([a-f0-9]{64})(</code>)');
  if (!re.test(html)) { warnings.push('main installer block not found: ' + installer); continue; }
  html = html.replace(re, (all, head, oldHex, tail) => {
    if (oldHex === hex) return all;
    updates += 1;
    return head + hex + tail;
  });
}

// additional distributions block: "filename (label)  <sha256>" lines
html = html.replace(/(SHA-256 · ALL ADDITIONAL ASSETS[\s\S]*?<code[^>]*>)([\s\S]*?)(<\/code>)/, (all, open, body, close) => {
  const next = body.split('\n').map((line) => {
    const m = line.match(/^(.*?)\s+([a-f0-9]{64})$/);
    if (!m) return line;
    const label = m[1].trim();
    const oldHex = m[2];
    const sums = label.match(/^SHA256SUMS\.txt \((.+?)\)$/);
    const hex = sums ? sumsByLabel.get(sums[1]) : byName.get(label);
    if (!hex || hex === oldHex) return line;
    updates += 1;
    return line.slice(0, line.length - 64) + hex;
  }).join('\n');
  return open + next + close;
});

if (updates > 0) {
  if (checkOnly) {
    console.error('stale checksums: ' + updates + ' value(s) differ from GitHub Releases');
    process.exit(1);
  }
  writeFileSync(FILE, html);
}
warnings.forEach((w) => console.warn('warn: ' + w));
console.log((updates ? 'synced ' : 'up to date: ') + updates + ' SHA-256 value(s) from GitHub Releases');
