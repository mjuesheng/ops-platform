# 2026-11-27 死代码清理（第一批）

> 来源：测试环境代码审查（`code-review_result_test-env-20261126`）的死代码专项。
> 原则：只删除**可证明无副作用**的死代码；凡是「应当接线」而不是「应当删除」的，一律保留并登记。

## 一、改动范围

| 项 | 值 |
| --- | --- |
| 文件数 | 29（`Service/**` 14 个、`Web_UI/**` 15 个）|
| 删除条目 | 99（未使用函数 59 项、未使用变量 40 项）|
| 删除行数 | 约 1133 行 |
| 整仓备份 | `/root/backups/deadcode-20261127_143857/repo-before.tgz`（3.3M）|
| 逐文件备份 | `/root/backups/deadcode-20261127063858/<相对路径>` |
| 机读明细 | `/tmp/deadcode-fix-applied.json` |

## 二、判定标准（只删这两类）

1. **未使用变量**：AST 级「声明后零引用」，且初始化表达式**无副作用**
   （字面量、成员访问、内置模块 `require`、不含调用的对象/数组/模板）。
   初始化里含函数调用的不删——可能承载副作用，留人工复核。
2. **未使用函数**：`FunctionDeclaration` 在本文件零引用、且**不在 `module.exports` 里**，
   并且该名字在全仓（含 `app.html` 内联 `onclick`、`frontend/src`、`console-assets`、`scripts`、
   `skills-dev`、`.vue`、`.sh`、`.py`）出现次数为 **0**。
3. 删除后逐文件 `node --check`；任一文件失败即自动回滚该文件。

## 三、删除明细

### 3.1 语句级删除（99 项 / 29 文件）

### Service/api_server/modules/installer.js（1 项）

- `L32` `NODE_EXPORTER_REMOTE` `unused-var`

### Service/api_server/modules/monitor.js（1 项）

- `L872` `hwQuery` `unused-function`

### Service/dfx_platform/daily_report.js（1 项）

- `L1386` `reportData` `unused-var`

### Service/dfx_platform/experience_draft.js（2 项）

- `L44` `nowIso` `unused-function`
- `L557` `expected_attempt_no` `unused-var`

### Service/dfx_platform/ops.js（4 项）

- `L1903` `dbParams` `unused-var`
- `L3356` `lastCollectDate` `unused-var`
- `L3357` `lastInspectDate` `unused-var`
- `L4878` `maintainerMention` `unused-var`

### Service/dfx_platform/pipeline.js（1 项）

- `L4232` `generatePipelineFailureTemplateSync` `unused-function`

### Service/dfx_platform/test_plan.js（1 项）

- `L1671` `rowRef` `unused-var`

### Service/dfx_platform/workspace_agent_api.js（1 项）

- `L76` `debugItemsFor` `unused-function`

### Service/export_service/alert.js（1 项）

- `L450` `sendDefault` `unused-function`

### Service/export_service/hardware_db.js（2 项）

- `L112` `mapProductOldToNew` `unused-function`
- `L710` `parseBmcInfo` `unused-function`

### Service/export_service/openclaw.js（1 项）

- `L108` `closeConnection` `unused-function`

### Service/export_service/platform_db.js（6 项）

- `L240` `updateCollectConfig` `unused-function`
- `L452` `createInspection` `unused-function`
- `L465` `updateInspectionStatus` `unused-function`
- `L500` `getInspectionLogs` `unused-function`
- `L532` `addInspectionLog` `unused-function`
- `L568` `updateLogIssue` `unused-function`

### Service/export_service/run_inspection.js（1 项）

- `L50` `parseHciStatus` `unused-function`

### Service/utils/logger.js（2 项）

- `L373` `createInspectionLogger` `unused-function`
- `L408` `getInspectionLogContent` `unused-function`

### Web_UI/common/nav.js（8 项）

- `L83` `handleUserBarClick` `unused-function`
- `L375` `clearOpenClawConfig` `unused-function`
- `L392` `clearCSCConfig` `unused-function`
- `L465` `saveGitLabTokenToServer` `unused-var`
- `L474` `saveGitLabToken` `unused-function`
- `L481` `getGitLabToken` `unused-function`
- `L487` `clearGitLabToken` `unused-function`
- `L575` `initTheme` `unused-function`

### Web_UI/common/utils.js（1 项）

- `L160` `formatNumber` `unused-function`

### Web_UI/pages/batch-ops.js（1 项）

- `L546` `boVmCleanBusy` `unused-var`

### Web_UI/pages/detail.js（4 项）

- `L105` `showGitLabTokenModal` `unused-function`
- `L464` `detailSyncPipelines` `unused-function`
- `L485` `detailSyncAllBuilds` `unused-function`
- `L505` `refreshDetailPage` `unused-function`

### Web_UI/pages/environments.js（1 项）

