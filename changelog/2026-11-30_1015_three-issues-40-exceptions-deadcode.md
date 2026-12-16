# 2026-11-30 三个功能问题 + 40 条异常处理 + 死代码清理

> 范围：只改测试环境 `/root/workspace/ops-platform-v2`。**生产环境全程只读，一个字未动。**
> 本章程接续 `2026-11-27_1530_high-severity-fixes.md`。

---

## 一、改动总览

| 项 | 内容 |
| --- | --- |
| 三个功能问题 | F006 真修（平台内置同步）、F007 真修（读写同一路径）、问题3 确认无需改 |
| 异常处理缺陷 | 40 条（核实 43 条，3 条已有保护） |
| 死代码 | 删除 24 项（11 + 2 连锁 + 11），保留 28 项（有副作用/功能入口） |
| 改动文件 | 29 个（修复）+ 12 个（死代码，与修复有重叠） |
| 整仓备份 | `/root/backups/fixes-20261130_fix40/repo-before-fixes.tgz` |
| 死代码备份 | `/root/backups/deadcode3-20261130021*`（三轮，逐文件） |

---

## 二、三个功能问题

### 2.1 F006「派发前技能同步」——改为平台自己同步

**原状况**：门禁发现技能版本落后时，派发 `experience_sync` 动作后等外部 worker 回执。
但整台机器上没有任何 worker 会领这个动作（`ops_ai_action` 表 0 条、代码 0 处 claim 调用），
于是每次空等 60 秒超时，`POST /api/testclaw/tasks` 恒 409。

**修法**：`experience_sync.js` 的 `syncTarget()` 改为——

1. 派发动作仍然保留（仅留痕，万一将来有 worker 也能用），失败不阻断；
2. 新增 `runSyncInProcess()`：由平台直接调 `skill_sync.syncSkills()` 把技能同步到执行机，
   成功/失败立即写终态（`recordOutcome`）；
3. 数据来源：`target_id` 实为 `ops_workspace_agent_runtime.id` → 取 `employee_id` / `cloud_ip`，
   SSH 口令取该用户的 CSC 绑定（`user_config.csc_cloud_password`，与其它注入链路同源）。

**连带清理**：`waitForSync` / `waitTimeoutMs` / `pollIntervalMs` / `markTimeout` / `sleep`
因改动失去调用者，一并删除（从 exports 移除 `waitForSync`）。

**验证**：模块可加载、服务正常启动、关键接口 200。

### 2.2 F007「读写不是同一个家目录」——统一绝对路径

**原状况**：`CRED_PATH = \'"$HOME/.git-credentials"\'`，读写路径不一致：

- 读走 `readFile`（内部单引号包裹）→ `$HOME` 和双引号都成字面量 → 恒读到空串；
- 写走 `scp`，落到 **SSH 用户**的 HOME（通常 `/root`）；
- 而 codex daemon 的 HOME 可能是 `/config`。

**修法**：以 `ctx.home`（`resolveRuntimeHome` 探到的 codex daemon HOME）为根，
读 / 写 / 备份 / chmod / rm **全部**指向 `${home}/.git-credentials`：

```js
const homeDir = ctx.home ? String(ctx.home).replace(/\/+$/, "") : null;
const credPath = homeDir ? `${homeDir}/.git-credentials` : "$HOME/.git-credentials";
const credShell = () => (homeDir ? fsguard.shq(credPath) : \'"$HOME/.git-credentials"\');
const readCred = async () => homeDir
    ? String(await readFile(credPath) || "")
    : (await run(\'cat "$HOME/.git-credentials" 2>/dev/null || true\')).output || "";
```

顺带解决一个隐患：原先 `scp` 的目标带 `"$HOME"` 时，OpenSSH 9+ 走 SFTP 协议不做 shell 展开，
会生成畸形文件名；改用绝对路径后与协议无关。

### 2.3 问题3「指纹摘要的连带影响」——确认无需改

**核实结论**：`fingerprint()` 改成 40 位摘要后，`knowledgeStatus()` 返回的 `target_revision` 变成不透明摘要。
但全仓核实：

- `/api/testclaw/skill-targets/:id/knowledge-status` 这个接口**前端 0 处调用**；
- 前端 `settings.js:3789` 调的是**另一个**接口 `/api/workspace-agents/:id/knowledge-status`（knowledge_inject 的）；
- 该接口只有 `experience_library.js:55` 内部调用一次，返回值里 `installed_versions` 仍是可读的 `slug→version`。

