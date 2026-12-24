# 运维看板全景观测增加动态效果暂停按钮

- 时间：2026-12-24 16:00
- 范围：
  - `frontend/src/modules/dashboard/DashboardPage.vue`
  - `frontend/src/modules/dashboard/DashboardPage.test.ts`
  - `tests/e2e/dashboard-page-layout.spec.js`
  - `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`
  - `changelog/2026-12-24_160500_dashboard-pano-pause.md`
- 备份路径：`/root/backups/dashboard-pano-pause-20261224_160500/`（`files/` 改动文件原版、`pre_build/` 构建前 app.html 与 console-assets 产物、`MANIFEST.sha256`）
- 生产变更：无（仅测试环境 `/root/workspace/ops-platform-v2` 与测试服务 `ops-platform-v2-test.service`）
- 改动：
  - 全景观测卡片头部（`统一纳管 → 智能编排 → 双向回流 · 实时流转` 右侧）新增 naive-ui `NButton`（`.pano-motion-toggle`，size small）：运行态显示「暂停」+ Pause 图标，点击后显示「继续」+ Play 图标；`aria-label`/`title` 同步为「暂停全景观测动态效果」/「继续全景观测动态效果」。
  - 暂停时：`<section id="dashboard-panorama">` 增加 `is-pano-paused` 类，CSS `animation-play-state: paused` 冻结连线流动（`.conn`）、运行环/光晕（`.phub-ring`/`.phub-halo`）、统计柱（`.ps-bars i`）、时间轴当前步骤脉冲（`.pano-timeline li.current .tl-dot`）；同时调用 `svg.pauseAnimations()` 冻结 SMIL `animateMotion` 粒子（`panoSvg` 模板 ref），恢复时 `unpauseAnimations()`。
  - SMIL 粒子路径、数量、时长与 `prefers-reduced-motion` 行为均未改；页面数据刷新逻辑未改。
  - 单测 `DashboardPage.test.ts` 新增 1 用例（11→12）：暂停/恢复切换 `is-pano-paused`、按钮文案「暂停」↔「继续」、`pauseAnimations`/`unpauseAnimations` 各调用 1 次。
  - e2e `dashboard-page-layout.spec.js` 新增 1 用例（2→3）：断言 `.conn` 与 `.ps-bars i` 的 `animation-play-state`（running→paused→running）、`svg.animationsPaused()`（false→true→false）、暂停 400ms 内 SMIL 粒子 `getBoundingClientRect().x` 位移 <1px，并保留暗色暂停态截图 `_work/dashboard-page/pano-paused-dark.png`。
- 验证命令与结果：
  - 本地 `cd frontend && npx vue-tsc --noEmit`：通过；`npx vitest run src/modules/dashboard`：12 passed。
  - 本地 `npx playwright test tests/e2e/dashboard-page-layout.spec.js --reporter=line`：3 passed（15:59）；截图 `dark.png`/`light.png`/`pano-paused-dark.png` 人工核对：按钮位于全景观测头部右侧、浅/暗色均可见、暂停态显示「继续」。
  - 本地 `node scripts/check_console_assets.js --write`（源码树 180 文件，tree_sha256=8621527b730e6e63…）、`node scripts/stamp_asset_versions.js --write`（console.js?v=5e61568ca5、console.css?v=93d0e0b43a）、`npm run test:versions`、`npm run test:assets` 通过；`check_ui_kit.js` 扫描两文件 0 违规。
  - 远端：`node --check tests/e2e/dashboard-page-layout.spec.js`、`npx vue-tsc --noEmit`、`npx vitest run src/modules/dashboard`、`npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets`、`bash scripts/check_webui_anchors.sh`、`bash scripts/review_hook.sh` 通过；重建后 `systemctl restart ops-platform-v2-test.service` active，`/test/app.html` 200 且引用新 console 版本。
- 回滚步骤：
  1. `systemctl stop ops-platform-v2-test.service`
  2. `cp -a /root/backups/dashboard-pano-pause-20261224_160500/files/frontend/src/modules/dashboard/DashboardPage.vue /root/workspace/ops-platform-v2/frontend/src/modules/dashboard/`（同法恢复 `DashboardPage.test.ts`、`tests/e2e/dashboard-page-layout.spec.js`）
  3. `cp -a /root/backups/dashboard-pano-pause-20261224_160500/pre_build/console.js pre_build/console.css` 到 `Web_UI/console-assets/`，恢复 `pre_build/app.html`、`pre_build/console-assets.manifest.json`
  4. `systemctl start ops-platform-v2-test.service`，确认 `/test/app.html` 200
  5. 以新提交覆盖回滚（禁止 `git undo commit`）
