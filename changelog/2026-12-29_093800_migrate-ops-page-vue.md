# 2026-12-29 运维页 ops.js 迁移为 Vue（P3）

- 时间：2026-12-29 09:38（Asia/Shanghai）
- 环境：测试环境 `/root/workspace/ops-platform-v2`；生产 `/root/workspace/ops-platform` 只读未触碰，生产变更：无。
- 备份：本地 `D:\core3\_ops-refactor\_work\backups\p3-ops-20261228_231220\`（`ops.js`/`app.html`/`nav.js`/`legacy.d.ts`/`api-ops.ts`/`AppShell.vue`/`LegacyWidgets.vue`）；远端 `/root/backups/p3-ops-20261229_0940/`（部署前生成 `MANIFEST.sha256`）；远端二次补丁备份 `/root/backups/p3-locale-20261229_0955/`。

## 改动

| 文件 | 改动 |
| --- | --- |
| `frontend/src/modules/ops/OpsPage.vue`、`opsPageModel.ts` | 新增运维页 Vue 实现：统一页头（环境运维/环境巡检与问题管理 + 采集记录/批量操作/刷新）、三页签（运维总览/AI运维/运维配置）与激活事件（`ops-activate`/`ops-deactivate`）；ACG 产品隐藏采集记录入口 |
| `frontend/src/modules/ops/OpsOverviewTab.vue`、`opsOverviewModel.ts` | 运维总览页签：时段卡、汇总、按使用人完成度、未巡检/有问题/待人工确认清单、失败操作 Top 8、最近巡检事件 |
| `frontend/src/modules/ops/OpsAiTab.vue`、`opsAiModel.ts`、`opsAiTabModel.ts` | AI 运维页签：巡检表单（高级选项/时间范围/模板占位符）、服务端分页巡检历史表、快捷筛选（我的/今天）、状态与经验/审核徽章、进度提示与详情/会话跳转 |
| `frontend/src/modules/ops/OpsConfigTab.vue`、`opsConfigModel.ts` | 运维配置页签：环境列表/分组视图、视图切换、行内开关、AI 渠道菜单、cron/提示词入口、环境导入与信息同步入口 |
| `frontend/src/modules/ops/OpsCronModal.vue`、`opsCronModel.ts`、`OpsPromptModal.vue`、`opsPromptModel.ts` | 定时配置弹窗（每天/每周/周期、cron 解析生成与预览、恢复默认）与 AI 巡检提示词模板/环境自定义/预览弹窗 |
| `frontend/src/modules/ops/OpsIssueModals.vue`、`opsIssueModel.ts` | 提交 Issue 与消息确认双弹窗、GitLab/凭证/环境版本读取、rawText/SSH 信息块、AI 工具下发与跳转队列 |
| `frontend/src/modules/ops/OpsImportDialogs.vue`、`opsImportModel.ts` | 环境导入与节点选择弹窗：筛选查询、当前产品过滤、全选/单节点子集、导入/移除/信息同步 |
| `frontend/src/modules/ops/OpsCollectDialogs.vue`、`opsCollectModel.ts` | 环境配置（采集/巡检/通知开关）、采集记录列表/启动采集/详情/已采集日志弹窗 |
| `frontend/src/modules/ops/OpsModalsHost.vue`、`AppShell.vue`、`legacy.d.ts` | 在 AppShell 挂载弹窗宿主，注册 `openImportModal`/`openCollectModal`/`_openLeakIssueModal` 等 window 桥接并补类型声明 |
| `frontend/src/components/LegacyWidgets.vue`、`Web_UI/common/nav.js` | 注册 `dfx-ops-page` 自定义元素；`initOps`/`destroyOps` 改为向 `dfx-ops-page` 派发 `ops-activate`/`ops-deactivate`（修复旧自递归） |
| `Web_UI/app.html` | 仅将 `#page-ops` 内容替换为 `<dfx-ops-page>`，移除 `pages/ops.js` 引用与 ops 专属静态弹窗；保留页面容器与其他锚点；重新盖章资源版本 |
| `frontend/src/api/ops.ts` | 增加运维总览/配置/巡检/提示词/采集/导入 Issue 所需接口与类型，保留既有巡检日志接口 |
| `Web_UI/pages/ops.js` | 旧实现退役删除 |
| `frontend/src/modules/ops/*.test.ts`、`tests/api/*`（14 个旧静态测试迁移） | 新增模型/组件单测并把原读取 ops.js 的静态测试改为加载新模型；覆盖列定义、状态映射、快捷筛选、提示词、AI 环境联动、采集日志、导入节点等 |
| `tests/e2e/ops.spec.js`、`ops-overview-dataview.spec.js`、`env-import-specific.spec.js`、`smart-table-p1-migration.spec.js` | 适配新页面：自包含 mock fixture、新选择器与页签切换 |
| `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json` | 重建并盖章（最终 `console.js?v=6c624d7a60`、`console.css?v=6be5cf1fd1`） |

## 验证命令与结果（本地，2026-12-29）

