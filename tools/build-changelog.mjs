#!/usr/bin/env node
/**
 * WINTOOLS changelog generator.
 * Fetches GitHub Releases for the three product repos and renders a static page.
 *
 * Usage:
 *   node tools/build-changelog.mjs
 *
 * Output: extras/changelog/index.html (workspace) or changelog/index.html (deploy repo).
 * Optional env GITHUB_TOKEN raises the GitHub API rate limit (used in CI).
 */
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const REPOS = [
  { key: "cdrivecleaner", repo: "guoyu901010/CDriveCleaner-releases", name: "CDriveCleaner", zh: "C 盘清理助手", role: "单点前沿 // DISK" },
  { key: "net-diagnostic", repo: "guoyu901010/net-diagnostic-releases", name: "Net Diagnostic", zh: "网络诊断", role: "网络探针 // PACKET" },
  { key: "windows-health-manager", repo: "guoyu901010/windows-health-manager-releases", name: "Windows Health Manager", zh: "系统健康管家", role: "旗舰 // SYSTEM" }
];
const MAX_RELEASES = 8;

const esc = (s) => String(s)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const fmtSize = (bytes) => {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / 1024 / 1024).toFixed(1) + " MiB";
};

const fmtDate = (iso) => (iso || "").slice(0, 10);

const inline = (s) => esc(s)
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  .replace(/\\u0060([^\\u0060]+)\\u0060/g, "<code>$1</code>")
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');

const mdToHtml = (body) => {
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inList = false;
  let inCode = false;
  let code = [];
  const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (line.trim().startsWith("\u0060\u0060\u0060")) {
      closeList();
      if (!inCode) { inCode = true; code = []; }
      else { out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>"); inCode = false; }
      continue;
    }
    if (inCode) { code.push(raw); continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const lvl = Math.min(heading[1].length + 2, 6);
      out.push("<h" + lvl + ">" + inline(heading[2]) + "</h" + lvl + ">");
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.*)$/);
    if (item) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push("<li>" + inline(item[1]) + "</li>");
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) { closeList(); out.push("<hr/>"); continue; }
    if (/^\s*$/.test(line)) { closeList(); continue; }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) { closeList(); out.push("<blockquote>" + inline(quote[1]) + "</blockquote>"); continue; }
    closeList();
    out.push("<p>" + inline(line.trim()) + "</p>");
  }
  closeList();
  if (inCode) out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>");
  return out.join("\n");
};

const ASSET_SKIP = /(speed-server|manifest\.json)/i;
const ASSET_OK = /\.(exe|msi|msix|zip|txt)$/i;

const assetsHtml = (rel) => {
  const list = (rel.assets || []).filter((a) => ASSET_OK.test(a.name) && !ASSET_SKIP.test(a.name));
  if (!list.length) return "";
  const chips = list.map((a) => '<a class="chip" href="' + esc(a.browser_download_url) + '" rel="noopener noreferrer">' + esc(a.name) + ' <span>' + fmtSize(a.size) + "</span></a>");
  return '<div class="assets">' + chips.join("") + "</div>";
};

const releaseHtml = (rel, isLatest, key) => {
  const tag = rel.tag_name || "";
  const name = rel.name || tag;
  const date = fmtDate(rel.published_at);
  const notes = mdToHtml(rel.body);
  const hasNotes = notes.trim().length > 0;
  const notesBlock = hasNotes
    ? '<details class="notes" ' + (isLatest ? "open" : "") + '><summary>更新说明 / RELEASE NOTES</summary><div class="md">' + notes + "</div></details>"
    : "";
  return [
    '<article class="rel" id="' + esc(key + "-" + tag) + '">',
    '<div class="rel-head">',
    '<span class="ver">' + esc(tag) + "</span>",
    '<span class="rel-name">' + esc(name) + "</span>",
    isLatest ? '<span class="latest">LATEST</span>' : "",
    '<time datetime="' + esc(date) + '">' + esc(date) + "</time>",
    "</div>",
    assetsHtml(rel),
    notesBlock,
    '<div class="rel-links"><a href="' + esc(rel.html_url) + '" rel="noopener noreferrer">发布页 / RELEASE ↗</a></div>',
    "</article>"
  ].filter(Boolean).join("\n");
};

