# 2026-12-21 21:50:00 运维看板告警卡片限高 5 行与最多 20 条滚动查看

- 时间：2026-12-21 21:50:00
- 范围：
  - `frontend/src/modules/dashboard/DashboardPage.vue`
  - `frontend/src/modules/dashboard/DashboardPage.test.ts`
  - `tests/e2e/dashboard-page-layout.spec.js`
  - `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`
- 备份路径：`/root/backups/dashboard-alerts-scroll-20261221_215100/`（含 MANIFEST.sha256，覆盖改动前文件；`Web_UI/base-path.js` 未改动）
- 生产变更：无（生产 `/root/workspace/ops-platform` 只读未动）
- 改动：
  - 运维看板「近期告警与异常」列表最多展示 20 条：已有异常（最多 6 条）优先，其余名额由告警填充（告警按严重/告警中优先排序后截取）；页头计数、全景观测节点、KPI 与状态文案仍按完整数据统计，不受列表截断影响。
  - 列表容器固定最大高度约 5 行（`max-height: 300px`，`overflow-y: auto`，`overscroll-behavior: contain`，细滚动条），超出内容通过卡片内下滑查看，卡片高度不再随告警数量无限延长。
  - 新增单测：告警 25 条时列表 20 行（18 告警 + 2 异常）、计数仍按 25 条统计；异常 6 条时列表 20 行（14 告警 + 6 异常）。新增 e2e 用例：列表固定约 5 行高度、最多 20 条、初始可见约 5 行、下滑后可见底部条目，并输出浅/暗截图。
  - 重建前端产物并盖章：`console.js?v=a5b192d174`、`console.css?v=ebf4a7dc39`；`app.html` 保留 `base-path.js?v=a60e31d94b`（本地 `base-path.js` 未上传）。
- 验证命令与结果：
  - 本地：`npx vue-tsc --noEmit` 通过；`npx vitest run src/modules/dashboard/DashboardPage.test.ts` 11 passed；`npx playwright test tests/e2e/dashboard-page-layout.spec.js` 2 passed（浅/暗截图 `_work/dashboard-page/`）；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 完成；`npm run test:versions`/`test:assets` 通过（`test:ui-kit` 本地无 git 仓库无法执行，远端执行）。
  - 远端（测试环境 `/root/workspace/ops-platform-v2`）：`cd frontend && npx vue-tsc --noEmit` 通过（TSC_OK）；`npx vitest run src/modules/dashboard/DashboardPage.test.ts` 11 passed；`bash scripts/check_webui_anchors.sh` 全部通过；`npm run test:versions`/`test:assets` 通过；`npm run test:ui-kit` 通过（扫描 4 个改动文件无违规）；重启 `ops-platform-v2-test.service` active；`http://127.0.0.1:18091/app.html` 200，`http://cop.sangfor.com/test/app.html` 引用 `console.css?v=ebf4a7dc39`、`console.js?v=a5b192d174`、`base-path.js?v=a60e31d94b`。
- 回滚步骤：从 `/root/backups/dashboard-alerts-scroll-20261221_215100/` 按原相对路径拷回改动文件，然后 `systemctl restart ops-platform-v2-test.service`；或对新提交执行 `git revert <commit>`。
