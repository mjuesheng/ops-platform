# 2026-12-24 12:35 问题管理页面卡顿优化（列表 lean 字段、按需描述、分组懒渲染）

## 时间
2026-12-24 12:35

## 范围（文件）
- 后端：
  - `Service/dfx_platform/issues.js`（`GET /api/team/issues` 支持 `lean=1`；新增 `GET /api/team/issues/detail`；`POST /api/team/issues/sync` 返回 data 不带 description）
  - `Service/export_service/platform_db.js`（`listGitlabIssues` 支持 `includeDescription=false`；新增 `getGitlabIssueDescription`）
- 前端：
  - `frontend/src/api/issues.ts`（`getTeamIssues` 传 `lean=1`；新增 `getTeamIssueDetail`；`TeamIssue.description` 改可选）
  - `frontend/src/modules/issues/IssuePage.vue`（三个页签 `display-directive="show:lazy"`；去掉首屏 `getIssueGitlabConfig` 请求；`loadIssueDescription` 按需取描述）
  - `frontend/src/modules/issues/TeamIssuesView.vue`（分组默认只展开第一组，折叠分组不挂载 `IssueTable`；透传 `loadDescription`）
  - `frontend/src/modules/issues/RepoIssuesView.vue`（后端解析 token，去掉前端二次请求 `/api/credentials/resolve`；`immediate` 拉取首仓；卸载防竞态；loading 空态文案）
  - `frontend/src/modules/issues/IssueTable.vue`（展开行按需加载描述，缓存 + 加载态；`v-model:expanded-row-keys`）
- 测试：
  - `tests/api/issues.test.js`（新增 lean / detail / sync 无 description 用例，共 18 passed）
  - `frontend/src/api/issues.test.ts`（新增 `getTeamIssueDetail`、`getTeamIssues` 带 lean 用例）
  - 新增 `frontend/src/modules/issues/IssueTable.test.ts`、`TeamIssuesView.test.ts`、`RepoIssuesView.test.ts`
  - `frontend/src/modules/issues/IssuePage.test.ts`（按需/懒加载口径调整）
  - `tests/e2e/issues-page.spec.js`（lean 列表与展开按需取描述；仅挂载已展开分组表格）
- 文档：
  - `docs/api/issues.md`（lean 参数、detail 接口、sync 响应说明）
  - `docs/api/MANIFEST.md`（check_apis 重新生成）
- 产物：
  - `Web_UI/app.html`（版本行 2 处）
  - `Web_UI/console-assets.manifest.json`
  - `Web_UI/console-assets/console.js`、`console.css`

