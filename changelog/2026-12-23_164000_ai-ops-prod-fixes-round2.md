# 2026-12-23 16:40 同步生产环境 AI 运维/诊断缺陷修复（第二批）

## 时间
2026-12-23 16:40

## 范围（文件）
- 后端（`Service/dfx_platform/`）：
  - `report_ingest.js`：`validateReport` 增加诊断论证必填（已诊断异常须带 `disposition_argument.claim` + `derivation`，否则 422 `DIAGNOSIS_ARGUMENT_REQUIRED`）；`upsertAnomalies` 退出旧版行时显式处理 `source_item_key IS NULL`；导出 `upsertAnomalies`（供旧版 JSON 上报路径复用）
  - `testclaw.js`：旧版 `/api/reports/json` 上报分支改走 `reportIngest.upsertAnomalies` 并递增 `machine_revision`（原先直接 INSERT，丢 AI 诊断且重推重复插入无 key 行）；`buildResultListRow` 输出 `review_closed`/`review_skipped`；`computeAnomalySummary` 拆分 `closed`/`skipped`（`done` 保留合计）
  - `result_stage.js`：`classifyStage` 将 `closed` / 非人工 `no_review` 拆为 `closed` / `skipped`（`done` 保留合计），`computeStageCounts` 输出 `closed`/`skipped`
  - `skill_debug.js`：只读探测（ssh 命令）遇 SSH 握手瞬断重试一次（600ms），写操作不自动重放
- 前端（legacy 页面）：`Web_UI/pages/testclaw-detail.js`（审核统计/状态条拆分「已闭环」「无需处理」）、`Web_UI/pages/ops.js`（列表状态标签拆分「已闭环」「无需处理」）、`Web_UI/app.html`（仅更新上述两脚本 `?v=` 版本号，其余行保持远端原样）
- 数据库迁移：`database/migrations/20261223_160000_retire_legacy_anomaly_duplicates.sql`（已有规范行的结果上，旧版 NULL `source_item_key` 重复异常行退场）
- 脚本：`scripts/repair_legacy_report_diagnosis.js`（按 raw_report 重放规范 upsert，补旧版上报丢失的 AI 诊断；默认预演，`--apply` 写库）
- 测试：`tests/api/report_ingest.test.js`、`tests/api/report_ingest_disposition.test.js`、`tests/api/testclaw_stage_counts.test.js`、`tests/api/ops_chip_column.test.js`、`tests/api/skill_debug.test.js`
- 文档：`docs/api/testclaw.md`、`docs/api/ai.md`
- changelog：本文件

## 备份路径
- 远端：`/root/backups/ai-ops-prod-fixes-r2-20261223_170000/`（`files/` 含被替换原文件 + `MANIFEST.sha256`）

## 生产变更
无（生产仓库 `/root/workspace/ops-platform` 只读未改；仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
1. `report_ingest.js`
   - 新增 `hasExplicitDiagnosis(anomaly)`：只有出现显式诊断字段（disposition/confidence/note/evidence/argument）才算已诊断；`verdict` 为机器结论不算。
   - `validateReport`：已诊断条目缺 `disposition_argument` 或 `claim`/`derivation` 为空时返回 422 `DIAGNOSIS_ARGUMENT_REQUIRED`，`detail.errors` 列 `index`/`uuid`/`reason`；`pending` 或只有机器 verdict 的未诊断条目不校验。
   - `upsertAnomalies`：退场 SQL 改为 `source_item_key IS NULL OR source_item_key NOT IN (?)`（此前 `NOT IN` 匹配不到 NULL，旧版重复行一直留在 `is_current=1`）；导出 `upsertAnomalies`。
2. `testclaw.js`：旧版 `/api/reports/json` 分支不再自建 INSERT，改 `reportIngest.upsertAnomalies({ log }, connection, {...})` 并 `UPDATE testclaw_results_new SET machine_revision = COALESCE(machine_revision, 0) + 1`；列表行/摘要拆分 `review_closed`/`review_skipped`。
3. `result_stage.js`：`classifyStage` 返回值拆分 `closed`（走过审核/下发处理流程）与 `skipped`（`no_review`，一开始就无需处理）；`computeStageCounts` 新增 `closed`/`skipped`，`done` 仍为两者合计。
4. `Web_UI/pages/testclaw-detail.js`：`tcReviewCounts` 增加 `closed`/`skipped`；`tcRefreshReviewBar` 显示「已闭环」「无需处理」两个 chip（旧接口无字段时退回 `done`）。
5. `Web_UI/pages/ops.js`：列表摘要 chip 拆分「已闭环」「无需处理」。
6. `skill_debug.js`：新增 `runRemoteRead`，只读探测 SSH 瞬断（`kex_exchange_identification`/`Connection reset`/`Broken pipe`/`Connection timed out`）间隔 600ms 重试一次；安装/恢复等写操作保持不变。
7. 新增迁移 `20261223_160000_retire_legacy_anomaly_duplicates.sql` 与脚本 `scripts/repair_legacy_report_diagnosis.js`。
8. 同步文档与测试。

## 未移植说明
- 生产 `238f4e81`（旧版 `/api/reports/json` 一律 410 `LEGACY_PROTOCOL_RETIRED`）：测试环境每天仍有旧版执行机（CSC-Codex 定时巡检）推 legacy 报告（近 7 天 19 条，最近 03:00；历史 3216 条 legacy / 543 条 v2），直接拒绝会打断链路，暂不移植；已改为让旧链路走规范 upsert 修复数据问题，退役待执行机升级后再做。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `npx jest --no-coverage` 相关套件（report_ingest / report_ingest_disposition / testclaw_stage_counts / ops_chip_column / skill_debug + anomaly_* / testclaw_* 全部）：22 套件 217 passed；4 套件 113 passed；11 套件 389 passed
  - `node scripts/stamp_asset_versions.js --check` → 本地版本号与文件一致（本地 base-path.js 为 fixture 空值，不回传）
- 远端（`/root/workspace/ops-platform-v2`）：
  - `node --check`：report_ingest.js / result_stage.js / skill_debug.js / testclaw.js / repair_legacy_report_diagnosis.js / testclaw-detail.js / ops.js 全部通过
  - `npx jest --no-coverage` 相关 11 套件 389 passed（report_ingest / report_ingest_disposition / testclaw_stage_counts / ops_chip_column / skill_debug / anomaly_artifact / anomaly_item / anomaly_review / anomaly_review_api / testclaw_detail_regressions / testclaw_status_filter_confirmed）
  - `bash scripts/check_webui_anchors.sh`：全部通过
  - `bash docs/api/check_apis.sh`：自检完成（ai.test.js 29 / report.test.js 4 / detail.test.js 21 / experience.test.js 10 / test_scene.test.js 13 / test_plan_grid.test.js 15 / monitor.test.js 21 / resource-pool.test.js 26）
  - `node database/migrate.js --env=debug`：执行 `20261223_160000_retire_legacy_anomaly_duplicates.sql`（1 个新迁移，170 个已跳过）
  - `systemctl restart ops-platform-v2-test.service`：active；`curl http://cop.sangfor.com/test/app.html` 200，引用 `pages/ops.js?v=b5e542ff5a`、`pages/testclaw-detail.js?v=6e9dd59b84`
  - 提交：`a1a4158 fix(ai-ops): 第二批同步生产 AI 运维修复`

## 回滚步骤
- 用 `/root/backups/ai-ops-prod-fixes-r2-20261223_170000/files/` 内原文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，`systemctl restart ops-platform-v2-test.service`。
