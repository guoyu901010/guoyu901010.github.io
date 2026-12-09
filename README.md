# KERN-1 — a model card for Windows utilities

Live site: **https://guoyu901010.github.io/**

KERN Research publishes three Windows system utilities as if they were frontier model releases:
`KERN-1 Nano` (CDriveCleaner, 1.9 MB single-point frontier), `KERN-1 Net` (Net Diagnostic,
12 MB packet-level observability), and `KERN-1 Pro Max` (Windows Health Manager, 480 MB
system-level SOTA). Built as a single static page with a scroll-driven Three.js visual, fake
benchmark charts, a spec sheet, endorsements, and a preprint.

## This repository

This is the **deployed build**, generated from a self-contained single-file page:

- `index.html` — page with fonts and Three.js inlined as data URIs (GitHub Pages friendly)
- `assets/three.module.js` — Three.js r161, self-hosted (source tree, for local build)
- `assets/addons/environments/RoomEnvironment.js` — lighting environment

No external CDNs at runtime, no build step. Push to `main` and GitHub Pages serves it as-is.

## Notes

All copy and numbers are intentionally fictional: the page is a parody of frontier-model release
sites. The cleanup, network, and system-monitoring features are real Windows utilities; the
benchmarks, citations, and peer reviews are not.

The Chinese colophon at the bottom is the only part written by a human without coffee.
