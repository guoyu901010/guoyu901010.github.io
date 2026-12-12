#!/usr/bin/env node
/**
 * WINTOOLS · tools/indexnow.mjs
 * ---------------------------------------------------------------------------
 * 把 sitemap.xml 里的 URL 主动推给 IndexNow（Bing / Yandex / Seznam 共享同一入口）。
 *
 * 为什么是 IndexNow：本站没有账号体系，也不想为「被搜到」去开一堆站长后台。
 * IndexNow 是唯一一个「自己生成密钥文件 + POST」就能用的主动提交协议，
 * 密钥文件随站点发布，谁能读到这里，谁就能验证归属。
 *
 * 用法：
 *   node tools/indexnow.mjs --check     只做本地自检（密钥文件、sitemap、目标 URL）
 *   node tools/indexnow.mjs --dry-run   打印将要提交的 payload，不发请求
 *   node tools/indexnow.mjs             实际提交
 *   node tools/indexnow.mjs --json      机器可读输出
 *
 * 密钥约定：extras/<32 位十六进制>.txt，文件内容必须与文件名（去掉 .txt）完全一致。
 * 部署时 extras/ 会被铺到站点根目录，所以它最终是可公开访问的 https://<host>/<key>.txt。
 *
 * exit: 0 成功（或 200/202）· 1 失败 · 2 用法错误
 * 零依赖：只用 Node 内置模块。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTRAS = join(ROOT, 'extras');
const SITEMAP = join(EXTRAS, 'sitemap.xml');
const ENDPOINT = 'https://api.indexnow.org/indexnow';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const known = new Set(['--check', '--dry-run', '--json', '--help', '-h']);
const unknown = argv.filter((a) => !known.has(a));
const wantJson = has('--json');
const log = [];

function say(line) {
  log.push(line);
  if (!wantJson) console.log(line);
}

function finish(code, payload) {
  if (wantJson) process.stdout.write(JSON.stringify({ ok: code === 0, ...payload, log }, null, 2) + '\n');
  process.exitCode = code;
}

function fail(message, payload = {}) {
  say('FAILED: ' + message);
  if (wantJson) finish(1, { error: message, ...payload });
  else process.exitCode = 1;
}

if (has('--help') || has('-h')) {
  console.log([
    'WINTOOLS indexnow — 把 sitemap 里的 URL 主动推给 Bing / Yandex / Seznam',
    '',
    'usage: node tools/indexnow.mjs [--check] [--dry-run] [--json]',
    '',
    '  --check    只做本地自检（密钥文件 / sitemap / URL 归属），不发请求',
    '  --dry-run  打印 payload，不发请求',
    '  --json     机器可读输出',
    '',
    'key: extras/<32 位十六进制>.txt，内容必须等于文件名去掉 .txt',
    '',
    'exit: 0 成功 / 202 已接收 · 1 失败 · 2 用法错误',
  ].join('\n'));
  process.exit(0);
}
if (unknown.length) {
  console.error('unknown argument(s): ' + unknown.join(' '));
  console.error('try: node tools/indexnow.mjs --help');
  process.exit(2);
}

function findKey() {
  if (!existsSync(EXTRAS)) return null;
  for (const name of readdirSync(EXTRAS)) {
    const match = /^([a-f0-9]{8,128})\.txt$/i.exec(name);
    if (!match) continue;
    const body = readFileSync(join(EXTRAS, name), 'utf8').trim();
    if (body === match[1]) return { key: match[1], file: 'extras/' + name, pathname: '/' + name };
  }
  return null;
}

function sitemapUrls() {
  if (!existsSync(SITEMAP)) throw new Error('extras/sitemap.xml 不存在');
  const xml = readFileSync(SITEMAP, 'utf8');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter(Boolean);
  if (!urls.length) throw new Error('sitemap.xml 里没有 <loc>');
  return urls;
}

const CODE_MEANING = {
  200: 'OK — URL 已接收',
  202: 'Accepted — 已接收，密钥仍在验证中',
  400: 'Bad Request — 请求格式错误',
  403: 'Forbidden — 密钥文件无效（内容/文件名不一致，或还没发布到线上）',
  422: 'Unprocessable — URL 不属于该 host，或 sitemap 与 host 不匹配',
  429: 'Too Many Requests — 提交过于频繁',
};

async function main() {
  const key = findKey();
  if (!key) {
    fail('没找到 IndexNow 密钥文件：需要 extras/<8-128 位十六进制>.txt，且内容等于文件名去掉 .txt');
    return;
  }
  const urls = sitemapUrls();
  const host = new URL(urls[0]).host;
  const bad = urls.filter((u) => { try { return new URL(u).host !== host; } catch { return true; } });
  if (bad.length) {
    fail('sitemap 里有不属于 ' + host + ' 的 URL：' + bad.join(', '));
    return;
  }
  const keyLocation = 'https://' + host + key.pathname;

  say('WINTOOLS · indexnow');
  say('  host      ' + host);
  say('  key       ' + key.key.slice(0, 8) + '… (' + key.file + ')');
  say('  keyUrl    ' + keyLocation);
  say('  urls      ' + urls.length + ' 条（来自 extras/sitemap.xml）');
  for (const u of urls) say('            ' + u);

  const payload = { host, key: key.key, keyLocation, urlList: urls };

  if (has('--check')) {
    say('  result    CHECK OK（--check 不发请求）');
    finish(0, { mode: 'check', host, keyFile: key.file, keyLocation, urls });
    return;
  }
  if (has('--dry-run')) {
    say('  payload   ' + JSON.stringify(payload));
    say('  result    DRY-RUN（没有发出请求）');
    finish(0, { mode: 'dry-run', payload });
    return;
  }

  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'wintools-indexnow/1.0' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    fail('提交失败（网络）：' + (e && e.message ? e.message : String(e)));
    return;
  }
  let body = '';
  try { body = (await res.text()).slice(0, 500); } catch {}
  say('  status    HTTP ' + res.status + ' — ' + (CODE_MEANING[res.status] || '未知状态码') + (body ? ' · ' + body.replace(/\s+/g, ' ').trim() : ''));
  if (res.status === 200 || res.status === 202) {
    say('  result    OK');
    finish(0, { mode: 'submit', status: res.status, submitted: urls.length, urls });
  } else {
    say('  hint      403/422 通常是密钥文件还没上线，或站点刚部署尚无缓存；稍后重跑即可');
    finish(1, { mode: 'submit', status: res.status, body });
  }
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
