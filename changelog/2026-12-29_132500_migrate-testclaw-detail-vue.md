# 2026-12-29 AI 运维详情页 testclaw-detail.js 迁移为 Vue（P4）

- 时间：2026-12-29 13:25（Asia/Shanghai）
- 环境：测试环境 `/root/workspace/ops-platform-v2`；生产 `/root/workspace/ops-platform` 只读未触碰，生产变更：无。
- 备份：本地 `D:\core3\_ops-refactor\_work\backups\p4-testclaw-20261229_1234\`（`testclaw-detail.js`、`app.html`、`nav.js`、`LegacyWidgets.vue`、`legacy.d.ts`）；重建产物前备份 `D:\core3\_ops-refactor\_work\backups\p4-final-20261229_1436\`（`console-assets/`、`console-assets.manifest.json`、`app.html`）；远端部署前备份 `/root/backups/p4-testclaw-<时间>/`（部署时生成含 `MANIFEST.sha256`）。

## 改动

| 文件 | 改动 |
| --- | --- |
| `frontend/src/modules/testclaw-detail/TestclawDetailPage.vue` | AI 运维详情页主组件：页头动作（返回运维页面/重新执行运维/查看 AI 会话/刷新/确认记录）、概览信息卡、环境详情、错误/原始内容、结果操作栏、旧 SmartTable 宿主与 5 个弹窗编排；挂载/卸载 window 桥（`loadTestclawDetailInfo`/`confirmTestclawDetail`/`tcRerunInspection`/`tcOpenAiSession`/`tcToggleEnvDetails`/`openAnomalyDetailModal`/`tcOpenBatchFromUrl`）并监听 `testclaw-detail-activate`/`testclaw-detail-deactivate` |
| `frontend/src/modules/testclaw-detail/TestclawAnomalyModal.vue`、`TestclawReviewSide.vue`、`TestclawDraftPane.vue`、`TestclawPendingModal.vue`、`TestclawDispatchModal.vue`、`TestclawBatchHistoryModal.vue`、`TestclawRerunModal.vue`、`TestclawArgumentBlock.vue`、`TestclawDispositionBlock.vue` 等 | 详情/待处理/下发预览/批次历史/重跑弹窗、右栏审核与草稿/用户提交交互、定性/处置/参数块，按旧页 6216 行逻辑拆分迁移；保留旧 DOM id/class、API 字段与文案 |
| `frontend/src/modules/testclaw-detail/testclawDetailModel.ts`、`testclawPageModel.ts`、`testclawReviewModel.ts`、`testclawBatchModel.ts`、`testclawArgumentModel.ts`、`tcTypes.ts` | 纯逻辑模型：列定义/行解析/状态与判定映射、详情响应解析与页头/汇总、审核分桶与阶段/待办分组、下发预览与批次判定、论证/处置解析等；模型测试 `*.test.ts` 覆盖各分支 |
| `frontend/src/api/testclaw.ts` | 详情页 API 层：`tcRequest`（`apiFetch` 封装，沿用旧 `legacyJson` 不按 HTTP 自动抛错口径）、`tcResultPath` 与各端点类型 |
| `frontend/src/components/LegacyWidgets.vue`、`Web_UI/common/nav.js` | 注册 `dfx-testclaw-detail-page` 并导入页面；`initTestclawDetail`/`destroyTestclawDetail` 改为派发 `testclaw-detail-activate`/`deactivate` 事件 |
| `frontend/src/legacy.d.ts` | 补 `loadTestclawDetailInfo`、`confirmTestclawDetail`、`tcRerunInspection`、`tcOpenAiSession`、`tcToggleEnvDetails`、`openAnomalyDetailModal`、`tcOpenBatchFromUrl` 声明 |
| `Web_UI/app.html` | 仅替换 `#page-testclaw-detail` 内容为 `<dfx-testclaw-detail-page>`，删除 `pages/testclaw-detail.js` 引用；保留其余页面容器与锚点；重新盖章资源版本 |
| `Web_UI/pages/testclaw-detail.js` | 旧实现退役删除 |
| `tests/api/testclaw_*.test.js`（10 个文件） | 旧静态测试改为加载新模型/组件契约（`testclaw_argument`、`bulk_close`、`detail_cluster_ip`、`detail_regressions`、`detail_status3`、`dispatch_preview`、`experience_link`、`rerun`、`rerun_refresh_timer`、`user_submit`），共 95 用例 |
| `tests/e2e/testclaw-detail-page.spec.js` | 新增自包含 fixture E2E：页头/信息卡/环境详情/异常表格、行内按钮开异常弹窗并关闭、刷新重新加载与确认记录 PATCH、SmartTable 不卡加载、批量关闭只作用当前页、批次历史定位翻页高亮、审核后异常弹窗刷新（7 条） |
| `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json` | 重建并盖章（最终 `console.js?v=99f8cc7775`、`console.css?v=5acddc469b`） |

## 验证命令与结果（本地，2026-12-29）

