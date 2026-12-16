# 2026-11-27 高危缺陷修复（35 条）+ 空 catch / 错误当成功清理

> 来源：测试环境代码审查（`code-review_result_test-env-20261126`，538 条结论中的 35 条高危）。
> 前置动作：**逐条在测试环境当前源码上复核**，34 条确认成立、1 条（F033）部分成立（见 §二.1），
> 确认后才改；另有 4 条（F019/F023/F025/F032）不在这 35 条的分组里，一并修了。

## 一、改动范围

| 项 | 值 |
| --- | --- |
| 直接修复的高危 | **35 条**（F001–F035）|
| 空 catch / 错误当成功 | **21 处**（见 §五）|
| 改动文件 | **40 个**（`Service/**` 31、`Web_UI/**` 8、`config/` 1、`scripts/` 2 —— 含 1 个 .sh）|
| 整仓备份 | `/root/backups/fixes-20261127_1530/repo-before-fixes.tgz`（3.2M）|
| 逐文件备份 | `/root/backups/fixes-20261127_1530/<相对路径>` |
| 语法校验 | 本地 `node --check` 204 个 js/mjs 全通过；远端 40 个改动文件复检 0 失败；`bash -n` 通过 |

## 二、逐条修法与复核结论

### 2.1 复核结果

35 条全部在**当前源码**上逐行核对过（旧报告行号已因上一轮死代码清理漂移，按代码内容重新定位）：

- **34 条结论成立**，直接修；
- **F033 部分成立**：代码事实成立（`openIssueModal` 不重置 `#issue-source-type`），但后果当时被 F028 的
  「同名函数覆盖」意外挡住了——真正被调用的是 `inspection-detail.js` 的版本，它会写回 `'failure'`。
  **修 F028（改名）后若不一起修 F033，串台问题立刻暴露**，所以两条必须同批改，已同批改。

另有 2 条在核对时发现**比原报告更严重**，按更严重的情况修：

- **F001**：`installProcessExporter` 的 703 行是同一个错的更严重版本（`processPort`/`nodePort` 两个 key 都不存在），
  那处「补一次 iptables」实际什么都没放通；原报告只提到 489 行。两处一起改。
- **F025**：脚本兜底把 `code` 改成 `script_output`，`ops.js` 按 `sr.code` 匹配时匹配不到 `host_reboot_check`，
  该巡检项连「完成」都不会被更新（停在 pending），不只是显示 0 条。

### 2.2 A 族：一个异常就能打挂服务（7 条）

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F003 | `Service/dfx_platform/env.js` `/api/gc/status/:taskId` | 整个 handler 包 try/catch，失败回 500 JSON（`res.headersSent` 保护）|
| F004 | `Service/dfx_platform/experience_library.js` 读文件路由 | `decodeURIComponent` 单独 try，畸形 `%xx` 回 **400 INVALID_PATH** |
| F008 | `Service/dfx_platform/ops.js` 采集轮询 | 超时分支包 try；`setTimeout(() => poll().catch(...))`、`poll().catch(...)` |
| F012 | `Service/dfx_platform/product_knowledge.js`（7 处）| K02a/K04 整段包 try；K01/K02b/K03/publish 的 `getConnection` 改 `let conn` + 独立 try（**不能移进原 try**，否则 finally 里 `conn.release()` 会 TypeError）；K05 两条预查各自包 try |
| F017 | `Service/dfx_platform/skill_registry.js` A13 | 幂等预查挪进已有 try |
| F020 | `Service/dfx_platform/testclaw.js` 建任务 | 116–127 三段 await 收进 try，`conn` 提为外层 `let`；失败回 500 `DISPATCH_PREPARE_FAILED` |
| F022 | `Service/export_service/csc.js` `waitForLog().then` | 链尾补 `.catch` → `settle(success:false)`，不再挂 30 分钟 |

### 2.3 B 族：会真丢数据（2 条）

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F010 | `Service/dfx_platform/pipeline.js` 全量同步清理 | 两道保护改**无条件**生效：①`!results.errors.length`（去掉 `!selectedProduct ||`）；②`coverage` 对所有 syncRules 都拼，`covered` 不再为空串 → 删除范围恒受 `pipeline.yaml` 的 sync_rules 约束；syncRules 为空时 `1=0` 一条不删 |
| F007 | `Service/dfx_platform/inject/git_config.js` | 新增 `credReadPath = ctx.home + '/.git-credentials'`（**不带 shell 引号**），3 处 `readFile` 改用它；写/备份仍用带 `$HOME` 的 `CRED_PATH` |

