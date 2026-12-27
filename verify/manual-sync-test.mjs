#!/usr/bin/env node
/**
 * WINTOOLS · verify/manual-sync-test.mjs
 * ---------------------------------------------------------------------------
 * 回归测试：assets/manual.pdf 与页面的一致性判定（tools/manual-source.mjs）。
 *
 * 手册是 index.html + assets/print.css 的渲染产物，「页面改了但 PDF 没重建」
 * 曾经是最难发现的一类不一致。这个测试用临时目录把每一种破坏方式都演一遍，
 * 断言 manualStatus() 会准确报出原因，避免以后有人改坏判定逻辑而不自知。
 *
 * 用法：node verify/manual-sync-test.mjs [--json]
 * exit: 0 全部通过 · 1 有失败用例
 * 零依赖：只用 Node 内置模块，可在 CI 里裸跑。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_SCHEMA, manualStatus, sha256File, sourceDigest, writeManifest } from '../tools/manual-source.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wantJson = process.argv.includes('--json');
const results = [];

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'wintools-manual-test-'));
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<html><body>page v1</body></html>');
  writeFileSync(join(dir, 'assets', 'print.css'), '@media print { body { color: #000 } }');
  writeFileSync(join(dir, 'assets', 'manual.pdf'), '%PDF-1.7 fake pdf body v1');
  return dir;
}

function seal(dir, overrides = {}) {
  const source = sourceDigest(dir);
  const manifest = {
    schema: MANIFEST_SCHEMA,
    generator: 'verify/manual-sync-test.mjs',
    builtAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
    sourceSha: source.digest,
    sources: source.sources,
    pdf: 'assets/manual.pdf',
    bytes: 1,
    pdfSha: sha256File(join(dir, 'assets', 'manual.pdf')),
    pages: 11,
    ...overrides,
  };
  writeManifest(dir, manifest);
  return manifest;
}

function check(name, dir, expect, extra = null) {
  const st = manualStatus(dir);
  const reasons = Array.isArray(expect) ? expect : [expect];
  const okReason = reasons.includes(st.reason);
  const okFresh = extra && 'fresh' in extra ? st.fresh === extra.fresh : st.fresh === (expect === 'ok');
  const okChanged = extra && Array.isArray(extra.changed)
    ? JSON.stringify(st.changed) === JSON.stringify(extra.changed)
    : true;
  results.push({
    name,
    pass: okReason && okFresh && okChanged,
    reason: st.reason,
    fresh: st.fresh,
    changed: st.changed,
    expected: reasons.join(' | ') + (extra && 'changed' in extra ? ' changed=' + JSON.stringify(extra.changed) : ''),
  });
}

const cases = [];
function scenario(name, fn) {
  const dir = fixture();
  try {
    fn(dir);
  } finally {
    cases.push({ name, dir });
  }
}

scenario('全新构建：源指纹与 PDF 哈希都一致 → 通过', (dir) => { seal(dir); check('全新构建：源指纹与 PDF 哈希都一致 → 通过', dir, 'ok'); });
scenario('页面改动 → stale-source（并报出改的是 index.html）', (dir) => {
  seal(dir);
  writeFileSync(join(dir, 'index.html'), '<html><body>page v2 with new copy</body></html>');
  check('页面改动 → stale-source（并报出改的是 index.html）', dir, 'stale-source', { changed: ['index.html'] });
});
scenario('打印样式改动 → stale-source（print.css）', (dir) => {
  seal(dir);
  writeFileSync(join(dir, 'assets', 'print.css'), '@media print { body { color: #111 } }');
  check('打印样式改动 → stale-source（print.css）', dir, 'stale-source', { changed: ['assets/print.css'] });
});
scenario('PDF 被手工替换 → pdf-drift', (dir) => {
  seal(dir);
  writeFileSync(join(dir, 'assets', 'manual.pdf'), '%PDF-1.7 tampered body');
  check('PDF 被手工替换 → pdf-drift', dir, 'pdf-drift');
});
scenario('缺 manifest → manifest-missing', (dir) => {
  seal(dir);
  rmSync(join(dir, 'assets', 'manual.manifest.json'));
  check('缺 manifest → manifest-missing', dir, 'manifest-missing');
});
scenario('缺 PDF → pdf-missing', (dir) => {
  seal(dir);
  rmSync(join(dir, 'assets', 'manual.pdf'));
  check('缺 PDF → pdf-missing', dir, 'pdf-missing');
});
scenario('manifest schema 版本不符 → manifest-schema', (dir) => {
  seal(dir, { schema: 99 });
  check('manifest schema 版本不符 → manifest-schema', dir, 'manifest-schema');
});
scenario('manifest 被写坏 → manifest-missing（不静默放过）', (dir) => {
  seal(dir);
  writeFileSync(join(dir, 'assets', 'manual.manifest.json'), '{ not json');
  check('manifest 被写坏 → manifest-missing（不静默放过）', dir, 'manifest-missing');
});
scenario('重建后重新封存 → 恢复通过（可自动修复）', (dir) => {
  writeFileSync(join(dir, 'index.html'), '<html><body>page v2</body></html>');
  seal(dir);
  check('重建后重新封存 → 恢复通过（可自动修复）', dir, 'ok');
});
scenario('只改下载量数字 → 仍视为一致（下载量不是手册源内容）', (dir) => {
  writeFileSync(join(dir, 'index.html'), '<html><body>page <span data-dl-count="demo">10</span> <span data-dl-total>10</span></body></html>');
  writeFileSync(join(dir, 'assets', 'manual.pdf'), '%PDF-1.7 fake pdf body v1');
  seal(dir);
  writeFileSync(join(dir, 'index.html'), '<html><body>page <span data-dl-count="demo">987</span> <span data-dl-total>987</span></body></html>');
  check('只改下载量数字 → 仍视为一致（下载量不是手册源内容）', dir, 'ok');
});

for (const c of cases) rmSync(c.dir, { recursive: true, force: true });

// 真实仓库的自我检查：解析当前工作区（可能是有意的“过期”状态，这里只报告不判负）
const live = manualStatus(ROOT);
const failed = results.filter((r) => !r.pass);

if (wantJson) {
  console.log(JSON.stringify({ ok: failed.length === 0, cases: results.length, failed: failed.length, results, repo: { fresh: live.fresh, reason: live.reason } }, null, 2));
} else {
  console.log('WINTOOLS · manual-sync-test');
  console.log('  测试用例  ' + results.length + ' 个（临时目录，零网络）');
  for (const r of results) {
    console.log('  ' + (r.pass ? 'PASS' : 'FAIL') + '  ' + r.name + (r.pass ? '' : '  [实际 ' + r.reason + ' / 期望 ' + r.expected + ']'));
  }
  console.log('  真实仓库  当前手册状态=' + live.reason + (live.fresh ? '（与页面一致）' : ''));
  console.log('');
  console.log(failed.length === 0 ? 'MANUAL-SYNC PASS — ' + results.length + '/' + results.length : 'MANUAL-SYNC FAIL — ' + failed.length + ' 失败');
}
process.exitCode = failed.length === 0 ? 0 : 1;
