# 人员管理页汇总卡片与外框重叠修复

- 时间：2026-12-15 11:26
- 环境：测试环境 `/root/workspace/ops-platform-v2`
- 生产环境：只读、零改动

## 问题原因

`PersonnelPage.vue` 的 `.summary-row` 同时命中了全局 `Web_UI/css/base.css` 的旧 `.summary-row` 样式（`border:1px solid`、`background`、`border-radius`、`padding:0 20px` 等）以及 `shell.css` 的 `.business-page .summary-row { padding:12px 0; }`。
四张指标卡各自已有边框/背景，外层 `.summary-row` 又画了一层外框，且左右 padding 为 0 → 卡片紧贴外框、与外框重叠（实测外框 x=270，首卡 x=271，只差 1px 边框）。

## 修改

文件：`frontend/src/modules/personnel/PersonnelPage.vue`（仅 scoped 样式）
- 将 `.summary-row` 改为 `.personnel-page .summary-row`，并重置外层的 `margin/padding/border/border-radius/background`，保留 4 列网格和 12px 间距。
- 不修改全局 `base.css` / `shell.css`，不影响其它页面。

## 构建与版本

- 更新 `Web_UI/console-assets/console.js`、`console.css`（备份：`/root/backups/personnel-summary-20261215_112621/`）
- `check_console_assets.js --write` 重盖章；`stamp_asset_versions.js --write` 更新 app.html 中 console 资源版本号（`console.js?v=7f51a73fdd`、`console.css?v=c75ab243d7`）

## 验证

- `npx vitest run`：13 文件 / 218 用例全绿
- `npx jest --no-coverage`：138 套件 / 3033 用例全绿
- `npx vue-tsc --noEmit`：零错误
- 护栏：版本号一致、产物指纹一致、Web_UI 锚点全部通过
- 真实浏览器（缓存破坏后）：人员页 4 张卡片独立展示，row padding=0/border=0/background透明；卡片与 row 左/上偏移均为 0；截图 `personnel-overlap-before.png` / `personnel-overlap-after.png`（本地 `_ops-refactor/_work/`）；personnel/environments/ops/test-suite/settings/test-plan 页面 console 零 error

## 回滚

```bash
B=/root/backups/personnel-summary-20261215_112621
cd /root/workspace/ops-platform-v2
cp -a $B/PersonnelPage.vue frontend/src/modules/personnel/PersonnelPage.vue
cp -a $B/console.js Web_UI/console-assets/console.js
cp -a $B/console.css Web_UI/console-assets/console.css
cp -a $B/console-assets.manifest.json Web_UI/console-assets.manifest.json
cp -a $B/app.html Web_UI/app.html
```