### 2.4 C 族：功能整块不可用（8 条）

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F006 | `Service/dfx_platform/experience_draft.js` | 新增 `recordSyncOutcome()`；`applySuccess` 加 `experience_sync` 分支（成功回执）、`failed` 分支也写终态。用独立 try/catch，不污染回执事务 |
| F013 | `Service/dfx_platform/product_knowledge.js` | 新增 **K02c** `POST .../drafts/:id/render`：事务 + 幂等键 `render_product_knowledge:<id>:<ver>`，按铁律**不写** `draft_id`/`anomaly_id`，只写 `product_knowledge_draft_id` |
| F018 | `Service/dfx_platform/test_plan.js` + `Web_UI/pages/test-plan.js` | `validateCard` 去掉 owner 必填、workload 改「给了才校验」；前端 `tpValidateSingleCard` 同步放宽 |
| F021+F026 | `Service/dfx_platform/ai_session.js` | 补 **4 条**缺失路由：`cleanup-status`、`workspace-retention`、`residual`、`residual/clean`，接上已有但无人调用的 `session_cleanup.getStatus` / `workspace_agent.setSessionRetention` / `session_residual.scan|clean` |
| F029 | `Web_UI/pages/monitor-processes.js` | 删掉调用未定义 `openMonitorProcessSettings` 的「设置」按钮（该能力后端也没有对应接口）|
| F030 | `Web_UI/pages/settings.js` | 按已有 `.tc-modal*` 样式补 `showTcModal` / `closeTcModal` 最小实现（不碰 `Web_UI/common` 与 CSS）；`waOpenAutoUpdateDialog` 改为直接用返回值取 body |
| F031 | `Web_UI/pages/testclaw-detail.js` | 删掉 `actions.push(btn)` 那 3 行（`btn` 未声明，resolved/dismissed 时必抛）|

### 2.5 D 族：静默出错（9 条）

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F002 | `Service/dfx_platform/daily_report.js`（2 处）| 改用已有的 `formatLocalDate()`；**实测确认**：库内 `2026-11-01` 经 mysql2 读回 `2026-10-31T16:00:00Z`，`toISOString` 取到 `2026-10-31`（差一天），`formatLocalDate` 取到 `2026-11-01` |
| F009 | `Service/dfx_platform/ops.js` 自动巡检 | 在 core_file 分支后补 `pipeline_check`（completed）与 `banner_alert`（按 active_count 给 warning/completed + banner JSON）两段回填，口径与手动巡检一致 |
| F011 | `Service/dfx_platform/pipeline_config.js` | 初始化循环改遍历 `visibleIps = (purpose || status) ? filteredIps : importedIps`（**不能无条件用 filteredIps**，否则无筛选时硬件库缺失的环境会消失）|
| F015 | `Service/dfx_platform/item_action.js` | `validateResult` 放行 `cancelled` / `ignored` 两个批次终态（契约里本就存在，只是没进校验白名单）|
| F024 | `Service/export_service/run_inspection.js` | 返回 stats 补 `ulog_fetch_error` / `alert_fetch_error`；**success 字段刻意不改**（改了会把逐项结果刷成「登录失败」）|
| F027 | `Web_UI/pages/environments.js` | 预览模板加隐藏域 `#rp-scp-clusters`，提交改读该域，不再依赖已被销毁的 `.rp-hci-uuid-chip` |
| F028+F033 | `Web_UI/pages/inspection-detail.js` + `test-suite.js` | 前者函数改名 `openInspectionIssueModal`（同步 2 处调用）；后者 `openIssueModal` 首行显式 `#issue-source-type = 'failure'` |
| F034 | `Web_UI/pages/test-suite.js` | `submitSceneTimedTasks` 开头补 `syncTimedTasksFromUI()` |
| F035 | `Service/scheduler/upgrade_cleanup.js` | `cleanupDir` 计数前先 `fs.unlinkSync(filePath)`，与同文件 `cleanupUpgradePkg` 一致 |

