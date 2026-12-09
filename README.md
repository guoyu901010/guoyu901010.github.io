# KERN-1 — a model card for Windows utilities

Live site: **https://guoyu901010.github.io/**

Languages: **中文（默认）** · English toggle in the nav. The choice is stored locally (`kern-lang`), no server involved.

KERN Research publishes three real Windows system utilities as if they were frontier model releases:

| Release | Product | Version | Footprint | License |
| --- | --- | --- | --- | --- |
| KERN-1 Nano | CDriveCleaner | v3.0.31 | 69.1 MB .exe (72,432,261 B) | MIT |
| KERN-1 Net | Net Diagnostic | v1.1.3 | 9.97 MB .exe · 3.84 MB MSI | Proprietary |
| KERN-1 Pro Max | Windows Health Manager | v0.27.1 | 14.7 MB installer · 24.7 MB portable | Proprietary |

Downloads:
[CDriveCleaner](https://github.com/guoyu901010/CDriveCleaner-releases/releases/latest) ·
[Net Diagnostic](https://github.com/guoyu901010/net-diagnostic-releases/releases/latest) ·
[Windows Health Manager](https://github.com/guoyu901010/windows-health-manager-releases/releases/latest) ·
[Gitee mirror](https://gitee.com/guoyu901010/CDriveCleaner/releases)

The page is a single static HTML file: a scroll-driven Three.js visual, fake benchmark charts,
a spec table, formal-but-absurd endorsements, a preprint with BibTeX, and a Chinese colophon.

## This repository

This is the **deployed build**, generated from a self-contained single-file page:

- `index.html` — deployed page; Archivo / IBM Plex Mono inlined as base64 data URIs
- `assets/three.module.js` — Three.js r161, self-hosted via an import map
- `assets/addons/environments/RoomEnvironment.js` — lighting environment

No external CDNs at runtime, no build step. Push to `main` and GitHub Pages serves it as-is.

## Notes

The parody is in the presentation. Version numbers, file sizes, test counts, and download links are
real as of 2026-12-09 (v3.0.31, v1.1.3, v0.27.1); the benchmarks, citations, peer reviews, and
testimonials are not. The Chinese colophon at the bottom is the only part written by a human
without coffee.