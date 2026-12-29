# 生产「问题管理」迁移到测试平台 — 重构方案与计划

> 日期：2026-12-23
> 状态：已完成。本文保留原始方案和验收记录，当前实现以 `frontend/src/modules/issues/`、`Service/dfx_platform/issues.js`、`docs/api/issues.md` 和 `AGENTS.md` 为准。
> 维护说明：文中 `Web_UI/pages/issues.js` 等路径属于迁移前快照，不能作为当前运行路径。
> 目标（用户需求）：
> 1. 生成重构方案和计划；
> 2. 将生产「问题管理」功能完整迁移到测试平台「运维与交付」模块；
> 3. 优化页面布局，优先突出「人员周提交趋势」视图，用 naive-ui 组件优化视图效果及按钮/弹窗效果；
> 4. 修改产品分类：HCI 与 SCP 合并为 **HCI&SCP**，新增 **托管云** 产品；
> 5. 「问题管理」模块只在 **HCI&SCP** 产品下显示；
> 6. 重构完成后把生产的相关配置与数据同步过来。

## 一、现状分析

### 1.1 生产环境（只读 `/root/workspace/ops-platform`）

- 页面：`Web_UI/pages/issues.js`（2169 行）、`Web_UI/pages/issue-create.js`（370 行）、`Web_UI/common/issue-creator.js`（188 行）、`Web_UI/css/issues-page.css`；入口 `Web_UI/app.html` `#page-issues`（概览大屏 / 团队列表 / 仓库视图 三个 tab）。
- 页面能力：
  - **概览大屏**：本周/上周/本月计数、开启/关闭、按仓库/作者计数、最近 8 周周桶、**人员周提交趋势**（canvas 折线+面积、图例开关、日期区间、tooltip、TOP8 + 其他合并）。
  - **团队列表**：`GET /api/team/issues`，仅看团队开关（localStorage `issuesTeamOnly`），SmartTable（序号/仓库/标题/状态/创建人/标签/创建时间/操作），仓库/状态/作者筛选、搜索。
  - **仓库视图**：`GET /api/gitlab/issues?project=` 实时拉取；`__all__` 复用团队数据；401 弹 token 输入（cookie `gitlab_token`）。
  - **设置弹窗**：成员（工号/姓名/GitLab 用户名）、仓库（name/project/description）、责任田（l1/l2/owner/repo/tags），`GET/PUT /api/team/settings`。
  - **同步**：`POST /api/team/issues/sync`（全量或按作者拉 GitLab issue 入 `gitlab_issues`）。
  - **提交 Issue**：`issue-create.js`（环境/模板/SSH 信息/历史日志分页/Markdown 预览/`POST /api/issues/create`）。
- 后端：`Service/dfx_platform/env.js` 承载 `/api/team/issues`、`/api/team/issues/sync`、`/api/team/settings`、`/api/issues/sync-config`、`/api/gitlab/issues`、`/api/issues/create`、`/api/issues/render-template`；`issue_settings_store.js`（设置存 DB `config` 表 `issue_settings.members/repos/responsibility`，YAML 仅首次 bootstrap）；`platform_db.js` 已有 `upsertGitlabIssues`/`listGitlabIssues`/`getGitlabAuthorNameMap`/`getGitlabAuthorHostMap`/`*SyncConfig`；`config/index.js` 有 `applyIssueSettingsOverrides`/`applyIssueReposOverride`/`applyTeamOverrides`/`loadIssueSyncConfig`/`saveIssueSyncConfig`；调度 `issue_sync`（team.yaml `settings_admins`、`issue_sync.yaml`）。
- 配置/数据：`config/team.yaml`（16 人含 `gitlab_username`、`settings_admins`、`responsibility` 13 条）、`config/gitlab.yaml`（10 个 issue 仓库）、`config/issue_sync.yaml`（每天 05:00）；DB `config` 表 `issue_settings.*`；`gitlab_issues` 表。

### 1.2 测试平台（`/root/workspace/ops-platform-v2`）

