#!/usr/bin/env node
/**
 * WINTOOLS · verify/feed-test.mjs
 * ---------------------------------------------------------------------------
 * 回归测试：Atom 订阅源（tools/build-feed.mjs → extras/feed.xml）。
 *
 * 分两层：
 *   1) 纯函数单测（零网络）：XML 转义、Markdown 纯文本化、截断、条目排序/上限，
 *      以及用合成数据渲染出的 feed 是否被 validateAtomFeed() 判为良构；
 *   2) 产物检查：读取已生成的 feed.xml，校验 UTF-8 / Atom 1.0 / 条目数 /
 *      时间倒序 / Release 链接 / 每个条目必填字段，并确认 6 个仓库清单与
 *      tools/build-changelog.mjs 一致、changelog 页面 head 带 feed 链接。
 *
 * 用法：node verify/feed-test.mjs [--json]
 * exit: 0 全部通过 · 1 有失败用例
 * 零依赖：只用 Node 内置模块，可在 CI 里裸跑。
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ATOM_NS,
  FEED_TITLE,
  MAX_ENTRIES,
  PRODUCTS,
  SITE,
  SUMMARY_MAX,
  collectEntries,
  escapeXml,
  makeSummary,
  markdownToPlain,
  renderFeed,
  resolveOutputPath,
  toEntry,
  validateAtomFeed,
} from '../tools/build-feed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wantJson = process.argv.includes('--json');
const results = [];
let feedInfo = null;

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const eq = (actual, expected, label) => {
  if (actual !== expected) {
    throw new Error((label || 'value') + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
};

function test(name, fn) {
  try {
    const detail = fn();
    results.push({ name, pass: true, detail: detail || '' });
  } catch (e) {
    results.push({ name, pass: false, detail: (e && e.message) || String(e) });
  }
}

/* ---------------- fixtures ---------------- */

const product = PRODUCTS[0];

function release(overrides = {}) {
  return {
    tag_name: 'v9.9.9',
    name: 'v9.9.9',
    html_url: 'https://github.com/guoyu901010/CDriveCleaner-releases/releases/tag/v9.9.9',
    published_at: '2027-01-01T10:00:00Z',
    updated_at: '2027-01-01T10:00:00Z',
    body: '## 更新\n- **修复**：`netstat` 卡死\n- 新增 [发布页](https://example.com/r?a=1&b=2)',
    draft: false,
    ...overrides,
  };
}

function sampleXml() {
  const entries = collectEntries([{ item: product, releases: [release()] }]);
  return renderFeed(entries);
}

/* ---------------- 1) escapeXml ---------------- */

test('escapeXml: & < > " \' 全部转义，空值安全', () => {
  eq(escapeXml('A & B < C > D "E" \'F\''), 'A &amp; B &lt; C &gt; D &quot;E&quot; &apos;F&apos;');
  eq(escapeXml(null), '');
  eq(escapeXml(undefined), '');
  eq(escapeXml(123), '123');
  assert(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(escapeXml('&<>\'"')), 'dangling & left in escaped output');
});

test('escapeXml: 去掉 XML 1.0 非法控制字符，保留 Tab/换行，清理孤立代理项', () => {
  eq(escapeXml('a\u0000b\u0007c\u001Fd\uFFFFe\tf\ng'), 'abcde\tf\ng');
  eq(escapeXml('x\uD800y\uDC00z'), 'xyz');
  eq(escapeXml('😀 ok'), '😀 ok');
});

/* ---------------- 2) markdown -> plain text ---------------- */

test('markdownToPlain: 标题/列表/粗体/代码/链接/代码块/引用/HTML 标签转为纯文本', () => {
  const body = [
    '## 更新内容',
    '',
    '- **修复**：`netstat` 偶发卡死',
    '- 新增 [发布页](https://example.com/release?a=1&b=2)',
    '',
    '```powershell',
    'irm https://example.com/install.ps1 | iex',
    '```',
    '',
    '> 提示：<b>重启</b> 后生效 &amp; 完成',
  ].join('\n');
  const expected = [
    '更新内容',
    '',
    '- 修复：netstat 偶发卡死',
    '- 新增 发布页 (https://example.com/release?a=1&b=2)',
    '',
    'irm https://example.com/install.ps1 | iex',
    '',
    '提示： 重启 后生效 & 完成',
  ].join('\n');
  eq(markdownToPlain(body), expected);
});