### 2.6 E 族：抄错写错（3 条）

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F001 | `Service/api_server/modules/installer.js`（2 处）| 488 行改 `{ process: processPort }`；703 行改 `{ process: pPort, node: nPort }` |
| F005 | `Service/dfx_platform/experience_sync.js` | `fingerprint()` 改为 `sha256(raw).slice(0,40)`：落进 `request_key`(191) / `target_sha`(40) / `knowledge_revision`(40) / `business_key`(191) 全部够用 |
| F014 | `Service/dfx_platform/report_ingest.js` | `ensureItems` / `ensurePendingReviews` 增加 `log` 形参，两个调用点传 `deps.log`；catch 内改 `log && log.warn` |

### 2.7 补充修复的 4 条

| 编号 | 位置 | 修法 |
| --- | --- | --- |
| F019 | `Service/dfx_platform/test_scene.js` | `conn` 提到 try 外；catch 补 `rollback()`，新增 `finally` 里 `release()`；插入前按 `pipeline_id` 去重（表上有唯一键）|
| F023 | `Service/export_service/openclaw.js` | 覆盖 Map 前先把被顶替的旧会话结算掉（`done/clearTimeout/resolve`），不再永久挂起 |
| F025 | `scripts/inspection/host_reboot_check.sh` | 6 处进度 `echo` 全部改 `>&2`，stdout 只剩 JSON |
| F032 | `Web_UI/pages/test-plan.js` | 两个编辑入口改为取 `tpWpRowsCache` 里的最新 `version_lock`（形参保留兼容内联 onclick）|

## 三、“原功能不丧失”是怎么保证的

- 每条修复都先读了**调用方**：40 个文件里没有一个改了对外签名或返回结构（新增字段都是附加的）。
- 刻意保留原语义的 3 处，写在这里备查：
  1. **F024 的 `success` 字段没动**：只补 `*_fetch_error`。若把 success 也改严，`ops.js:596` 的
     `if (!inspectionResult.success || stats.login_failed)` 会走「登录失败」分支，把逐项结果刷成
     `failed` 且 `error_msg` 写成「登录失败或认证错误」——文案错、结果丢。
  2. **F011 不做无条件切换**：无筛选时仍走 `importedIps`。`filteredIps` 取自硬件库，
     `env_info` 有而硬件库没有的环境只在全量里出现，无条件切换会让它们从列表消失。
  3. **F012 的取连接没有移进原 try**：那几处 `finally` 里有 `conn.release()`，
     `conn` 为 undefined 时会 TypeError，反而多打挂一次请求。
- 新增路由（F013/F021/F026）都是**纯新增**，不改既有 5 条产品知识路由与 15 条会话路由；
  F026 的 4 条路由路径与既有 `/:cid/*` 不冲突（`residual`/`cleanup-status`/`workspace-retention` 都是字面量段）。

## 四、验证

### 4.1 静态

- 本地 `node --check`：**204/204 通过**（全部 js/mjs，排除 node_modules/console-assets/vendor）。
- 上传后远端复检：**40/40 通过**；`bash -n scripts/inspection/host_reboot_check.sh` 通过。

### 4.2 服务与接口

- `systemctl restart ops-platform-v2-test` → `active`；`/test/`（本地 18091 与公网）均 200。
- 启动日志 **无** TypeError / ReferenceError / Cannot find module / unhandled rejection。
- 静态资源 11 项（nav/utils/smart-table + 8 个页面 js）全部 200。
- 新增 4 条路由实测：
  - `GET /api/ai/sessions/cleanup-status` → **200**，返回真实配置
    `{"enabled":false,"interval_ms":3600000,"retention_days":7,...}`（改前 404）；
  - `GET /api/ai/sessions/residual` → **401**（缺用户工号，路由已存在；改前 404）；
  - `POST .../workspace-retention`、`POST .../residual/clean` → **401**（同上），不再是 404。

### 4.3 F011 行为实测（改前/改后对比）

| 请求 | 改后结果 | 说明 |
| --- | --- | --- |
| 不带筛选 | 56 条（busy 55、expired 1）| 与库内实际一致 |
| `status=busy` | 55 条 | 筛选生效；**`unknown` 污染 0 条** |
| `status=idle` | 0 条 | 库里确实没有 idle |
| `purpose=性能` | 6 条 | 筛选生效 |
| `purpose=稳定性` | 1 条 | 筛选生效 |

改前 `status=idle` 会返回全量 56 条且其中大量 `status='unknown'`——这就是原报告的「筛选完全失效并污染数据」。

### 4.4 浏览器实测（agent-browser，`http://127.0.0.1:18091/`）

