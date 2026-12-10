# WINTOOLS — Windows 工具家族官网

线上地址：**https://guoyu901010.github.io/**
支持 **中文（默认）/ English** 切换（导航栏 中/EN，选择存于 `localStorage`，无服务端）。

页面把三款真实的 Windows 工具包装成一条「模型家族」产品线（伪学术发布语气）：

| 产品 | 版本 | 体积 | 许可 |
| --- | --- | --- | --- |
| CDriveCleaner | v3.0.31 | 138.2 MiB 安装包 · 69.1 MiB 便携版 | MIT |
| Net Diagnostic | v1.1.3 | 3.84 MiB MSI · 9.97 MiB 免安装 | Proprietary |
| Windows Health Manager | v0.27.1 | 14.7 MiB 安装包 · 24.7 MiB 便携版 · 12.4 MiB msix | Proprietary |

页面包含：Three.js 磁盘主视觉（可拖拽旋转 / 滚轮缩放 / PLAY 全屏检视）、产品家族、实机截图、
伪基准图表、三档规格对比、推荐语、预印本文献区（含 BibTeX 复制）、下载区（直连 GitHub Releases，
页面内附 SHA-256）与自嘲脚注。

## 文件结构

```
index.html                       单文件页面（内容 + i18n 字典 + Three.js 模块）
assets/
  tailwind.css                   编译产物，由 workflow 自动重建
  fonts/fonts.css + *.woff2      自托管字体（Archivo Narrow / IBM Plex Sans / IBM Plex Mono 子集）
  three.module.js                Three.js r161
  addons/environments/RoomEnvironment.js
  shots/*.jpg                    实机截图
tailwind.config.js               Tailwind 主题（colors / fontFamily / borderRadius）
tailwind.input.css               @tailwind 指令入口
.github/workflows/build-tailwind.yml
```

页面无第三方运行时依赖：字体、Three.js、CSS 全部同源。

## 部署方式

站点由 GitHub Pages 从 `main` 分支根目录直接发布，**push 即部署**。

### Tailwind CSS 自动重建

`.github/workflows/build-tailwind.yml`：当 `index.html`、`tailwind.config.js` 或
`tailwind.input.css` 变化时，在 CI 中用 tailwindcss@3.4.19 重新编译
`assets/tailwind.css`，若产物有变化则自动提交（提交信息带 `[skip ci]` 防止循环）。

因此新增 Tailwind 工具类后**不需要**手动编译，push 即可。

### 一键本地部署（工作区）

工作区里的 `tools/deploy.mjs` 把「重编译 CSS → 同步 index.html 与 assets → commit →
push → 轮询线上直到 HTML/CSS 哈希与本地一致」串成一条命令：

```bash
node tools/deploy.mjs --message "Describe the change"
node tools/deploy.mjs --verify-only   # 只做线上校验，不改文件
```

### 手动兜底

```bash
cd build/tw && node node_modules/tailwindcss/lib/cli.js -c tailwind.config.js -i input.css -o out.css --minify
cp out.css ../../assets/tailwind.css
# 同步 index.html 与 assets/ 到本仓库后：
git add -A && git commit -m "..." && git push origin main
```

GitHub Pages 对 HTML/静态资源使用 `Cache-Control: max-age=600`，推送后边缘节点可能缓存旧版本数分钟；
校验时带 `?cb=<timestamp>` 并强制刷新。

## 分享链接（可独立分享的产品入口）

| 链接 | 落点 |
| --- | --- |
| `/cdrivecleaner/` | 产品家族 → CDriveCleaner 卡片 |
| `/net-diagnostic/` | 产品家族 → Net Diagnostic 卡片 |
| `/windows-health-manager/` | 产品家族 → Windows Health Manager 卡片 |

这些目录里各有一个极轻量的跳转页（`<meta refresh>` + `location.replace`，目标为 `/#product-*`），
页面自身在带 hash 打开时会把目标卡片滚动到视口顶部（兼容直接分享 `/#product-*` 的场景）。
同时提供 `robots.txt` 与 `sitemap.xml`。

## 校验值

页面下载区的 SHA-256 直接取自 GitHub Releases API 中发布资产的 digest，可在下载行内展开核对。

## 变更日志（`/changelog/`）

`tools/build-changelog.mjs` 从三个 release 仓库的 GitHub Releases 拉取版本、日期、产物体积与更新说明，
渲染成静态页 `changelog/index.html`（含每款产品的最新 8 次发布）。

- 手动重建：在仓库根目录或工作区根目录执行 `node tools/build-changelog.mjs`
- CI：`.github/workflows/build-changelog.yml` 每周一 03:00 UTC 自动重建并提交（提交信息带 `[skip ci]`），
  也可在 Actions 页手动触发
- 部署前重建：`node tools/deploy.mjs --changelog --message "..."`

## 自定义域名（未配置）

如需绑定自有域名：在仓库 Settings → Pages → Custom domain 填写域名，或在根目录放 `CNAME` 文件，
并在 DNS 侧按 GitHub 文档配置 A / AAAA / CNAME 记录。当前未绑定。
