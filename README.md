# WINTOOLS — Windows 工具套件官网

线上地址：**https://guoyu901010.github.io/**
支持 **中文（默认）/ English** 双语切换与 **浅色 / 深色模式**（偏好存于 `localStorage`，首次访问默认跟随 `prefers-color-scheme`，全站 `/` · `/compare/` · `/changelog/` 无缝同步）。

| 产品 | 版本 | 主安装包 / 便携包 | 运行时 | 许可 | 测试通过 |
| --- | --- | --- | --- | --- | --- |
| CDriveCleaner | v3.0.31 | 138.2 MiB EXE · 69.1 MiB 便携版 | Win32 / .NET | MIT | 612 |
| Net Diagnostic | v1.1.3 | 3.84 MiB MSI · 9.97 MiB 免安装 | Rust | MIT | 408 |
| Windows Health Manager | v0.33.1 | 14.7 MiB EXE · 24.7 MiB 便携版 | Python + PySide6 | MIT | 389 |
| NetOps | v0.4.1 | 29.1 MiB EXE · 32.7 MiB 便携版 | Python 3.13 | MIT | 1,257 |
| FileRecoveryTool | v1.0.19 | 53.4 MiB MSI · 69.4 MiB 便携版 | .NET 8 + WPF | 未声明 | 3,001 |
| AppData Analyzer | v1.0.0 | 35.4 MiB 单文件 EXE | Python + PySide6 | 未声明 | 120 |

## 文件结构

```
index.html                       主站页面（静态 R10 首屏、单 <h1>、i18n 字典、Three.js 懒加载入口）
assets/
  site.css                       主站 R10 样式表（浅/深色主题、响应式、网格与打印隔离）
  tailwind.css                   Tailwind CSS v4.3.5 编译产物（v3 兼容层，不压缩保证跨平台一致）
  print.css                      A4 打印手册样式（11 页，源指纹校验）
  manual.pdf + manual.manifest.json  可下载打印手册与清单
  fonts/fonts.css + *.woff2      自托管 IBM Plex Sans / IBM Plex Mono 子集
  shots/*.webp                   真机桌面截图（1280px WebP）
  og/og-card.png                 R10 风格 1200×630 分享卡
  three.module.js + three.core.js + hero3d.js  Three.js 0.188.0 3D 盘片场景
compare/index.html               14 维度横向对比页（双语 + 深色）
changelog/index.html             GitHub Releases 变更日志页（双语 + 深色）
.github/workflows/               quality / health / refresh-stats / build-tailwind / build-changelog
```

页面零第三方运行时依赖：字体、CSS、Three.js 与截图全部同源。

## 部署与自动化

站点由 GitHub Pages 从 `main` 分支根目录直接发布，**push 即部署**。

- **一键部署（工作区）**：
  ```bash
  node tools/deploy.mjs --message "Describe the change"
  node tools/deploy.mjs --verify-only   # 仅检查线上状态
  ```
- **质量门禁（`tools/preflight.mjs`）**：SHA-256 校验 · 外链健康（25 项）· A4 打印预算 · 静态 SEO/资源检查（10 项）· 手册源指纹一致性 · 桌面/移动布局断言（14 项）。
- **CI 自动维护**：`quality.yml`（push/PR/每日）、`health.yml`（6h 巡检）、`refresh-stats.yml`（每日刷新下载量并提交快照）、`build-tailwind.yml`（CSS 确定性重建）、`build-changelog.yml`（每周重建变更日志）。

## 分享短链

`/cdrivecleaner/` · `/net-diagnostic/` · `/windows-health-manager/` · `/netops/` · `/file-recovery/` · `/appdata-analyzer/`（各自轻量跳转至 `/#product-*`），配套 `robots.txt` 与 `sitemap.xml`。
