# 2026-12-20 17:40 流水线及其详细页面迁移为 Vue + naive-ui

## 时间

2026-12-20 17:40（Asia/Shanghai）

## 范围（文件）

- 新增 `frontend/src/api/pipeline.ts`（`/api/pipelines`、`/api/env-pipelines`、`/api/cases`、`/api/failures`、流水线同步配置与 CRH 配置等接口封装）
- 新增 `frontend/src/modules/pipeline/`：`TestSuitePage.vue`、`PipelineManagement.vue`、`PipelineSuiteList.vue`、`EnvPipelineMatrix.vue`、`EnvPipelineOverview.vue`、`PipelineAnalysis.vue`、`PipelineFailSimilar.vue`、`PipelineClassifyModal.vue`、`BatchClassifyModal.vue`、`BatchEditModal.vue`、`PipelineConfigModal.vue`、`PipelineDetailPage.vue`、`PipelineInspectionPage.vue`、`SceneWorkspace.vue`、`SceneEditModal.vue`、`SceneManagePipelinesModal.vue`、`SceneTimedTaskCard.vue`、`SceneTimedTasksModal.vue`、`pipelineModals.ts`、`pipelineEnvModel.ts`、`pipelineConfigModel.ts`、`pipelineAnalysisModel.ts`、`pipelineSuiteModel.ts`、`pipelineDetailModel.ts`、`pipelineInspectionModel.ts`、`sceneWorkspaceModel.ts` 及对应 `.test.ts`（`TestSuitePage`、`PipelineManagement`、`PipelineSuiteList`、`EnvPipelineMatrix`、`EnvPipelineOverview`、`PipelineAnalysis`、`PipelineConfigModal`、`PipelineDetailPage`、`PipelineInspectionPage`、`SceneWorkspace`、`SceneEditModal`、`SceneManagePipelinesModal`、`SceneTimedTasksModal`、`pipelineEnvModel`、`pipelineConfigModel`、`pipelineAnalysisModel`、`pipelineSuiteModel`、`pipelineDetailModel`、`pipelineInspectionModel`、`sceneWorkspaceModel`、`issue-shared.test.ts`）
- 新增 `Web_UI/pages/issue-shared.js`（从旧 `test-suite.js` 抽出的 Issue 弹窗全局函数：`openIssueModal`、`loadGitLabConfig`、`submitIssue`、`showTokenModal`、`saveToken`）
- 修改 `frontend/src/components/LegacyWidgets.vue`（注册 `dfx-test-suite-page`/`dfx-pipeline-detail-page`/`dfx-pipeline-inspection-page` 并渲染对应页面）
- 修改 `frontend/src/legacy.d.ts`（补流水线相关全局桥接声明）
- 修改 `Web_UI/common/nav.js`（test-suite / pipeline-detail / pipeline-inspection 的 init/destroy 改为派发 `test-suite-activate`/`-deactivate`、`pipeline-detail-activate`/`-deactivate`、`pipeline-inspection-activate`/`-deactivate`）
- 修改 `Web_UI/app.html`：三页容器替换为 `<dfx-test-suite-page>`/`<dfx-pipeline-detail-page>`/`<dfx-pipeline-inspection-page>`；删除旧脚本引用（`pages/test-suite.js`、`pages/pipeline-detail.js`、`pages/pipeline-inspection.js`）；引入 `pages/issue-shared.js`；删除迁入组件的静态弹窗 DOM（`#config-modal`/`#detail-modal` 及旧批量弹窗，保留 `#issue-modal`/`#token-modal`）；`base-path.js?v=a60e31d94b` 未改
- 删除 `Web_UI/pages/test-suite.js`、`Web_UI/pages/pipeline-detail.js`、`Web_UI/pages/pipeline-inspection.js`
- 删除 `tests/e2e/monitor-enable.test.js`、`tests/e2e/monitor-enable.script.js`（引用已删除监控页全局的陈旧独立脚本，会被 Playwright 默认 `*.test.js` 匹配并因缺少浏览器/页面路径阻塞整套 e2e 收集；监控页迁移时遗留）
- 修改 `scripts/check_webui_anchors.sh`：锚点改为 `dfx-test-suite-page`、`pages/issue-shared.js` 及其 `?v=` 版本号，删除已随迁移下线的 `pages/test-suite.js`、`#config-modal`、`#pipeline-sync-config-body` 静态断言
- 重建 `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`（源码树 128 个文件 `tree_sha256=c6fea55c0df1588d…`）；`Web_UI/app.html` 资源版本号为 `console.js?v=e9d8574f73`、`console.css?v=12618fcf5e`、`common/nav.js?v=7ee5d0c4f2`、`pages/issue-shared.js?v=af08d965fa`