**结论：无展示场景，无需改代码。**

---

## 三、40 条异常处理缺陷

先用 6 个并行子任务在**当前源码**上逐条核实（旧行号已漂移）：

| 核实结果 | 条数 | 处置 |
| --- | ---: | --- |
| 确认存在 | 39 | 全部修复 |
| 部分成立 | 1（F058） | 修了泄漏问题（该路由当前未挂载） |
| 已有保护 | 3（F049/F082/F120） | 不动（都是 11-27 那轮修过的） |

### 3.1 逐条清单

| 编号 | 文件 | 修法 |
| --- | --- | --- |
| F042 | `ssh.js` | `spawn` 的 `timeout` 选项不会派发事件 → 改手动 `setTimeout` + `kill` + `reject`（2 处） |
| F045 | `ai.js` | `ssh-check` 路由用了未声明的 `CS_CLOUD_BIN` → 补 `require('./costrict_paths')` |
| F055 | `csc_executor_setup.js` | 重启步骤丢弃返回值 → 失败时 `throw`（外层有 `.catch`） |
| F057 | `csc_executor_setup.js` | `listModels` 不看退出码 → 非 0 时返回 `{ok:false}` 而非把 stderr 当清单 |
| F058 | `daily_report.js` | 截图接口异常路径不关浏览器 → 加 `finally` 关 chromium |
| F060 | `experience.js` | 解析异常吞成空结果 → 加日志，保留降级 |
| F072 | `mail.js` | 子进程非 0 退出只取 stderr → 合并 stdout + stderr |
| F079 | `ops.js` | 取密码写在 per-env try 外 → 移入 try，单环境失败不中断整轮 |
| F083 | `pipeline.js` | 先写本地再同步 CRH → **改为 CRH 成功后**再写 `pipeline_config` |
| F098 | `skill_sync.js` | `installOne` 抛错整批中断 → 单技能失败隔离 |
| F108 | `upgrade.js` | `statSync` 与 `rememberPackage` 同 try → 拆开，登记失败不报"文件不存在" |
| F118 | `hci_gc.js` | `catch` 只标最后一项就 `break` → 去掉 break，标记所有未完成项 |
| F130 | `td_query.py` | 未连接时打印"已保存" → 未连接返回 False |
| F131 | `fix_suspended_vm.js` | `catch` 引用 try 内 const → 提到外层 |
| F132 | `hci_auto_upgrade.py` | 前置命令失败仍输出"执行完成" → `raise RuntimeError`（外层有 try/except） |
| F139 | `ai-assistant.js` | 发送链无 catch → 加 catch + 复位 `isLoading` |
| F148 | `environments.js` | 加载失败覆盖容器且不重置实例 → 置 `resourcePoolDataView = null` |
| F153 | `environments.js` | 中断响应不看返回码 → 判 `code !== 0` 时恢复弹窗并提示 |
| F154 | `environments.js` | GC 轮询遇 `code!==0` 直接 return → 显示错误、停表 |
| F155 | `environments.js` | 探测失败被空 catch 吞 → 加日志 |
| F156 | `environments.js` | PUT 未校验响应 → `if (!r.ok \|\| j.success !== true) throw` |
| F171 | `pipeline-inspection.js` | `setInterval` 传 async → 包 catch |
| F175 | `settings.js` | 开关不看 PUT 返回 → 判 `success` 才提示成功 |
| F176 | `testclaw-detail.js` | 拉取失败仍写空缓存 → 失败不写缓存 + 提示 |
| F180/F181/F182 | `test-plan.js` | 年份/周切换无 try、跨 await 读全局 → 补 try + 取快照 |
| F183 | `test-suite.js` | 不校验 HTTP 状态 → 加 `if (!response.ok) throw` |
| F189/F533 | `AcgUpgradePage.vue` | 概览/轮询无 catch → 补 catch |
| F206 | `files.js` | `decodeURIComponent` 畸形转义 → 包 try，失败回 400 |
| F284 | `pipeline.js` | 批量移动吞掉异常仍记成功 → 改为 `throw`（外层 catch 记 failed） |
| F290 | `pipeline.js` | 失败分支无 `error` 字段 → 汇总 errors 带出 |
| F313 | `test_plan.js` | 临时文件只在成功路径 unlink → 移到 finally |
| F347 | `inspection_service.js` | 解压失败只记日志 → 加 `reject` |
| F402 | `ai-chat.js` | 部分成功被判失败 → 按 `released` 计数提示 |
| F416/F417 | `environments.js` | 不校验返回码 / catch 内取 DOM 无空判 → 补判空 |
| F440 | `monitor.js` | Promise 链无 catch → 补 |
| F472 | `settings.js` | 轮询遇错静默停表 → 显示失败原因 |

