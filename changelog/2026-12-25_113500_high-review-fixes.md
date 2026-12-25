# 2026-12-25 高严重度代码审查缺陷修复与验证

- 时间：2026-12-25 09:49–11:35（修复与本地验证），14:36–14:42（移植到远端测试环境并验证）
- 范围：`frontend/src/**`、`Service/dfx_platform/pipeline.js`、`Service/dfx_platform/upgrade.js`、`Service/api_server/modules/monitor.js`、`docs/api/pipeline.md`、`docs/api/upgrade.md`、`docs/api/monitor.md`、`docs/api/MANIFEST.md` 及对应测试文件
- 备份路径：
  - 远端：`/root/backups/high-review-fixes-20261225_1440/`（`files/` 为改动前 26 个文件，`MANIFEST.sha256` 为对应校验和；`assets/` 为构建前的 `Web_UI/app.html` 与 `Web_UI/console-assets/*`）
  - 本地：`D:\core3\_ops-refactor\_backups\high-fixes-tests-20261225_112052\`
- 生产变更：无

## 改动

依据 `D:\core3\_ops-refactor\code-review_result\review-report.md` 的 8 条高严重度缺陷：

1. D001 `frontend/src/api/aiAssistant.ts` / `useRuntimeChat.ts` / `PermissionRecordsModal.vue` / `AiAssistantPage.vue`：会话权限、删除接口透传 `workspace_agent_id`。
2. D002 `frontend/src/api/environments.ts`：资源池 `filter` 参数只编码一次（query 直接传 `filter: JSON.stringify(filter)`）。
3. D009 `frontend/src/api/settings.ts` + `Service/dfx_platform/pipeline.js`：`crh/validate-token` 改为 POST 请求体，token 不再进 URL；同步 `docs/api/pipeline.md`。
4. D033 `frontend/src/modules/ai-assistant/aiAssistantModel.ts`：Markdown 围栏解析支持 `c#` 等语言信息、四反引号围栏，修复未闭合围栏死循环。
5. D080 `frontend/src/modules/environments/UpgradeModal.vue` + `frontend/src/api/environments.ts` + `Service/dfx_platform/upgrade.js`：VM 预检改 POST 独立接口，密码不再进 EventSource URL；同步 `docs/api/upgrade.md`。
6. D120 `frontend/src/api/monitor.ts` + `Service/api_server/modules/monitor.js`：进程配置扫描改 POST（`custom_nodes` 不走 URL）；GET 配置接口拒绝 query 中的 `custom_nodes`；同步 `docs/api/monitor.md` 与 `docs/api/MANIFEST.md`。
7. D126 `frontend/src/modules/personnel/PersonnelPage.vue`：责任人表格按钮改为 `data-*` + 容器事件委托，不再拼内联 onclick。
8. D246 `frontend/src/modules/test-plan/usePlanGridEditor.ts`：保存期间发生编辑时，完成后保留用户新编辑内容并维持未保存状态。

补充/更新测试：

- `frontend/src/api/domains.test.ts`：资源池筛选单次编码、validate-token POST、check-vms POST、AI 会话接口 `workspace_agent_id`。
- `frontend/src/modules/ai-assistant/useRuntimeChat.test.ts`：单个删除透传工作区 id。
- `frontend/src/modules/ai-assistant/aiAssistantModel.test.ts`：围栏语言标签、四反引号围栏、未闭合围栏。
- `frontend/src/modules/ai-assistant/PermissionRecordsModal.test.ts`（新增）：权限请求带工作区 id、错误态/竞态。
- `frontend/src/modules/ai-assistant/AiAssistantPage.test.ts`：弹窗收到工作区 id。
- `frontend/src/modules/personnel/PersonnelPage.e2e.test.ts`：恶意人名转义、事件委托回调、无内联事件属性。
- `frontend/src/modules/test-plan/TestPlanGridSheet.test.ts`：保存挂起期间继续编辑。
- `frontend/src/modules/environments/UpgradeModal.test.ts`：预检改 POST 后的测试调整。
- `frontend/src/api/monitor.test.ts`：`custom_nodes` 走 POST 的断言。
- `tests/api/sensitive_query_routes.test.js`（新增）：前后端敏感参数走请求体的契约与测试覆盖断言。

