#!/usr/bin/env node
/**
 * WINTOOLS · tools/snapshot-downloads.mjs
 * ---------------------------------------------------------------------------
 * 每天把页面上的真实下载量记一笔，形成「下载增长曲线」。
 *
 * 为什么需要它：本站没有任何客户端统计（零第三方脚本、零 cookie、零像素），
 * 所以「有没有人来」只能靠 GitHub Releases 的真实资产下载数来回答。
 * 但页面上的数字每天被覆盖，历史就丢了；这个脚本把每天的快照追加到
 * extras/data/downloads-history.json（部署后是 /data/downloads-history.json），
 * 从而能算 7 天 / 30 天 / 全周期增长——全是真数据，没有任何埋点。
 *
 * 用法：
 *   node tools/snapshot-downloads.mjs --check   只对比，不写
 *   node tools/snapshot-downloads.mjs --write   记录今天这一笔
 *   node tools/snapshot-downloads.mjs --json    机器可读输出
 *
 * exit: 0 正常 · 1 失败 · 2 用法错误
 * 零依赖：只用 Node 内置模块。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = join(ROOT, 'index.html');
const HISTORY = join(ROOT, 'extras', 'data', 'downloads-history.json');
const SCHEMA = 2; // 2 = counts program files only (no SHA256SUMS/manifest); schema 1 lives in downloads-history.legacy.json
const MAX_DAYS = 730;

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const known = new Set(['--check', '--write', '--json', '--help', '-h']);
const unknown = argv.filter((a) => !known.has(a));
const wantJson = has('--json');
const write = has('--write');
const log = [];
const say = (line) => { log.push(line); if (!wantJson) console.log(line); };

if (has('--help') || has('-h')) {
  console.log([
    'WINTOOLS snapshot-downloads — 记录每日真实下载量，形成增长曲线',
    '',
    'usage: node tools/snapshot-downloads.mjs [--check|--write] [--json]',
    '',
    '  --check  只对比当前页面与历史，不写文件',
    '  --write  写入/更新今天这一笔',
    '  --json   机器可读输出',
    '',
    'output: extras/data/downloads-history.json（部署后 /data/downloads-history.json）',
  ].join('\n'));
  process.exit(0);
}
if (unknown.length) {
  console.error('unknown argument(s): ' + unknown.join(' '));
  console.error('try: node tools/snapshot-downloads.mjs --help');
  process.exit(2);
}

function readPage() {
  const html = readFileSync(INDEX, 'utf8');
  const products = {};
  for (const m of html.matchAll(/data-dl-count="([^"]+)"[^>]*>\s*([0-9][0-9,]*)\s*</g)) {
    products[m[1]] = Number(m[2].replace(/,/g, ''));
  }
  const totalMatch = html.match(/data-dl-total[^>]*>\s*([0-9][0-9,]*)\s*</);
  const total = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : null;
  if (total === null) throw new Error('index.html 里找不到 data-dl-total');
  const sum = Object.values(products).reduce((a, b) => a + b, 0);
  return { total, products, sum, consistent: sum === total, slugs: Object.keys(products).length };
}

function readHistory() {
  if (!existsSync(HISTORY)) return { schema: SCHEMA, updatedAt: null, days: [] };
  try {
    const parsed = JSON.parse(readFileSync(HISTORY, 'utf8'));
    if (!parsed || !Array.isArray(parsed.days) || parsed.schema !== SCHEMA) return { schema: SCHEMA, updatedAt: null, days: [] };
    return parsed;
  } catch {
    return { schema: SCHEMA, updatedAt: null, days: [] };
  }
}

const today = new Date().toISOString().slice(0, 10);
const fmt = (n) => (n === null || n === undefined ? '?' : Number(n).toLocaleString('en-US'));
const signed = (n) => (n > 0 ? '+' : '') + fmt(n);

function delta(days, lookback) {
  if (days.length < 2) return null;
  const latest = days[days.length - 1];
  const cutoff = new Date(Date.now() - lookback * 86400000).toISOString().slice(0, 10);
  let base = days[0];
  for (const d of days) { if (d.date <= cutoff) base = d; }
  if (base.date >= latest.date) return null;
  return { from: base.date, to: latest.date, delta: latest.total - base.total, days: lookback };
}

async function main() {
  const page = readPage();
  const history = readHistory();
  const last = history.days[history.days.length - 1] || null;

  say('WINTOOLS · snapshot-downloads');
  say('  page      ' + fmt(page.total) + '（' + page.slugs + ' 个产品；加总 ' + fmt(page.sum) + (page.consistent ? '，与总计一致' : '，与总计不一致！') + '）');
  say('  history   ' + history.days.length + ' 天' + (last ? '，最近 ' + last.date + ' = ' + fmt(last.total) : '（还没有记录）'));
  if (last) say('  变化      ' + (page.total === last.total ? '与最近一次相同' : signed(page.total - last.total) + '（' + last.date + ' → ' + today + '）'));

  const entry = { date: today, total: page.total, products: page.products };
  const days = history.days.slice();
  const existing = days.findIndex((d) => d.date === today);
  if (existing >= 0) days[existing] = entry;
  else days.push(entry);
  while (days.length > MAX_DAYS) days.shift();

  const next = { schema: SCHEMA, updatedAt: new Date().toISOString(), days };

  if (write) {
    mkdirSync(dirname(HISTORY), { recursive: true });
    writeFileSync(HISTORY, JSON.stringify(next, null, 2) + '\n');
    say('  written   extras/data/downloads-history.json（' + days.length + ' 天）');
  } else {
    say('  skipped   未写入（加 --write 才落盘）');
  }

  const d7 = delta(days, 7);
  const d30 = delta(days, 30);
  const all = days.length >= 2 ? { from: days[0].date, to: days[days.length - 1].date, delta: days[days.length - 1].total - days[0].total } : null;
  for (const [label, d] of [['7 天', d7], ['30 天', d30], ['全周期', all]]) {
    if (d) say('  ' + label.padEnd(7) + '  ' + d.from + ' → ' + d.to + '  ' + signed(d.delta) + ' 次下载');
  }

  if (wantJson) {
    process.stdout.write(JSON.stringify({ ok: true, wrote: write, page, last, entry, days: days.length, deltas: { day7: d7, day30: d30, all }, log }, null, 2) + '\n');
  }
}

main().catch((e) => {
  console.error('snapshot-downloads failed: ' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
});
