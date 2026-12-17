# 删除 4 个已确认过时的 e2e 测试（2026-12-17 10:25）

- 时间：2026-12-17 10:16–10:45
- 范围：`tests/e2e/` 删除 4 个过时 spec；同步更新 3 处引用/说明（`CLAUDE.md`、`docs/platform-integration.md`、`tests/e2e/smart-table-p1-migration.spec.js` 顶部注释）
- 生产：未改动（`/root/workspace/ops-platform` 只读）
- 备份：`/root/backups/remove-outdated-e2e-20261217_101639/`（7 个文件 + `MANIFEST.sha256`）

## 背景

2026-12-16 前端统一请求层改造的独立验收中，确认以下 4 个旧 e2e 用例早已过时（与当轮改动无关；用旧构建产物复现出完全相同的失败）：旧路由/旧导航选择器、旧设置页载荷期望、旧「登录监控中心」按钮、旧「已绑定」文案等在当前页面/模板中已不存在。用户要求「过时的用例都去掉」，确认范围为这 4 个 spec。

## 删除

| 文件 | 过时原因 |
| --- | --- |
| `tests/e2e/app.spec.js` | 旧侧栏 `.sidebar .nav .nav-item`/旧菜单标签（监控/运维/环境）导航断言，与当前 Vue AppShell 不符；依赖 `http://localhost:80` 外部服务 |
| `tests/e2e/monitor.spec.js` | 断言 `#monitor-summary`、`#monitor-page-body`、旧刷新按钮等旧监控页 DOM，当前页面不存在；依赖 `http://localhost:80` 外部服务 |
| `tests/e2e/platform-monitor-onboarding.spec.js` | 期望「已绑定」文本（当前 InventoryPanel 只有 已采集/未采集）与「登录监控中心」按钮（全仓不存在），与当前接入弹窗/清单不符 |
| `tests/e2e/platform-monitor-configuration.spec.js` | 保存载荷期望缺少当前 `settings.js` 已有的 `sync_environments/sync_interval_minutes/sync_products`；期望的状态文案「登录后可管理监控接入配置」在当前模板/脚本中不存在 |

## 引用同步

- `CLAUDE.md`：测试目录示例树删除 `app.spec.js`、`monitor.spec.js` 两行；单文件示例命令改为 `npx playwright test tests/e2e/platform-product-shell.spec.js`。
- `docs/platform-integration.md`：回归入口的浏览器用例说明由 `platform-product-shell.spec.js` + `platform-monitor-onboarding.spec.js` 改为当前标准 fixture 套件 6 个：`platform-product-shell`、`knowledge-library-layout`、`product-library`、`test-plan-grid`、`data-view`、`ops-overview-dataview`。
- `tests/e2e/smart-table-p1-migration.spec.js`：文件头注释「参考 app.spec.js 的导航模式」改为「通过侧栏导航切换页面」（避免引用已删除文件）。

## 未删除（按用户确认范围保留）

本轮按用户确认只删除上述 4 个 spec；其余 11 个 spec 与 6 个旧调试脚本保留未动。其余 11 个 spec 中：

- 本轮标准验证的 6 个 fixture spec（17 passed）：`data-view.spec.js`、`knowledge-library-layout.spec.js`、`ops-overview-dataview.spec.js`、`platform-product-shell.spec.js`、`product-library.spec.js`、`test-plan-grid.spec.js`；
- 额外验证的 fixture spec（2 passed）：`pipeline-workspace.spec.js`；
- 旧式 spec 10 个（依赖 `localhost:80` 服务/真实数据或仍有对应功能，未动）：`ai-builtin-assistant.spec.js`、`env-import-specific.spec.js`、`experience-library-ai-thread.spec.js`、`monitor-leak-exclude.spec.js`、`ops.spec.js`、`pipeline-inspection-ai-analysis.spec.js`、`report.spec.js`、`settings-schedule.spec.js`、`smart-table-p1-migration.spec.js`、`smart-table-test-suite.spec.js`；
- 旧脚本 6 个（未动）：`monitor-enable.test.js`、`monitor-enable.script.js`、`debug-fetch.js`、`debug-frontend-fetch.js`、`debug-resource-pool.js`、`dashboard-testclaw-debug.js`。

## 验证

- `git grep`（排除 `changelog/`）：`app.spec.js` / `monitor.spec.js` / `platform-monitor-onboarding` / `platform-monitor-configuration` 剩余引用 0 处（历史 changelog 保留原记录）。
- 远端：`vue-tsc --noEmit` 0；`npx vitest run` **38 文件 / 526 通过**（一次复跑 exit 0；另一次出现既有 SmartTable 测试卸载后偶发 teardown 错误但 526 用例全部通过，与本次改动无关）；`npx jest --no-coverage` **138 套件 / 2934 通过**；`npm run test:node` **35/35**；版本号/产物指纹/锚点/测试基线四护栏全过；`bash docs/api/check_apis.sh` exit 0。
- 本地真实 Chrome（`--workers=1`）：标准 6 个 spec **17 passed**（`test-results/e2e-standard6-rm-outdated.log`）。
- 服务/产物未变（未改前端源码/产物、无需重建）：`ops-platform-v2-test.service` active PID 3487103；`/test/` 200，引用 `console.js?v=7e5167c0d1`、`console.css?v=3a75370565`；`test_plan_grid` 行未变。

## 回滚

提交前恢复工作区（若已提交则用 `git revert <commit>`）：

```bash
cd /root/workspace/ops-platform-v2
B=/root/backups/remove-outdated-e2e-20261217_101639
cp -a "$B/tests/e2e/." tests/e2e/
cp -a "$B/CLAUDE.md" CLAUDE.md
cp -a "$B/docs/platform-integration.md" docs/platform-integration.md
rm -f changelog/2026-12-17_102500_remove-outdated-e2e.md
git status --porcelain
```