- `L704` `envOpsUpdate` `unused-function`

### Web_UI/pages/experience-library.js（1 项）

- `L866` `toastEl` `unused-function`

### Web_UI/pages/log-detail.js（3 项）

- `L7` `logDetailCurrentPage` `unused-var`
- `L10` `logDetailSearchTimer` `unused-var`
- `L13` `logDetailPendingIssueData` `unused-var`

### Web_UI/pages/monitor-detail.js（1 项）

- `L150` `hasMissing` `unused-var`

### Web_UI/pages/monitor.js（3 项）

- `L952` `leakSelectedProduct` `unused-var`
- `L953` `leakSelectedVersion` `unused-var`
- `L954` `leakProcessSearch` `unused-var`

### Web_UI/pages/ops.js（14 项）

- `L16` `experienceListData` `unused-var`
- `L17` `EXPERIENCE_PAGE_SIZE` `unused-var`
- `L81` `EXPERIENCE_COLUMNS` `unused-var`
- `L88` `EXPERIENCE_COLUMNS_DEFAULT` `unused-var`
- `L89` `experienceSmartTable` `unused-var`
- `L99` `OPS_ENV_COLUMNS` `unused-var`
- `L109` `OPS_ENV_COLUMNS_DEFAULT` `unused-var`
- `L173` `opsOverviewAnomaliesCache` `unused-var`
- `L444` `viewOpsInspectionDetail` `unused-function`
- `L690` `confirmLabels` `unused-var`
- `L1364` `isStabilityGroup` `unused-var`
- `L1365` `isReliabilityGroup` `unused-var`
- `L2236` `loadOpsHardwareInfo` `unused-function`
- `L2713` `confirmInspection` `unused-function`

### Web_UI/pages/pipeline-detail.js（1 项）

- `L455` `clearPipelineDetailCaseFilter` `unused-function`

### Web_UI/pages/settings.js（2 项）

- `L847` `validateAllGitLabTokens` `unused-function`
- `L4432` `tempQuickActions` `unused-var`

### Web_UI/pages/test-plan.js（6 项）

- `L1421` `isItemStartLine` `unused-function`
- `L1431` `extractItemNum` `unused-function`
- `L3354` `tpExportCsv` `unused-function`
- `L3757` `renderPersonalLegend` `unused-function`
- `L4017` `tpWpGetWeekStart` `unused-function`
- `L4025` `tpWpFormatDate` `unused-function`

### Web_UI/pages/test-suite.js（23 项）

- `L84` `testSuiteSuiteTimer` `unused-var`
- `L100` `CONFIG_COLUMNS_DEFAULT` `unused-var`
- `L105` `envPipelineTimer` `unused-var`
- `L108` `PIPELINE_COLUMNS` `unused-var`
- `L124` `PIPELINE_COLUMNS_DEFAULT` `unused-var`
- `L125` `pipelineSmartTable` `unused-var`
- `L185` `failSceneFilteredData` `unused-var`
- `L1778` `onBatchClassifyFailedReasonDetailChange` `unused-function`
- `L1788` `onBatchClassifyBlockedReasonDetailChange` `unused-function`
- `L2460` `getTsSuiteProgressColor` `unused-function`
- `L2618` `debounceLoadPipelineConfigs` `unused-function`
- `L2795` `openConfigImportModal` `unused-function`
- `L2867` `envPipelineViewMode` `unused-var`
- `L2952` `openSceneEnvIpsModal` `unused-function`
- `L3186` `renderEnvPipelineCard` `unused-function`
- `L3744` `toggleEnvRow` `unused-function`
- `L4734` `openAddPipelineModal` `unused-function`
- `L5386` `togglePipelineItemSelection` `unused-function`
- `L5552` `addPipelinesToScene` `unused-function`
- `L5620` `toggleBatchSelectAll` `unused-function`
- `L6496` `getHourMinute` `unused-function`
- `L6885` `toggleExpandTimedTask` `unused-function`
- `L7045` `mergeGroupTimedTasks` `unused-function`

### Web_UI/pages/testclaw-detail.js（5 项）

- `L312` `getUniqueTypes` `unused-function`
- `L2677` `TC_LIFECYCLE_LABELS` `unused-var`
- `L2684` `TC_LIFECYCLE_ICONS` `unused-var`
- `L2691` `TC_LIFECYCLE_COLORS` `unused-var`
- `L3049` `tcReviewStatus3` `unused-function`

## 四、整文件级删除（第二批，5 个死资源）

