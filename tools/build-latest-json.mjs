#!/usr/bin/env node
/**
 * WINTOOLS · static same-origin update feed generator.
 * Extracts live release metadata directly from index.html so desktop clients
 * can check updates against https://wintools-8mm.pages.dev/data/latest.json
 * without hitting GitHub's 60 req/h unauthenticated API rate limit.
 *
 * Usage: node tools/build-latest-json.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

const META = [
  { id: 'cdrivecleaner', name: 'CDriveCleaner', license: 'MIT', testsPassed: 612, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/cdrivecleaner.webp' },
  { id: 'net-diagnostic', name: 'Net Diagnostic', license: 'MIT', testsPassed: 408, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/net-diagnostic.webp' },
  { id: 'windows-health-manager', name: 'Windows Health Manager', license: 'MIT', testsPassed: 389, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/whm-overview.webp' },
  { id: 'netops', name: 'NetOps', license: 'MIT', testsPassed: 1257, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/netops.webp' },
  { id: 'file-recovery', name: 'FileRecoveryTool', license: 'MIT', testsPassed: 3036, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/file-recovery.webp' },
  { id: 'appdata-analyzer', name: 'AppData Analyzer', license: 'MIT', testsPassed: 120, screenshot: 'https://wintools-8mm.pages.dev/assets/shots/appdata-analyzer.webp' },
];

const totalMatch = html.match(/<span\b[^>]*\bdata-dl-total\b[^>]*>\s*([0-9,]+)\s*<\/span>/);
const totalDownloads = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;

const products = {};
for (const m of META) {
  const idx = html.indexOf(`id="dl-${m.id}"`);
  if (idx < 0) continue;
  const chunk = html.slice(idx, idx + 2600);
  const ver = (chunk.match(/v\d+\.\d+\.\d+/) || [''])[0];
  const file = (chunk.match(/<span class="text-manual-ink\/80">([^<]+)<\/span>/) || [])[1] || '';
  const size = (chunk.match(/([0-9.]+\s*MiB)/) || [])[1] || '';
  const sha256 = (chunk.match(/<code[^>]*>([0-9a-f]{64})<\/code>/i) || [])[1] || '';
  const dlCountMatch = chunk.match(new RegExp(`data-dl-count="${m.id}"[^>]*>\\s*([0-9,]+)\\s*<`));
  const hrefs = [...chunk.matchAll(/href="(https:\/\/github\.com\/[^"]+)"/g)].map((x) => x[1]);
  products[m.id] = {
    name: m.name,
    version: ver,
    tag: ver,
    file,
    size,
    sha256,
    downloadUrl: hrefs[0] || null,
    releaseUrl: hrefs[1] || null,
    downloads: dlCountMatch ? Number(dlCountMatch[1].replace(/,/g, '')) : null,
    license: m.license,
    testsPassed: m.testsPassed,
    landingUrl: `https://wintools-8mm.pages.dev/${m.id}/`,
    screenshot: m.screenshot,
  };
}

const payload = {
  schema: 1,
  site: 'https://wintools-8mm.pages.dev/',
  generatedAt: new Date().toISOString(),
  telemetryEvents: 0,
  totalDownloads,
  totalTestsPassed: META.reduce((s, x) => s + x.testsPassed, 0),
  products,
};

// Deploy repo serves root data/latest.json; workspace writes extras/data/latest.json.
const outDir = existsSync(join(ROOT, 'data')) ? join(ROOT, 'data') : join(ROOT, 'extras', 'data');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'latest.json');
writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
console.log('latest.json written:', outFile, '| products:', Object.keys(products).length, '| totalDownloads:', totalDownloads);
