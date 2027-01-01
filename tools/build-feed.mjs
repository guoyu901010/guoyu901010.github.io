#!/usr/bin/env node
/**
 * WINTOOLS Atom feed generator.
 * Fetches the latest GitHub Releases for the same six product repos as
 * build-changelog.mjs and renders a static Atom 1.0 feed.
 *
 * Usage:
 *   node tools/build-feed.mjs
 *
 * Output: feed.xml (deploy repo / CI, when a root feed.xml already exists) or
 * extras/feed.xml (workspace). Optional env GITHUB_TOKEN raises the GitHub API
 * rate limit (used in CI).
 *
 * The rendering helpers and validateAtomFeed() are exported so
 * verify/feed-test.mjs and tools/preflight.mjs can exercise them offline.
 */
import { writeFileSync, mkdirSync, existsSync, renameSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SITE = "https://wintools-8mm.pages.dev";
export const ATOM_NS = "http://www.w3.org/2005/Atom";
export const FEED_PATH = "/feed.xml";
export const FEED_TITLE = "WINTOOLS Releases";
export const MAX_ENTRIES = 30;
export const SUMMARY_MAX = 500;
const FETCH_PER_REPO = 10;

// Keep in sync with REPOS in tools/build-changelog.mjs (verify/feed-test.mjs checks it).
export const PRODUCTS = [
  { key: "cdrivecleaner", repo: "guoyu901010/CDriveCleaner-releases", name: "CDriveCleaner" },
  { key: "net-diagnostic", repo: "guoyu901010/net-diagnostic-releases", name: "Net Diagnostic" },
  { key: "windows-health-manager", repo: "guoyu901010/windows-health-manager-releases", name: "Windows Health Manager" },
  { key: "netops", repo: "guoyu901010/NetOps", name: "NetOps" },
  { key: "file-recovery", repo: "guoyu901010/FileRecoveryTool-releases", name: "FileRecoveryTool" },
  { key: "appdata-analyzer", repo: "guoyu901010/appdata-analyzer", name: "AppData Analyzer" }
];

/* ---------------- text helpers ---------------- */

// XML 1.0 forbids most C0 controls, U+FFFE/U+FFFF and lone surrogates.
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function escapeXml(value) {
  return String(value ?? "")
    .replace(XML_INVALID, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try { return String.fromCodePoint(code); } catch { return whole; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
  });
}

function isXmlChar(code) {
  return code === 0x9 || code === 0xa || code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff);
}

