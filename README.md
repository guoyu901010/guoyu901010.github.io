# KERN-1 — a model card for Windows utilities

Live site: **https://guoyu901010.github.io/**

KERN Research publishes three Windows system utilities as if they were frontier model releases:
`KERN-1 Nano` (CDriveCleaner), `KERN-1` (Windows Health Manager), and
`KERN-1 Pro Max` (the suite). Built as a single static page with a scroll-driven Three.js
visual, fake benchmark charts, a spec sheet, endorsements, and a preprint.

## This repository

This is the **deployed build**, generated from a self-contained single-file page:

- `index.html` — page with fonts inlined as data URIs (GitHub Pages friendly)
- `assets/three.module.js` — Three.js r161, self-hosted
- `assets/addons/environments/RoomEnvironment.js` — lighting environment

No external CDNs, no build step. Push to `main` and GitHub Pages serves it as-is.

## Notes

All copy and numbers are intentionally fictional: the page is a parody of AI model
launches, applied to a disk cleaner. Data is "self-reported" and footnotes are
load-bearing.
