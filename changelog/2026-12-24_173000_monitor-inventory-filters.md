# 接入管理平台接入清单支持关键字与状态过滤

- 时间：2026-12-24 17:30
- 范围：
  - `frontend/src/modules/monitoring/monitorModel.ts`
  - `frontend/src/modules/monitoring/monitorModel.test.ts`
  - `frontend/src/modules/monitoring/InventoryPanel.vue`
  - `frontend/src/modules/monitoring/InventoryPanel.test.ts`
  - `tests/e2e/monitor-inventory-health.spec.js`
  - `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`
  - `changelog/2026-12-24_173000_monitor-inventory-filters.md`
- 备份路径：`/root/backups/monitor-inventory-filters-20261224_173000/`（`files/` 改动文件原版、`pre_build/` 构建前 app.html 与 console-assets 产物、`MANIFEST.sha256`）
- 生产变更：无（仅测试环境 `/root/workspace/ops-platform-v2` 与测试服务 `ops-platform-v2-test.service`）
- 改动：
  - `monitorModel.ts` 新增 `filterInventoryEnvs(envs, { keyword, monitored, health })` 纯函数与 `InventoryMonitoredFilter` / `InventoryHealthFilter` / `InventoryFilter` 类型：关键字忽略大小写匹配 `env_key` / `cluster_ip`；`monitored` 区分已监控（`env.monitored`）/ 未监控；`health` 正常仅 `ok`，不正常包含 `abnormal` / `unknown` / `unmonitored`；多个条件叠加过滤。
  - `InventoryPanel.vue` 在接入清单表格上方新增筛选工具栏（`NFlex`）：监控状态下拉（全部监控状态 / 已监控 / 未监控，默认全部）、健康状态下拉（全部健康状态 / 正常 / 不正常，默认全部）、搜索框（占位「搜索环境名称 / 集群 IP」，可清空）、有筛选时显示「清除筛选」按钮、右侧显示「筛选后 X / Y 条」；表格数据改为过滤后的 `filteredItems`；筛选无结果时显示「没有符合筛选条件的环境」；筛选不改变后端请求与刷新逻辑（刷新后过滤器保留，按最新清单数据重新过滤）。
  - `InventoryPanel.vue` 末尾新增全局样式块，为 `#page-monitor .monitor-inventory` 内 `NInput` / `NSelect` 重置 `--n-border*` 与暗色 `--n-color*`（按 AGENTS.md §11.1 暗色主题输入框边框规范，暗色下筛选控件边框可见）。
  - `monitorModel.test.ts` 新增接入管理过滤用例（关键字大小写/集群 IP/空白关键字、监控状态、健康状态、多条件叠加）；`InventoryPanel.test.ts` 补充 `NFlex`/`NSelect`/`NInput` stub 与过滤交互用例（状态与健康筛选、关键字筛选、无匹配空态、清除筛选恢复）；`tests/e2e/monitor-inventory-health.spec.js` 新增过滤 e2e（4 条 mock 环境、筛选计数、正常/未监控/关键字过滤、空态与清除筛选、暗色输入框边框 `borderTopColor` 非透明），并在 `beforeEach` 重置 mock 环境数据避免用例间状态串扰。
- 验证命令与结果：
  - 本地 `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit`：通过；`node node_modules/vitest/vitest.mjs run src/modules/monitoring`：18 files / 206 tests passed（InventoryPanel 7、monitorModel 13）。
  - 本地 `npm run build` 成功（console.css 288.41 kB、console.js 2,609.78 kB）；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets` 通过；`check_ui_kit.js` 扫描 5 个改动文件 0 违规。
  - 本地 `node node_modules/@playwright/test/cli.js test tests/e2e/monitor-inventory-health.spec.js --reporter=line`：2 passed；截图 `_work/monitor-inventory-health/filtered.png` 人工核对：暗色主题下筛选工具栏渲染正常、输入框与下拉边框可见、已监控 + 不正常筛选后展示 2 条（env-bad、env-clear-bad）并显示「筛选后 2 / 4 条」。
  - 远端：`node --check`（无后端改动）、`vue-tsc --noEmit`、`vitest run src/modules/monitoring`、`npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets`、`bash scripts/check_webui_anchors.sh`、`bash scripts/review_hook.sh` 通过；`systemctl restart ops-platform-v2-test.service` active，`/test/app.html` 200 且引用新 console 版本。
- 回滚步骤：
  1. `systemctl stop ops-platform-v2-test.service`
  2. `cp -a /root/backups/monitor-inventory-filters-20261224_173000/files/frontend/src/modules/monitoring/* /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/`（恢复 InventoryPanel.vue / InventoryPanel.test.ts / monitorModel.ts / monitorModel.test.ts），同法恢复 `files/tests/e2e/monitor-inventory-health.spec.js`
  3. `cp -a /root/backups/monitor-inventory-filters-20261224_173000/pre_build/console.js pre_build/console.css` 到 `Web_UI/console-assets/`，恢复 `pre_build/app.html`、`pre_build/console-assets.manifest.json`
  4. `systemctl start ops-platform-v2-test.service`，确认 `/test/app.html` 200
  5. 以新提交覆盖回滚（禁止 `git undo commit`）