## 备份路径

`/root/backups/pipeline-page-20261220_1638/`（含 `MANIFEST.sha256`；备份改动前的 `Web_UI/app.html`、`Web_UI/common/nav.js`、`Web_UI/pages/test-suite.js`、`Web_UI/pages/pipeline-detail.js`、`Web_UI/pages/pipeline-inspection.js`、`Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`frontend/src/components/LegacyWidgets.vue`、`frontend/src/legacy.d.ts`）

## 生产变更

无。仅测试环境 `/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test.service`）。

## 改动

1. 将旧 `Web_UI/pages/test-suite.js`（流水线管理/执行分析/测试场景三个工作区：流水线列表与筛选、批量操作、环境总览、按环境流水线矩阵、失败分析、相似原因、执行统计、失败分类弹窗、批量分类、CRH 同步配置弹窗、测试场景编辑/管理/定时任务）迁移为 Vue 3 + TypeScript + naive-ui 组件，接口统一走 `frontend/src/api/pipeline.ts`；纯逻辑（矩阵/总览/配置/分析/场景/列表状态等）集中在 `*Model.ts`。
2. 将旧 `Web_UI/pages/pipeline-detail.js`（流水线详情：环境统计、用例列表与按用例名/失败原因/日期范围过滤、Issue 弹窗与 Issue 模板、失败记录同步等）迁移为 `PipelineDetailPage.vue`；Issue 模板与旧实现逐字一致（含 6 段、`collect_log_links` 可选块、200 字截断）。
3. 将旧 `Web_UI/pages/pipeline-inspection.js`（巡检详情/失败列表、搜索与列筛选、AI 分析面板）迁移为 `PipelineInspectionPage.vue`。
4. 保留既有 DOM 锚点与 class（`#page-test-suite`、`#pipeline-management-workspace`、`#pipeline-analysis-workspace`、`#pipeline-scene-workspace`、`#test-suite-tab-suite`、`#test-suite-tab-env-pipeline-matrix`、`#pipeline-overview-details`、`#env-pipeline-matrix-container`、`#env-matrix-btn-*`、`#pipeline-detail-case-filter`、`#pipeline-detail-reason-filter`、`#pipeline-detail-date-range`、`#batch-edit-modal`、`#detail-modal`、`#issue-modal`、`#token-modal`、`#config-modal` 等）与全局桥接（`window.switchPipelineWorkspace`、`window.testSuiteSwitchTab`、`window.refreshTestSuite`、`window.syncPipelines`、`window.syncAllBuilds`、`window.openConfigModal`/`closeConfigModal`、`window.openPipelineDetailModal`/`closePipelineDetailModal`、`window.closeDetailModal`、`window.closeBatchEditModal`、`window.exitBatchMode`、`window.jumpToSuiteListByEnv`、`window.filterSuiteByEnv`、`window.loadTestSuiteData`、`window.loadTestSuiteSuiteData`、`window.showTokenModal`、`window.openIssueModal` 等）。
5. 页面接入沿用事件激活范式（`*-activate`/`*-deactivate`）；`nav.js` 三个页面模块初始化/销毁改为派发事件并移除对旧全局的加载期引用。
6. 详情页用例名过滤输入补 IME 组合输入保护（compositionstart/end，与旧 `pipeline-detail.js` 一致）。
7. 修复迁移后自动化测试：新增 `frontend/src/modules/pipeline/issue-shared.test.ts`（13 用例覆盖共享 Issue 弹窗），补 `PipelineDetailPage.test.ts` IME 用例。