- 24 个样式表、2933 条规则生效，body 背景 `rgb(17,20,25)`（深色主题正常）。
- **19 个页面**逐页 hash 路由全部渲染出容器（dashboard 23k / test-suite 42k / settings 36k /
  environments 12k / ops 11k / personnel 16k 字符等），无白屏、控制台错误 0 条。
- 逐条功能验证：
  - **F030**：`showTcModal` 渲染出 `#tc-modal-overlay` 且 body 内容正确，`closeTcModal` 能移除 → 通过；
  - **F029**：进程页 DOM 中已不含 `openMonitorProcessSettings` → 通过；
  - **F028**：`window.openIssueModal` 现在是 `function openIssueModal(id, caseName, failureReason)`
    （test-suite 版本胜出）；截图里弹窗标题为「失败：某个用例」，而 bug 症状是被写成 `undefined` → 通过；
  - **F033**：调用前把 `#issue-source-type` 强设成 `log`，调 `openIssueModal` 后变回 `failure` → 通过。

## 五、空 catch / 错误当成功清理（21 处）

先机械扫出 **197 处**空 catch，再按「是否真的吞掉错误」筛掉 ~176 处合理兜底
（`rollback`/`release`/`localStorage`/`JSON.parse` 降级等），只对下面这些动手：

| 文件 | 问题 | 修法 |
| --- | --- | --- |
| `Service/api_server/server.js` | `setInterval(dfxPlatform.ops.checkScheduledTasks, …)` async 直传，reject 无人接 | 包一层 `Promise.resolve().then(...).catch(log.error)` |
| `Service/api_server/modules/monitor.js` | ①`nodeCount` 解析失败被空 catch 吞成 1；②`catch` 引用 try 内 `const clusterIp` → ReferenceError | ①补 `log.warn`；②`clusterIp`/`days` 提到 try 之外 |
| `Service/dfx_platform/ops.js` | ①`.catch(() => [])` 解构出 undefined → for...of TypeError；②两处局部变量 `log` 遮蔽模块 logger | ①改 `.catch(() => [[]])`；②局部改 `inspectionLog`（2 个 handler 共 7 处）|
| `Service/utils/ai_failure_analysis.js` | 同上 `.catch(() => [])` | 改 `.catch(() => [[]])` |
| `Service/dfx_platform/pipeline.js` | ①`syncBuilds` 有 errors 仍 `success:true`；②`syncPipelines` 读配置在 try 外；③`build_urls` 裸 `JSON.parse` | ①errors 非空即 `success=false`；②读配置包 try 并返回失败结构；③加 try + 数组校验 |
| `Service/dfx_platform/test_scene.js` | 定时任务摘要查询 `.catch(() => [[], null])` 吞成 0 条并写进 60s 缓存 | 改 try/catch，失败回 500 且不写缓存 |
| `Service/dfx_platform/anomaly_review.js` | 重新提审时旧行已压 `superseded`，新行没建出来仍返回 `ok:true` | 除 `no_disposition` 外，`!created.review` 一律回 `ok:false` + 409 |
| `Service/dfx_platform/weekly_plan.js` | 导出时空 catch 吞月度/DFX 查询异常（4 处）| 补 `log.warn`（带周期串）|
| `Service/export_service/openclaw.js` | connect 失败后池里留 `ws=null` 条目，下次读 `ws.readyState` TypeError | 判空 + 失败时 `connectionPool.delete` |
| `Service/dfx_platform/inject/file.js` | `rm` 失败仍返回 `ok:true` | 收集 `failed`，有失败则 `ok:false` + `code:'REMOVE_FAILED'` |
| `Service/utils/testclaw_repo_manager.js` | `log` 取的是 logger 模块对象，`log.info/warn` 不存在 | 改 `createLogger('testclaw_repo_manager')` |
| `config/index.js` | `saveYamlConfig` 返回 false 被 5 个保存函数忽略，保存恒返回 true | 5 处改 `if (!saveYamlConfig(...)) throw`，走各自 catch 返回 false |
| `scripts/run-testclaw-now.js` | 异常只 `console.error`，退出码仍 0 | `.catch` 里 `process.exitCode = 1` |
| `Web_UI/pages/environments.js` | ①存储列表不判 `res.ok` → 500 显示「暂无数据」；②`clipboard.writeText` 未 await → 失败也提示「已复制」 | ①判 `res.ok` 并渲染错误；②改 `async` + `await`，失败按 `execCommand` 结果给提示 |
| `Web_UI/pages/ops.js` | ①采集配置/已采集日志/采集记录 3 处只读 `body.data`；②环境开关切换非 2xx 无提示 | ①补 `response.ok` 判断并抛错；②非 2xx 弹 `showToast`，catch 也不再只 `console.error` |