- **没有「问题管理」页面**：无 `issues.js`/`issue-create.js`/`issue-creator.js`/`issues-page.css`、无 `/api/team/issues` 等路由、无 `issue_settings_store`、无 `issue_sync` 调度。
- 已有可复用：`platformDb.upsertGitlabIssues/listGitlabIssues/getGitlabAuthorNameMap/getGitlabAuthorHostMap/getGitlabIssuesSyncConfig/updateGitlabIssuesSyncConfig`；`gitlab_issues`/`gitlab_issues_sync_config` 表；`env.js` 的 `/api/gitlab/config`、`/api/team/members`、`POST /api/issues/create`、`POST /api/issues/render-template`、`createGitLabIssue`；`config/index.js` 的 `loadTeamConfig`/`loadTeamMembersConfig`/`loadSettingsAdmins`/`saveTeamMembers`/`saveTeamResponsibility`/`saveGitlabIssueRepos`/`build*Section`/`replaceTopLevelSection`；`issue_product_scope.js`（仓库产品范围）；`Service/api_server/modules/product-codes.js`、`platform-products.js`、`Web_UI/common/platform-product.js`。
- 产品目录当前：`hci`（HCI，含 HCI_SEC）、`scp`（SCP，含 SKE/SKE_BUSINESS）、`acg`（ACG）；DB 各 `platform_product_code`/`product_code` 列存 `hci`/`scp`/`acg`（测试库：env 56/14/13，巡检 6476/1323/acg 等）。
- 前端技术栈：Vue 3 + TS + naive-ui + Pinia + vue-router；模块在 `frontend/src/modules/<domain>/`；侧栏「运维与交付」组当前：环境运维(`ops`)、流水线(`test-suite`)、环境升级(`upgrades`)。
- 注意：远端有他人未提交的 `pipeline`/`analysis_suite`/`console-assets` 改动，不得纳入本次提交；`Web_UI/app.html` 只改目标行；本地 `Web_UI/base-path.js` 为 `BASE=''` fixture，禁传。

## 二、总体方案

### 2.1 产品分类调整（需求 4、5）

**代码口径**（内部编码沿用 `hci`，显示名改为 `HCI&SCP`，避免改动全站 60+ 处 `platform_product_code = ?` 查询）：

| 产品 | 内部 code | 别名（历史/兼容） | 显示名 |
|---|---|---|---|
| HCI&SCP | `hci` | `hci`,`hci_sec`,`scp`,`ske`,`ske_business` | `HCI&SCP` |
| 托管云 | `hosted_cloud` | `hosted_cloud` | `托管云` |
| ACG | `acg` | `acg` | `ACG` |

- `Service/api_server/modules/product-codes.js`：`aliases` 调整（`hci` 扩为 5 个别名），`productCodes=['hci','hosted_cloud','acg']`，新增 `nameFor(code)` 名称表。
- `Service/api_server/modules/platform-products.js`：`catalog()` 用 `nameFor(code)` 输出 `name`（`HCI&SCP`/`托管云`/`ACG`）。
- `Web_UI/common/platform-product.js`（红线资产，本次需求内，先备份）：`KNOWN_PRODUCTS=['hci','hosted_cloud','acg']`；历史 URL `platform_product=scp|hci_sec|ske|ske_business` 走既有非法值回落并改写为 `hci`（同默认 HCI&SCP）。
- **数据迁移**（新增 `database/migrations/20261223_<HHMMSS>_merge_hci_scp_product.sql`）：把所有产品编码列中 `scp`/`ske`/`ske_business`/`hci_sec` 归一为 `hci`：`env_info`/`test_scene`/`inspection_result`/`testclaw_results_new`/`env_collect_log`/`mysql_proc_check_result`/`resource_leak_result`（`platform_product_code`）、`report_info`/`report_template`/`test_plan_grid`/`ops_ai_session_product`/`platform_monitor_alert_ack`/`platform_monitor_attempt`/`platform_monitor_binding`/`platform_upgrade_batch`/`platform_upgrade_download`/`platform_upgrade_package`（`product_code`）。已核对测试库：带唯一键的三张表（`platform_monitor_alert_ack`/`platform_upgrade_batch`/`test_plan_grid`）当前仅有 `acg` 行，不会冲突。
- `issue_product_scope.js`：`reposFor(config, code)` 规则明确为：带 `product_label_prefix` 的共享仓库 → 所有产品可见；`products` 标明范围的仓库 → 按别名归属判断；未标注 `products` 的历史仓库 → 归 **HCI&SCP**（`hci`）可见。
- 前端硬编码产品清单同步更新：`frontend/src/modules/dashboard/DashboardPage.vue`（`ProductCode`/`PRODUCT_LABELS`/`scp` 分支）、`frontend/src/app/OwnershipDialog.vue`、`frontend/src/legacy.d.ts` 注释、`frontend/src/api/domains.test.ts`、`tests/platform-products.node.cjs`、`tests/platform-ai-product.node.cjs`、`tests/pipeline-product.node.cjs`、`tests/e2e/platform-product-shell.spec.js`、`docs/platform-integration.md`、`docs/api/platform-products.md`、`AGENTS.md §3.3`。
- 「问题管理」仅 HCI&SCP：侧栏 `运维与交付` 组按当前产品动态过滤，仅 `ops.code === 'hci'` 时显示「问题管理」入口；`/issues` 页面在产品非 `hci` 时显示提示不加载数据；后端 `issues.js` 路由对 `req.productCode` 非空且非 `hci` 的请求返回 400 `问题管理仅支持 HCI&SCP 产品`（直接访问接口也受限）。
- 「托管云」：产品目录新增 `hosted_cloud`（名 `托管云`）；现有数据无该产品，环境归属弹窗（`OwnershipDialog`）可把环境指定为托管云；业务范围（巡检/流水线/看板）按既有产品筛选逻辑显示该产品数据（为空时正常空态）。