## 备份路径
- 远端：`/root/backups/issues-perf-20261224_122500/`
  - `files/`：12 个改动文件 HEAD 原版 + `MANIFEST.sha256`
  - `pre_build/`：重建前 `Web_UI/app.html`、`console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`docs/api/MANIFEST.md`
- 本地：`D:\core3\_ops-refactor\_work\backups\local-console-assets-20261224_121752\`

## 生产变更
无。仅修改测试环境 `/root/workspace/ops-platform-v2`，生产 `/root/workspace/ops-platform` 只读未动。

## 根因分析
1. `GET /api/team/issues` 返回团队 3053 条 issue 的完整 `description`（MEDIUMTEXT），响应 15.6MB（gzip 3.2MB），DB 查询 + 序列化 + 传输耗时 0.3~0.7s，且前端首屏必须等它返回才能渲染概览/团队列表。
2. 团队列表按创建人分组（16 组）/按仓库分组（12 组）时，每组都挂载一个 `IssueTable`（含 `NDataTable`、列定义、筛选状态），首屏一次创建 16 个表格，切页签又重建；展开行还会对描述做 Markdown 渲染。
3. 首屏并行 4 个请求，其中 `GET /api/gitlab/config` 仅仓库视图需要，却被首屏阻塞；仓库视图每次切换仓库先串行请求 `/api/credentials/resolve` 再请求 `/api/gitlab/issues`，且切页签重新挂载会重复拉取。

## 改动
- 列表 lean：`getTeamIssues()` 固定带 `lean=1`，后端 `listGitlabIssues({ teamMembers, includeDescription:false })` 不再 SELECT description；展开行通过新接口 `GET /api/team/issues/detail?repo_name=&iid=` 取单条描述（3~5ms）。
- `POST /api/team/issues/sync` 返回的 `data` 同样不带 description；展开行由 `IssueTable` 的 `loadDescription` 按需拉取并缓存。
- 概览/团队/仓库三个 `NTabPane` 改 `display-directive="show:lazy"`：切页签不再重建 DOM/重新拉取（仓库视图挂载时才拉 issue）。
- 团队列表分组默认只展开第一组，其余折叠不挂载表格；点击分组头展开/收起，新增折叠箭头与 `aria-expanded`。
- 首屏去掉 `getIssueGitlabConfig` 请求；`RepoIssuesView` 去掉 `resolveIssueGitlabToken` 前置请求，直接由后端按当前登录人凭据解析 token；`watch(selectedProject, { immediate: true })` 首次挂载即拉取；卸载后请求序号失效防竞态。
- 性能实测（测试环境 127.0.0.1:18091，带 gzip）：
  - `/api/team/issues?lean=1`：**0.091~0.108s / 198,718 bytes**（改造前完整列表 0.729s / 3,206,264 bytes）
  - `/api/team/issues/detail`：0.0026~0.0051s
  - `/api/team/settings`：0.0179~0.0209s
  - `/api/issues/sync-config`：0.0044s
  - `/api/gitlab/config`：0.003s（已不在首屏请求）
  - 公网 `/test/api/team/issues?lean=1`：0.104s / 198,718 bytes；公网 `/test/app.html` 200，资源版本 `console.js?v=892c1d1429`、`console.css?v=d0f2738948`、`common/platform-product.js?v=f2a55cf4dd` 均 200
  - 首屏关键路径服务端耗时合计约 0.11~0.13s，满足 300ms 目标

## 验证命令与结果
- 远端 `node --check Service/dfx_platform/issues.js`、`node --check Service/export_service/platform_db.js`：OK
- 远端 `npx jest tests/api/issues.test.js --no-coverage --forceExit`：18 passed
- 远端 `cd frontend && npx vue-tsc --noEmit`：exit 0
- 远端 `cd frontend && npx vitest run src/modules/issues src/api/issues.test.ts`：9 文件 / 79 tests passed
- 远端 `bash docs/api/check_apis.sh`：完成（代码接口 468、测试 2676、覆盖充足）
- 远端 `cd frontend && npm run build`：成功（console.css 290.11 kB、console.js 2,622.34 kB）
- 远端 `node scripts/check_console_assets.js --write`：源码树 181 文件 tree_sha256=2936bd9080c9785f…，console.css d0f2738948…，console.js 892c1d1429…
- 远端 `node scripts/stamp_asset_versions.js --write`：app.html 改 2 处（console.js?v=7d7bf2bc9f→892c1d1429、console.css?v=efb584ac10→d0f2738948）；`npm run test:versions`、`npm run test:assets` 通过
- 远端 `bash scripts/check_webui_anchors.sh`：全部通过
- 远端 `npm run test:ui-kit`：exit 1，24 条违规全部来自他人未跟踪文件 `frontend/src/modules/pipeline/AnalysisSuiteConfigModal.vue`；本次 issues/api 文件 0 违规
- 本地 `npx vue-tsc --noEmit`：通过；本地 `npx vitest run src/modules/issues src/api/issues.test.ts`：79 passed；本地 `npx jest tests/api/issues.test.js --no-coverage --forceExit`：18 passed
- 本地 `npx playwright test tests/e2e/issues-page.spec.js --reporter=line`：2 passed（15.7s；浅/暗截图已检查，趋势卡片、展开 Markdown 正常）
- 远端 `systemctl restart ops-platform-v2-test.service`：active

## 回滚步骤
1. `cd /root/workspace/ops-platform-v2`，用 `/root/backups/issues-perf-20261224_122500/files/` 覆盖对应 12 个源码文件，并恢复 `Web_UI/app.html`、`Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`、`docs/api/MANIFEST.md` 自 `pre_build/`。
2. 或回滚提交：`git revert <本次提交>` 后再 `cd frontend && npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`。
3. `systemctl restart ops-platform-v2-test.service`，确认 `http://cop.sangfor.com/test/app.html` 200 且 `npm run test:versions` 通过。

## 提交注意
- 远端工作树中他人未提交文件（`Service/api_server/server.js`、`Service/dfx_platform/index.js`、`Service/dfx_platform/pipeline.js`、`config/pipeline.yaml`、`frontend/src/api/pipeline.ts`、`frontend/src/modules/pipeline/*`、`Service/dfx_platform/analysis_suite.js`、`_p_q.js`、`_p_q_prod.js`、`database/migrations/20261223_110000_analysis_suite.sql`、`frontend/src/modules/pipeline/AnalysisSuiteConfigModal.vue`）严禁覆盖、不纳入提交。
- `Web_UI/console-assets/console.js` 构建产物包含上述他人 pipeline 前端源码，本次提交时一并提交产物与 `app.html` 版本行（与历史做法一致，已在 changelog 说明）。