test('markdownToPlain: 原始 HTML 标签被剥离，实体编码的标签保留为文本（随后再被 XML 转义）', () => {
  eq(markdownToPlain('<script>alert(1)</script>'), 'alert(1)');
  eq(markdownToPlain('A &amp; B &lt;tag&gt;'), 'A & B <tag>');
  eq(markdownToPlain('图片 ![截图](https://example.com/a.png) 完'), '图片 截图 完');
  eq(markdownToPlain('SHA-256 ``8e62aebf`` 完'), 'SHA-256 8e62aebf 完');
  eq(markdownToPlain('5 < 6 & 7 > 4'), '5 < 6 & 7 > 4');
  eq(markdownToPlain('见 <https://example.com/a> 完'), '见 https://example.com/a 完');
  eq(markdownToPlain(null), '');
});

test('makeSummary: 截断到上限并追加省略号，按码点不拆代理对', () => {
  const long = makeSummary('😀'.repeat(SUMMARY_MAX + 50));
  eq(Array.from(long).length, SUMMARY_MAX + 1, 'truncated code-point length');
  assert(long.endsWith('…'), 'missing ellipsis after truncation');
  assert(long.isWellFormed(), 'summary contains a lone surrogate');
  eq(makeSummary('abcdefghijklmnop', 10), 'abcdefghij…');
  eq(makeSummary('  short   body  '), 'short body');
  eq(makeSummary(''), '');
});

/* ---------------- 3) entry building / sorting ---------------- */

test('toEntry: 跳过 draft 与无效日期，title 为产品名+版本，id/link 指向 Release', () => {
  eq(toEntry(product, release({ draft: true })), null, 'draft should be skipped');
  eq(toEntry(product, release({ published_at: 'not-a-date', updated_at: 'bad', created_at: '' })), null, 'invalid dates should be skipped');
  const e = toEntry(product, release());
  assert(e, 'valid release should produce an entry');
  eq(e.title, 'CDriveCleaner v9.9.9');
  eq(e.id, 'https://github.com/guoyu901010/CDriveCleaner-releases/releases/tag/v9.9.9');
  eq(e.link, e.id);
  eq(e.published, '2027-01-01T10:00:00Z');
  eq(e.updated, '2027-01-01T10:00:00Z');
  eq(e.categoryTerm, 'cdrivecleaner');
  eq(e.authorName, 'CDriveCleaner');
  eq(e.authorUri, 'https://github.com/guoyu901010/CDriveCleaner-releases');
  const fallback = toEntry(product, release({ html_url: 'javascript:alert(1)' }));
  assert(fallback.link.startsWith('https://github.com/guoyu901010/CDriveCleaner-releases/releases/tag/'), 'unsafe html_url must fall back to the GitHub release URL');
});

test('collectEntries: 跨产品按发布时间倒序、限制 ' + MAX_ENTRIES + ' 条、同刻按产品稳定排序', () => {
  const a = PRODUCTS[0];
  const b = PRODUCTS[1];
  const mk = (item, n, when) => release({
    tag_name: 'v' + n,
    html_url: 'https://github.com/' + item.repo + '/releases/tag/v' + n,
    published_at: when,
    updated_at: when,
  });
  const relA = [];
  const relB = [];
  for (let n = 1; n <= 20; n++) {
    relA.push(mk(a, n, new Date(Date.UTC(2026, 0, n)).toISOString()));
    relB.push(mk(b, 100 + n, new Date(Date.UTC(2026, 0, n, 12)).toISOString()));
  }
  const entries = collectEntries([{ item: a, releases: relA }, { item: b, releases: relB }], { max: MAX_ENTRIES });
  eq(entries.length, MAX_ENTRIES, 'entry count');
  for (let i = 1; i < entries.length; i++) {
    assert(entries[i - 1].publishedTs >= entries[i].publishedTs, 'not newest-first at index ' + i);
  }
  eq(entries[0].product, 'net-diagnostic', 'newest product');
  eq(entries[0].tag, 'v120');
  eq(entries[1].product, 'cdrivecleaner', 'second newest product');
  eq(entries[1].tag, 'v20');
  const all = collectEntries([{ item: a, releases: relA }, { item: b, releases: relB }], { max: 100 });
  const tieA = mk(a, 7, '2026-02-01T00:00:00Z');
  const tieB = mk(b, 7, '2026-02-01T00:00:00Z');
  const ties = collectEntries([{ item: b, releases: [tieB] }, { item: a, releases: [tieA] }], { max: 10 });
  eq(ties.map((t) => t.product).join(','), 'cdrivecleaner,net-diagnostic', 'tie-break order');
  eq(all.length, 40);
});