/** Return the first malformed entity reference in raw XML text, or null. */
function entityError(text) {
  let i = 0;
  while ((i = text.indexOf("&", i)) !== -1) {
    const semi = text.indexOf(";", i + 1);
    if (semi === -1) return "raw '&' (unterminated entity reference)";
    if (semi - i > 24) return "raw '&' (entity reference is too long)";
    const body = text.slice(i + 1, semi);
    let ok;
    if (/^#[0-9]+$/.test(body)) ok = isXmlChar(parseInt(body.slice(1), 10));
    else if (/^#x[0-9a-fA-F]+$/.test(body)) ok = isXmlChar(parseInt(body.slice(2), 16));
    else ok = Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body);
    if (!ok) return "invalid entity &" + body + ";";
    i = semi + 1;
  }
  return null;
}

/** Convert a GitHub Release markdown body into readable plain text. */
export function markdownToPlain(body) {
  let text = String(body ?? "").replace(/\r\n?/g, "\n");
  text = text.replace(/```[^\n]*\n?/g, "\n");                              // code fences
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");                   // images -> alt
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)");           // links -> text (url)
  text = text.replace(/<(https?:\/\/[^>\s]+)>/g, "$1");                   // autolinks
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, " ");                        // inline HTML tags
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "");                    // headings
  text = text.replace(/^[ \t]{0,3}>[ \t]?/gm, "");                          // blockquotes
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, "- ");                        // bullets
  text = text.replace(/^[ \t]*\d+[.)][ \t]+/gm, "");                        // ordered list numbers
  text = text.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "");                   // horizontal rules
  text = text.replace(/~~([^~]+)~~/g, "$1");                              // strikethrough
  text = text.replace(/\*\*([^*]+?)\*\*/g, "$1");                         // bold
  text = text.replace(/__([^_]+?)__/g, "$1");
  text = text.replace(/(`+)([^`]+?)\1/g, "$2");                           // inline code (single or double backticks)
  text = text.replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?=[^\w*]|$)/g, "$1$2"); // italic
  text = text.replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?=[^\w_]|$)/g, "$1$2");
  text = decodeEntities(text);                                            // &amp; -> &
  text = text.replace(XML_INVALID, "");                                   // drop chars XML cannot carry
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/ *\n */g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/** One-line, length-bounded plain-text summary (code-point safe). */
export function makeSummary(body, max = SUMMARY_MAX) {
  const limit = Math.max(1, Math.floor(Number(max) || SUMMARY_MAX));
  const plain = markdownToPlain(body).replace(/\s+/g, " ").trim();
  const chars = Array.from(plain);
  if (chars.length <= limit) return plain;
  return chars.slice(0, limit).join("").trimEnd() + "…";
}

/* ---------------- entry building ---------------- */

function asIsoDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Turn one GitHub Release into a plain-object Atom entry (or null to skip). */
export function toEntry(product, release) {
  if (!product || !release || typeof release !== "object") return null;
  if (release.draft === true) return null;
  const tag = String(release.tag_name || release.name || "").trim();
  const updated = asIsoDate(release.updated_at) || asIsoDate(release.published_at) || asIsoDate(release.created_at);
  const published = asIsoDate(release.published_at) || updated;
  if (!updated || !published) return null;
  const fallbackUrl = "https://github.com/" + product.repo + "/releases" + (tag ? "/tag/" + encodeURIComponent(tag) : "");
  const link = typeof release.html_url === "string" && /^https:\/\/github\.com\/[^\s]+$/.test(release.html_url)
    ? release.html_url
    : fallbackUrl;
  return {
    product: product.key,
    productName: product.name,
    repo: product.repo,
    tag,
    title: (product.name + " " + (tag || "release")).trim(),
    id: link,
    link,
    published,
    updated,
    publishedTs: Date.parse(published),
    updatedTs: Date.parse(updated),
    summary: makeSummary(release.body) || (product.name + " " + (tag || "release") + " 已发布，完整说明见 Release 页面。"),
    authorName: product.name,
    authorUri: "https://github.com/" + product.repo,
    categoryTerm: product.key,
    categoryLabel: product.name
  };
}

/**
 * Flatten [{ item, releases }] groups into newest-first entries, capped at `max`.
 * Every product's newest release is guaranteed a slot (so one quiet product is not
 * squeezed out by busier repos); the remaining slots go to the newest entries overall.
 */
export function collectEntries(groups, { max = MAX_ENTRIES } = {}) {
  const entries = [];
  for (const group of groups || []) {
    const item = group && group.item;
    for (const rel of (group && group.releases) || []) {
      const entry = toEntry(item, rel);
      if (entry) entries.push(entry);
    }
  }
  entries.sort((a, b) =>
    b.publishedTs - a.publishedTs ||
    b.updatedTs - a.updatedTs ||
    (a.product < b.product ? -1 : a.product > b.product ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  if (entries.length <= limit) return entries;
  const picked = new Set();
  const seenProducts = new Set();
  for (const entry of entries) {
    if (picked.size >= limit) break;
    if (seenProducts.has(entry.product)) continue;
    seenProducts.add(entry.product);
    picked.add(entry.id);
  }
  for (const entry of entries) {
    if (picked.size >= limit) break;
    picked.add(entry.id);
  }
  return entries.filter((entry) => picked.has(entry.id)).slice(0, limit);
}

/* ---------------- Atom rendering ---------------- */

export function renderFeed(entries, { site = SITE, title = FEED_TITLE, subtitle = "WINTOOLS 六款 Windows 工具的发布更新，数据直接来自 GitHub Releases。" } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) throw new Error("renderFeed requires at least one entry");
  const base = String(site).replace(/\/+$/, "");
  const stamps = list.map((e) => (Number.isFinite(e.updatedTs) ? e.updatedTs : Date.parse(e.updated))).filter(Number.isFinite);
  if (!stamps.length) throw new Error("renderFeed requires entries with valid updated timestamps");
  const feedUpdated = new Date(Math.max(...stamps)).toISOString().replace(/\.\d{3}Z$/, "Z");
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="' + ATOM_NS + '" xml:lang="zh-CN">',
    "  <id>" + escapeXml(base + "/") + "</id>",
    "  <title>" + escapeXml(title) + "</title>",
    "  <subtitle>" + escapeXml(subtitle) + "</subtitle>",
    '  <link rel="alternate" type="text/html" href="' + escapeXml(base + "/") + '"/>',
    '  <link rel="self" type="application/atom+xml" href="' + escapeXml(base + FEED_PATH) + '"/>',
    "  <updated>" + escapeXml(feedUpdated) + "</updated>",
    "  <author>",
    "    <name>WINTOOLS</name>",
    "    <uri>" + escapeXml(base + "/") + "</uri>",
    "  </author>",
    "  <generator>WINTOOLS tools/build-feed.mjs</generator>"
  ];
  for (const e of list) {
    lines.push(
      "  <entry>",
      "    <title>" + escapeXml(e.title) + "</title>",
      "    <id>" + escapeXml(e.id) + "</id>",
      '    <link rel="alternate" type="text/html" href="' + escapeXml(e.link) + '"/>',
      "    <published>" + escapeXml(e.published) + "</published>",
      "    <updated>" + escapeXml(e.updated) + "</updated>",
      '    <summary type="text">' + escapeXml(e.summary) + "</summary>",
      "    <author>",
      "      <name>" + escapeXml(e.authorName) + "</name>",
      "      <uri>" + escapeXml(e.authorUri) + "</uri>",
      "    </author>",
      '    <category term="' + escapeXml(e.categoryTerm) + '" label="' + escapeXml(e.categoryLabel) + '"/>',
      "  </entry>"
    );
  }
  lines.push("</feed>");
  return lines.join("\n") + "\n";
}

/* ---------------- minimal XML parser + Atom validator ---------------- */

const XML_NAME = /^[A-Za-z_][\w.:-]*/;

/**
 * Tiny dependency-free well-formedness parser. It is intentionally strict:
 * no DOCTYPE/ENTITY declarations, only the five predefined entities plus
 * numeric character references, exactly one root element, balanced tags.
 * Returns { ok, errors, root } where root is the first element node.
 */
export function parseXml(xml) {
  const source = String(xml ?? "").replace(/^\uFEFF/, "");
  const errors = [];
  const fail = (msg) => { if (errors.length < 25) errors.push(msg); };
  const doc = { type: "document", name: "#document", attrs: {}, children: [] };
  const stack = [doc];
  const current = () => stack[stack.length - 1];
  let i = 0;

  const appendText = (raw, cdata = false) => {
    if (!raw) return;
    if (!cdata) {
      const entErr = entityError(raw);
      if (entErr) fail(entErr + " near offset " + i);
    }
    if (current() === doc) {
      if (raw.trim()) fail("text outside the root element");
      return;
    }
    current().children.push({ type: "text", value: cdata ? raw : decodeEntities(raw) });
  };

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) { appendText(source.slice(i)); i = source.length; break; }
    if (lt > i) appendText(source.slice(i, lt));
    i = lt;
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end === -1) { fail("unterminated comment"); break; }
      if (source.slice(i + 4, end).includes("--")) fail("'--' inside XML comment");
      i = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", i)) {
      const end = source.indexOf("]]>", i + 9);
      if (end === -1) { fail("unterminated CDATA section"); break; }
      appendText(source.slice(i + 9, end), true);
      i = end + 3;
      continue;
    }
    if (source.startsWith("<?", i)) {
      const end = source.indexOf("?>", i + 2);
      if (end === -1) { fail("unterminated processing instruction"); break; }
      i = end + 2;
      continue;
    }
    if (source.startsWith("<!", i)) { fail("DOCTYPE/ENTITY declarations are not allowed"); break; }
    if (source.startsWith("</", i)) {
      const end = source.indexOf(">", i + 2);
      if (end === -1) { fail("unterminated closing tag"); break; }
      const name = source.slice(i + 2, end).trim();
      const open = stack.pop();
      if (!open || open === doc) { fail("unexpected closing tag </" + name + ">"); break; }
      if (open.name !== name) { fail("mismatched closing tag </" + name + "> for <" + open.name + ">"); break; }
      i = end + 1;
      continue;
    }
    // start / self-closing tag: find the '>' that is not inside a quoted value
    let j = i + 1;
    let quote = null;
    while (j < source.length) {
      const ch = source[j];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
      j++;
    }
    if (j >= source.length) { fail("unterminated start tag near offset " + i); break; }
    let rawTag = source.slice(i + 1, j);
    const selfClosing = /\/\s*$/.test(rawTag);
    if (selfClosing) rawTag = rawTag.replace(/\/\s*$/, "");
    const nameMatch = rawTag.match(XML_NAME);
    if (!nameMatch) { fail("invalid tag name near offset " + i); i = j + 1; continue; }
    const name = nameMatch[0];
    const attrs = {};
    const attrText = rawTag.slice(name.length);
    const attrRe = /\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    let k = 0;
    while (k < attrText.length) {
      if (/^\s*$/.test(attrText.slice(k))) break;
      attrRe.lastIndex = k;
      const m = attrRe.exec(attrText);
      if (!m) { fail("malformed attribute in <" + name + ">"); break; }
      if (Object.prototype.hasOwnProperty.call(attrs, m[1])) fail("duplicate attribute '" + m[1] + "' on <" + name + ">");
      const value = m[2] !== undefined ? m[2] : m[3];
      const entErr = entityError(value);
      if (entErr) fail(entErr + " in attribute '" + m[1] + "' of <" + name + ">");
      attrs[m[1]] = decodeEntities(value);
      k = attrRe.lastIndex;
    }
    const node = { type: "element", name, attrs, children: [] };
    const parent = current();
    if (parent === doc && doc.children.some((c) => c.type === "element")) fail("multiple root elements");
    parent.children.push(node);
    if (!selfClosing) stack.push(node);
    i = j + 1;
  }
  if (stack.length > 1) fail("unclosed element <" + stack[stack.length - 1].name + ">");
  const roots = doc.children.filter((c) => c.type === "element");
  if (!roots.length) fail("missing root element");
  const root = roots[0] || null;
  if (root && root.name !== "feed") fail("root element must be <feed>, got <" + root.name + ">");
  return { ok: errors.length === 0, errors, root };
}

const childElements = (node, name) => ((node && node.children) || []).filter((c) => c.type === "element" && c.name === name);
const firstChild = (node, name) => childElements(node, name)[0] || null;
const textOf = (node) => ((node && node.children) || []).filter((c) => c.type === "text").map((c) => c.value).join("");
const attrOf = (node, name) => (node && node.attrs && Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null);
const ISO8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isIsoDate = (value) => ISO8601.test(String(value || "")) && !Number.isNaN(Date.parse(value));

/**
 * Validate a rendered Atom feed: well-formed XML, Atom namespace, feed-level
 * id/title/updated/self/alternate links, at least one entry, bounded entry
 * count, newest-first order, unique ids, release links, summary/author/category.
 */
export function validateAtomFeed(xml, { maxEntries = MAX_ENTRIES } = {}) {
  const parsed = parseXml(xml);
  const errors = [...parsed.errors];
  const root = parsed.root;
  if (!root) return { ok: false, errors, entryCount: 0, entries: [] };

  if (attrOf(root, "xmlns") !== ATOM_NS) errors.push('<feed> must declare xmlns="' + ATOM_NS + '"');
  const feedId = textOf(firstChild(root, "id")).trim();
  if (!feedId) errors.push("feed <id> is missing");
  const feedTitle = textOf(firstChild(root, "title")).trim();
  if (!feedTitle) errors.push("feed <title> is missing");
  const feedUpdated = textOf(firstChild(root, "updated")).trim();
  if (!isIsoDate(feedUpdated)) errors.push("feed <updated> is not an ISO 8601 timestamp: " + feedUpdated);
  const links = childElements(root, "link");
  const self = links.find((l) => attrOf(l, "rel") === "self");
  const alternate = links.find((l) => attrOf(l, "rel") === "alternate" || !attrOf(l, "rel"));
  if (!self) errors.push('feed <link rel="self"> is missing');
  else {
    if (attrOf(self, "type") !== "application/atom+xml") errors.push("feed self link type must be application/atom+xml");
    if (!/\/feed\.xml$/.test(attrOf(self, "href") || "")) errors.push("feed self link href must end with /feed.xml");
  }
  if (!alternate) errors.push('feed <link rel="alternate"> is missing');
  const feedAuthor = firstChild(root, "author");
  if (!feedAuthor || !textOf(firstChild(feedAuthor, "name")).trim()) errors.push("feed <author><name> is missing");

  const entries = childElements(root, "entry");
  if (!entries.length) errors.push("feed has no <entry>");
  if (entries.length > maxEntries) errors.push("feed has " + entries.length + " entries (max " + maxEntries + ")");

  const ids = new Set();
  const rows = [];
  let prevPublished = Infinity;
  entries.forEach((entry, n) => {
    const where = "entry[" + (n + 1) + "]";
    const title = textOf(firstChild(entry, "title")).trim();
    if (!title) errors.push(where + " <title> is missing");
    const id = textOf(firstChild(entry, "id")).trim();
    if (!id) errors.push(where + " <id> is missing");
    else if (ids.has(id)) errors.push(where + " duplicate <id> " + id);
    ids.add(id);
    const entryLink = childElements(entry, "link").find((l) => attrOf(l, "rel") === "alternate" || !attrOf(l, "rel"));
    const href = entryLink ? attrOf(entryLink, "href") : null;
    if (!href) errors.push(where + ' <link rel="alternate" href="..."> is missing');
    else if (!/^https:\/\/github\.com\/guoyu901010\/[^/\s]+\/releases\//.test(href)) errors.push(where + " link is not a guoyu901010 GitHub release URL: " + href);
    const published = textOf(firstChild(entry, "published")).trim();
    const updated = textOf(firstChild(entry, "updated")).trim();
    if (!isIsoDate(published)) errors.push(where + " <published> is not ISO 8601: " + published);
    if (!isIsoDate(updated)) errors.push(where + " <updated> is not ISO 8601: " + updated);
    if (isIsoDate(published) && isIsoDate(updated) && Date.parse(published) > Date.parse(updated)) errors.push(where + " <published> is later than <updated>");
    if (isIsoDate(published)) {
      const ts = Date.parse(published);
      if (ts > prevPublished) errors.push(where + " is newer than the previous entry (entries must be newest-first)");
      prevPublished = ts;
    }
    const summary = textOf(firstChild(entry, "summary"));
    if (!summary.trim()) errors.push(where + " <summary> is missing or empty");
    const author = firstChild(entry, "author");
    if (!author || !textOf(firstChild(author, "name")).trim()) errors.push(where + " <author><name> is missing");
    const category = firstChild(entry, "category");
    if (!category || !attrOf(category, "term")) errors.push(where + " <category term=...> is missing");
    rows.push({
      title, id, link: href || "", published, updated, summary,
      category: category ? attrOf(category, "term") : null
    });
  });

  return {
    ok: errors.length === 0, errors, entryCount: entries.length, entries: rows,
    feedId, feedTitle, feedUpdated, selfHref: self ? attrOf(self, "href") : null
  };
}

/* ---------------- output path + CLI ---------------- */

/** Workspace writes extras/feed.xml; deploy repo / CI (root feed.xml exists) writes the root. */
export function resolveOutputPath(cwd = process.cwd()) {
  const base = resolve(cwd);
  return existsSync(join(base, "feed.xml")) ? join(base, "feed.xml") : join(base, "extras", "feed.xml");
}

function writeAtomically(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, content, "utf8");
  try {
    renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

async function fetchReleases(item) {
  const headers = { "User-Agent": "wintools-feed", Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  const res = await fetch("https://api.github.com/repos/" + item.repo + "/releases?per_page=" + FETCH_PER_REPO, { headers });
  if (!res.ok) throw new Error(item.repo + " -> HTTP " + res.status);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error(item.repo + " -> unexpected payload");
  return json.filter((r) => r && r.draft !== true);
}

async function main() {
  const groups = await Promise.all(PRODUCTS.map(async (item) => ({ item, releases: await fetchReleases(item) })));
  const entries = collectEntries(groups, { max: MAX_ENTRIES });
  if (!entries.length) throw new Error("no published releases found across " + PRODUCTS.length + " repositories");
  const xml = renderFeed(entries);
  const check = validateAtomFeed(xml, { maxEntries: MAX_ENTRIES });
  if (!check.ok) throw new Error("generated feed failed validation: " + check.errors.join("; "));
  const out = resolveOutputPath(process.cwd());
  writeAtomically(out, xml);
  const bytes = Buffer.byteLength(xml, "utf8");
  console.log("feed written:", out, bytes + " bytes");
  const perProduct = PRODUCTS.map((p) => p.key + "=" + entries.filter((e) => e.product === p.key).length).join(", ");
  console.log("entries:", entries.length, "|", perProduct, "| updated:", check.feedUpdated);
}

const invokedDirectly = (() => {
  try {
    return !!process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((e) => {
    console.error("feed build failed:", (e && e.message) || e);
    process.exitCode = 1;
  });
}