## 验证命令与结果

远端测试环境（`10.84.48.204:/root/workspace/ops-platform-v2`，Node v24.14.0）：

- `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit` → exit 0。
- 定向 vitest（9 个受影响测试文件，含新增 `PermissionRecordsModal.test.ts`）→ 9 passed，190 tests passed。
- 后端 `node --check Service/dfx_platform/pipeline.js`、`Service/api_server/modules/monitor.js`、`Service/dfx_platform/upgrade.js` → 全部通过。
- 后端 jest（sensitive_query_routes + monitor + upgrade + pipeline + frontend_api_layer）→ 5 suites / 71 tests passed。
- `bash docs/api/check_apis.sh` → exit 0，自检完成。
- 前端构建 `npm run build` → 成功：`console.js` 版本 `53751fcfca`（2,628.51 kB），`console.css` 版本 `dcb7a15559`（295.86 kB）。
- `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` → 成功；`npm run test:versions` 0 个需更新、`npm run test:assets` 通过。
- 本地补充验证：前端全量 vitest 114/115 文件、1714/1715 用例通过（`src/app/router.test.ts` 20s 偶发超时，单独重跑 11/11 通过）。

## 未完成项 / 风险

- 远端工作区此前已存在另一批未提交改动（`pipeline` 分析套件等：`Service/api_server/modules/auth.js`、`server.js`、`Service/dfx_platform/index.js`、`pipeline.js` 的其它改动、`Web_UI/app.html`/`console-assets/*` 的并行构建内容、`frontend/src/modules/pipeline/*` 等），本次未纳入提交范围；提交前需确认归属，避免混入他人未提交改动。因此当前尚未执行 `git commit` 与测试服务重启。
- 测试服务未重启前，后端接口（pipeline/upgrade/monitor）修复尚不会在运行中的进程生效；前端静态产物已更新但未提交。

## 回滚步骤

1. 从 `/root/backups/high-review-fixes-20261225_1440/files/` 按同名路径还原改动前文件（或用 `MANIFEST.sha256` 校验）。
2. 从 `/root/backups/high-review-fixes-20261225_1440/assets/Web_UI/` 还原 `app.html` 与 `console-assets/*`（含 `console-assets.manifest.json`）。
3. 删除新增文件 `frontend/src/modules/ai-assistant/PermissionRecordsModal.test.ts`、`tests/api/sensitive_query_routes.test.js` 与本 changelog。
4. 无数据库迁移、无生产变更；按需重启 `ops-platform-v2-test.service`。

## 15:05 补充：一并提交并行流水线分析套件改动

- 按用户 2026-12-25 15:01 指示，本次提交一并纳入远端工作区并行的流水线分析套件改动：`Service/dfx_platform/analysis_suite.js`、`Service/api_server/modules/auth.js`、`server.js`、`Service/dfx_platform/index.js`、`pipeline.js`（并行部分）、`Web_UI/common/{nav,platform-product}.js`、`config/pipeline.yaml`、`database/migrations/20261223_110000_analysis_suite.sql`、`frontend/src/api/pipeline.ts`、`frontend/src/modules/pipeline/{AnalysisSuiteConfigModal.vue,PipelineAnalysis.vue,PipelineAnalysis.test.ts,PipelineDetailPage.vue,pipelineAnalysisModel.ts,pipelineAnalysisModel.test.ts}`，以及重新构建的 `Web_UI/console-assets/*`、`console-assets.manifest.json`、`Web_UI/app.html` 版本号。
- 并行改动检查：`node --check` 全部通过；`PipelineAnalysis.test.ts` 与 `pipelineAnalysisModel.test.ts` 共 45 条测试通过。其中修正 1 处并行改动遗留的过期断言：`PipelineAnalysis.test.ts:354` 由期望「失败总数」改为「失败总次数」（组件并行改名，测试未同步）。
- 临时排查脚本 `_p_q.js`、`_p_q_prod.js` 不纳入提交。