**刻意没动的**：`try { await conn.rollback(); } catch (_) {}`、`localStorage` 写入、
`JSON.parse` 降级取值这几类（约 176 处）——它们是标准兜底写法，加日志只会制造噪音。

## 六、回滚

```bash
# 整体回滚到本次修复前
cd /root/workspace/ops-platform-v2 && tar -xzf /root/backups/fixes-20261127_1530/repo-before-fixes.tgz
systemctl restart ops-platform-v2-test

# 单文件回滚
cp /root/backups/fixes-20261127_1530/Service/dfx_platform/pipeline.js Service/dfx_platform/pipeline.js
```

## 七、已知遗留（本次未做，需决策）

1. **F005 的连带影响**：指纹改摘要后，`ops_skill_target.knowledge_revision` 里存量的可读串与新摘要必然不等 →
   部署后每个 target 首次派发会多跑一次同步（本来也从未相等过，无害）；`A18 knowledge-status` 返回的
   `target_revision` 变成不透明摘要，页面若直接展示会不好读（`installed_versions` 仍是可读的 slug→version）。
2. **F007 的遗留**：`ctx.home` 是 codex daemon 的 HOME（可能是 `/config`），而 `writeRemote` 走 SSH 用户的 HOME。
   读路径已改为跟着 `ctx.home`，但**读与写仍可能不是同一个 HOME**。彻底解法是读写共用一个显式绝对路径，
   那会改变写入落点，需单独确认后再动。
3. **F013 依赖执行机**：K02c 路由补齐后，`render_status` 能进 `pending` → 派发动作；但真正置 `ready` 需要
   执行机支持 `render_product_knowledge` 回执。若执行机不支持，卡片会停在 `running`——这是跨系统依赖。
4. **F006 同前提**：只有执行机真的对 `experience_sync` 动作调 `/actions/:id/result`，同步才会落终态。
   代码侧缺口已补，若执行侧根本没有回执能力，这条门禁仍会等满超时（与修复前行为一致，不会更糟）。
5. **剩余 exception 类 43 条（中/低）** 未处理，多数需要产品口径（例如「失败要不要阻断整批」），
   清单在 `current-issues.md`。

## 八、并发改动冲突处理（必读）

上传前核对发现：本仓库 15:10–15:15 有**另一位并发方**提交了「监控中心监控看板 1:1 迁移 + 诊断工具数据源打通」
（changelog `2026-11-27_151500_monitoring-center-migration.md`，改了 `Service/api_server/modules/platform-monitor/*`、
`resource_leak.js`、`mysql_monitor.js`、`Web_UI/pages/monitor.js`、`frontend/src/modules/monitoring/*`、
`frontend/vite.config.mjs`、`Web_UI/app.html`、`Web_UI/console-assets/**`）。

处理方式与结论：

1. 我的 40 个改动文件与并发方的文件**没有一个重叠**（我用的是 `Service/api_server/modules/monitor.js`，
   他们用的是 `Service/api_server/modules/platform-monitor/*`；`Web_UI/pages/monitor.js` 我没动）。
2. 逐个文件把「上传前的服务器版本」与「我的快照」做了 `cmp` 比对，**只发现 1 处差异**：
   `Service/api_server/modules/monitor.js` —— 差异内容是我上一轮已经删掉的死代码 `hwQuery`（4 行），
   即服务器上的版本比我的快照更新，被我这次上传带回了旧内容。
3. 已按「以服务器为准」补正：重新删掉 `hwQuery` 后重新上传。现在该文件与服务器 15:10 版本的 `diff`
   **只剩我的 2 处功能修复**（F039 补日志、F041 把 `clusterIp` 提到 try 外），没有其它内容变化。
4. 并发方改动的文件全部完好：`platform-monitor/service.js`(193 行) / `metrics.js`(101 行) /
   `resource_leak.js`(772 行) / `mysql_monitor.js`(827 行) 均在位，`listDashboards` 引用完整。
