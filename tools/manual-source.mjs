#!/usr/bin/env node
/**
 * WINTOOLS · tools/manual-source.mjs
 * ---------------------------------------------------------------------------
 * assets/manual.pdf 的「源指纹」与清单（manifest）共用逻辑。
 *
 * 目的：手册 PDF 是从 index.html（打印媒体）+ assets/print.css 渲染出来的产物，
 * 只要这两个源文件变了，PDF 就已经过期。本模块把这层关系变成可校验的哈希，
 * 让 tools/build-manual.mjs（写）、tools/deploy.mjs（按需重建）、
 * tools/preflight.mjs（门禁）三处共用同一口径，谁都不用靠记忆。
 *
 * 零依赖：只用 Node 内置模块。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 影响打印产物的源文件（改动它们就必须重建手册）。 */
export const MANUAL_SOURCES = ['index.html', 'assets/print.css'];
/** 产物与清单的站点相对路径。 */
export const MANUAL_PDF = 'assets/manual.pdf';
export const MANUAL_MANIFEST = 'assets/manual.manifest.json';
export const MANIFEST_SCHEMA = 2;

/**
 * The daily refresh-stats workflow rewrites the download-count spans in
 * index.html from GitHub's API. Those counters are a daily snapshot, not
 * manual content — and restoring them in CI (ubuntu runner, no CJK fonts)
 * produced a manual with tofu instead of Chinese. So the fingerprint masks
 * the numbers inside <span data-dl-count=...> / <span data-dl-total> and a
 * counts-only change no longer invalidates the locally built manual.
 */
export function normalizeIndexText(text) {
  return text
    .replace(/(<span\b[^>]*\bdata-dl-count="[^"]*"[^>]*>)\s*[0-9,]+\s*(<\/span>)/g, '$1#count#$2')
    .replace(/(<span\b[^>]*\bdata-dl-total\b[^>]*>)\s*[0-9,]+\s*(<\/span>)/g, '$1#total#$2');
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** 源文件逐个哈希 + 一个聚合指纹。缺文件记为 "missing"，不会静默当成一致。 */
export function sourceDigest(root) {
  const sources = {};
  for (const rel of MANUAL_SOURCES) {
    const file = join(root, rel);
    if (!existsSync(file)) {
      sources[rel] = 'missing';
      continue;
    }
    let data = readFileSync(file);
    if (rel === 'index.html') data = Buffer.from(normalizeIndexText(data.toString('utf8')), 'utf8');
    sources[rel] = createHash('sha256').update(data).digest('hex');
  }
  const digest = createHash('sha256')
    .update(MANUAL_SOURCES.map((rel) => rel + ':' + sources[rel]).join('\n'))
    .digest('hex');
  return { digest, sources };
}

export function readManifest(root) {
  const file = join(root, MANUAL_MANIFEST);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    return null;
  }
}

export function writeManifest(root, manifest) {
  const file = join(root, MANUAL_MANIFEST);
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

/**
 * 一次判断手册是否与页面同步。
 * reason: ok | pdf-missing | manifest-missing | manifest-invalid | manifest-schema
 *         | stale-source | pdf-drift
 */
export function manualStatus(root) {
  const dig = sourceDigest(root);
  const pdfPath = join(root, MANUAL_PDF);
  const pdfStat = existsSync(pdfPath) ? statSync(pdfPath) : null;
  const manifest = readManifest(root);
  const base = {
    digest: dig.digest,
    sources: dig.sources,
    manifest,
    changed: [],
    pdfBytes: pdfStat ? pdfStat.size : 0,
  };
  if (!pdfStat) return { ...base, fresh: false, reason: 'pdf-missing' };
  if (!manifest) return { ...base, fresh: false, reason: 'manifest-missing' };
  if (manifest.schema !== MANIFEST_SCHEMA) return { ...base, fresh: false, reason: 'manifest-schema' };
  if (typeof manifest.sourceSha !== 'string' || !manifest.sourceSha) {
    return { ...base, fresh: false, reason: 'manifest-invalid' };
  }
  const recorded = manifest.sources && typeof manifest.sources === 'object' ? manifest.sources : {};
  const changed = MANUAL_SOURCES.filter((rel) => dig.sources[rel] !== (recorded[rel] || 'missing'));
  if (changed.length) return { ...base, changed, fresh: false, reason: 'stale-source' };
  const pdfSha = sha256File(pdfPath);
  if (manifest.pdfSha && manifest.pdfSha !== pdfSha) {
    return { ...base, pdfSha, fresh: false, reason: 'pdf-drift' };
  }
  return { ...base, pdfSha, fresh: true, reason: 'ok' };
}