### 2.2 问题管理迁移（需求 2）

**分层设计（遵循 AGENTS §6）**：

- 后端：
  - `Service/dfx_platform/issue_settings_store.js`：从生产移植（DB `config` 表 `issue_settings.members/repos/responsibility`，`init/query/get/getAll/isReady/setMany/reset`）。
  - `Service/dfx_platform/issues.js`（新模块，领域模块，`register(router, deps)` + 纯函数导出）：
    - `GET /api/team/issues`：生产逻辑（成员为空 → `db-empty`；DB 有数据 → `db`；内存缓存 5 分钟；否则 `_syncAllReposToDb` → `gitlab-fresh`）。
    - `POST /api/team/issues/sync`：全量/按作者（`issue_sync.by_author`）拉取、去重、`upsertGitlabIssues`、仓库改名清理、团队过滤、写 sync-config、清缓存。
    - `GET/PUT /api/team/settings`：成员/仓库/责任田读写；管理员校验（`settings_admins`）→403；规范化校验（文案与生产一致）；仓库 `/issues` 地址校验 fail-open；`issueSettingsStore.setMany` → `config.applyIssueSettingsOverrides`。
    - `GET/POST /api/issues/sync-config`：同步配置读写。
    - `GET /api/gitlab/issues?project=`：实时拉取单仓库 issue（token 取 `x-gitlab-token`/cookie `gitlab_token`/凭据表/yaml）。
    - 依赖：`config`、`platformDb`、`credentialStore`、`externalService.gitlab`（`makeRequest`/`getToken` 等）均与 v2 现有一致；通过 `env.init` 注入与注册，**不改** `Service/api_server/server.js` / `Service/dfx_platform/index.js`（避免带入他人未提交改动）。
  - `Service/dfx_platform/env.js`：`init()` 中 `issueSettingsStore.init(pool, defaults)` 并应用 DB 覆盖；调用 `issues.register(router, deps)`；`createGitLabIssue` 等保持不变。
  - `config/index.js`：新增 `issueSettingsOverrides`、`applyIssueReposOverride`、`applyTeamOverrides`、`applyIssueSettingsOverrides`、`clearIssueSettingsOverrides`、`loadIssueSyncConfig`/`saveIssueSyncConfig`、`getScheduleConfig` 合并 `issue_sync`、`saveScheduleConfig` 写 `issue_sync.yaml`（与生产一致，保留 v2 的 `probe` 配置）。
  - `Service/dfx_platform/ops.js`：`GET/POST /api/schedule/config` 增加 `issue_sync`（默认 `enabled:true, cron:'0 5 * * *'`）；`executeTaskByName` 增 `case 'issue_sync': runIssueSyncTask()`（`callInternalApi('POST','/api/team/issues/sync')`）；`checkScheduledTasks` 合并 `config.loadIssueSyncConfig()`（测试环境 `OPS_DISABLE_SCHEDULER=1` 不自动跑）。
  - 配置：新增 `config/issue_sync.yaml`（同步自生产）；`config/team.yaml` 同步生产（16 人含 `gitlab_username`、`settings_admins`、`responsibility`，保留 v2 的 `content_template`）。
  - 数据库迁移：无需新表（`gitlab_issues`/`gitlab_issues_sync_config` 已存在）；仅产品合并迁移。
  - 测试：`tests/api/issues.test.js`（归一化校验、路由读写、团队 issues 来源分支、sync、settings 权限/校验、sync-config、product 限制）、`tests/api/issue_settings_store.test.js`、`tests/api/issues_product.test.js`（reposFor 规则）、node 产品测试更新。