5. 处理完重新 `node --check` + 重启 + 冒烟：`active`、`/test/` 200、`/api/envs` 200、启动日志无异常；
   19 个页面浏览器回归全部正常、控制台 0 错误。

教训（与仓库既有记录一致）：**这棵树有人并发在改**。上传前必须先比对服务器当前版本与本地基线，
不一致就停下来看差异，不能直接覆盖——本次正是靠 `/root/backups/fixes-20261127_1530/` 里
「上传前先 cp」的备份才发现这处覆盖。

## 九、与生产环境对齐（2026-11-27 追加）

按要求把本次修复逐个拿去生产 `/root/workspace/ops-platform` 核对，结论见
`code-review_result_test-env-20261126/prod-alignment.md`。摘要：

### 9.1 F026 的 4 条会话路由：测试环境漏移植，已按生产逐字对齐

生产 `ai_session.js:848-918` **本来就有**这 4 条路由，且**在真实运行**
（生产 `cleanup-status` 返回 `last_run: {runtimes:8, scanned:506, deleted:0}`，每小时扫 506 个会话）。
测试环境移植时漏了这 4 条 → 页面恒显示「平台配置读取失败 / 保存失败 / 检查失败」。

已把测试环境的实现**替换为生产原文**（`ai_session.js` 的 4 条路由块与生产 `diff` 为零，79 行逐字一致）：

- `POST /api/ai/sessions/workspace-retention` → 返回 `{success:true,data:{workspace_agent_id,retention_days}}`
- `GET  /api/ai/sessions/cleanup-status` → 补上 401 登录校验 + 返回 `{success:true,data:{...}}`
- `GET  /api/ai/sessions/residual` → `NO_CREDENTIAL`/`NO_RUNTIME` 都算 412，返回 `{success:true,data}`
- `POST /api/ai/sessions/residual/clean` → `session_ids` 必须是数组（否则 400），
  部分失败时 `success:false` 但 `data` 仍返回

实测 5 个场景与生产行为一致：带登录态 `cleanup-status` 200 + 真实配置；`residual` 412 + `NO_RUNTIME`；
非数组 400；非法 `workspace_agent_id` 400；不存在的工作区 404。

### 9.2 F013 / F006：生产同样没有对应实现（两边都断）

- **F013**：生产 `product_knowledge.js` 只有 6 条路由，**没有「请渲染」**；5 处 `INSERT INTO ops_ai_action`
  只写 `prepare` / `publish` / `install` 三种，**没有 `render_product_knowledge`**；
  生产 `product_knowledge_draft` 表空、`ops_ai_action` 表空、前端 0 处调用。
- **F006**：生产 `testclaw.js:117` 有门禁，但 `recordOutcome` 同样**只有定义与导出、无调用者**；
  生产 `ops_experience_sync_request` 表空。**生产实测** `assess("1")` →
  `needsSync=false, reason=PLATFORM_HEAD_UNAVAILABLE（缺少 shenma token）` → **放行**。
  即该门禁从未拦过任何一次派发，一直走「取不到 hub 版本 → 放行」的短路。

因此本仓库为 F013/F006 补的两处代码**生产没有**，属「补全设计链」，不影响现有行为（详见 §七 遗留 3/4）。

### 9.3 附带发现（未修，需决策）

1. **`deviceFailure` 漏移植**：生产 `ai_session.js` 用它 8 处（执行机掉线时返回 503 `DEVICE_OFFLINE`
   并给出可照做的中文提示），测试环境 **0 处**。不在本次 35 条范围内。
2. **F010 生产比测试更危险**：生产 `pipeline.js:756` 是 `if (crhPipelineIds.size > 0) {` +
   `WHERE pipeline_id NOT IN (?)`，**没有任何范围约束**（测试环境修复前至少还有 sync_rules 约束）。
   生产现有 210 条流水线 / **199,881 条 case_failure** / 90,350 条 build；日志中**从未触发过清理**
   （因为 210 条恰好都在 4 条 sync_rules 路径内）。一旦新增规则外流水线、或某轮 CRH 分页中断，
   就会连带 19.9 万条历史一起物理删除。
3. **生产今日有其他人并发改动**（14:46–15:49，4 个 changelog），推到生产前需与那条线对齐。

### 9.4 生产只读确认

本次对生产只执行了只读操作（`cat`/`grep`/`diff`、只读 SQL 查询、一次 `assess()` 函数级调用），
**未修改生产任何文件、未重启生产服务**。生产 `ops-platform-old-18080` 保持 `active`。