test('collectEntries: 每个产品的最新发布必入选（安静产品不被活跃仓库挤出上限）', () => {
  const a = PRODUCTS[0];
  const b = PRODUCTS[1];
  const c = PRODUCTS[2];
  const mk = (item, n, when) => release({
    tag_name: 'v' + n,
    html_url: 'https://github.com/' + item.repo + '/releases/tag/v' + n,
    published_at: when,
    updated_at: when,
  });
  const relA = Array.from({ length: 20 }, (_, i) => mk(a, i + 1, new Date(Date.UTC(2026, 5, i + 1)).toISOString()));
  const relB = Array.from({ length: 5 }, (_, i) => mk(b, i + 1, new Date(Date.UTC(2026, 4, i + 1)).toISOString()));
  const relC = [mk(c, 1, '2025-01-01T00:00:00Z')];
  const entries = collectEntries([{ item: a, releases: relA }, { item: b, releases: relB }, { item: c, releases: relC }], { max: 10 });
  eq(entries.length, 10, 'entry count capped at max');
  assert(entries.some((e) => e.product === 'windows-health-manager'), 'newest release of the quiet product must be included');
  eq(entries[entries.length - 1].product, 'windows-health-manager', 'the old guaranteed entry still sorts last');
  for (let i = 1; i < entries.length; i++) {
    assert(entries[i - 1].publishedTs >= entries[i].publishedTs, 'guaranteed entries must stay newest-first');
  }
  eq(entries.filter((e) => e.product === 'cdrivecleaner' || e.product === 'net-diagnostic').length, 9, 'remaining slots go to the newest releases overall');
});

/* ---------------- 4) render + validate ---------------- */