### 3.2 复核发现的问题（子任务报告后我自己又查了一遍）

| 项 | 结论 |
| --- | --- |
| 4 个文件显示"0 改动" | 是 PowerShell `Compare-Object` 的行尾差异误报，实际都改了（逐一 diff 确认） |
| `arch.mjs` / `download.mjs` | 被 `files.js` 的 `await import()` 动态引用，**保留不删** |
| F132 改成 `raise` | 外层 `main` 有 try/except，不会崩溃 ✅ |
| F284 改成 `throw` | 外层 for 循环内有 catch，记为 failed 不中断 ✅ |
| F083 代码搬移 | 所需变量（`dbUpdateFields`/`configRows`/`pipeline_name`/`pipeline_id`）都在同一函数作用域 ✅ |
| F042 手动 timeout | `close` 时清定时器、超时 `kill`+`reject`，重复 settle 被 Promise 忽略 ✅ |
| 文件编码 | 中文量核对无突变，UTF-8 完好 ✅ |

---

## 四、死代码清理（严格检视后 24 项）

### 4.1 判定流程（为什么只删了 24 个而不是 200+）

1. **AST 扫描**出 252 个候选；
2. **分后端/前端判**：后端文件独立作用域（本文件零引用 + 未导出即死）；
   前端共用 window，必须查全仓（含 html 的 onclick）；
3. **排除四类风险**：
   - `.mjs` 文件整体不碰（ESM 的 `export function` + 动态 `import()` 判不准，
     实测 `packageArch` / `downloadToFile` 正被 `await import()` 使用）；
   - 人工保留名单（`rendererIdentityReady` 等「应接线」的 6 个 + 功能入口 8 个）；
   - 初始化有副作用（`require` / `await` / 函数调用）——整行删会连副作用一起删掉；
   - `exports` 里的一律不动（可能被外部用）；
4. **删后逐文件 `node --check`**，失败自动回滚该文件；
5. **删完重扫**，处理连锁死代码（有两轮是因为删 A 导致 B 变死）。

### 4.2 三轮删除明细

**第一轮（11 项 / 8 文件）**

| 文件 | 删除 |
| --- | --- |
| `experience_library.js` | `safeJson`（本文件零引用，同名函数在别的文件） |
| `run_lifecycle.js` | `sha256Hex` |
| `alert.js` | `reloadConfig`（config 模块里有同名的是另一个） |
| `logger.js` | `getInspectionLogPath`、`closeAll`（与 `getLogStream` 里的日期切换清理重复） |
| `nav.js` | `getGitLabTokens` |
| `environments.js` | `getResourcePoolHost`、变量 `monitorBtn`、`currentMode` |
| `monitor.js` | 变量 `suggestedVersions` |
| `test-plan.js` | `isFieldLine` |

**第二轮（2 项 · 连锁）**

- `logger.js` 的 `getInspectionLogDir`（只被已删的 `getInspectionLogPath` 调用）
- `nav.js` 的 `TOKEN_COOKIE_KEY`（只被已删的 `getGitLabTokens` 使用）

**第三轮（11 项 · 纯占位变量）**

| 文件 | 删除 |
| --- | --- |
| `monitor.js` | `nodeSet`、`leakResultCache` |
| `ops.js` | `currentSecond` |
| `pipeline_config.js` | `pipelineBuildsMap` |
| `report/weekly.js` | `scriptPath`、`todayStr` |
| `monitor-detail.js` | `lastTime` |
| `test-plan.js` | `cellEditorInner` |
| `testclaw-detail.js` | `SKIP`、`sectionOf`、`_tcSelectedReviews` |

### 4.3 刻意保留（不是漏删）