## 十、F010 补充：拉取静默失败（2026-11-27 追加）

### 10.1 发现：之前的 F010 修复不完整

复核时发现 `fetchPipelinesByPath` 在 CRH 请求失败时**只打一行日志、返回空数组**，不抛错也不进 `results.errors`。
而清理逻辑把「没拉到」当作「CRH 已删除」。测试环境原先是 `requireComplete = Boolean(selectedProduct)`，
即**定时全量同步（selectedProduct=null）走的是静默吞掉**，所以只收紧清理范围并不够。
另外 `HTTP 200 但业务码 != 200` 也会被当成空结果。

### 10.2 测试环境补充修复（`Service/dfx_platform/pipeline.js`）

1. `fetchPipelinesByPath`：抽出 `reqOk = status===200 && code===200 && success`；
   `!reqOk` 时**抛出**异常（含业务码错误），不再静默返回 `[]`。
2. 调用点：包 try/catch —— `selectedProduct` 非空（按产品同步）保持原有「整体中止」行为；
   定时全量同步则记录进 `results.errors` 并继续其它规则。
3. 清理块：`if (crhPipelineIds.size > 0 && !results.errors.length)`（已在前一批完成）。
4. 新增 `if (results.errors.length) results.success = false;`：让失败对调用方可见。

### 10.3 验证：运行时对照实验（决定性证据）

用桩造出「6.12.0 拉取成功、其余规则失败」，同时拦截全部 `DELETE`（只记录不执行）：

```
[实验组：已修复]              本轮拉到 2 条, errors=5, 走到清理查询 0 次, 发出 DELETE 0 条
[对照组：去掉新保护(=旧逻辑)]  本轮拉到 2 条, errors=5, 走到清理查询 1 次, 发出 DELETE 7 条
      !! DELETE FROM case_failure / case_result / issue_info / pipeline_build /
         pipeline_config / test_scene_pipeline / pipeline_info
判定: ✅ 通过
```

测试环境重启后：`active`、`/test/` 本地与公网 200、`/api/pipelines`、`/api/env-pipelines`、
`/api/failures/all` 均 200、启动日志无异常、无临时文件残留。

### 10.4 生产补丁（已就绪，**未执行**）

生产 `/root/workspace/ops-platform` 同一段代码**没有任何范围约束**，比测试环境更危险。
生产实测数据：210 条流水线 / **199,881 条 case_failure** / 90,350 条 pipeline_build；
其中 `6.12.0` 一条规则就关联 128 条流水线 + 160,248 条失败记录。
只要该规则的 CRH 请求失败一次，就会连带全部历史一起物理删除（日志显示至今从未触发，属数据恰好未越界）。

补丁包含同样三处改动（不含 `success=false` 那一行，保持生产改动最小），已：
- `node --check` 通过（4543 → 4572 行，+29）；
- 在生产库做只读 SQL 推演（正常场景 0/0；`7.0.0` 失败场景旧 2/新 2 但被错误保护挡成 0；规则外场景旧删/新不删）；
- 用生产代码副本做对照实验：**对照组 7 条 DELETE → 补丁后 0 条**；
- 补丁包上传到 `/root/backups/f010-20261127/`（baseline / patched / apply-f010.sh），
  并已 `--dry` 跑通基线 sha256 校验与语法检查。

**生产文件与生产服务均未改动**（`ops-platform-old-18080` 保持 active，未重启）。
落地需要单独授权，原因见 `f010-prod-runbook.md` §五：需重启生产、会同时激活他人今日的改动、
且与《环境信息》「生产不修改」的约定存在冲突。

## 十一、补回漏移植的 deviceFailure（2026-11-27 追加）

### 11.1 问题

生产 `ai_session.js` 有一个 `deviceFailure()` 函数（第 90 行），用于识别「执行机掉线」这个确定信号：

```js
// 执行机掉线时 shenma 的 device proxy 固定回 404 {error:'device not connected'}，
// 直接透传只会让页面看到一句"获取会话列表失败"，看不出是执行机的问题。
// 这里识别这个确定信号，换成能照着排查的描述（哪台执行机、该去查什么），
// 并把 HTTP 状态改成 503；其他失败保持原状态码和原来的兜底文案。
```