test('renderFeed + validateAtomFeed: 特殊字符转义正确、成品 XML 良构、summary 为纯文本', () => {
  const body = '## 5 &lt; 6 &amp; 7 &gt; 4 & "quote" \'apos\'\n- **<b>bold</b>** `code & <stuff>`';
  const rel = release({
    tag_name: 'v9.9.9 "beta" <x> & y',
    body,
    published_at: '2027-01-01T10:00:00Z',
    updated_at: '2027-01-02T11:30:00+08:00',
  });
  const entries = collectEntries([{ item: product, releases: [rel] }]);
  const xml = renderFeed(entries);
  assert(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n'), 'xml declaration');
  assert(xml.includes('<feed xmlns="' + ATOM_NS + '"'), 'Atom namespace');
  assert(!xml.includes('<b>'), 'raw inline HTML tag leaked into XML');
  assert(xml.includes('v9.9.9 &quot;beta&quot; &lt;x&gt; &amp; y'), 'entry title not escaped');
  assert(xml.includes('5 &lt; 6 &amp; 7 &gt; 4 &amp; &quot;quote&quot; &apos;apos&apos;'), 'summary not escaped');
  assert(xml.endsWith('</feed>\n'), 'feed must end with newline');
  const report = validateAtomFeed(xml);
  assert(report.ok, 'validator errors: ' + report.errors.join(' | '));
  eq(report.entryCount, 1);
  eq(report.entries[0].title, 'CDriveCleaner v9.9.9 "beta" <x> & y');
  eq(report.entries[0].summary, makeSummary(body), 'decoded summary should equal plain summary');
  assert(report.entries[0].summary.includes('< 6 & 7 > 4'), 'summary lost the comparison text');
  assert(report.entries[0].summary.includes('"quote" \'apos\''), 'summary lost quotes');
  assert(report.entries[0].summary.includes('code &'), 'summary lost code text');
  eq(report.entries[0].published, '2027-01-01T10:00:00Z');
  eq(report.entries[0].updated, '2027-01-02T03:30:00Z');
  eq(report.selfHref, SITE + '/feed.xml');
  eq(report.feedId, SITE + '/');
  eq(report.feedTitle, FEED_TITLE);
});

test('renderFeed: 空条目列表直接报错，不产出空 feed', () => {
  let threw = false;
  try { renderFeed([]); } catch { threw = true; }
  assert(threw, 'renderFeed([]) should throw');
});

test('validateAtomFeed: 能拒绝损坏的 XML / 错误命名空间 / 空 feed / 原始 & / 非法日期', () => {
  const valid = sampleXml();
  eq(validateAtomFeed(valid).ok, true, 'baseline fixture should be valid');
  const cases = [
    ['未闭合标签', valid.replace('</feed>', '')],
    ['未闭合 entry', valid.replace('</entry>', '')],
    ['文本中有裸 &', valid.replace('<title>', '<title>raw & title ')],
    ['缺少 Atom 命名空间', valid.replace(' xmlns="' + ATOM_NS + '"', '')],
    ['根元素不是 feed', valid.replace(/<feed\b[^>]*>/, '<rss>').replace('</feed>', '</rss>')],
    ['没有任何 entry', valid.replace(/  <entry>[\s\S]*?  <\/entry>\n/, '')],
    ['updated 非 ISO 8601', valid.replace(/<updated>[^<]+<\/updated>/, '<updated>yesterday</updated>')],
    ['缺少 self 链接', valid.replace(/  <link rel="self"[^>]*\/>\n/, '')],
    ['缺少 author', valid.replace(/    <author>[\s\S]*?    <\/author>\n/, '')],
  ];
  for (const [label, broken] of cases) {
    const r = validateAtomFeed(broken);
    assert(!r.ok, 'validator should reject: ' + label);
    assert(r.errors.length > 0, 'validator should explain why: ' + label);
  }
});

test('validateAtomFeed: 拒绝乱序、重复 id 与超限条目', () => {
  const older = release({ tag_name: 'v1.0.0', html_url: 'https://github.com/guoyu901010/CDriveCleaner-releases/releases/tag/v1.0.0', published_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' });
  const newer = release({ tag_name: 'v1.1.0', html_url: 'https://github.com/guoyu901010/CDriveCleaner-releases/releases/tag/v1.1.0', published_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' });
  const entries = collectEntries([{ item: product, releases: [newer, older] }]);
  const xml = renderFeed(entries);
  eq(validateAtomFeed(xml).ok, true, 'baseline two-entry feed');
  // swap the two <entry> blocks so the older one comes first
  const blocks = xml.match(/  <entry>[\s\S]*?  <\/entry>\n/g) || [];
  eq(blocks.length, 2, 'expected two entry blocks');
  const swapped = xml.replace(blocks[0] + blocks[1], blocks[1] + blocks[0]);
  const r1 = validateAtomFeed(swapped);
  assert(!r1.ok && r1.errors.some((e) => /newest-first/.test(e)), 'out-of-order entries should be rejected');
  const duplicated = xml.replace(blocks[1], blocks[0]);
  const r2 = validateAtomFeed(duplicated);
  assert(!r2.ok && r2.errors.some((e) => /duplicate <id>/.test(e)), 'duplicate entry ids should be rejected');
  const r3 = validateAtomFeed(xml, { maxEntries: 1 });
  assert(!r3.ok && r3.errors.some((e) => /max 1/.test(e)), 'entry count above max should be rejected');
});

/* ---------------- 5) output path + repo consistency ---------------- */

test('resolveOutputPath: 根 feed.xml 存在写根，否则写 extras/feed.xml', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wintools-feed-path-'));
  try {
    const base = resolve(dir);
    eq(resolveOutputPath(base), join(base, 'extras', 'feed.xml'), 'workspace default');
    mkdirSync(join(base, 'extras'), { recursive: true });
    writeFileSync(join(base, 'extras', 'feed.xml'), '<feed/>');
    eq(resolveOutputPath(base), join(base, 'extras', 'feed.xml'), 'extras-only stays in extras');
    writeFileSync(join(base, 'feed.xml'), '<feed/>');
    eq(resolveOutputPath(base), join(base, 'feed.xml'), 'root feed.xml wins (deploy repo / CI)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PRODUCTS 与 tools/build-changelog.mjs 的 REPOS 完全一致（6 个仓库）', () => {
  const src = readFileSync(join(ROOT, 'tools', 'build-changelog.mjs'), 'utf8');
  const repos = [...src.matchAll(/\brepo:\s*"([^"]+)"/g)].map((m) => m[1]);
  eq(repos.length, 6, 'build-changelog repo count');
  eq(repos.join(','), PRODUCTS.map((p) => p.repo).join(','), 'repo list');
});

test('变更日志页面 head 含 feed 的 alternate 链接', () => {
  const candidates = ['extras/changelog/index.html', 'changelog/index.html'];
  const rel = candidates.find((p) => existsSync(join(ROOT, p)));
  assert(rel, 'changelog/index.html not found');
  const html = readFileSync(join(ROOT, rel), 'utf8');
  const end = html.indexOf('</head>');
  assert(end > 0, rel + ' has no </head>');
  const head = html.slice(0, end);
  assert(head.includes('<link rel="alternate" type="application/atom+xml" title="WINTOOLS Releases" href="/feed.xml">'), rel + ' missing feed alternate link');
});

/* ---------------- 6) generated artifact ---------------- */

test('feed.xml 产物：UTF-8 无 BOM、良构、Atom 1.0、1..' + MAX_ENTRIES + ' 条、Release 链接合法', () => {
  const rel = ['feed.xml', 'extras/feed.xml', 'deploy-pages-https/feed.xml'].find((p) => existsSync(join(ROOT, p)));
  assert(rel, 'feed.xml not found (run: node tools/build-feed.mjs)');
  const buf = readFileSync(join(ROOT, rel));
  assert(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), 'feed.xml must not start with a UTF-8 BOM');
  let xml;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error('feed.xml is not valid UTF-8');
  }
  const report = validateAtomFeed(xml);
  assert(report.ok, 'feed.xml validation failed: ' + report.errors.slice(0, 5).join(' | '));
  assert(report.entryCount >= 1 && report.entryCount <= MAX_ENTRIES, 'entry count out of range: ' + report.entryCount);
  eq(report.feedId, SITE + '/', 'feed id');
  eq(report.selfHref, SITE + '/feed.xml', 'self link');
  eq(report.feedTitle, FEED_TITLE, 'feed title');
  const keys = new Set(PRODUCTS.map((p) => p.key));
  for (const e of report.entries) {
    assert(keys.has(e.category), 'unknown category: ' + e.category);
    assert(PRODUCTS.some((p) => e.title.startsWith(p.name + ' ')), 'entry title does not start with product name: ' + e.title);
    eq(e.id, e.link, 'entry id should equal release link');
    assert(/^https:\/\/github\.com\/guoyu901010\/[^/]+\/releases\//.test(e.link), 'entry link is not a GitHub release URL: ' + e.link);
  }
  const perProduct = PRODUCTS.map((p) => p.key + '=' + report.entries.filter((e) => e.category === p.key).length).join(', ');
  feedInfo = { path: rel, bytes: buf.length, entries: report.entryCount, updated: report.feedUpdated, perProduct };
  return rel + ' · ' + report.entryCount + ' 条 · ' + buf.length + ' B · updated ' + report.feedUpdated;
});

/* ---------------- report ---------------- */

const failed = results.filter((r) => !r.pass);
if (wantJson) {
  console.log(JSON.stringify({ ok: failed.length === 0, cases: results.length, failed: failed.length, results, feed: feedInfo }, null, 2));
} else {
  console.log('WINTOOLS · feed-test');
  console.log('  测试用例  ' + results.length + ' 个（零网络）');
  for (const r of results) {
    const detail = r.detail && !r.pass ? '  [' + r.detail + ']' : '';
    console.log('  ' + (r.pass ? 'PASS' : 'FAIL') + '  ' + r.name + detail);
  }
  if (feedInfo) {
    console.log('  产物      ' + feedInfo.path + ' · ' + feedInfo.entries + ' 条 · ' + feedInfo.bytes + ' B · updated ' + feedInfo.updated);
    console.log('  分布      ' + feedInfo.perProduct);
  }
  console.log('');
  console.log(failed.length === 0 ? 'FEED-TEST PASS — ' + results.length + '/' + results.length : 'FEED-TEST FAIL — ' + failed.length + ' 失败');
}
process.exitCode = failed.length === 0 ? 0 : 1;