const productHtml = (item, releases) => {
  const latest = releases[0];
  const cards = releases.map((rel, i) => releaseHtml(rel, i === 0, item.key)).join("\n");
  return [
    '<section class="product" id="' + item.key + '">',
    '<header class="prod-head">',
    "<div>",
    '<div class="role">' + esc(item.role) + "</div>",
    '<h2>' + esc(item.name) + ' <span class="zh">' + esc(item.zh) + "</span></h2>",
    "</div>",
    '<div class="prod-meta">',
    '<span>' + releases.length + " 次发布 / " + (latest ? latest.tag_name : "—") + "</span>",
    '<a href="https://github.com/' + item.repo + '/releases" rel="noopener noreferrer">GitHub Releases ↗</a>',
    "</div>",
    "</header>",
    '<div class="releases">' + cards + "</div>",
    "</section>"
  ].join("\n");
};

const CSS = [
  ":root{--paper:#F1EFE9;--ink:#101214;--dim:#5c646d;--faint:#8b929a;--orange:#D9480F;--hair:rgba(16,18,20,.18);--hair-soft:rgba(16,18,20,.09)}",
  "*{box-sizing:border-box}",
  "html,body{margin:0;padding:0}",
  "body{background-color:var(--paper);color:var(--ink);background-image:linear-gradient(to right,rgba(16,18,20,.06) 1px,transparent 1px),linear-gradient(to bottom,rgba(16,18,20,.06) 1px,transparent 1px);background-size:24px 24px;font:14px/1.6 'IBM Plex Sans','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Noto Sans CJK SC',sans-serif;-webkit-font-smoothing:antialiased}",
  "a{color:inherit;text-decoration:none}",
  "::selection{background:var(--orange);color:#fff}",
  ".mono,.kicker,.role,.prod-meta,.ver,.latest,.chip,.rel-links,.stats,.foot,.rev,.notes summary,.md h3,.md h4,.md h5,time{font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace}",
  ".bar{position:sticky;top:0;z-index:10;border-bottom:1px solid var(--hair);background:rgba(241,239,233,.95)}",
  ".bar-in{max-width:1180px;margin:0 auto;padding:0 clamp(18px,3vw,40px);height:60px;display:flex;align-items:center;gap:20px}",
  ".brand{font-family:'Archivo Narrow',sans-serif;font-weight:800;font-size:22px;letter-spacing:-.01em}",
  ".rev{font-size:10px;letter-spacing:.14em;color:var(--dim);border:1px solid var(--hair);padding:2px 6px}",
  ".bar-nav{margin-left:auto;display:flex;gap:18px;font-size:12.5px;color:var(--dim)}",
  ".bar-nav a:hover{color:var(--orange)}",
  ".wrap{max-width:1180px;margin:0 auto;padding:0 clamp(18px,3vw,40px) 72px}",
  ".hero{padding:64px 0 44px;border-bottom:1px solid var(--hair)}",
  ".kicker{display:inline-flex;align-items:center;gap:9px;font-size:10.5px;letter-spacing:.2em;text-transform:uppercase;color:var(--dim)}",
  ".dot{width:6px;height:6px;background:var(--orange);display:inline-block}",
  "h1{font-family:'Archivo Narrow','PingFang SC','Microsoft YaHei',sans-serif;font-weight:700;font-size:clamp(42px,6.4vw,84px);line-height:.98;letter-spacing:-.02em;margin:22px 0 0}",
  ".lede{max-width:760px;margin:22px 0 0;font-size:15px;line-height:1.8;color:#3a4046}",
  ".stats{display:flex;flex-wrap:wrap;gap:8px 22px;margin:26px 0 0;font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}",
  ".stats span{display:inline-flex;align-items:center;gap:8px}",
  ".stats span::before{content:'';width:14px;height:1px;background:var(--hair)}",
  ".jump{display:flex;flex-wrap:wrap;gap:9px;margin:22px 0 0}",
  ".jump a{font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim);border:1px solid var(--hair);padding:4px 10px}",
  ".jump a:hover{color:var(--orange);border-color:var(--orange)}",
  ".product{padding:56px 0 20px;border-bottom:1px solid var(--hair);scroll-margin-top:74px}",
  ".prod-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:14px;margin-bottom:26px}",
  ".role{font-size:10.5px;letter-spacing:.16em;text-transform:uppercase;color:var(--orange);margin-bottom:8px}",
  "h2{font-family:'Archivo Narrow',sans-serif;font-weight:700;font-size:clamp(28px,3.4vw,42px);line-height:1.05;letter-spacing:-.01em;margin:0}",
  "h2 .zh{font-family:'IBM Plex Sans','PingFang SC',sans-serif;font-weight:400;font-size:14px;color:var(--faint);margin-left:8px;letter-spacing:0}",
  ".prod-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}",
  ".prod-meta a{border-bottom:1px solid var(--hair);padding-bottom:2px}",
  ".prod-meta a:hover{color:var(--orange);border-color:var(--orange)}",
  ".rel{border-top:1px solid var(--hair-soft);padding:22px 0 18px}",
  ".rel:first-child{border-top:1px solid var(--hair)}",
  ".rel-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px}",
  ".ver{font-size:12.5px;font-weight:600;letter-spacing:.02em;border:1px solid var(--hair);padding:2px 8px;color:var(--ink)}",
  ".rel-name{font-size:14.5px;font-weight:500;letter-spacing:-.005em}",
  ".latest{font-size:8.5px;letter-spacing:.16em;color:#fff;background:var(--orange);padding:2px 6px}",
  "time{margin-left:auto;font-size:10.5px;letter-spacing:.08em;color:var(--faint)}",
  ".assets{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0 4px}",
  ".chip{font-size:10.5px;border:1px solid var(--hair);padding:3px 8px;color:#3a4046;letter-spacing:.01em;overflow-wrap:anywhere}",
  ".chip span{color:var(--faint);margin-left:4px}",
  ".chip:hover{border-color:var(--orange);color:var(--orange)}",
  ".chip:hover span{color:var(--orange)}",
  ".notes{margin-top:10px}",
  ".notes summary{cursor:pointer;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);list-style:none;display:inline-flex;align-items:center;gap:8px}",
  ".notes summary::-webkit-details-marker{display:none}",
  ".notes summary::before{content:'+';font-size:12px;line-height:1}",
  ".notes[open] summary::before{content:'−'}",
  ".notes[open] summary{color:var(--dim)}",
  ".md{margin-top:12px;max-width:880px;font-size:13.5px;line-height:1.8;color:#3a4046;overflow-wrap:anywhere}",
  ".md h3,.md h4,.md h5,.md h6{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--ink);margin:16px 0 6px;font-weight:600}",
  ".md p{margin:6px 0}",
  ".md ul{margin:6px 0;padding-left:18px}",
  ".md li{margin:2px 0}",
  ".md code{font-size:12px;background:rgba(16,18,20,.07);padding:1px 4px;word-break:break-all}",
  ".md a{color:var(--orange);border-bottom:1px solid rgba(217,72,15,.35)}",
  ".md pre{overflow-x:auto;background:rgba(16,18,20,.06);border:1px solid var(--hair-soft);padding:10px 12px;font-size:12px}",
  ".md blockquote{border-left:2px solid var(--hair);margin:8px 0;padding-left:12px;color:var(--dim)}",
  ".md hr{border:0;border-top:1px solid var(--hair-soft);margin:14px 0}",
  ".rel-links{margin-top:10px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}",
  ".rel-links a{border-bottom:1px solid var(--hair-soft)}",
  ".rel-links a:hover{color:var(--orange);border-color:var(--orange)}",
  ".foot{border-top:1px solid var(--hair);margin-top:40px;padding-top:22px;display:flex;flex-wrap:wrap;gap:8px 20px;justify-content:space-between;font-size:10.5px;letter-spacing:.08em;color:var(--faint)}",
  ".foot a{border-bottom:1px solid var(--hair-soft)}",
  ".foot a:hover{color:var(--orange)}",
  "@media(max-width:640px){.hero{padding:40px 0 30px}.product{padding:38px 0 12px}time{margin-left:0;width:100%}.rev{display:none}.bar-in{height:56px;gap:12px}.bar-nav{gap:14px;font-size:12px}.h1{}}".replace(".h1{}", "")
].join("\n");

