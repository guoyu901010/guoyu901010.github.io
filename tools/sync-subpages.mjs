#!/usr/bin/env node
/**
 * WINTOOLS · tools/sync-subpages.mjs
 * Syncs extras/compare/index.html and all 6 standalone landing pages
 * (extras/<slug>/index.html) from extras/data/latest.json so releases
 * no longer leave stale version numbers, URLs, or SHA-256 values behind.
 *
 * Usage:
 *   node tools/sync-subpages.mjs          # write updates
 *   node tools/sync-subpages.mjs --check  # exit 1 if drift exists (no write)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const latestPath = join(ROOT, 'extras', 'data', 'latest.json');
if (!existsSync(latestPath)) {
  console.error('sync-subpages: missing extras/data/latest.json (run tools/build-latest-json.mjs first)');
  process.exit(1);
}
const latest = JSON.parse(readFileSync(latestPath, 'utf8'));
const products = latest.products || {};
const ORDER = [
  'cdrivecleaner',
  'net-diagnostic',
  'windows-health-manager',
  'netops',
  'file-recovery',
  'appdata-analyzer',
];

let changedFiles = 0;
let driftFiles = 0;

function saveOrCheck(file, next, prev, label) {
  if (next === prev) return;
  driftFiles += 1;
  if (CHECK) {
    console.log('DRIFT  ' + label);
  } else {
    writeFileSync(file, next, 'utf8');
    changedFiles += 1;
    console.log('UPDATED ' + label);
  }
}

/* 1) Sync the 6 standalone landing pages */
for (const slug of ORDER) {
  const p = products[slug];
  if (!p || !p.version || !p.file || !p.sha256 || !p.downloadUrl || !p.releaseUrl) continue;
  const file = join(ROOT, 'extras', slug, 'index.html');
  if (!existsSync(file)) continue;
  const prev = readFileSync(file, 'utf8');
  let next = prev;
  const verBare = p.version.replace(/^v/, '');
  const shaLow = p.sha256.toLowerCase();
  const shaUp = p.sha256.toUpperCase();

  // Meta description & og:title version token
  next = next.replace(
    new RegExp(`(<meta\\s+name="description"\\s+content="${esc(p.name)}\\s+)v\\d+\\.\\d+\\.\\d+`),
    `$1${p.version}`,
  );
  next = next.replace(
    new RegExp(`(<meta\\s+property="og:title"\\s+content="${esc(p.name)}\\s+)v\\d+\\.\\d+\\.\\d+`),
    `$1${p.version}`,
  );
  // JSON-LD softwareVersion & downloadUrl
  next = next.replace(/"softwareVersion":"\d+\.\d+\.\d+"/, `"softwareVersion":"${verBare}"`);
  next = next.replace(/"downloadUrl":"https:\/\/github\.com\/[^"]+"/, `"downloadUrl":"${p.downloadUrl}"`);
  // Kicker version token
  next = next.replace(/(<div class="kicker">[^<]*?)v\d+\.\d+\.\d+/, `$1${p.version}`);
  // Main download & release page links
  next = next.replace(/(id="dl"\s+href=")https:\/\/github\.com\/[^"]+(")/, `$1${p.downloadUrl}$2`);
  next = next.replace(/(id="rl"\s+href=")https:\/\/github\.com\/[^"]+(")/, `$1${p.releaseUrl}$2`);
  // Portable link: bump /download/vX.Y.Z/ and any embedded X.Y.Z version in filename when matching
  next = next.replace(/(id="pt"\s+href=")([^"]+)(")/, (full, pre, href, post) => {
    const m = href.match(/\/releases\/download\/(v\d+\.\d+\.\d+)\/([^/]+)$/);
    if (!m) return full;
    const oldTag = m[1];
    const oldBare = oldTag.replace(/^v/, '');
    if (oldTag === p.version) return full;
    const newName = m[2].replaceAll(oldBare, verBare);
    return pre + href.replace(`/releases/download/${oldTag}/${m[2]}`, `/releases/download/${p.version}/${newName}`) + post;
  });
  // SHA-256 header + value
  next = next.replace(/<span>SHA-256 · [^<]+<\/span>/, `<span>SHA-256 · ${p.file}</span>`);
  next = next.replace(/(<div class="sha" id="sha-val">)[0-9a-fA-F]{64}(<\/div>)/, `$1${shaLow}$2`);
  // PowerShell download & verify one-liner
  next = next.replace(
    /(<div class="sha" id="ps-val">)\$u="[^"]+";\s*\$f="\$env:USERPROFILE\\Downloads\\[^"]+";\s*Invoke-WebRequest \$u -OutFile \$f;\s*\(Get-FileHash \$f -Algorithm SHA256\)\.Hash -eq "[0-9a-fA-F]{64}"(<\/div>)/,
    `$1$u="${p.downloadUrl}"; $f="$env:USERPROFILE\\Downloads\\${p.file}"; Invoke-WebRequest $u -OutFile $f; (Get-FileHash $f -Algorithm SHA256).Hash -eq "${shaUp}"$2`,
  );

  saveOrCheck(file, next, prev, `extras/${slug}/index.html`);
}

/* 2) Sync extras/compare/index.html */
const compareFile = join(ROOT, 'extras', 'compare', 'index.html');
if (existsSync(compareFile)) {
  const prev = readFileSync(compareFile, 'utf8');
  let next = prev;
  for (const slug of ORDER) {
    const p = products[slug];
    if (!p || !p.version) continue;
    const nEsc = esc(p.name);
    // Meta description
    next = next.replace(new RegExp(`(${nEsc}\\s+)v\\d+\\.\\d+\\.\\d+`, 'g'), `$1${p.version}`);
    // Header column pmeta
    next = next.replace(
      new RegExp(`(<span class="pname">${nEsc}<\\/span>\\s*<span class="pmeta">)v\\d+\\.\\d+\\.\\d+`),
      `$1${p.version}`,
    );
    // Recommendation card role
    next = next.replace(new RegExp(`(→\\s*${nEsc}\\s*·\\s*)v\\d+\\.\\d+\\.\\d+`), `$1${p.version}`);
  }
  // DIM.02 version row (strictly ordered across the 6 products)
  const cells = ORDER.map((slug) => `<td><span class="v-mono">${products[slug].version}</span></td>`);
  next = next.replace(
    /(<span class="dim-code">DIM\.02<\/span>[\s\S]*?<\/th>)([\s\S]*?)(<\/tr>)/,
    (_, head, _body, tail) => `${head}\n            ${cells.join('\n            ')}\n          ${tail}`,
  );
  saveOrCheck(compareFile, next, prev, 'extras/compare/index.html');
}

if (CHECK && driftFiles > 0) {
  console.log(`sync-subpages: ${driftFiles} file(s) out of sync`);
  process.exit(1);
}
console.log(
  CHECK
    ? 'sync-subpages: all subpages up to date'
    : `sync-subpages: ${changedFiles} file(s) updated (from latest.json)`,
);