| 类别 | 例子 | 原因 |
| --- | --- | --- |
| 应接线的缺陷本体 | `rendererIdentityReady`、`crhTr/crhTrd/crhHr/crhRd` | 删了就丢「本该接线」的线索 |
| 功能入口（可能漏接线） | `showMonitorDetail`、`showEnableMonitorModal`、`switchEnvViewMode`、`toggleActionDropdown`、`forceCloseUpgradeModal`、`showResourceRelationsByIp`、`importFromResourcePool` | 名字是「该有的功能」，与 F013 同类，待人工确认是否接线 |
| 数据常量 | `TP_OWNER_OPTIONS` | 人员名单数据，删了信息就丢；且 `import_perf_test_plan.js` 注释引用它 |
| 初始化有副作用 | `startResult = await exec(...)`、`tpProxy = require(...)`、`log = logger.createLogger(...)`、`execPromise = util.promisify(exec)` | 整行删会连副作用一起删掉 |
| ESM 动态 import | `packageArch`、`downloadToFile` | 被 `await import('./arch.mjs')` / `('./download.mjs')` 使用 |

---

## 五、并发改动处理（重要）

本次动手前一天到当天，测试环境有**其他人**在改：

| 时间 | 文件 |
| --- | --- |
| 11-27 15:15 起 | 同事陆续做了监控中心迁移、监控 ACG 数据源、AI 报告回写、详情表高度、监控同步配置、定时任务等 |
| **11-30 09:41–09:48** | `env.js`、`experience_library.js`、`Web_UI/pages/ops.js`、`RangeChart.vue`、`MonitoringCenter.vue` |

**处理方式**：

1. 上传前把「本地副本」与「服务器当前状态」逐文件比对 sha256（240 个文件），得到 34 个差异；
2. 从中剔除那 5 个**别人刚改的**文件（我只动了 29 个）；
3. 上传后复核这 5 个文件 mtime 未变（09:41–09:48 原值）——**未被覆盖** ✅；
4. 我改的 29 个文件上传前 mtime 都是 09:37 之前（我的快照基线），确认没覆盖别人的改动。

---

## 六、验证

### 6.1 静态

- 本地全量 `node --check`：**207/207 通过**；
- 上传后远端复检：**29/29 通过**；
- 死代码三轮每轮删后逐文件 `node --check`：全过；
- 文件编码核对：中文无突变、UTF-8 完好。

### 6.2 服务与接口

- 服务 `active`；本地 `/test/` 与公网 `/test/` 均 **200**；
- 启动日志**无** TypeError / ReferenceError / Cannot find module / unhandled；
- 接口冒烟全 200：`/api/envs`、`/api/pipelines`、`/api/failures/all`、`/api/env-pipelines`、
  `/api/collect/env-config`、`/api/test-scenes/execution-stats`、`/api/ai/sessions/cleanup-status`。

### 6.3 浏览器（agent-browser）

- 24 个样式表、2942 条规则生效，深色主题正常；
- **19 个页面**逐页 hash 路由全部渲染出容器，无白屏；控制台 **0 错误**；
- 关键函数全部在位：`showTcModal`、`closeTcModal`、`waOpenAutoUpdateDialog`、`tpValidateSingleCard`、
  `syncTimedTasksFromUI`、`submitSceneTimedTasks`、`copyResourceJsonToClipboard`；
- `openIssueModal` 仍是 test-suite 版本（11-27 修的 F028 未被破坏）。

---

## 七、回滚

```bash
# 回到本轮修复前
cd /root/workspace/ops-platform-v2 && tar -xzf /root/backups/fixes-20261130_fix40/repo-before-fixes.tgz
systemctl restart ops-platform-v2-test

# 只回滚死代码
cp -p /root/backups/deadcode3-20261130021004/<相对路径> <相对路径>
```

三个死代码备份目录（一轮一个）：

- `/root/backups/deadcode3-20261130020756`（第一轮 11 项）
- `/root/backups/deadcode3-20261130020854`（第二轮 2 项）
- `/root/backups/deadcode3-20261130021004`（第三轮 11 项）

---

## 八、生产环境

**全程只读，未做任何改动。**只用了 `cat` / `grep` / `diff` / 只读 SQL 查询。

本仓库 11-27 那份《生产待修清单》中的 17 条，按用户要求只记录、不修、不做补丁包。

---

## 九、还没做的

1. **F013「产品知识渲染」仍无实现**：需要外部渲染器产出 `rendered_files` / `renderer_version` /
   `artifact_hash`，平台侧做不了。K02c 派发入口已补（11-27），但点了会停在 pending。
   需要产品决策：接渲染器，还是把入口下架。
2. **8 个功能入口函数**（`showMonitorDetail` 等）零引用但保留：需要确认是漏接线还是该删。
3. **剩余异常处理**：43 条里已修 40 条；剩下的都需要产品口径（如"失败要不要阻断整批"）。
4. **剩余死代码 28 项**：都有副作用或属功能入口，已在上文 4.3 说明。