- 前端：
  - `frontend/src/api/issues.ts`：`fetchTeamIssues`、`syncTeamIssues`、`fetchTeamSettings`、`saveTeamSettings`、`fetchGitlabIssues`、`createIssue`、`renderIssueTemplate`、`fetchIssueEnvVersion` 等类型化 API（统一走 `apiJson`）。
  - `frontend/src/modules/issues/`：
    - `issuesModel.ts`（纯逻辑 Model）：`buildAuthorRangeSeries`（自然周分桶、TOP8 + 其他合并）、`defaultTrendRange`（最近 8 周含本周）、`computeIssueStats`（本周/上周/本月/open/closed/按仓库/按作者/近 8 周周桶）、`collectIssueFilters`、格式化日期/标签等；配 `issuesModel.test.ts`。
    - `IssueTrendChart.vue`：**概览顶部首屏核心卡片**「人员周提交趋势」——SVG 折线+面积图（单调三次样条与生产口径一致，颜色全部来自 CSS 变量 `var(--c)` 等），`NFlex` 头部 + 起止日期 `NDatePicker`（`type="date"`），图例按钮（点击切换隐藏，支持键盘可达），悬浮 tooltip（当周明细），空态/加载/错误状态。
    - `IssueStatsCards.vue`：概览统计卡（本周/上周/本月/开启/关闭/仓库数/人员数/近 8 周趋势小表），naive-ui `NStatistic`/`NGrid`/`NCard`。
    - `IssueTeamTable.vue`：团队列表（naive-ui `NDataTable` + `NInput` 搜索 + `NSelect` 仓库/状态/创建人筛选 + 仅看团队 `NSwitch`（localStorage `issuesTeamOnly` 兼容）+ 分页），列对齐、操作打开 GitLab 链接；`NEmpty`/`NSpin`/`NAlert` 状态。
    - `IssueRepoView.vue`：仓库视图（仓库 `NSelect`、实时 `GET /api/gitlab/issues`、401 时 token `NModal` 输入存入 cookie `gitlab_token` 兼容）。
    - `IssueSettingsModal.vue`：设置弹窗（`NModal` + `NTabs`：成员/仓库/责任田；`NDynamicTags`/`NDynamicInput` 或可增删行；保存 `PUT /api/team/settings`，错误按文案定位到对应 tab，`canEdit=false` 时禁用并提示）。
    - `IssueCreateModal.vue`：提交 Issue 弹窗（环境 `NSelect` 取 `/api/envs`，模板 `NSelect` 四模板，SSH 信息（`GET /api/upgrade/auth-info?clusterIp=`，含 `sangfornetwork` 后缀幂等），历史日志 `GET /api/ops/inspections/latest-logs` 分页与关键词，Markdown 预览，提交 `POST /api/issues/create` 成功后 toast + 新窗口打开 `issue_url`）。
    - `IssuePage.vue`：页面编排（`<header class="header">` h1 问题管理 + 副标题（更新时间） + 操作按钮：同步/刷新/提交 Issue/设置；`NTabs`：概览 / 团队列表 / 仓库视图；概览中人员周提交趋势卡片放最上方）。产品非 HCI&SCP 时提示并禁用。
  - 路由与侧栏：`frontend/src/app/router.ts` 增 `issues` 路由与标题；`frontend/src/app/layout/AppShell.vue` 运维与交付组「问题管理」`issues`（仅 `ops.code === 'hci'` 时出现；折叠组读取用基础组 id，避免产品切换丢折叠态）；`frontend/src/stores/console.ts` 产品目录名称来自接口（无需改）；`frontend/src/modules/settings/settingsModel.ts` 增 `issue_sync: '问题同步'` 与 `TASK_KEYS`（定时任务标签可配置问题同步；`ScheduleTab.vue` 复用通用渲染）。
  - 文档：`docs/api/issues.md`（新）+ `docs/api/README.md` 索引 + `docs/api/env.md`/`schedule` 相关条目同步 + `docs/platform-integration.md` 产品口径更新 + `AGENTS.md` 产品口径。