async function fetchReleases(item) {
  const headers = { "User-Agent": "wintools-changelog", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const res = await fetch("https://api.github.com/repos/" + item.repo + "/releases?per_page=" + MAX_RELEASES, { headers });
  if (!res.ok) throw new Error(item.repo + " -> HTTP " + res.status);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error(item.repo + " -> unexpected payload");
  return json.filter((r) => !r.draft).slice(0, MAX_RELEASES);
}

const data = await Promise.all(REPOS.map(async (item) => ({ item, releases: await fetchReleases(item) })));
const total = data.reduce((n, d) => n + d.releases.length, 0);
const latestAll = data.map((d) => d.releases[0] && d.releases[0].tag_name).filter(Boolean);

const html = [
  "<!DOCTYPE html>",
  '<html lang="zh-CN">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<title>变更日志 — WINTOOLS</title>",
  '<meta name="description" content="WINTOOLS 三条 Windows 工具产品线的完整发布历史，数据直接来自 GitHub Releases。">',
  '<link rel="stylesheet" href="../assets/fonts/fonts.css">',
  "<style>",
  CSS,
  "</style>",
  "</head>",
  "<body>",
  '<header class="bar"><div class="bar-in">',
  '<a class="brand" href="/">WINTOOLS</a>',
  '<span class="rev">REV. 2025.04 / CHANGELOG</span>',
  '<nav class="bar-nav"><a href="/">首页</a><a href="/#downloads">下载</a><a href="/#paper">论文</a></nav>',
  "</div></header>",
  '<main class="wrap">',
  '<section class="hero">',
  '<div class="kicker"><span class="dot"></span>04.5 / 变更日志 · CHANGELOG</div>',
  "<h1>每一次发布，<br>都有据可查。</h1>",
  '<p class="lede">三条产品线、' + total + ' 次发布。版本号、日期、产物体积与更新说明全部直接来自 GitHub Releases——我们没有润色，也没有删掉「修复：偶发」这种句子。</p>',
  '<div class="stats"><span>3 条产品线</span><span>' + total + ' 次发布</span><span>最新 ' + esc(latestAll.join(" / ")) + "</span><span>自动生成</span></div>",
  '<div class="jump">' + data.map((d) => '<a href="#' + d.item.key + '">' + esc(d.item.name) + " ↓</a>").join("") + "</div>",
  "</section>",
  data.map((d) => productHtml(d.item, d.releases)).join("\n"),
  '<footer class="foot"><span>本页由 tools/build-changelog.mjs 从 GitHub Releases 自动生成；版本以各仓库 Release 为准。</span><span><a href="/">← 返回首页</a></span></footer>',
  "</main>",
  "</body>",
  "</html>"
].join("\n");

const cwd = process.cwd();
const outDir = existsSync(join(cwd, "extras")) ? join(cwd, "extras", "changelog") : join(cwd, "changelog");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.html"), html);
console.log("changelog written:", join(outDir, "index.html"), html.length + " bytes");
console.log("products:", data.map((d) => d.item.key + "=" + d.releases.length).join(", "), "| total:", total);