## 验证命令与结果

- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`，Node v22）：
  - `cd frontend && npx vue-tsc --noEmit`：0 错误
  - `cd frontend && npx vitest run src/modules/pipeline --testTimeout=30000`：21 文件 / 418 用例通过
  - `cd frontend && npx vitest run --testTimeout=30000`：90 文件 / 1356 用例通过
  - `cd frontend && npm run build` → `node scripts/check_console_assets.js --write` → `node scripts/stamp_asset_versions.js --write`；`npm run test:versions`、`npm run test:assets` 通过
  - e2e（本机 Chrome；Express 桩服务 `http://localhost:80`，`Web_UI` 为本地构建产物）：`tests/e2e/pipeline-workspace.spec.js` 2 passed、`tests/e2e/pipeline-inspection-ai-analysis.spec.js` 4 passed、`tests/e2e/monitor-leak-exclude.spec.js` 4 passed、`tests/e2e/platform-product-shell.spec.js` 监控与流水线用例通过；全量 e2e 58 passed / 37 failed（失败项均为既有问题，见下）
  - 全量 e2e 既有失败（未改）：`tests/e2e/ai-builtin-assistant.spec.js` 1、`experience-library-ai-thread.spec.js` 1、`ops.spec.js` 4、`report.spec.js` 6、`settings-schedule.spec.js` 6、`smart-table-p1-migration.spec.js` 3（stub 下导航项不存在）、`smart-table-test-suite.spec.js` 20（依赖旧 SmartTable DOM 与 `/tmp/*_sample.json` 测试数据文件）
- 远端（`/root/workspace/ops-platform-v2`，Node v24.14.0，`export PATH=/usr/local/nodejs/bin:$PATH`）：
  - `npm run check:stage0`：通过（`test:versions` 31 个资源引用一致；`test:assets` 前端产物与源码树一致；`test:ratchet` jest 2959/2959 通过、0 新增失败；`test:ui-kit` 扫描 54 个新增/改动文件未发现违规）
  - `bash scripts/check_webui_anchors.sh`：全部通过（exit 0）
  - `cd frontend && npx vue-tsc --noEmit`：0 错误
  - `cd frontend && npx vitest run --testTimeout=30000`：90 文件 / 1356 用例通过
- 独立子 agent 验收（改前工作树副本）发现并已修复：Issue 模板与旧实现不一致（已逐字对齐并补精确断言）、`scripts/check_webui_anchors.sh` 未同步（已更新）、`issue-shared.js` 零测试覆盖（已补 13 用例测试）、详情页 IME 组合保护缺失（已补）。

## 回滚步骤

1. 恢复备份目录 `/root/backups/pipeline-page-20261220_1638/` 中的文件到远端仓库对应路径（`Web_UI/app.html`、`Web_UI/common/nav.js`、`Web_UI/pages/test-suite.js`、`Web_UI/pages/pipeline-detail.js`、`Web_UI/pages/pipeline-inspection.js`、`Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`frontend/src/components/LegacyWidgets.vue`、`frontend/src/legacy.d.ts`），恢复 `scripts/check_webui_anchors.sh` 与 `tests/e2e/monitor-enable.*` 旧版本，并移除本次新增的 `Web_UI/pages/issue-shared.js`、`frontend/src/api/pipeline.ts`、`frontend/src/modules/pipeline/` 与本次 changelog。
2. `cd /root/workspace/ops-platform-v2 && node scripts/stamp_asset_versions.js --write && npm run test:versions && npm run test:assets && bash scripts/check_webui_anchors.sh`。
3. `systemctl restart ops-platform-v2-test.service`，确认 `/test/` 返回 200 且引用备份中的旧产物版本。
