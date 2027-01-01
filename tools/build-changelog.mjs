#!/usr/bin/env node
/**
 * WINTOOLS changelog generator.
 * Fetches GitHub Releases for the five product repos and renders a static page.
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
  { key: "windows-health-manager", repo: "guoyu901010/windows-health-manager-releases", name: "Windows Health Manager", zh: "系统健康管家", role: "旗舰 // SYSTEM" },
  { key: "netops", repo: "guoyu901010/NetOps", name: "NetOps", zh: "网络诊断助手", role: "网络运维 // EVIDENCE" },
  { key: "file-recovery", repo: "guoyu901010/FileRecoveryTool-releases", name: "FileRecoveryTool", zh: "误删文件恢复", role: "数据恢复 // RECOVERY" },
  { key: "appdata-analyzer", repo: "guoyu901010/appdata-analyzer", name: "AppData Analyzer", zh: "AppData 空间分析器", role: "空间分析 // APPDATA" }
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
  .replace(/`([^`]+)`/g, "<code>$1</code>")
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
  const relId = key + "-" + tag;
  const date = fmtDate(rel.published_at);
  const notes = mdToHtml(rel.body);
  const hasNotes = notes.trim().length > 0;
  const notesBlock = hasNotes
    ? '<details class="notes" ' + (isLatest ? "open" : "") + '><summary>更新说明 / RELEASE NOTES</summary><div class="md">' + notes + "</div></details>"
    : "";
  return [
    '<article class="rel" id="' + esc(relId) + '">',
    '<div class="rel-head">',
    '<span class="ver">' + esc(tag) + "</span>",
    '<span class="rel-name">' + esc(name) + "</span>",
    isLatest ? '<span class="latest">LATEST</span>' : "",
    '<button type="button" class="copy-link" data-copy-id="' + esc(relId) + '" data-copy-label="COPY LINK" aria-label="Copy link to ' + esc(relId) + '">COPY LINK</button>',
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
  ".brand{font-family:'IBM Plex Sans',sans-serif;font-weight:800;font-size:22px;letter-spacing:-.01em}",
  ".rev{font-size:10px;letter-spacing:.14em;color:var(--dim);border:1px solid var(--hair);padding:2px 6px}",
  ".bar-nav{margin-left:auto;display:flex;gap:18px;font-size:12.5px;color:var(--dim)}",
  ".bar-nav a:hover{color:var(--orange)}",
  ".wrap{max-width:1180px;margin:0 auto;padding:0 clamp(18px,3vw,40px) 72px}",
  ".hero{padding:64px 0 44px;border-bottom:1px solid var(--hair)}",
  ".kicker{display:inline-flex;align-items:center;gap:9px;font-size:10.5px;letter-spacing:.2em;text-transform:uppercase;color:var(--dim)}",
  ".dot{width:6px;height:6px;background:var(--orange);display:inline-block}",
  "h1{font-family:'IBM Plex Sans','PingFang SC','Microsoft YaHei',sans-serif;font-weight:700;font-size:clamp(42px,6.4vw,84px);line-height:.98;letter-spacing:-.02em;margin:22px 0 0}",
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
  "h2{font-family:'IBM Plex Sans',sans-serif;font-weight:700;font-size:clamp(28px,3.4vw,42px);line-height:1.05;letter-spacing:-.01em;margin:0}",
  "h2 .zh{font-family:'IBM Plex Sans','PingFang SC',sans-serif;font-weight:400;font-size:14px;color:var(--faint);margin-left:8px;letter-spacing:0}",
  ".prod-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim)}",
  ".prod-meta a{border-bottom:1px solid var(--hair);padding-bottom:2px}",
  ".prod-meta a:hover{color:var(--orange);border-color:var(--orange)}",
  ".rel{border-top:1px solid var(--hair-soft);padding:22px 0 18px;scroll-margin-top:74px}",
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
  ".copy-link{font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;line-height:1.5;letter-spacing:.14em;text-transform:uppercase;padding:2px 7px;border:1px solid var(--hair);border-radius:0;background:transparent;color:var(--dim);cursor:pointer;transition:background-color .12s linear,color .12s linear,border-color .12s linear}",
  ".copy-link:hover{background:var(--ink);border-color:var(--ink);color:var(--paper)}",
  ".copy-link:active{background:var(--orange);border-color:var(--orange);color:#fff}",
  ".copy-link:focus-visible{outline:2px solid var(--orange);outline-offset:2px}",
  ".copy-link.is-copied,.copy-link.is-copied:hover{background:var(--orange);border-color:var(--orange);color:#fff}",
  ".copy-toast{position:fixed;left:50%;bottom:26px;z-index:60;max-width:calc(100vw - 32px);transform:translateX(-50%);background:var(--ink);color:var(--paper);border:1px solid var(--ink);padding:8px 12px;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;letter-spacing:.1em;text-transform:uppercase;text-align:center;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .15s linear,visibility 0s linear .15s}",
  ".copy-toast.is-visible{opacity:1;visibility:visible;transition:opacity .15s linear,visibility 0s linear 0s}",
  "@media (prefers-reduced-motion: reduce){.copy-link,.copy-toast{transition:none!important}}",
  ".foot{border-top:1px solid var(--hair);margin-top:40px;padding-top:22px;display:flex;flex-wrap:wrap;gap:8px 20px;justify-content:space-between;font-size:10.5px;letter-spacing:.08em;color:var(--faint)}",
  ".foot a{border-bottom:1px solid var(--hair-soft)}",
  ".foot a:hover{color:var(--orange)}",
"@media(max-width:640px){.hero{padding:40px 0 30px}.product{padding:38px 0 12px}time{margin-left:0;width:100%}.rev{display:none}.bar-in{height:56px;gap:12px}.bar-nav{gap:14px;font-size:12px}.h1{}}".replace(".h1{}", ""),
`
/* R10 Quiet Editorial Hardware (guizang.ai aesthetic) */
:root{--bg:#FFFFFF;--bg-raised:#FAFAF9;--canvas:#F5F5F4;--ink:#141513;--ink-2:#3D3E3B;--dim:#6B6D68;--faint:#9FA19B;--accent:#E5484D;--orange:#E5484D;--hair:rgba(20,21,19,.11);--hair-soft:rgba(20,21,19,.07);--sans:'IBM Plex Sans','PingFang SC','Hiragino Sans GB','Noto Sans SC','Microsoft YaHei',system-ui,sans-serif;--mono:'IBM Plex Mono',ui-monospace,'SF Mono',Menlo,monospace}
html{background:var(--bg);transition:background-color .3s,color .3s}
html[data-theme="dark"]{--bg:#0F110E;--bg-raised:#161815;--canvas:#151714;--ink:#F0F0EE;--ink-2:#C9CAC6;--dim:#8F928B;--faint:#5E615B;--accent:#FF6369;--orange:#FF6369;--hair:rgba(240,240,238,.12);--hair-soft:rgba(240,240,238,.08)}
body{background-color:var(--bg);background-image:none;color:var(--ink);font:15px/1.65 var(--sans);-webkit-font-smoothing:antialiased;transition:background-color .3s,color .3s}
::selection{background:var(--accent);color:#fff}
.wrap{max-width:1320px;padding:0 clamp(20px,3.2vw,40px) 84px}
.bar{background:color-mix(in srgb,var(--bg) 94%,transparent);border-bottom:.5px solid var(--hair);backdrop-filter:saturate(1.4) blur(20px);-webkit-backdrop-filter:saturate(1.4) blur(20px)}
.bar-actions{display:flex;align-items:center;gap:4px;flex:none}
.ctrl-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:32px;height:32px;padding:0 10px;border:0;border-radius:999px;background:transparent;color:var(--dim);font-family:var(--mono);font-size:12px;cursor:pointer;transition:color .18s,background-color .18s}
.ctrl-btn:hover{background:var(--canvas);color:var(--ink)}
.ctrl-btn svg{width:15px;height:15px}
#theme-toggle .ico-sun{display:none}
html[data-theme="dark"] #theme-toggle .ico-moon{display:none}
html[data-theme="dark"] #theme-toggle .ico-sun{display:block}
html[data-theme="dark"] .jump a:hover{background:#1D201C}
html[data-theme="dark"] .latest{color:#0F110E}
.bar-in{max-width:1320px;height:56px;padding:0 clamp(20px,3.2vw,40px);gap:16px}
.brand{font-family:var(--sans);font-weight:600;font-size:15px;line-height:1;letter-spacing:-.01em;display:inline-flex;align-items:center;gap:8px;color:var(--ink)}
.brand::after{content:"";display:inline-block;width:6px;height:6px;border-radius:1px;background:var(--accent)}
.rev{font-family:var(--mono);font-size:10px;letter-spacing:.06em;color:var(--faint);border:0;padding:0;margin-left:4px}
.bar-nav{gap:4px;font-family:var(--sans);font-size:14px;color:var(--dim)}
.bar-nav a{padding:6px 12px;border-radius:999px}
.bar-nav a:hover{color:var(--ink);background:var(--canvas)}
.hero{padding:clamp(56px,8vw,96px) 0 clamp(36px,5vw,56px);border-bottom:1px solid var(--hair);background:transparent;box-shadow:none;color:var(--ink);border-radius:0;margin-top:0}
.kicker{font-family:var(--mono);font-size:11px;font-weight:400;letter-spacing:.08em;color:var(--faint);display:block;padding:0;background:transparent;border:0}
.dot{display:none}
h1{font-family:var(--sans);font-weight:500;font-size:clamp(32px,3.6vw,48px);line-height:1.2;letter-spacing:-.025em;margin-top:14px;color:var(--ink)}
.lede{max-width:44em;margin-top:14px;font-size:16px;line-height:1.72;color:var(--dim)}
.stats{gap:8px 22px;margin-top:20px;font-family:var(--mono);font-size:11px;color:var(--faint)}
.jump{gap:8px;margin-top:22px}
.jump a{font-family:var(--sans);font-size:12.5px;font-weight:500;text-transform:none;letter-spacing:0;color:var(--ink);background:var(--canvas);border:0;border-radius:999px;padding:7px 14px;transition:background .18s}
.jump a:hover{background:#ECECEA;color:var(--ink)}
.product{padding:clamp(44px,5.5vw,68px) 0 18px;border-bottom:1px solid var(--hair);scroll-margin-top:76px}
.prod-head{align-items:flex-end;gap:14px;margin-bottom:22px}
.role{font-family:var(--mono);font-size:11px;color:var(--faint);margin-bottom:6px}
h2{font-family:var(--sans);font-weight:500;font-size:clamp(22px,2.2vw,28px);letter-spacing:-.02em}
h2 .zh{font-family:var(--sans);font-weight:400;font-size:14px;color:var(--dim);margin-left:10px}
.prod-meta{gap:8px 18px;font-family:var(--mono);font-size:11px;color:var(--faint)}
.rel{border-top:0;padding:18px 18px;margin:4px -18px;border-radius:16px;transition:background .2s;scroll-margin-top:76px}
.rel:first-child{border-top:0}
.rel:hover{background:var(--bg-raised)}
.rel-head{gap:8px 12px}
.ver{font-family:var(--mono);font-size:11px;font-weight:500;border:0;border-radius:999px;padding:3px 10px;color:var(--ink);background:var(--canvas)}
.rel-name{font-family:var(--sans);font-size:15px;font-weight:500;color:var(--ink)}
.latest{font-family:var(--mono);font-size:9.5px;color:#fff;background:var(--ink);border-radius:999px;padding:3px 8px}
time{margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--faint)}
.chip{font-family:var(--mono);font-size:10.5px;border:1px solid var(--hair);border-radius:999px;padding:4px 10px;color:var(--dim);background:transparent}
.chip:hover{border-color:var(--ink);color:var(--ink)}
.notes summary{font-family:var(--sans);font-size:12.5px;color:var(--dim)}
.md{margin-top:12px;max-width:56em;font-family:var(--sans);font-size:14px;line-height:1.78;color:var(--ink-2)}
.md code{font-family:var(--mono);font-size:12px;background:var(--canvas);padding:1px 5px;border-radius:4px}
.md a{color:var(--ink);border-bottom:1px solid var(--hair)}
.md pre{overflow-x:auto;background:#141513;color:#F0F0EE;border-radius:16px;padding:14px 16px;font-size:12px}
.md blockquote{border-left:2px solid var(--accent);margin:10px 0;padding-left:14px;color:var(--dim)}
.copy-link{font-family:var(--mono);font-size:10px;padding:2px 8px;border:0;border-radius:999px;background:transparent;color:var(--faint)}
.copy-link:hover,.copy-link.is-copied{background:var(--canvas);color:var(--ink)}
.copy-toast{background:var(--ink);color:var(--bg);border:0;border-radius:999px;padding:10px 18px;font-family:var(--sans);font-size:13px}
.foot{border-top:1px solid var(--hair);margin-top:56px;padding:24px 0 36px;color:var(--dim);font-family:var(--sans);font-size:12.5px}
@media(max-width:760px){.rel{margin:4px 0;padding:14px 0}time{margin-left:0;width:100%}.chip{font-size:9.5px}.foot{margin-top:40px;font-size:12px}}
`
].join("\n");

const COPY_JS = `<script>
(function () {
  "use strict";
  if (window.__wtCopyLinkInit) return;
  window.__wtCopyLinkInit = true;
  var COPIED_MS = 1600;
  var TOAST_MS = 2400;
  var toast = null;
  var toastTimer = null;

  function showToast(message) {
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "copy-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add("is-visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove("is-visible");
    }, TOAST_MS);
  }

  function legacyCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.left = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    var ok = false;
    try {
      area.select();
      area.setSelectionRange(0, area.value.length);
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopy(text); }
      );
    }
    return Promise.resolve(legacyCopy(text));
  }

  function restore(button) {
    button.classList.remove("is-copied");
    button.textContent = button.getAttribute("data-copy-label") || "COPY LINK";
  }

  document.addEventListener("click", function (event) {
    var button = event.target && event.target.closest ? event.target.closest(".copy-link") : null;
    if (!button) return;
    var id = button.getAttribute("data-copy-id") || "";
    if (!id) return;
    var href = location.origin + "/changelog/#" + id;
    copyText(href).then(function (ok) {
      if (!ok) {
        showToast("复制失败 / COPY FAILED — 请手动复制地址栏链接");
        return;
      }
      if (button.__wtCopyTimer) clearTimeout(button.__wtCopyTimer);
      button.textContent = "COPIED ✓";
      button.classList.add("is-copied");
      button.__wtCopyTimer = setTimeout(function () {
        button.__wtCopyTimer = null;
        restore(button);
      }, COPIED_MS);
    });
  });
})();
</script>`;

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
  '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 64 64\'%3E%3Crect width=\'64\' height=\'64\' rx=\'16\' fill=\'%23141513\'/%3E%3Ccircle cx=\'32\' cy=\'32\' r=\'17\' fill=\'none\' stroke=\'%23FFFFFF\' stroke-opacity=\'.42\' stroke-width=\'3\'/%3E%3Ccircle cx=\'32\' cy=\'32\' r=\'5\' fill=\'%23FFFFFF\'/%3E%3Crect x=\'43\' y=\'13\' width=\'8\' height=\'8\' rx=\'2\' fill=\'%23E5484D\'/%3E%3C/svg%3E">',
  '<meta name="theme-color" content="#FFFFFF">',
  '<meta name="description" content="WINTOOLS ' + data.length + ' 条 Windows 工具产品线的完整发布历史，数据直接来自 GitHub Releases。">',
  '<link rel="alternate" type="application/atom+xml" title="WINTOOLS Releases" href="/feed.xml">',
  '<script>try{if(localStorage.getItem("wintools-lang")==="en"){document.documentElement.classList.add("lang-en");document.documentElement.lang="en";}var __t=localStorage.getItem("wintools-theme");if(__t==="dark"||(!__t&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)){document.documentElement.setAttribute("data-theme","dark");var __m=document.querySelector(\'meta[name="theme-color"]\');if(__m)__m.setAttribute("content","#0F110E");}}catch(e){}</script>',
  '<link rel="stylesheet" href="../assets/fonts/fonts.css">',
  "<style>",
  CSS,
  "</style>",
  "</head>",
  "<body>",
  '<header class="bar"><div class="bar-in">',
  '<a class="brand" href="/">WINTOOLS</a>',
  '<span class="rev">REV. 2027.01 / CHANGELOG</span>',
  '<nav class="bar-nav"><a href="/">首页</a><a href="/compare/">对比</a><a href="/#downloads">下载</a><a href="/#paper">论文</a></nav>',
  '<div class="bar-actions"><button class="ctrl-btn" id="theme-toggle" type="button" aria-label="切换深浅色主题"><svg class="ico-moon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><svg class="ico-sun" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg></button><button class="ctrl-btn" id="lang-toggle" type="button" aria-label="Switch to English"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.9 2.6 14.1 0 17M12 3.5c-2.6 2.9-2.6 14.1 0 17"/></svg><span>EN</span></button></div>',
  "</div></header>",
  '<main class="wrap">',
  '<section class="hero">',
  '<div class="kicker"><span class="dot"></span>04.5 / 变更日志 · CHANGELOG</div>',
  "<h1>每一次发布，<br>都有据可查。</h1>",
      '<p class="lede">' + data.length + ' 条产品线、' + total + ' 次发布。版本号、日期、产物体积与更新说明全部直接来自 GitHub Releases——我们没有润色，也没有删掉「修复：偶发」这种句子。</p>',
      '<div class="stats"><span>' + data.length + ' 条产品线</span><span>' + total + ' 次发布</span><span>最新 ' + esc(latestAll.join(" / ")) + "</span><span>自动生成</span></div>",
  '<div class="jump">' + data.map((d) => '<a href="#' + d.item.key + '">' + esc(d.item.name) + " ↓</a>").join("") + "</div>",
  "</section>",
  data.map((d) => productHtml(d.item, d.releases)).join("\n"),
  '<footer class="foot"><span>本页由 tools/build-changelog.mjs 从 GitHub Releases 自动生成；版本以各仓库 Release 为准。</span><span><a href="/">← 返回首页</a></span></footer>',
  "</main>",
  COPY_JS,
  `<script>(function(){var h=document.documentElement,m=document.querySelector('meta[name="theme-color"]'),tb=document.getElementById('theme-toggle'),lb=document.getElementById('lang-toggle'),ll=lb&&lb.querySelector('span');var EN={'首页':'Home','对比':'Compare','下载':'Downloads','论文':'Preprint','← 返回首页':'← Home','04.5 / 变更日志 · CHANGELOG':'04.5 / CHANGELOG','每一次发布，':'Every release,','都有据可查。':'on the record.','自动生成':'Auto-generated','更新说明 / RELEASE NOTES':'RELEASE NOTES','发布页 / RELEASE ↗':'RELEASE ↗','单点前沿 // DISK':'SINGLE-POINT FRONTIER // DISK','网络探针 // PACKET':'PACKET PROBE // NET','旗舰 // SYSTEM':'FLAGSHIP // SYSTEM','网络运维 // EVIDENCE':'NETOPS // EVIDENCE','数据恢复 // RECOVERY':'RECOVERY // DISK','空间分析 // APPDATA':'APPDATA // ANALYSIS','C 盘清理助手':'C: cleanup utility','网络诊断':'Network diagnostics','系统健康管家':'System health','网络诊断助手':'Network ops','误删文件恢复':'File recovery','AppData 空间分析器':'AppData analyzer','本页由 tools/build-changelog.mjs 从 GitHub Releases 自动生成；版本以各仓库 Release 为准。':'Generated by tools/build-changelog.mjs from GitHub Releases; versions track each repo’s published tags.'};function tr(s){if(EN[s])return EN[s];var mm;if((mm=s.match(/^(\\d+) 条产品线、(\\d+) 次发布。版本号、日期、产物体积与更新说明全部直接来自 GitHub Releases——我们没有润色，也没有删掉「修复：偶发」这种句子。$/)))return mm[1]+' product lines, '+mm[2]+' releases. Version numbers, dates, asset sizes, and release notes come straight from GitHub Releases — unedited.';if((mm=s.match(/^(\\d+) 条产品线$/)))return mm[1]+' products';if((mm=s.match(/^(\\d+) 次发布$/)))return mm[1]+' releases';if((mm=s.match(/^最新 (.+)$/)))return 'Latest '+mm[1];return null;}var recs=[];var w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,{acceptNode:function(n){var p=n.parentElement;if(!p||p.closest('script,style,svg,#lang-toggle,.md'))return NodeFilter.FILTER_REJECT;var k=n.nodeValue.replace(/\\s+/g,' ').trim();return tr(k)?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT;}});var nd;while((nd=w.nextNode())){var raw=nd.nodeValue,k=raw.replace(/\\s+/g,' ').trim(),l=(raw.match(/^\\s*/)||[''])[0],r=(raw.match(/\\s*$/)||[''])[0];recs.push({n:nd,zh:raw,en:l+tr(k)+r});}function syncM(){if(m)m.setAttribute('content',h.getAttribute('data-theme')==='dark'?'#0F110E':'#FFFFFF');}function applyL(lang){var en=lang==='en';recs.forEach(function(x){x.n.nodeValue=en?x.en:x.zh;});document.title=en?'Changelog — WINTOOLS':'变更日志 — WINTOOLS';h.lang=en?'en':'zh-CN';h.classList.toggle('lang-en',en);if(ll)ll.textContent=en?'中':'EN';if(lb)lb.setAttribute('aria-label',en?'Switch to Chinese':'Switch to English');if(tb)tb.setAttribute('aria-label',en?'Toggle light/dark theme':'切换深浅色主题');try{localStorage.setItem('wintools-lang',en?'en':'zh');}catch(e){}}if(tb)tb.addEventListener('click',function(){var nx=h.getAttribute('data-theme')==='dark'?'light':'dark';if(nx==='dark')h.setAttribute('data-theme','dark');else h.removeAttribute('data-theme');syncM();try{localStorage.setItem('wintools-theme',nx);}catch(e){}});if(lb)lb.addEventListener('click',function(){applyL(h.classList.contains('lang-en')?'zh':'en');});syncM();applyL(h.classList.contains('lang-en')?'en':'zh');})();</script>`,
  "</body>",
  "</html>"
].join("\n");

const cwd = process.cwd();
// Deploy repo has a root changelog/ directory (and a leftover extras/data dir),
// while the workspace only has extras/changelog/. Prefer the root directory when
// it already exists so the weekly CI workflow updates the file it commits.
const outDir = existsSync(join(cwd, "changelog")) ? join(cwd, "changelog") : join(cwd, "extras", "changelog");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.html"), html);
console.log("changelog written:", join(outDir, "index.html"), html.length + " bytes");
console.log("products:", data.map((d) => d.item.key + "=" + d.releases.length).join(", "), "| total:", total);