- 类型检查：`frontend\node_modules\.bin\vue-tsc.cmd --noEmit -p tsconfig.json` → 0 错误。
- 单测：`frontend\node_modules\.bin\vitest.cmd run` → 167 文件 2342 用例全部通过（含 ops 模块新增/更新的全部用例）。
- 旧静态测试迁移：14 个 `tests/api/*.test.js`（collect_logs_smarttable、inspection_prompt、ops_ai_channel、ops_ai_dispatch_filters、ops_ai_env_input、ops_chip_column、ops_quick_filter_defaults、ops_status_label、ops_table_columns、testclaw_ai_env_search、testclaw_hardware_db_fallback、testclaw_quick_filters、testclaw_review_filter、testclaw_status_filter_confirmed）全部通过（`ops_chip_column` 10/10）。
- 全量 Jest：`node node_modules/jest/bin/jest.js --no-coverage` → 131/138 套件通过、2745/2774 用例通过；7 个失败套件均为本机 Windows 环境限制（`python3` 缺失 / `git` 的 `-b` 开关不支持），与本次改动无关、改动前即存在。
- E2E（本机 Chrome，`PW_CHROMIUM_PATH`）：`ops.spec.js`、`ops-overview-dataview.spec.js`、`env-import-specific.spec.js` 6/6 通过；`platform-product-shell.spec.js` 11/11 通过。`smart-table-p1-migration.spec.js` 依赖 `http://localhost:80` 活服务，本机无该服务（`ERR_CONNECTION_REFUSED`，既有环境依赖），选择器已同步为新页签结构。
- 护栏：`check_console_assets.js` 通过；`stamp_asset_versions.js --check` 通过；`check_ui_kit.js` 通过（扫描 43 个改动文件）；`bash scripts/check_webui_anchors.sh` 全部通过（exit 0）。
- 真实浏览器界面验收：深浅主题截图覆盖运维总览、AI 运维（表单/表格/快捷筛选）、运维配置（列表/分组）、定时配置、提示词、AI 渠道菜单、环境配置、导入弹窗、提交 Issue 等；发现并修复：徽章底色在 CSS 变量下不可见（改为十六进制 alpha 回退）、表格 render VNode 无 scoped 作用域（`:deep()` 样式桥接）、`actions` 列右固定、浅色主题验证方式。
- 备注：本地 `Web_UI/base-path.js` 保持仓库原值 `BASE='/test'`（端到端 fixture 运行时临时置空，结束后恢复，未进入提交）。

## 远端验证（测试环境 `root@10.84.48.204:/root/workspace/ops-platform-v2`，2026-12-29）

- 部署前完成冲突检查（除热修 `app.html`/`ops.js` 一行外，其余文件规范内容与本地基线一致）；上传 62 个 P3 变更文件，删除远端 `Web_UI/pages/ops.js`，备份见上；`systemctl restart ops-platform-v2-test.service` 后服务 active。
- 页面与资源：`http://cop.sangfor.com/test/app.html` 返回 200，含 `<dfx-ops-page>`（第 110 行）、`console.js?v=6c624d7a60`（第 44 行）、`console.css?v=6be5cf1fd1`（第 42 行）；资源/版本/锚点检查通过（`check_console_assets.js`、`stamp_asset_versions.js --check`、`bash scripts/check_webui_anchors.sh`）。
- 全量 Jest：138/138 套件、2774/2774 用例通过；`node scripts/check_test_baseline.js` ratchet 通过（基线 0 失败）。
- 远端 vitest 首轮发现 2 个失败：`opsConfigModel` 分组排序在 Linux 默认 locale 下与 Windows 不一致（`localeCompare` 未显式指定 locale）。已修复：`frontend/src/modules/ops/opsConfigModel.ts` 分组比较统一显式 `'zh-CN'`；重跑本地全量 vitest 167 文件 2342 用例全部通过、`vue-tsc --noEmit` 0 错误；远端上传补丁（`opsConfigModel.ts`、`console.js`、`console-assets.manifest.json`、`app.html`）后全量 vitest 167/167 文件、2342/2342 用例通过，`vue-tsc` 0 错误。
- 远端 `check_ui_kit.js` 因远端 git HEAD 仍为 `011aba4`（含大量历史未提交改动）扫描到 `app.html:137 class="btn-group"`、`app.html:149 class="btn"` 两处旧页面行误报（非本次 P3 新增/改动行）；本地 `check_ui_kit.js` 通过（0 违规）。

## P3 独立验收修复补丁（2026-12-29 13:00，同一需求的后续补丁）

独立子 agent 验收发现 1 项高危（`window.thSessionUrl` 桥缺失，AI 表格会话链接取值抛错）与若干低危：

- `frontend/src/modules/ops/OpsModalsHost.vue`、`frontend/src/legacy.d.ts`：挂载/卸载 `window.thSessionUrl = thSessionUrl` 并补类型声明。
- `frontend/src/modules/ops/OpsImportDialogs.vue`、`OpsPage.vue`：打开导入弹窗不再重置筛选条件；导入/移除后派发 `ops-environments-changed`，`OpsPage` 监听并刷新当前页签（`refreshActive`）。
- `frontend/src/modules/ops/OpsIssueModals.vue`：异步加载被新请求/卸载打断时复位 `submitting` 状态；边框变量修正为 `var(--bd)`。
- 新增 `frontend/src/modules/ops/OpsModalsHost.test.ts`，更新 `OpsImportDialogs.test.ts`；4 个 ops 测试文件 41 用例通过。
- 产物与 P4 同批重建（见 `2026-12-29_132500_migrate-testclaw-detail-vue.md`）。

## 回滚步骤

1. 本地：`git revert <本次提交>`（恢复 `Web_UI/pages/ops.js`、app.html 旧结构与旧产物清单）。
2. 远端：从 `/root/backups/p3-ops-20261229_0940/` 恢复被替换文件（`app.html`、`console-assets/*`、`common/nav.js`、`pages/ops.js` 等，以 `MANIFEST.sha256` 校验），`systemctl restart ops-platform-v2-test.service`，核对 `/test/app.html` 引用的 `console.js?v=`/`console.css?v=` 与 `bash scripts/check_webui_anchors.sh`。