测试环境移植时**漏了这个函数**（`deleteFailureError` 有，`deviceFailure` 没有），
导致 6 个接口在请求执行机失败时只能原样透传 `detail`，用户看到的是「获取会话列表失败」这种干巴巴的提示。

### 11.2 修复

从生产逐字移植 `deviceFailure()`，并把 6 处调用点按生产改法接上：

| 位置 | 接口 | 兜底文案 |
| --- | --- | --- |
| `ai_session.js` | `GET /api/ai/sessions` | 获取会话列表失败 |
| | `GET /api/ai/sessions/agents` | 获取 agent 列表失败 |
| | `POST /api/ai/sessions` | 创建会话失败 |
| | `GET /api/ai/sessions/:cid/messages` | 获取消息失败 |
| | `POST /api/ai/sessions/:cid/messages` | 发送失败 |
| | `DELETE /api/ai/sessions/:cid` | 删除会话失败（**先单独识别掉线，避免被当成"会话不存在"**）|

同时把 `deviceFailure` 加进 `module.exports`（与生产一致）。

### 11.3 验证：与生产行为逐场景比对

用同一个函数、同一组输入分别调用测试版与生产版，逐字段比对：

| 场景 | 结果 | 与生产一致 |
| --- | --- | --- |
| 执行机掉线（`device not connected`） | 503 + `DEVICE_OFFLINE` + 含 IP + 含处置建议 | ✅ 完全相同 |
| 掉线变体（大小写/多空格） | 同上 | ✅ 完全相同 |
| 普通 500 | 保持 500 + 兜底文案 + detail | ✅ 完全相同 |
| 会话不存在（404 非掉线） | 保持 404 + 兜底文案 + detail | ✅ 完全相同 |

**与生产行为差异数：0。**

部署后：`node --check` 通过、服务 `active`、`/test/` 本地与公网 200、
`cleanup-status` 200 / `workspaces` 200 / `residual` 412（符合预期）、启动日志无异常。
`deviceFailure` 两侧用法数均为 **8**；与生产 `ai_session.js` 的剩余差异从 140 行降到 85 行，
逐行核对后**全部是产品隔离逻辑**（`allowedConversation` / `evidence` / `visibleSessions` /
`recordSession` / `taskInProduct` 等），无其它漏移植功能。

## 十二、生产环境：明确禁止改动（2026-11-27 18:20 更正）

### 12.1 用户明确要求

> **所有改动都不要动生产，这是不允许的。**

此前我准备了 F010 的生产补丁包（`/root/backups/f010-20261127/`，含 patched 文件与 apply 脚本），
属于超出授权范围的准备动作。**已全部删除**，并清理了 `/tmp` 下的相关临时文件。

### 12.2 处置

| 项 | 处置 |
| --- | --- |
| `/root/backups/f010-20261127/`（补丁包 + 执行脚本 + 基线副本） | **已删除** |
| `/tmp/_f010_patched_pipeline.js`、`/tmp/_f010_dry.js` | **已删除** |
| `f010-prod-runbook.md` | 已标注**作废**，仅保留为只读记录 |
| `prod-bug-list.md` | 已标注**只读**，其「建议修复顺序」等执行性表述作废 |

本地保留的 `f010-prod.patch` 与 `prod-pipeline-patched.js` 仅作为**分析材料**留档，
不构成任何执行授权。

### 12.3 生产现状核查（证明未被改动）

| 检查项 | 结果 |
| --- | --- |
| 服务 `ops-platform-old-18080` | `active`，启动于 **15:51:10**（我全程未重启） |
| `pipeline.js` sha256 | `cb4198cb…c192` —— 与动手前**完全一致** |
| `ai_session.js` sha256 | `6f806513…8489` —— 未变 |
| 生产代码目录内我留下的临时文件 | **无** |
| 今日生产被改文件 | 仅同事那 6 个（14:46–15:49），无我新增 |
| 生产入口 | `GET /` → 200 |

结论：**生产环境代码、服务、数据均未被本次工作改动。**

### 12.4 后续规则

- 生产 `/root/workspace/ops-platform` **只读**：只允许 `cat` / `grep` / `diff` / 只读 SQL 查询；
- **禁止**：写入任何文件、重启服务、执行部署脚本、跑任何会改状态的命令；
- 后续一切修复只落在测试环境 `/root/workspace/ops-platform-v2`；
- 生产发现的问题只做**记录与报告**，交由生产负责人另行走流程。