- 类型检查：`frontend\node_modules\.bin\vue-tsc.cmd --noEmit` → 0 错误。
- 全量 vitest：`frontend\node_modules\.bin\vitest.cmd run` → 176 文件 / 2727 用例全部通过。
- node:test：`node --test tests/*.node.cjs tests/*.test.cjs` → 73 用例全部通过。
- 迁移的 `tests/api/testclaw_*.test.js` → 23 套件 / 227 用例通过；全量 Jest 131/138 套件、2745/2774 用例通过，7 个失败套件均为本机 Windows 环境限制（`python3` 缺失 / `git -b` 不支持），改动前即存在且与本任务无关。
- E2E：`tests/e2e/testclaw-detail-page.spec.js` 7/7 通过；受影响 `platform-product-shell`/`ops`/`ops-overview-dataview`/`env-import-specific`/`testclaw-detail-page` 合并 24 条中 23 通过、1 条 `platform-product-shell:26` 并发偶发失败，单跑通过（既有环境依赖）。
- 真实浏览器验收：`_work/tc-visual.cjs` 在明/暗主题截图检查页面与异常/待处理弹窗（`_work/p4-visual/dark-page.png`、`dark-pending-modal.png`、`light-page.png`、`light-anomaly-modal.png`），console 无报错。
- 护栏：`check_console_assets.js` 通过；`stamp_asset_versions.js --check` 通过；`check_ui_kit.js` 通过（扫描 44 个改动文件）；`bash scripts/check_webui_anchors.sh` 全部通过（Git bash 执行）。
- 备注：本地 `Web_UI/base-path.js` 保持仓库原值 `BASE='/test'`（E2E fixture 运行时临时置空，结束后恢复，未进入提交）。

## P4 独立验收（p4-review）问题修复补丁（2026-12-29 14:47）

p4-review 首轮验收不通过，列明 4 高 / 6 中 / 7 低问题；已全部修复并补测：

- `TestclawDetailPage.vue`/`testclawPageModel.ts`/`testclawBatchModel.ts`/同目录测试/`tests/e2e/testclaw-detail-page.spec.js`：批次历史定位恢复 `/position` 翻页高亮（`jumpToProblem`）；批量关闭表头/全选只作用当前页；审核/重开/标记后刷新链（loadDetail→loadReviews→loadCorrections→ensureAllAnomalies→按 id 重开）；304 保留旧数据且空 catch 补日志/提示；SmartTable 挂载失败重试不卡 loading；`tcEnvFields` 保留「测试套：未运行」、`env_context` JSON 字符串 parse；空 summary `{}` 不归一 null；`tcDispatchPreviewRow` 动作与纠正独立显示；打开异常详情前关闭其它弹窗并重拉 reviews/corrections；恢复 `tc-pre-error` 等高与 `openAiSession` 会话缓存；`redispatchBatch` 无论成败刷新；清理未用变量/导入。`testclawPageModel.test` 83、`testclawBatchModel.test` 50、`testclawDetailModel.test` 92 通过。
- `TestclawPendingModal.vue`/`TestclawReviewSide.vue`/`TestclawAnomalyModal.vue`（未改）+ 新增 `TestclawPendingModal.test.ts`/`TestclawReviewSide.test.ts`：待审右栏恢复整套审核操作面板（复用 `TestclawReviewSide`：通过/驳回、草稿勾选批量、用户提交、动作参数、去会话追问）；缺失定性/经验匹配解释保留、已裁决项不显示 correction；`markManualHandled` 成功无剩余可关闭行时退出批量模式、失败时刷新重开；`enterSupplement`/`openCorrection` 失败刷新；`openSpecialCheckModify` 缺条目分支提示。2 文件 18 用例通过；全量 `testclaw-detail` 8 文件 383 用例通过。
- `TestclawBatchHistoryModal.vue`：修复 `detailStates` reactive 嵌套更新不触发渲染（`loadDetail` 改用 `reactive` 状态对象），批次历史详情加载后正确显示异常链接。
- `tests/api/testclaw_detail_regressions.test.js`：按新刷新链语义更新断言（保证异常弹窗原本可见且条目存在才重开）；`tests/api/testclaw_*.test.js` 23 套件 227 用例通过。
- 修复后重建产物并重新盖章：`console.js?v=99f8cc7775`、`console.css?v=5acddc469b`；本地全量 vitest 176 文件 2727 用例通过、`vue-tsc` 0 错误、`check_ui_kit.js`/`check_webui_anchors.sh`/`test:versions`/`test:assets` 全部通过；E2E `testclaw-detail-page.spec.js` 7/7 通过。

## 远端验证（测试环境）

- 2026-12-29 14:56 已部署到 `root@10.84.48.204:/root/workspace/ops-platform-v2`：上传 P4 产物与 `app.html`/`common/nav.js`/前端文件，删除远端 `Web_UI/pages/testclaw-detail.js`，`systemctl restart ops-platform-v2-test.service` 后服务 active。
- 部署后远端资源：`console.js?v=99f8cc7775`（sha256 `99f8cc7775...`）、`console.css?v=5acddc469b`（sha256 `5acddc469b...`）、`app.html` sha256 `9705c944607aefdb...`、`console-assets.manifest.json` sha256 `8cd61de052e0f183...`；测试环境页面可访问，后续 P5 部署前复核一致。

## 回滚步骤

1. 本地：`git revert <本次提交>`（恢复 `Web_UI/pages/testclaw-detail.js`、app.html 旧结构与旧产物清单）。
2. 远端：从 `/root/backups/p4-testclaw-<时间>/` 恢复被替换文件（`app.html`、`console-assets/*`、`common/nav.js`、`components/LegacyWidgets.vue` 对应的 `console.js` 重建产物、`pages/testclaw-detail.js` 等，以 `MANIFEST.sha256` 校验），`systemctl restart ops-platform-v2-test.service`，核对 `/test/app.html` 引用的资源版本与 `bash scripts/check_webui_anchors.sh`；回滚前端产物需重新构建并盖章。
