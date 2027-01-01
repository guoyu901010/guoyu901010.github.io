#!/usr/bin/env node
/**
 * Build a clean static publish directory for Cloudflare Pages.
 *
 * Workspace layout (source of truth):
 *   index.html + assets/ + extras/*  ->  build/cf-pages/
 *
 * Flattened deploy-repo layout (GitHub Actions / mirror):
 *   index.html + assets/ + root page dirs + data/ + root files  ->  build/cf-pages/
 *
 * Only public site files are copied; tools/, verify/, build/, .github/, .git
 * and legacy duplicates are never uploaded to Cloudflare Pages.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "build", "cf-pages");
const WORKSPACE = existsSync(join(ROOT, "extras", "compare", "index.html"));
const PUBLIC_DIRS = [
  "assets",
  "data",
  "changelog",
  "compare",
  "cdrivecleaner",
  "net-diagnostic",
  "windows-health-manager",
  "netops",
  "file-recovery",
  "appdata-analyzer",
];
const PUBLIC_FILES = ["index.html", "404.html", "robots.txt", "sitemap.xml", "feed.xml"];

function copyIfExists(src, dest) {
  if (!existsSync(src)) return false;
  cpSync(src, dest, { recursive: true, force: true });
  return true;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

if (WORKSPACE) {
  copyIfExists(join(ROOT, "index.html"), join(OUT, "index.html"));
  copyIfExists(join(ROOT, "assets"), join(OUT, "assets"));
  for (const name of readdirSync(join(ROOT, "extras"))) {
    copyIfExists(join(ROOT, "extras", name), join(OUT, name));
  }
} else {
  for (const name of PUBLIC_FILES) copyIfExists(join(ROOT, name), join(OUT, name));
  for (const name of PUBLIC_DIRS) copyIfExists(join(ROOT, name), join(OUT, name));
  for (const name of readdirSync(ROOT)) {
    if (/^[a-f0-9]{8,128}\.txt$/i.test(name)) copyIfExists(join(ROOT, name), join(OUT, name));
  }
}

const required = [
  "index.html",
  "404.html",
  "robots.txt",
  "sitemap.xml",
  "feed.xml",
  "assets/tailwind.css",
  "assets/manual.pdf",
  "assets/shots/file-recovery.webp",
  "assets/shots/appdata-analyzer.webp",
  "data/latest.json",
  "data/downloads-history.json",
  "changelog/index.html",
  "compare/index.html",
];
const missing = required.filter((rel) => !existsSync(join(OUT, rel)));
if (missing.length) {
  console.error("Cloudflare Pages dist incomplete, missing: " + missing.join(", "));
  process.exit(1);
}
if (!statSync(join(OUT, "index.html")).isFile()) {
  console.error("Cloudflare Pages dist has no valid index.html");
  process.exit(1);
}
const keyFiles = readdirSync(OUT).filter((n) => /^[a-f0-9]{8,128}\.txt$/i.test(n));
if (!keyFiles.length) console.error("warning: no IndexNow key file in Cloudflare Pages dist");

let files = 0;
let bytes = 0;
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.isFile()) { files += 1; bytes += statSync(p).size; }
  }
};
walk(OUT);
console.log("Cloudflare Pages dist ready: " + OUT + " (" + files + " files, " + bytes + " bytes, layout=" + (WORKSPACE ? "workspace" : "deploy-repo") + ")");
