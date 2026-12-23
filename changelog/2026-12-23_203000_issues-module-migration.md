# 2026-12-23 20:30 问题管理模块迁移、产品分类合并（HCI&SCP + 托管云）与生产配置/数据同步

## 时间
2026-12-23 20:30

## 范围（文件）

**后端**
- `Service/api_server/modules/product-codes.js`：产品名称 HCI&SCP / 托管云 / ACG；`hci` 别名含 hci/hci_sec/scp/ske/ske_business；新增 `nameFor`
- `Service/api_server/modules/platform-products.js`：catalog 名称改用 `nameFor`
- `Service/api_server/modules/hardware-product.js`（新增）：`hardwareProductOf` 按环境 cluster_ip 区分硬件产品（HCI&SCP 内 scp/hci）
- `Service/api_server/modules/monitor.js`：extractGroups 用 nameFor/aliasesFor；监控端口/进程/异常改用 hardwareProductOf
- `Service/api_server/modules/platform-monitor/sync.js`、`service.js`：同步与看板按产品口径与 hardwareProductOf
- `Service/api_server/modules/resource_leak.js`：资源泄漏查询用 hardwareProductOf
- `Service/dfx_platform/env.js`：init 接入 issues 模块（`require('./issues').init(dbPool, extService, router)`）；文案用 nameFor
- `Service/dfx_platform/issues.js`（新增）：问题管理后端（team/issues、team/issues/sync、team/settings、issues/sync-config、gitlab/issues；仅 hci 产品，非 hci 返回 400）
- `Service/dfx_platform/issue_settings_store.js`（新增）：issue_settings.* 持久化
- `Service/dfx_platform/issue_product_scope.js`、`pipeline_product_scope.js`、`product_library.js`、`model_library.js`、`resource_pool.js`、`resource_pool/product.js`：产品口径与仓库可见性
- `Service/dfx_platform/ops.js`：调度任务增 `issue_sync`（`/api/schedule/config` 读写与定时执行）
- `Service/export_service/gitlab.js`：gitlab 配置改由 `config/index.js` 读取（含 DB 覆盖）
- `config/index.js`：issue_sync 配置读写、issue_settings 覆盖（仓库/人员/责任田）、team 覆盖
- `config/team.yaml`：同步生产团队与责任田配置；`config/issue_sync.yaml`（新增）：同步生产配置
- `database/migrations/20261223_181200_merge_hci_scp_product.sql`（新增）：历史产品编码 scp/ske/ske_business/hci_sec 归一为 hci

**前端**
- `frontend/src/api/issues.ts`（新增）、`frontend/src/api/issues.test.ts`（新增）
- `frontend/src/modules/issues/`（新增）：`IssuePage.vue`（三视图：人员周提交趋势/团队列表/仓库视图）、`AuthorWeekTrend.vue`、`IssueStatsCards.vue`、`IssueTable.vue`、`TeamIssuesView.vue`、`RepoIssuesView.vue`、`IssueSettingsModal.vue`、`IssueSyncModal.vue`、`IssueSyncToRepoModal.vue`、`IssueCreateModal.vue`、`issueModel.ts`、`issueModel.test.ts`、`IssuePage.test.ts`
- `frontend/src/app/router.ts`、`router.test.ts`：新增 `issues` 路由与标题
- `frontend/src/app/layout/AppShell.vue`：运维与交付组新增「问题管理」入口（仅 hci 显示）
- `frontend/src/modules/dashboard/DashboardPage.vue`、`DashboardPage.test.ts`：产品口径与文案
- `frontend/src/modules/environments/EnvironmentsPage.vue`：资源池加载按产品（hci 含 scp）
- `frontend/src/modules/settings/settingsModel.ts`、`settingsModel.test.ts`、`MonitorTab.vue`、`useMonitorSettings.ts`：同步产品口径与 issue_sync 任务名

**公共资产/产物（任务授权范围内）**
- `Web_UI/common/platform-product.js`：已知产品 hci/hosted_cloud/acg，历史值回落
- `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`：前端重建
- `Web_UI/app.html`：仅更新版本号（`common/platform-product.js?v=f2a55cf4dd`、`console-assets/console.css?v=8e3e5579b5`、`console-assets/console.js?v=2fc75eab42`）

**测试/文档**
- `tests/api/issues.test.js`（新增）、`tests/e2e/issues-page.spec.js`（新增）、`tests/e2e/platform-product-shell.spec.js`（产品与入口断言更新）
- `tests/api/ops.test.js`、`tests/assembly_routes.test.js`、`tests/setup.js`、`tests/monitor-product.node.cjs`、`tests/pipeline-product.node.cjs`、`tests/platform-ai-product.node.cjs`、`tests/platform-environment-sync.node.cjs`、`tests/platform-products.node.cjs`、`tests/resource-pool-product.node.cjs`
- `AGENTS.md`（§3.3 产品口径）、`docs/platform-integration.md`、`docs/api/README.md`、`docs/api/ops.md`、`docs/api/issues.md`（新增）、`docs/plans/2026-12-23-issues-module-migration.md`（新增）