| 文件 | 行数 | 处置 | 依据 |
| --- | --- | --- | --- |
| `Service/export_service/alert_monitor.js` | 134 | 删除 | 全仓 0 引用；`env_health.js` 头注释写明「替代原 alert_monitor.js」|
| `Web_UI/environments.js` | 5218 | 删除 | 页面壳只加载 `pages/environments.js`；全仓对它的引用只剩注释，属被取代的旧副本 |
| `Web_UI/app.html.bak-20261125-acg` | 2372 | 移入 `/root/backups/` | 备份文件留在静态根目录，可被 URL 直接访问 |
| `Web_UI/tp-glass-preview.html` | 251 | 移入 `/root/backups/` | 设计预览稿随静态根目录发布 |
| 备份目录 | — | `/root/backups/deadcode-batch2-20261127_144609/` | 删除/移动前逐文件 `cp -p` |

## 五、刻意保留（不是遗漏）

| 名称 | 位置 | 为什么不删 |
| --- | --- | --- |
| `rendererIdentityReady` | `Service/dfx_platform/product_knowledge.js:93` | 对应缺陷 F013：产品知识审核 K03 恒 409，因为渲染就绪门禁没人调用。应**接线**，删了就丢线索 |
| `recordOutcome` | `Service/dfx_platform/experience_sync.js:286` | 对应缺陷 F006：唯一终态写入口无调用者，派发门禁必然超时。应接线 |
| `bindActionsToBatch` / `cancelQueuedActionsOfBatch` | `Service/dfx_platform/anomaly_item.js:401` / `:283` | 组批与取消批的守卫实现，`review_batch.js` 注释仍声称由它兜底；接线或连同注释一起清理需业务确认 |
| `findItemIdByAnomaly` / `findItem` / `resolveSession` | `anomaly_item.js` / `anomaly_review.js` | 「预留 API」，删前需确认仓外调用方 |
| `crhTr` / `crhTrd` / `crhHr` / `crhRd` | `Service/dfx_platform/pipeline.js:1188-1191` | 与 case_failure 的 CRH 字段同步策略相关，是逻辑问题不是纯死代码，先定策略 |
| `suggestedVersions` | `Web_UI/pages/monitor.js:419` | 版本兜底建议列表，疑似「本该生效」的降级路径，需产品确认 |
| `startResult` / `nodeSet` / `leakResultCache` / `currentSecond` 等 12 项 | 见机读明细 `skipped` | 初始化含函数调用（`await exec(...)` 等），删掉会丢副作用 |
| 未使用形参 23 项 | 见审查报告 | JS 位置参数，删中间参数会移位，只记录不删 |
| `Web_UI/pages/*.js` 中 40 项同名跨文件复用 | 见机读明细 `skipped` | 同名标识符在别的文件也出现（可能是别的模块的同名变量），不动 |

## 六、验证

1. `node --check`：**29/29 文件通过**。
2. 被删标识符全仓反查（`grep -w`，含 `console-assets`、`app.html`、`.vue`）：**外部引用 0 条**。
3. `systemctl restart ops-platform-v2-test` → `active`；`/test/` 200（本地 18091 与公网 COPE 均通）。
4. 静态资源抽查 15 项全部 200（`common/*.js`、`pages/*.js`、`app.html`、8 个 css）。
5. 启动日志无 `TypeError` / `ReferenceError` / `unhandled`；迁移跳过 160 个已执行文件，正常。
6. 浏览器实测（agent-browser，`http://127.0.0.1:18091/`）：24 个样式表 2922 条规则生效、深色主题正常；
   逐页 hash 路由冒烟 20 个页面全部渲染出容器（dashboard 23k / test-suite 42k / settings 36k / environments 12k / ops 11k 字符），无白屏。

## 七、回滚

```bash
# 整体回滚
cd /root/workspace/ops-platform-v2 && tar -xzf /root/backups/deadcode-20261127_143857/repo-before.tgz
systemctl restart ops-platform-v2-test

# 单文件回滚
cp /root/backups/deadcode-20261127063858/Service/dfx_platform/pipeline.js Service/dfx_platform/pipeline.js
```

## 八、下一批（需确认后执行）

- **半接线功能（先定去哪边，再动）**：`Service/dfx_platform/session_residual.js`（290 行，后端已写好、
  `server.js` 没挂载，前端 4 个按钮必 404）与 `frontend/src/app/OwnershipDialog.vue`（环境归属弹窗，
  全仓 0 引用）—— 要么补 5 行接线，要么前后端一起删；现在删会丢掉「本该接线」的线索。
- **未挂载的路由模块**：`daily_report`、`weekly_report`、`report`、`report/weekly` 在 `index.js` 有导出，
  但 `server.js` 没有 `app.use(...)`，对应 33 个接口 404 —— 这是「功能没接上」，
  而不是「该删」，建议先确认是否接线。
- **导出型零调用**（审查报告 9.2，85 项）：`tp_proxy` 9 个、`anomaly_item` 4 个、
  `gitlab` / `platform_db` / `hardware_db` 一批、`Web_UI/common` 7 个；删除前需确认仓外引用。
- **未使用形参 23 项**：仅记录，不建议批量改。