- 数据同步（需求 6）：
  - 配置：`config/team.yaml`（生产当前版本：16 人 + `gitlab_username` + `settings_admins` + `responsibility` + `content_template`）、`config/issue_sync.yaml`；`config/gitlab.yaml` 的 `issue_repos` 与生产对齐（保留测试环境独立 token/字段，若生产有差异列清单）；DB `config` 表 `issue_settings.*` 三行从生产只读导出写入测试库（通过 `node scripts` 或 SQL 导入，事务写，留备份导出文件）。
  - 数据：生产 `gitlab_issues` 表只读导出（SELECT * 转 JSON 文件存 `_ops-refactor/_work/` 备份），写入测试库 `gitlab_issues`（按 `(repo_name,iid)` upsert）；同时可验证测试环境调用 `POST /api/team/issues/sync` 从 GitLab 拉取（如网络可达）作为二次核对。

## 三、实施计划（分批次，逐批验证）

| # | 批次 | 内容 | 验证 |
|---|---|---|---|
| 1 | 产品分类后端 | product-codes/platform-products/issue_product_scope/config 迁移 SQL；node 产品测试更新 | `node --test tests/platform-products.node.cjs`、相关 jest、迁移在测试库执行 |
| 2 | 问题管理后端 | issue_settings_store.js、issues.js、env.js 接线、config/index.js overrides + issue_sync、ops.js 调度、config yaml、jest 测试 | 相关 jest 全过、`node --check`、`check_apis.sh`、远端迁移、远端服务重启 |
| 3 | 产品分类前端 + 问题管理前端 | platform-product.js、AppShell、router、Dashboard/OwnershipDialog、issues 模块组件/Model/API、settings schedule 项 | `vitest` 单测、`vue-tsc`、`npm run build` + 盖章、本地 Chrome 截图/e2e（浅/暗）、`test:ui-kit` |
| 4 | 数据/配置同步 | 远端配置 yaml 同步 + DB issue_settings 覆盖 + gitlab_issues 数据导入 | 远端接口 `GET /api/team/issues`、`GET /api/team/settings`、`GET /api/platform-products` 验证 |
| 5 | 收尾 | changelog、文档 `docs/api`、备份、上传、远端 jest/node 测试、commit/push、重启、交付报告 | 远端 `/test/app.html` 200 且引用新产物版本；用户可见页面验证 |

## 四、风险与红线

- 改动 `Web_UI/common/platform-product.js`、`Web_UI/app.html`、`frontend/src/**`：属公共资产/产物，任务内已在需求范围内授权（产品分类、问题管理页面），改动前备份并记录回滚；`app.html` 仅盖章改目标行，禁止整份覆盖（保留他人 console 版本行）。
- 远端他人未提交文件（`Service/api_server/server.js`、`Service/dfx_platform/index.js`、`pipeline*` 等）不得暂存提交；本方案通过 `env.init` 挂载新路由、不改这两个文件。
- 生产仓库只读；配置/数据同步只允许只读 SQL 导出 + 写入测试库。
- 回滚：文件备份 `/root/backups/issues-migration-<timestamp>/` + MANIFEST.sha256；DB 迁移回滚见 changelog；新提交覆盖回滚，禁止 `git undo commit`。