## 备份路径
- 远端：`/root/backups/issues-module-migration-20261223_201500/`（`files/` 39 个 HEAD 原版 + `MANIFEST.sha256`；`pre_build/` 重建前 console.js/console.css/app.html）

## 生产变更
无（生产仓库只读；仅读取生产 config 表的 issue_settings.* 与 gitlab_issues 数据用于测试库同步，见下）。

## 改动
- 问题管理功能从生产迁移到测试平台，归入「运维与交付」模块；仅 HCI&SCP 产品可见/可用；页面以 naive-ui 组件重构，优先突出人员周提交趋势视图，优化按钮与弹窗交互。
- 产品分类合并 HCI+SCP 为 HCI&SCP（内部编码沿用 hci），新增托管云（hosted_cloud）；历史 scp/ske/ske_business/hci_sec 数据由迁移归一为 hci。
- 生产 issue_settings（人员/仓库/责任田）配置、gitlab_issues 数据与同步配置同步到测试库（dfx_ops_console）。

## 验证命令与结果
- 远端 `node --check` 全部改动后端文件通过
- 远端 `npx jest tests/api/issues.test.js --no-coverage --forceExit` → 14 passed
- 远端 node:test 9 套件 → 44 passed
- 远端 `cd frontend && npx vue-tsc --noEmit` 通过；`npx vitest run` → 108 files / 1657 tests passed
- 远端 `npm run check:stage0`：test:versions OK、test:assets OK、test:ratchet OK（2766/2766，0 失败）；test:ui-kit 失败项仅来自他人未跟踪文件 `frontend/src/modules/pipeline/AnalysisSuiteConfigModal.vue`（本次改动文件 0 违规）
- 远端 `bash docs/api/check_apis.sh` 通过；`bash scripts/check_webui_anchors.sh` 全部通过
- 本地 Playwright（Chrome）：`tests/e2e/platform-product-shell.spec.js` 11 passed、`tests/e2e/issues-page.spec.js` 2 passed；截图浅/暗各 1 张

## 回滚步骤
- 以 `/root/backups/issues-module-migration-20261223_201500/files/` 内原文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，删除本次新增文件（`git checkout -- <files>` / 删除未跟踪新增文件），回退迁移数据，`systemctl restart ops-platform-v2-test.service`。

## 补充（2026-12-23 21:10）
- 范围补充：`Service/dfx_platform/issues.js`（GET /api/gitlab/issues 查凭据表时先按 `协议//主机` 再按主机名，兼容 `http://mq.code.sangfor.org` 这类带协议保存的凭据）；`tests/api/issues.test.js`（新增该场景回归用例）；`tests/e2e/dashboard-page-layout.spec.js`（mock 产品名与断言改为 HCI&SCP / 托管云 / 集群节点与时间轴文案）；`tests/e2e/platform-product-shell.spec.js`（单独运行通过，并行重负载下偶发 30s 超时的既有 flaky 记录）。
- 备份：`/root/backups/issues-module-fix-20261223_210500/`（files/issues.js、issues.test.js、dashboard-page-layout.spec.js、changelog + MANIFEST.sha256）。
- 验证补充：`npx jest tests/api/issues.test.js --no-coverage --forceExit` → 15 passed；单独运行 `tests/e2e/dashboard-page-layout.spec.js` → 2 passed、`tests/e2e/platform-product-shell.spec.js:26` → 1 passed (26.4s)；本地全量 e2e 65 passed / 38 failed（既有基线失败见 `_work/e2e-logs/full-e2e-20261220.log`：ai/report/ops/settings-schedule/smart-table 等；`knowledge-library-layout` 因 12-22 他人提交 4b1ce75（AI 助手迁移）后 `window.formatMessageContent` 仅在 AI 页面加载后才存在而失败，非本次改动；`dashboard-page-layout` 因本次产品名称改为 HCI&SCP 失败，本次补充中已更新断言并单独跑通 2 passed；`platform-product-shell` 在并行重负载下偶发 30s 超时，单独运行通过）。
- 独立验收发现并已修复：GET /api/gitlab/issues 凭据域名归一不一致（带协议凭据行匹配不到）。其余验收发现（/api/gitlab/issues 任意 project 出站未白名单、同步接口无管理员校验、sync-config intervalMinutes 不被调度使用）均继承生产旧逻辑，未在本任务改动。
