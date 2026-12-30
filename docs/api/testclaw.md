# TestClaw 运维结果接口

本文档记录 testclaw 模块（`Service/dfx_platform/testclaw.js`）的 API。

---

## 一、巡检任务管理

### 1.1 创建巡检任务
```
POST /api/testclaw/tasks
```

下发巡检时调用，创建一条 pending 记录等待报告回填。

**请求体**：
| 参数 | 类型 | 说明 |
|------|------|------|
| env_name | string | 环境名称 |
| cluster_ip | string | 集群IP |
| test_type | string | 测试类型：`stability` / `reliability`（TestClaw）、`CSC稳定性巡检` / `CSC可靠性巡检`、`CSC-Codex稳定性巡检` / `CSC-Codex可靠性巡检` |
| init_prompt | string | 初始 prompt |
| trigger_type | string | 触发方式（manual/scheduled） |

**响应**：`{ success: true, task_id: "task_YYYYMMDDHHmmss_xxxxxxxx" }`

task_id 同时写入 result_id 字段，后续报告推送时通过此字段匹配更新。

**调用方取证（写入日志）**：进入接口时立即打一条
`[TestClaw] 建任务请求: env=… type=… trigger=… | <取证串>`，取证串包含
`peer=<ip:port>`、`xff`/`xrealip`、`ua`、`kind=browser|cli|no-ua`、
`referer`、`cookie=yes|no`、`auth=yes|no`。回环调用（`127.0.0.1`）会额外
反查对端进程给出 `proc_pid` / `proc_comm` / `proc_cmd`（命令行中的
password/token 等凭据已打码）。

用途：该接口被反复用不存在的环境建出记录时（如 `198.51.100.129`），
访问日志只有回环地址，靠这条才能回答"谁调的"。`kind=cli` 或
`cookie=no` 即说明不是页面操作。

---

### 1.2 更新任务状态
```
PATCH /api/testclaw/tasks/:task_id/status
```

**请求体**：`{ status: "pending" | "completed" | "failed" }`

**响应**：`{ success: true }`

使用场景：AI 发送失败时标记为 failed。

---

## 二、报告推送

### 2.1 JSON 格式上报运维结果
```
POST /api/reports/json
```

请求体限制由 `config/request_limits.yaml` 管理。普通 JSON 接口默认限制为
2 MB，本接口允许最大 50 MB。超过限制返回 HTTP 413，客户端应先压缩报告或拆分
报告内容后重试。

**请求体**：
| 参数 | 类型 | 说明 |
|------|------|------|
| name | string | 环境名称（必填） |
| content | string | 报告 JSON 字符串（必填） |
| description | string | 描述（可选） |
| source | string | 来源（可选） |
| task_id | string | 任务ID（可选，格式 `task_YYYYMMDDHHmmss_xxxxxxxx`） |
| dry_run | bool | 调试用，等价于请求头 `X-Ops-Report-Mode: validate-only`（可选） |

**task_id 是关联凭据，不是环境证据**：

- 带 `task_id`：必须能在 `testclaw_results_new.result_id` 找到对应行，命中则 UPDATE
  （**不限 env_status**，失败的任务也能回填），并补写 `source_task_id`；找不到直接
  `409 TASK_NOT_FOUND`，**绝不 INSERT**。
- 不带 `task_id`（legacy/外部推送）：报告必须指向 `env_info` 里已登记的环境
  （`cluster_ip`，或从 `name` 里解析出的 IP），否则 `422 UNKNOWN_ENVIRONMENT`。
- **兼容 legacy 客户端**：HTTP 顶层没有 `task_id` 时，服务端回退读报告内容里的
  `raw_report.task_id`；只有它真实命中任务行才用于 UPDATE，否则按"已登记环境的
  独立报告"处理。生产上 1840 条 legacy 报告的内容里都带了这个字段，其中 679 条
  能精确对上任务行——它们之前就是因为"只读顶层字段"而没被回填。
- `"None"` / `"null"` / `"undefined"` / `"0"` 等字符串一律视为"没有 task_id"。
  Python 的 `None` 序列化后是字符串 `"None"`，在 JS 里是真值，之前就是它绕过了校验。

**task_id 传递机制**：巡检下发时，`task_id` 会附加到 prompt 末尾（格式 `task_id: {task_id}`），AI Agent 需在推送报告时在请求体中带上同名字段回传。

**异常写入**：本接口不再自己 `INSERT testclaw_anomalies`，而是和
`/api/testclaw/report`（v2）一样走 `report_ingest.upsertAnomalies`：
`source_item_key` / `source_hash` / `machine_revision` 正常生成，`disposition` /
`disposition_confidence` / `disposition_evidence` / `diagnosis_note` 会落库，
重复推送按 key 更新而不是重复插入。旧实现直接 INSERT 会导致：AI 诊断（恰好只在
`push_to_dfx.py` 这条旧链路上带过来）丢失；每次重推多出一批无 key 的重复异常，
且退场 SQL 的 `NOT IN` 匹配不到 NULL，永远留在 `is_current=1`。

**响应**：`{ success: true, result_id, updated?: true, item_count }`

### 来源校验（重要）

这个接口**没有鉴权**——任何能访问该端口的脚本都能调用。因此入库前会做两层校验：

**第一层：报告本身必须指向一个环境**（`looksLikeRealReport`），满足其一：

| 证据 | 说明 |
|------|------|
| `env_context` 里 `cluster_ip` / `init_ip` / `master_ip` 是合法 IPv4 | |
| `env_context.nodes[].ip` 里有合法 IPv4 | |
| 顶层 `clusterIp` 是合法 IPv4 | |
| `name` 是标准环境名（`hci-198.51.100.13 ...` / `eds-198.51.100.13`）或纯 IP | |

调试/探针命名（含 `probe` / `debug` / `connectivity` / `dfx-test` / `smoke`）
一律拒收，**`task_id` 不能给这类报告兜底**。若 `name` 不是标准环境名、而
`env_context.env_name` 是，两者不一致时也拒收（`reason: name_mismatch`）。

**第二层：归属必须真实**

- `task_id` 必须真实存在于库中（见上）。
- 无 `task_id` 时必须命中 `env_info`。

**调试技能不要写生产库**：加请求头 `X-Ops-Report-Mode: validate-only`（或
body 里 `dry_run: true`），接口会跑完整校验并返回 `{ persisted: false }`，
不写任何表。响应里的 `reason` / `warnings` 可以直接用来调报告格式。

**诊断论证必填**：已诊断的异常（`verdict` 存在且不是 `pending`，且出现显式诊断字段
`disposition`/`disposition_confidence`/`diagnosis_note`/`disposition_evidence`/`disposition_argument` 任一）
必须带规范的 `disposition_argument`，且至少包含非空 `claim` 和 `derivation`。缺失或
结构不完整时整份报告返回 **422 `DIAGNOSIS_ARGUMENT_REQUIRED`**，`detail.errors`
列出 `index` / `uuid` / `reason`，不落库、不半写。`pending` / 只有机器 `verdict` 的
未诊断条目不受影响；展示层对库里已有的历史数据仍按旧布局兼容，但新报告不能借兼容口子混入旧格式。

**为什么加这个**：2026-11-11 有人调试技能时，用同一份 SCC 报告换了 6 种
`task_id`/`env_name`（`probe-top-task-*`、假 IP `198.51.100.12`、字符串 `"None"`）
连续推进生产，6 条全部入库。旧规则里"带 task_id 就放行"是主因。

**拒收响应**：
```json
// HTTP 400：报告不像真实巡检
{ "error": "报告缺少环境标识（...）", "code": "NOT_AN_INSPECTION_REPORT", "reason": "probe_name" }

// HTTP 409：task_id 不存在
{ "error": "task_id 不存在，报告未入库；调试请用 X-Ops-Report-Mode: validate-only",
  "code": "TASK_NOT_FOUND", "task_id": "task_..." }

// HTTP 422：不在 env_info
{ "error": "报告未指向已登记环境，未入库；...", "code": "UNKNOWN_ENVIRONMENT", "cluster_ip": "198.51.100.12" }
```

`reason` 取值：`probe_name`（调试/探针命名）、`name_mismatch`（名字与环境不符）、
`no_env_reference`（什么都不像）、`task_id_without_env`（只有 task_id、没有环境指向）。

---

## 三、结果查询

### 3.1 列出运维结果
```
GET /api/testclaw/results
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| page | int | 页码（默认1） |
| limit | int | 每页数量（默认20，最大 500） |
| env_name | string | 环境名称模糊搜索（可选） |
| search | string | 顶部搜索框，匹配环境名/结果 ID/集群 IP 等 |
| filters | JSON | 列筛选，键：`test_status/test_type/version/cluster_ip/product/maintainer` |
| sortColumn | string | `test_status/test_type/cluster_ip/version/total/report_time/verdict_counts`；派生列（产品/维护人/审核状态）不可排序 |
| sortDirection | string | `asc`/`desc` |

**响应**：`{ data: [{ id, result_id, env_name, test_type, cluster_ip, report_time, test_status, total, not_bug, suspected_bug, bug, pending, manual_processing, review_pending, review_untouched, review_followup, review_queued, review_processing, review_done, review_closed, review_skipped, review_without_item, actionable, confirm_status, product_version, create_time, maintainer, codex_thread_id }], total, page, limit }`

`total` 是筛选后的全量条数。产品/维护人两个筛选会先解析成集群 IP 再进分页 SQL，
不会出现"先截页再过滤"的漏数；候选值见 3.1.1。

`test_status` 直接使用 `env_status` 字段值（pending/completed/failed/running），旧记录的 `ready`/`unknown` 等值会根据报告数据兜底为 `completed`。

`filters.test_status` 另接受特殊值 `confirmed`（已审核）：传 `["confirmed"]` 只返回 `confirm_status='confirmed'` 的记录；与普通状态混传时按 OR 合并（如 `["completed","confirmed"]` 返回已完成或已审核的记录）；普通状态会排除已审核记录，避免审核确认后的巡检从状态筛选里消失。

五个计数列（`suspected_bug` / `pending` / `manual_processing` / `bug` / `not_bug`）同时返回，页面按这个顺序展示。前四个（`not_bug` / `bug` / `pending` / `suspected_bug`）是 `testclaw_results_new` 上的历史字段；`manual_processing` 没有对应列，由本接口按本页 `result_id` 对 `testclaw_anomalies.verdict = 'manual_processing'` 做一次 `GROUP BY` 聚合现算后注入，缺省为 `0`（不会是 `undefined`）。因此五列之和可能小于 `total`：早期报告没有 `manual_processing` 判定，这些条目仍落在历史四列里。

**审核状态**（`review_untouched` / `review_followup` / `review_queued` / `review_processing` / `review_done`，另附 `review_pending`、`review_closed`、`review_skipped` 与 `review_without_item`）与上面的经验判定是**两个不同维度**：判定回答"这条问题属于哪类"，审核状态回答"诊断后的人工处理进度"。

- 由 `Service/dfx_platform/result_stage.js` 现算，不读 `ops_anomaly_item.stage`（那是快照，会过期）。判据是 `deriveStage(actions, diagnose_state, process_state)` + 该异常最新一条审核行 + verdict + **是否下发过**。
- **分界线是「有没有下发过处理」**：`ops_anomaly_action` 里存在该 item 的动作行即算下发过。第一次需要人审核/处理算未处理；下发过又回到人工环节才算待跟进。
- **`review_pending = review_untouched + review_followup + review_queued`，且 `review_pending + review_processing + review_done` 恒等于该 result 的异常条数**。`review_done = review_closed + review_skipped`：已闭环是**走过审核/下发处理流程**后结束（stage=closed），无需处理是判定为已知 BUG / 已知非 BUG 从一开始就不需要处理（stage=no_review）。页面显示为 `未处理 N · 待跟进 N · 待下发 N · AI处理中 N · 已闭环 N · 无需处理 N /总数`。
- `review_untouched`：**从没下发过**、第一次需要人处理——还没诊断（`review_pending_undiagnosed`）、诊断有结论等人第一次裁决、以及 `verdict=manual_processing` 且未下发过的待人工处理。
- `review_followup`：**已经下发过**，又回到人工环节——诊断已定待裁决、待提交产物、需重新指示、可补充处理，以及下发过的 `verdict=manual_processing`。
- `review_queued`：已裁决未入批或动作已选择，等待下发。
- `review_without_item` 是其中"没有问题项"的旧数据条数（已按未处理计），页面在总数后标 `?` 提示。它是上面五项的子集，不参与求和。
- 字段为 `null` 表示该 result 没有异常、算不出（页面显示 `—`）；`0` 表示确实为零。二者不可混用。

`codex_thread_id` 是这次检查所在的 AI 会话 id；非平台下发的检查没有原会话，返回 `null`，页面据此不给会话链接（避免点进去定位不到）。有值时页面链接到 `#ai-assistant?tab=runtime&thread=<id>`。

**巡检进度字段**（CSC-Codex 通道，看门狗维护）：`ops_progress_stage`（当前阶段，取值 `init`/`all-check`/`experience-match`/`complex-verify`/`unmatched-diagnose`/`report`/`done`/`failed`）、`ops_progress_done`/`ops_progress_total`（已完成/总步数，总固定 5）、`last_progress_at`（最后进度时间）、`ops_nudge_count`（已自动提醒次数）、`ops_nudge_fail_streak`（连续催办下发失败次数，成功一次清零）。另有两个判定用字段：`ops_last_msg_sig`（上一轮观测到的会话消息指纹）、`ops_last_seen_at`（平台最近一次观测到会话有新活动的时间）。页面在「查询中/进行中」时鼠标悬停状态标签，按这些字段显示「做了哪步 / 在做哪步 / 待做哪步」。

进度来自 env-ops 技能在会话里写的 `[[OPS_PROGRESS]] stage=... done=... total=... ts=... [[/OPS_PROGRESS]]` 标记，由「巡检看门狗」定时读会话消息解析（`ops_progress.js`）。**进度字段只用于展示**，不参与假死判定——技能没写标记就保持原值，不报错、不影响后续判断。

**假死判定完全由平台观测，不依赖技能自述。** 看门狗每轮拉会话消息，计算消息指纹 `ops_last_msg_sig`（`条数:末条文本哈希`，见 `ops_progress.js` 的 `fingerprint`）：指纹变了＝这一轮有新活动，写 `ops_last_seen_at` 刷新活动锚点并落最新进度；指纹没变＝静默。静默以 `ops_last_seen_at`（无值回落 `create_time`）为锚点计算，超过阈值（默认 180s）且未到终态时向同一会话发一句「继续」。戳只累加 `ops_nudge_count`，**不刷新活动锚点**（戳本身不算 AI 有新活动，静默仍由下一轮指纹比对决定）。**成功次数不设上限**：只要还能下发就一直催，直到任务出结果或被 90 分钟超时扫描收口；唯一的放弃信号是「连续 6 次下发失败」（`ops_nudge_fail_streak`，成功一次清零），对应会话卡死或 shenma 不可用（`ops_watchdog.js`，阈值走 `config` 的 `ops.watchdog.*`）。看门狗每 5 分钟（默认 `scanIntervalMs=300000`）扫一轮。

#### 3.1.1 AI 运维历史的筛选选项
```
GET /api/testclaw/results/filter-options
```

真分页下列表只有当前页，列筛选的候选值推不出来，由本接口返回**全量**候选：

| 字段 | 说明 |
|---|---|
| `test_status` / `test_type` / `version` / `cluster_ip` | 结果表自身字段的去重值；带 `confirm_status='confirmed'` 的记录会额外给出 `confirmed`（已审核）候选 |
| `product` / `maintainer` | 由 `cluster_ip` 关联硬件库得到 |
| `product_by_ip` / `maintainer_by_ip` | `ip → 值` 映射，供按 IP 选择后联动显示 |

`/api/testclaw/results` 的 `filters` 参数键与此一致（`product`/`maintainer` 会先解析成 IP 再下推分页，
避免"先分页后过滤"漏数据）；`sortColumn` 支持 `test_status/test_type/cluster_ip/version/total/report_time/verdict_counts`，
派生列不可排序。

---

### 3.2 获取单个运维结果详情
```
GET /api/testclaw/results/:id
```

**参数（分页模式）**：带 `page` 或 `limit` 即走服务端分页，`anomalies` 只返回当前页；
不带时保持旧行为（返回全部异常）。详情页表格始终带分页参数。

| 参数 | 类型 | 说明 |
|------|------|------|
| page | int | 页码（默认 1） |
| limit | int | 每页条数（默认 50，最大 500） |
| filters | JSON | 列筛选，形如 `{"source":["专项检查"],"status":["待处理 · 未诊断"]}`；`source/type/verdict/disposition` 走 IN，`pid` 按异常 id，`status` 按下方状态口径 |
| search | string | 表格搜索，匹配异常 id/来源/类型/结论/描述 |
| sortColumn | string | 可排序列白名单：`pid/source/type/verdict/disposition/status`；其它值退回按 id |
| sortDirection | string | `asc`（默认）/ `desc` |

**响应**：`{ data: { ...row, stats, actionable, verdict_groups, summary, filter_options }, anomalies, total }`

分页模式下：

- `total` 是**筛选后的全量条数**，不是当前页条数；
- `data.summary` 是按全量现算的操作栏计数 `{total,pending,untouched,followup,queued,processing,done,reviewable,undelivered,dispatchable}`（口径见 `computeAnomalySummary`），页面五个数字与按钮数用它，不再数当前页；`untouched/followup/queued` 与列表 `review_*` 同口径；
- `data.filter_options` 是**全量**候选值 `{source,type,verdict,disposition,status}`，真分页下当前页推不出候选值，列筛选弹窗用它；
- `verdict_groups` 在分页模式返回 `{}`（聚合已由 `summary` 覆盖）。

**状态筛选口径**：`status` 的候选文案来自 `item.stage` + `process_state`/`diagnose_state`
现算的展示文字（与行内状态列同一套规则），不是只按 stage 匹配。因此
「无需处理 · 未诊断」和「无需处理 · 诊断有结论」能正确区分；未识别的文案按 `1=0` 处理，
不会退化成"不过滤"。`verdict=manual_processing` 且 `stage=no_review` 的行显示
「待人工处理」，不再显示成「无需处理」，也提供同名筛选项。

另外提供两个汇总口径，分界线同样是**有没有下发过**：
`status=["未处理"]` 返回从没下发过、第一次需要人处理的项；
`status=["待跟进"]` 返回已下发过、又回到人工环节（裁决/提交/补充/重新指示）的项
（两边都含 `verdict=manual_processing` 且 `stage=no_review` 的待人工处理）。
每个异常行同时返回 `dispatched`（是否存在动作行），前端据此标
`未处理 / 待跟进 / 待下发` 小标签，不需要再看动作明细。

`stats` 两个维度并存，页面只用后者：

| 字段 | 说明 |
|---|---|
| `known_non_bug` / `suspected_bug` / `known_bug` / `pending` | 历史口径，按 `verdict` 计；保留给尚未迁移的调用方 |
| `by_verdict` | **总览卡口径**，按经验判定计：`{suspected_bug, pending, known_bug, known_non_bug, manual_processing}`。`verdict` 为空或未识别的值归入 `pending`；五桶互斥，和恒等于 `anomalies.length`。与表格「诊断结果」列（`disposition`）是不同维度，不要混用 |

`anomalies[]` 每一条都带两个派生对象（详见 [3.2.2](#322-每条异常上的派生对象)）：

| 字段 | 说明 |
|---|---|
| `lifecycle` | `{state, reason, closed}`，闭环状态（`lifecycle.js` 推导） |
| `item` | 问题项：`{id, entry_group, stage, stage_text, diagnose_state, cluster_ip, actions[]}`；**老数据可能为 `null`** |
| `artifacts[]` | 执行机交回的 issue / 经验草稿 |
| `review_next_action` | 最近一次已裁决审核行动作链（`review_action.serialize` 格式） |

#### 3.2.0 异常在结果列表中的位置（跨页定位）
```
GET /api/testclaw/results/:id/anomalies/:anomalyId/position
    ?filters=<json>&search=&sortColumn=&sortDirection=&limit=20
```

真分页后前端只有当前页，「下发明细里点定位」不能靠前端数组找下标。本接口用与
3.2 分页列表**完全相同**的 WHERE / ORDER BY 数出该异常前面有多少行。

**响应**：`{ success, matched, rank, page, limit }`

| 字段 | 说明 |
|---|---|
| `matched` | 该异常是否落在当前筛选/搜索条件下；`false` 时前端清掉筛选再问一次 |
| `rank` | 前面有多少行（0 起） |
| `page` | `floor(rank / limit) + 1`，前端据此翻页 |

排序为空时按 `a.id ASC`，与列表默认一致；同值按 `a.id ASC` 决胜。

#### 3.2.1 重新执行运维

```
POST /api/testclaw/results/:id/rerun
Body: { mode: "new" | "overwrite" }     // 默认 new
```

**说明**：有的巡检结果明显不对（环境当时不通、AI 理解偏了），需要按同环境同类型再跑一次。
详情页「重新执行运维」按钮调用此接口。

**为什么不用记录里的 `init_prompt`**：收到报告时那一列会被回填成摘要
（如 `可靠性测试环境运维巡检报告，疑似BUG=0… | xxx环境运维`），已经不是当初下发的原文。
复用等于让 AI 读摘要而不是去巡检。所以这里按 `cluster_ip` 重新取凭据、重新渲染提示词，
所用函数与定时任务相同（`getClusterAuthInfo` → `renderInspectionPrompt`）。

类型从原记录的 `test_type` 还原，不重新推导：`CSC-Codex稳定性巡检` 只跑稳定性，
`CSC-Codex可靠性巡检` 只跑可靠性，`CSC-Codex综合巡检` 两个都跑。认不出的类型直接拒绝，不猜。

| mode | 行为 |
|---|---|
| `new`（默认） | 新建一条记录（`trigger_type='rerun'`），`retry_of_run_id` 指向原记录；原记录不动，便于对比 |
| `overwrite` | 复用原 `result_id`，**整单作废本轮结果与审核链路**：异常、问题项、审核、纠正单、批次、动作/回执、产物、经验草稿、反馈事件、AI 任务、执行机快照全部硬删除，结果字段清空退回 `pending`，新一轮报告从零重建。外部问题单（`issue_info` / `gitlab_issues`）与审计事件（`ops_run_event` / `weekly_plan_issue`）保留 |

**响应**：`{ success, task_id, mode, types[] }`

**错误码**（前端按 `code` 给提示）：

| code | HTTP | 含义 |
|---|---|---|
| `NOT_FOUND` | 404 | 记录不存在 |
| `NO_ENV` | 400 | 该记录没有环境 IP |
| `UNKNOWN_TYPE` | 400 | `test_type` 无法识别 |
| `NO_CREDENTIAL` | 400 | 取不到后台密码（如环境凭据未配置） |
| `NO_RUNTIME` | 400 | 当前账号没有已就绪的执行机 |
| `DISPATCH_FAILED` | 502 | 建会话/发 prompt 失败，任务已标记 `failed` |
| `RUN_IN_PROGRESS` | 409 | 原巡检仍在 `pending` / `test_running`，不能覆盖 |
| `REVIEW_IN_PROGRESS` | 409 | 原记录还有执行中的审核批次、动作或 AI 任务，不能覆盖 |

执行机只用**当前登录账号自己**的运行时，不会借用别人的机器。

#### 3.2.2 每条异常上的派生对象

**`item`（问题项）** —— 状态机 v2 的对外面孔，设计见 `docs/design/anomaly-state-machine-v2.md`。

```json
"item": {
  "id": 5,
  "entry_group": "review",              // review | correct，由 verdict 派生
  "process_state": "pending",           // pending 待处理 | none_needed 无需处理
  "process_state_text": "待处理",
  "stage": "review_pending_diagnosed",  // 9 种阶段之一（执行流水的内部表示）
  "stage_text": "待审核·诊断后",
  "diagnose_state": "settled",          // none 未诊断 | undetermined 诊断无结论 | settled 诊断有结论
  "diagnose_state_text": "诊断有结论",
  "cluster_ip": "198.51.100.119",
  "actions": [
    { "id": 12, "action": "diagnose", "state": "diagnosed", "seq": 0,
      "group_id": "g-...", "batch_id": 3, "note": null,
      "target_disposition": null, "artifact_id": null, "error_text": null,
      "finished_at": "2026-11-03 06:45:18",
      "result": {                        // 该动作这一轮交回的结论，可空
        "kind": "issue", "outcome": "error", "diverged": false,
        "diverged_reason": null, "summary": "准备提交 issue 时连不上 198.51.100.34",
        "error": "收集日志时目标机 ssh 超时", "disposition": null,
        "evidence": null, "blocked_reason": null, "acted": null } }
  ]
}
```

`actions[].result` 是执行机回执正文（`ops_anomaly_action.result_json`），
`state` 为 `failed` / `diverged` 时页面靠它给人看"AI 查到了什么、差在哪"，
是「需要你给下一步指示」面板的数据来源；老数据为 `null`。

**两个维度分开下发，页面自己组合显示**（如「待处理 · 诊断有结论」）：

| 维度 | 取值 | 含义 |
|---|---|---|
| `process_state` | `pending` | 待处理：待确认 / 疑是问题 / 待人工处理 |
| | `none_needed` | 无需处理：已知问题 / 已知非问题 |
| `diagnose_state` | `none` | 未诊断 |
| | `undetermined` | 诊断无结论（诊断过但定不了性） |
| | `settled` | 诊断有结论 |

不下发拼好的字符串：组合数随维度增加翻倍，每加一维都要改一遍枚举。

**`none_needed` 没有裁决这一步**——`deriveStage` 在零动作时给它 `no_review`，
不建待审记录、也不出现在「待审核 N 条」里；人不同意只能走「重新诊断」入口
（该阶段只有 `diagnose` 一个动作，方向可选）。

`stage` **不是读库里的列，而是每次由 `deriveStage(actions, diagnose_state, process_state)` 现推**——
列可能落后于动作（回执刚落、还没重算），页面不能显示旧阶段。缓存列由迁移
`20261030_110000_item_no_review_stage.sql` 一次性对齐过。

**闭环按动作先后判，不按状态集合判。** 动作链保留全部历史：一条异常被打回重查过，
链里必然留着上一轮的 `failed` / `diverged`。若按"每个动作都是最终态"判，这些历史项
会让 `every(...)` 永远为假——哪怕后面已重新诊断并成功提交，条目仍挂着
「待处理·诊断有结论」（真实案例：结果 32 的异常 290 / 293，异常侧 `lifecycle` 已是
`done/issue_filed`、issue 已建好，问题项却停在 `approve_pending`）。

现行规则，按 `created_at, id` 排序后：

| 最后一条非草稿动作 | 结果 |
|---|---|
| 最终态（`issue_valid` / `exp_submitted` / `ignored` 等） | `closed`——更早的失败/发散是历史 |
| `failed` / `diverged` 且其后没有新草稿 | `reject_fixing`——人给的新指示又没成 |
| 其后有新草稿 | `approve_pending`——这轮的产出就在眼前，别被上游失败掩盖 |

「草稿」只把**诊断类动作顺带产出**的算作可忽略的中间态（`diagnose` / `change_disposition` /
提交类）。`gen_issue_draft` / `gen_exp_draft` 是人明确要求"再起草一份"，没提交就得等人决定，
不能被前一条终态掩盖成闭环。

`listActions` / `refreshStage` 的动作查询必须 `ORDER BY created_at, id`：
`seq` 只在同一组动作里区分先后，跨轮次恒为 0，排不出新旧。

9 种阶段与 9 种动作的枚举定义在 `Service/dfx_platform/item_action.js`，
那里是唯一来源，其他模块不许自写。

`item` 为 `null` 的含义是「这条异常还没建问题项」（上线前入库的老数据）。
页面据此隐藏阶段列，**不当成错误**。

**`lifecycle`**：`{state, reason, closed}`。`state ∈ idle/reviewing/dispatched/needs_decision/done`，
`reason` 是一句能直接显示给人看的话。`closed` 只在 `state=done` 且有证据
（`issue_url` / `experience_id` / `done_reason=invalid|duplicate`）时为 true。

---

### 3.3 删除运维结果
```
DELETE /api/testclaw/results/:id
```

---

### 3.4 更新确认状态
```
PATCH /api/testclaw/results/:id/confirm
```

**请求体**：`{ confirmed: 0 | 1 }`

---

## 三.5 问题项与动作（状态机 v2）

设计依据 `docs/design/anomaly-state-machine-v2.md`。动作枚举、顺序约束、
阶段推导的唯一来源是 `Service/dfx_platform/item_action.js`，接口层不做二次解释。

### 3.5.1 查单个问题项
```
GET /api/testclaw/items/:id
```
**响应**：`{ success, item: { id, anomaly_id, entry_group, stage, stage_text, diagnose_state, cluster_ip, actions[] } }`

`stage` 每次由动作现推（`deriveStage`），不读库里的列——列是缓存，可能落后于回执。

### 3.5.2 选动作（落库进队列）
```
POST /api/testclaw/items/:id/actions
```
**请求体**：
```json
{ "actions": ["revise_then_submit_issue"],
  "note": "先按补充信息改草稿再提交",
  "target_disposition": "non_product_issue",
  "group_id": "可选，前端预先生成" }
```
**行为**：`planActions` 做三件事——词表校验、互斥（`close_ignore` 独占）、
按 `ORDER_BEFORE` 排序。返回的 `actions[].seq` 就是执行顺序。

`close_ignore` 直接落 `ignored` 终态（`dispatchable=0`），不进队列。

**错误码**：

| code | HTTP | 含义 |
|---|---|---|
| `NO_ACTION` | 400 | 一个动作都没选 |
| `BAD_ACTION` | 400 | 词表外动作 |
| `CLOSE_EXCLUSIVE` | 400 | 「直接关闭」和别的动作同选 |
| `ALREADY_CLOSED` | 409 | 已闭环，不能再选 |
| `GROUP_IN_FLIGHT` | 409 | 这条上还有一组动作没走完（附 `group_id`） |

### 3.5.3 撤销/撤回未执行的动作
```
DELETE /api/testclaw/items/:id/actions/:groupId   按组撤
POST   /api/testclaw/items/:id/actions/rescind    这条上所有待执行的都收
```

**为什么必须有这一步**：`decide` 只收 `status='pending'` 的审核行，而点动作那一刻
审核行就落了 `approved`/`rejected`；入队又只改 `batch_id`/`processing_state`，不改
`status`。所以"点完发现方向写错了"以前没有任何退路，只能等执行机回执——如果
执行机已经建了 GitLab issue，那就成了不可逆的既成事实。

**撤回会做两件事**：动作 `queued → cancelled`（不删行，人确实选过，留痕），
审核行**退回 `pending`**（`decided_by/at`、`next_action`、`target_*` 一并清空），
人才能在页面上重新选。草稿不动——它就是人重选时要用的东西。

**边界（只做安全的那一半）：**

| 情况 | 结果 |
|---|---|
| 动作 `queued`、没入批，或批还没投递 | 撤回成功 |
| 动作 `running` | `ALREADY_RUNNING` 409 —— 执行机大概率在跑，平台抹掉只会造成"平台说撤了、issue 还是建出来了" |
| 动作 `queued` 但批已 `delivered` | `BATCH_DELIVERED` 409 —— 执行机刚拿到任务，撤回有竞态 |
| 没有待执行动作 | `NOTHING_TO_RESCIND` 409 |

已下发的要中止，走"联系执行机侧停掉"或等回执后按新结论处理，
不做静默撤回。详情页右栏会显示当前是"还没下发（可撤）"还是"已下发、等回执"。

### 3.5.4 批量直接关闭待处理问题
```
POST /api/testclaw/results/:resultId/anomalies/bulk-close
```
**请求体**：`{ "anomaly_ids": [66021, 66022], "note": "人工批量关闭" }`

运维结果表格勾选后一次关闭。每条走的是和单条「直接关闭」**完全相同**的路径：
落一条 `close_ignore` 动作（`ignored` 终态，不过执行机）+ `lifecycle.close(reason='invalid')`，
同时把该问题 `pending` 的审核行标成 `superseded`。不另写状态 UPDATE，
`deriveStage` / `lifecycle` 两条状态机保持一致。

只接受还在等人处理的阶段（`review_pending_undiagnosed`、`review_pending_diagnosed`、
`supplement`、`approve_pending`、`reject_fixing`），以及
`verdict=manual_processing` 的 `no_review` 待人工处理项（详情右栏的「已处理」按钮
调的也是这个接口）。`queued` / `ai_processing` 已在执行机那边，直接关闭会造成
"平台已关、执行机还在跑"，逐条拒绝。

**响应**：逐条结果，`ok=true` 表示请求本身处理了，不代表全成功：
```json
{ "success": true,
  "closed": [{ "anomaly_id": 66021, "item_id": 12, "stage": "closed" }],
  "failed": [{ "anomaly_id": 66022, "code": "IN_FLIGHT", "message": "当前阶段（执行中）不能直接关闭，等这轮执行机处理完再说" }] }
```

**关键约束**：不做整批回滚——人勾了 10 条，其中 1 条正在执行机跑，另外 9 条没有理由跟着失败。
错误码：`NO_ANOMALIES`、`TOO_MANY`（上限 200）、`NOT_FOUND`、`ALREADY_CLOSED`、`IN_FLIGHT`。

### 3.5.5 按动作组组批下发
```
POST /api/testclaw/results/:resultId/batches-v2
```
**请求体**：`{ "item_ids": [2, 5] }`（省略则取该结果下所有 `queued` 且未入批的动作）

`:resultId` 既可以是 `testclaw_results_new.id`（页面地址里的 `?id=31`），
也可以是报告里的字符串 `result_id`（`task_...`）。传数字时服务端先换成
字符串 `result_id` 再查 `ops_anomaly_item`，否则会永远返回 `NOTHING_QUEUED`。

与老的 `/batches` 共用 `ops_review_batch` 表，以 `model='v2'` 区分。
提示词里每个动作一行、可正则解析：

```
【动作】action_id=8821 action=submit_issue seq=1 group=g-7f3a target=product_issue
```

**提示词最前面是「【硬性规则】」**（老 `/batches` 同样有）：本批无人值守，
不许向人反问、不许请求确认、不许停下等指示；信息不足/判断不了/执行失败/认为
指令有问题，一律通过回执反馈（`kind=diagnosis` 给结论，或 `kind=no_output` +
`outcome=error/skipped` 说明卡在哪）。每个动作必须以一次回执收尾。否则执行机
只留一句提问，平台收不到回执，批次会一直 `processing` 直到超时判失败。

**接着是「【本轮环境】」一节**（老 `/batches` 同样有）：从
`testclaw_results_new.env_context` 取集群 IP、主节点、节点列表、产品版本、
SSH 端口/用户/密码、前台地址/账号/密码，整批只念一次。执行机采集日志、
点界面复现直接用这一组连接信息，不用再向平台要。

> 凭证会随提示词落进 `ops_review_batch.prompt_used` 并进入执行机会话历史。
> 环境改密码后旧批次里留下的仍是旧密码，属正常历史记录；需要新凭证就重新下发一批。

**为什么必须有 `action_id`**：同一条异常可能先 `diagnose` 再 `submit_issue`
（同名不同 id），同批也可能两条 `diagnose`。`(batch, anomaly, action)` 三件套认不出
是哪一次，回执会落到错的行。

**提交类动作会在动作行后面带 `artifact_id` 和草稿正文**。`submit_issue` /
`submit_exp` / `revise_then_submit_*` 建批时，平台把该异常最新一份
`status='proposed'` 的对应草稿原文（标题、正文、issue 的 labels/repo）念进提示词：

```
【动作】action_id=8821 action=submit_issue seq=0 group=g-7f3a artifact_id=18
1) submit_issue：用 dfx-submit-product-issue 提交下方「待提交草稿」。优先遵循该技能的提交要求；...
   ── 待提交草稿 artifact_id=18（kind=issue，status=proposed）──
   标题：网卡驱动异常导致节点掉线
   labels：bug；repo：dfx/dmc
   正文（底稿：优先遵循对应技能的要求，缺的必需内容要补齐；除技能强制要求外不要改写）：
   ````text
   ...
   ````
```

草稿是**底稿，不是硬约束**：`submit_issue` / `submit_exp` 用
"优先遵循对应技能的要求，缺的必需内容要补齐；除技能强制要求外不要改写"，
`revise_then_submit_*` 用"按补充说明增补/修改，并优先满足对应技能的必需项，
不要整篇重写"。原因是 issue 提交技能（`dfx-submit-product-issue`）要求带日志
采集/日志链接和 core 附件，而现成草稿通常没写日志链接，真正"原样提交"会漏采
日志。草稿正文用四反引号围栏，避免正文自带的 ``` 代码块提前闭合外层围栏。

**经验草稿额外实现经验ID的闭环**：`kind=experience` 的草稿若 payload 带
`experience_id`，提示词会多念一行 `经验ID：<8位小写十六进制>（提交回执的
experience_id 用它）`；动作行同时要求回执 `payload.experience_id` 取正文属性表里的
「**经验ID**」（没有单独字段时也不许自己编）。经验ID 由 `ops-experience-manage`
在新增/草稿阶段分配，平台只负责传递与校验非空。

动作行里**直接点名要用哪个技能**，不单列技能表：`diagnose` → `ops-unmatched-diagnose`，
`gen_issue_draft` / `submit_issue` / `revise_then_submit_issue` → `dfx-submit-product-issue`，
`gen_exp_draft` / `submit_exp` / `revise_then_submit_exp` → `ops-experience-manage`；
补充说明要求采集日志时，`revise_then_submit_*` 的动作行会写 `dfx-collect-log`。

**为什么必须带**：人在页面上直接改草稿（`PATCH /artifacts/:id`）只改 artifact、
不入队——按「编辑不入队、提交时才入队」的约定，提交动作就是唯一能拿到那份内容的
入口。不把正文念进提示词，执行机手上只有一句"提交 issue"，只能自己重新编一份，
人确认过的版本就丢了。只认 `proposed`：已 submitted 的再提交是重复开单，
discarded 的是被重新诊断作废的旧稿。

**时序坑（重要）**：提示词在**建批那一刻**就固定了。建批之后再 `PATCH` 草稿，
改的只是 `ops_anomaly_artifact`，已发出的提示词不会重发，执行机仍按下发时的正文提交。
真实案例：结果 32 的异常 293，批次 26 于 2026-11-03 19:30 下发（手上是「待采集」版），
次日 11:29 人在页面补了日志链接，11:36 提交回执到达。

平台为此记两个事实，不改判定（东西确实提交了）：

| 何时写 | 落到哪 | 内容 |
|---|---|---|
| 建批时 | `ops_anomaly_action.draft_digest` / `draft_snapshot_json` | 念进提示词的那份草稿的内容摘要（sha256，只摘 title/body_md/labels/repo）与正文快照 |
| 提交回执到达 | `ops_anomaly_action.draft_stale_reason` | 与当前草稿不一致时写原因，详情接口随动作返回 |

页面据此在动作上提示"提交内容与当前草稿不一致"；`PATCH` 响应体另带
`inflight_submit`（这条异常还有已入批未回执的提交动作），为真时提示"需要重新下发"。

---

## 四、辅助接口

### 4.1 批量查询产品名称
```
POST /api/testclaw/products
```

**请求体**：`{ cluster_ips: ["ip1", "ip2"] }`

---

### 4.2 获取报告原始内容
```
GET /api/testclaw/report/:id
```

**响应**：报告原始 JSON

---

### 4.3 获取运维统计
```
GET /api/testclaw/stats
```

**响应**：`{ stability: { total, completed, unconfirmed }, reliability: { total, completed, unconfirmed } }`

### 4.4 按环境聚合最新巡检统计
```
GET /api/testclaw/env-stats
```

**说明**：取每个 `cluster_ip` 最新一条 `testclaw_results_new` 记录，聚合 `suspected_bug` / `known_bug` / `pending` 等字段，并通过 hardware 库的 `cluster.user_info` 补充维护人。

**响应**：
```json
{
  "success": true,
  "data": [{ "cluster_ip": "10.x.x.x", "test_type": "stability", "status": "completed", "suspected_bug": 1, "bug": 0, "pending": 2, "report_time": "...", "maintainer": "张三" }]
}
```

### 4.5 获取环境的 AI 巡检异常详情
```
GET /api/testclaw/anomalies?cluster_ip=xxx&limit=20
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| cluster_ip | string | 环境 IP（不传则返回空数组） |
| limit | int | 返回条数，默认 20 |

**说明**：先取该环境最新一条 `testclaw_results_new` 的 `result_id`，再从 `testclaw_anomalies` 表查询对应异常详情，用于结果列表行展开。

**响应**：
```json
{
  "success": true,
  "data": [{ "verdict": "...", "verdict_label": "...", "description": "...", "experience_desc": "...", "match_percent": 0.85 }]
}
```

### 4.6 获取所有环境的 TestClaw cron 配置
```
GET /api/testclaw/env-crons
```

**说明**：实现位于 `Service/dfx_platform/ops.js`。返回 `env_info` 表中启用了巡检的环境及其 cron 表达式，附带默认 cron 值。

**定时巡检只剩 CSC-Codex 一条通道**。TestClaw 与 CSC（SSH）已下线：

| 通道 | 开关列 | cron 列 | 状态 |
|------|--------|---------|------|
| CSC-Codex | `csc_codex_stability_enabled` / `csc_codex_reliability_enabled` | `csc_codex_*_cron` | 唯一在跑的通道：建会话 + 发 prompt，`test_type` 为 `CSC-Codex{稳定性,可靠性,综合}巡检` |
| TestClaw | `testclaw_*_enabled` | `testclaw_*_cron` | **已下线**：列还在库里，但调度器、本接口、前端开关都不再读写 |
| CSC（SSH） | `csc_*_enabled` | `csc_*_cron` | **已下线**：同上，`cscModule.chat` 的定时链路已删除 |

下发的判定和预览共用 `deriveCscCodexTypes(row, respectCron)`：`respectCron=true` 时还要看 cron 是否到点（调度用），`false` 时只看开关（预览用）。

CSC-Codex 的巡检记录会带 `codex_thread_id`，列表上因此有会话链接，看门狗也能顺着 cid 推进度。

**响应**：
```json
{
  "success": true,
  "data": [{
    "env_ip": "10.x.x.x",
    "csc_codex_stability_enabled": 0, "csc_codex_reliability_enabled": 1,
    "csc_codex_stability_cron": null, "csc_codex_reliability_cron": "0 2 * * *"
  }],
  "defaultCron": "0 2 * * *"
}
```

### 4.7 批量更新环境的巡检 cron 配置
```
PATCH /api/testclaw/env-crons
```

**说明**：实现位于 `Service/dfx_platform/ops.js`。批量更新 cron 表达式；传 `null` 表示恢复使用默认 cron；更新后自动刷新 cron 缓存。

路径名沿用 `testclaw` 是历史原因。**只认 `csc_codex_*_cron`**：`stability_cron` / `csc_stability_cron` 等旧字段即使传进来也不会写库——两组旧通道已下线，留着写入口只会让废弃列被悄悄改掉。

**请求体**：
```json
{
  "updates": [
    { "env_ip": "10.x.x.x",
      "csc_codex_stability_cron": "0 3 * * *", "csc_codex_reliability_cron": null }
  ]
}
```

---

## 五、异常定性趋向审核

执行机 AI 排查后，把「定性趋向」随报告推上来（`disposition` 四个字段，见 2.1）。
平台为每条有趋向的异常生成一条待审记录，人在详情页逐条裁决。

**三套词不混用**：

| 字段 | 含义 | 谁定的 |
|---|---|---|
| `verdict` | 机器判定 | 报告算出来 |
| `disposition` | 定性趋向（产品问题 / 非产品问题 / 待定） | AI 排查后给，**不覆盖** verdict |
| 审核 `status` | 人对该趋向的裁决 | 人 |

**处置路径**：只有 `non_product_issue` 走经验沉淀；`product_issue` 和 `undetermined`
一律提 issue 让开发排查（不确定不等于没问题）。

**第四套词：`next_action`**。驳回时只写理由，执行机拿到「证据不成立」还得猜人要它
补日志还是重跑，猜错就多跑一轮。所以驳回**必须**带动作：

| next_action | 中文 | 需要额外字段 |
|---|---|---|
| `recollect_log` | 补充采集日志 | — |
| `recheck` | 重跑该检查项 | — |
| `change_disposition` | 改判定趋向 | `target_disposition` |
| `change_verdict` | 改机器判定 | `target_verdict`（报告侧字面：`suspected_bug`/`known_non_bug`） |
| `submit_experience` | 沉淀为经验 | — |
| `submit_issue` | 提 issue 给开发 | — |
| `close_as_invalid` | 关闭（判定不成立） | — |

**动作可以是一串，且顺序有意义**。真实排查是链式的：先补日志、才重跑得动、
才判断得出该不该改判定。所以 `next_action` 落库是**有序 JSON 数组**，
请求里 `action` 既收单个字符串（等价于长度 1 的数组），也收数组：

```json
{ "status": "rejected", "note": "先补日志再重跑",
  "action": ["recollect_log", "recheck"] }
```

落库形态（`ops_anomaly_review.next_action` / `ops_anomaly_correction.next_action`
均为 `TEXT`，存 JSON 文本）：

```
["recollect_log","recheck"]
```

校验规则（`review_action.validate`，多动作时逐条检查）：

| 错误码 | 含义 |
|---|---|
| `NO_ACTION` | 没给动作 |
| `BAD_ACTION` | 链里有不认识的键 |
| `DUPLICATE_ACTION` | 同一个动作出现两次（执行机会当两件事做） |
| `CONFLICTING_ACTION` | 互斥组合：`close_as_invalid` 与其它任何动作；`submit_experience` 与 `submit_issue` |
| `NO_TARGET_DISPOSITION` / `NO_TARGET_VERDICT` / `BAD_TARGET_VERDICT` | 链里有需要目标值的动作但没给（或给了非法值） |

动作顺序**不排序、不去重**——顺序本身是人的指令。旧数据是单值字符串，
读取侧 `review_action.parseList` 兼容（`'recheck'` → `['recheck']`）。

**动作词表以 `item_action.js` 为准**（九个动作：`diagnose` /
`gen_issue_draft` / `gen_exp_draft` / `submit_issue` /
`submit_exp` / `revise_then_submit_issue` / `revise_then_submit_exp` /
`change_disposition` / `close_ignore`）。

`diagnose_with_target` 已并入 `diagnose`：原来两个按钮目标态、执行技能、
所属分组完全一样，区别只是后者强制带方向，页面上等于同一个入口画了两次。
现在方向是 `diagnose` 的**可选参数**（`target_disposition`），不传就是自由排查。
执行机收到 `diagnose` 时，提示词里带 `target=` 才按方向查。`review_action.js` 里那套
（`recollect_log` / `recheck` / `change_verdict` / `close_as_invalid` /
`submit_experience`）**只用于读老数据**，读侧两个词表都认。

前端通过 `GET /api/testclaw/actions` 取，**不在前端另抄一份**（抄了就会漂移）。
同一响应里的 `actionGroups` 给每个动作的 UI 分组（`issue` / `experience` /
`diagnose` / `other`），页面按它分栏渲染，不自己拼。

#### 扁平化：没有"通过 / 驳回"中间层

以前是「点通过 → 再选动作 → 再排顺序」三层。现在分类直接画成按钮组，
**点哪个就发哪个**；`approved` / `rejected` 只是审核流水字段，由所选动作反推
（诊断类 → `rejected`，其余 → `approved`），不再是人要先声明的东西。

| 动作 | 分组 | 参数 |
|---|---|---|
| `submit_issue` / `submit_exp` | issue / 经验 | 无 |
| `revise_then_submit_issue` / `revise_then_submit_exp` | issue / 经验 | 修改方向（必填）+ 可选 `review_before_submit` |

**`review_before_submit` 决定「修改后提交」的落点**（`ops_anomaly_action` /
`ops_anomaly_review` / `ops_anomaly_correction` 各有该列，默认 0）：

| 勾选 | AI 改完的回执落点 | 人要做什么 |
|---|---|---|
| 否（默认） | `issue_valid` / `exp_submitted` 方向 → 直接提交 | 不用再看 |
| 是 | `issue_draft_ready` / `exp_draft_ready` → 回 `approve_pending` | 复核新草稿，再决定提交 |

回执若带提交凭据（`issue_url` / `experience_id`），说明执行机已经真的提交了，
平台按实际结果收口为 `issue_valid` / `exp_submitted`，**不因为勾了
`review_before_submit=1` 退回草稿态**。复核勾选只约束“还没提交、等下一轮再提交”
的情况；平台手里没有草稿 id 时强行回草稿，会把成功回执降级成 `failed`，
执行机重试就会重复提交同一内容（anomaly 67481）。
| `gen_issue_draft` / `gen_exp_draft` | issue / 经验 | `gen_exp_draft` 要填排查方法 |
| `diagnose` | 诊断 | `target_disposition`（方向，**选填**）；不填＝自由排查 |
| `change_disposition` | 诊断 | `target_disposition`（**必填**），直接改结论 |
| `close_ignore` | 其它 | 无，且不能与其他动作并存 |

#### 各阶段能选什么

由 `item_action.STAGE_ACTIONS` 定义，`GET /api/testclaw/actions` 的
`stageActions` 原样下发（已按顺序约束排好）：

| 阶段 | 可选动作 |
|---|---|
| `review_pending_undiagnosed`（待处理·未诊断） | **只有** `diagnose` |
| `review_pending_diagnosed` / `approve_pending` | `submit_issue`、`revise_then_submit_issue`、`submit_exp`、`revise_then_submit_exp`、`diagnose`、`close_ignore` |
| `reject_fixing`（驳回 / 执行机没做成） | **只有** `diagnose` |
| `no_review`（无需处理：已知 bug / 已知非 bug / 待人工处理） | **只有** `diagnose` |
| `supplement`（可补充处理） | `diagnose`、`gen_issue_draft`、`gen_exp_draft` |
| `queued` / `ai_processing` / `closed` | 无（在跑或已结束） |

每个区**最多两个按钮**：`submit_*`（直接提交）和 `revise_then_submit_*`（修改后提交）。
第三个按钮「修改草稿（改完交回看）」已删除——它的语义被 `revise_then_submit_*`
上的 `review_before_submit` 勾选框覆盖。`no_review` 组同理，只是没有 issue/经验
两个区，只有诊断两个入口：结论不合理时重新诊断，出的新草稿按定性走通用流程
（`deriveStage` 直接算成 `approve_pending`，和待审核完全一致，不做特例分支）。

`manual_processing` 与 `known_bug` / `known_non_bug` 同属「无需处理」组
（`processStateOf` → `NONE_NEEDED`）：通知即止，平台不追踪「人已处理」，
只在人觉得结论不合理时提供重查入口。

重查完（`diagnose` 落 `diagnosed` / `change_disposition` 落 `disposition_changed`）
**仍然回到 `no_review`**，不搬进待审核队列——这类条目本来就不需要审核，
硬塞进去等于每天冒出一批没人该裁的「待裁决」。真变了结论的，诊断会按定性带出
草稿 → `deriveStage` 直接算成 `approve_pending`，那时才进入和待审核相同的流程。

两条硬规则（都有单测）：

1. **需要诊断但还没诊断的，只能补诊断**。没有结论时提 issue / 提经验都是猜，
   所以 `review_pending_undiagnosed` 一项产出动作都不给，页面上也只出现
   「重新诊断」，不出现「纠正这条」。
2. **驳回不再是"改定性 + 诊断"两步**，就是重新诊断一次，方向作为
   `diagnose` 的可选参数带上。所以 `change_disposition` 目前
   不出现在任何阶段的可选集里（词表与校验保留，老数据仍可读）。
   改定性与诊断同时选会被 `AMBIGUOUS_TARGET` 拒掉——一个是直接下结论，
   一个是让 AI 去查，结论会被后者覆盖。

顺序约束（`ORDER_BEFORE`）在落库前由 `planActions` 自动排好：
`change_disposition→diagnose`（唯一剩下的一条）。
阶段不允许的组合直接 **400 `ACTION_NOT_ALLOWED`**，不落库。

`planActions` 额外的拒绝码：`BAD_TARGET_DISPOSITION` / `NO_TARGET_DISPOSITION` /
`ORPHAN_TARGET_DISPOSITION`（给了方向但没有能消费它的动作）/
`AMBIGUOUS_TARGET`（`change_disposition` 与 `diagnose` 同时选）/
`OVERLAPPING_PLAN`（`revise_then_submit_*` 与同组 `submit_*` 同时选）。

**通过也必须带动作链**：一个问题可以同时提 issue + 提经验，也可能只是改草稿
或直接关闭，所以不能像以前那样"看 disposition 自动三分支"。

> **纠正**（§七）复用同一套 `next_action`。区别只在起点：驳回发生在 `pending`
> 趋向上（诊断层跑过但定不了性），纠正发生在**没进过诊断层**的结论上，但下游
> 链路（下达 → 重查 → 回执写回）完全一致。

### 5.0 待审记录的自愈

「有定性趋向」和「有待审记录」必须是一回事，所以**没有单独的补建接口**——
补建发生在两个地方，都不需要人操作：

1. **入库时**：`report_ingest.ensurePendingReviews` 给每个有趋向的当前异常建待审记录；
2. **读列表时**：`GET /reviews` 先跑一次 `backfillPendingReviews`，把「有趋向但
   一条审核行都没有」的补上（幂等）。

第 2 条是兜底：入库时单条失败不会拖垮整份报告（那条就没有审核行），或者历史上
审核表被清空过而异常行还在。这两种都是数据缺口，系统自己补，不该让人点按钮。

只补**有合法 disposition** 的：没有趋向的异常没有可审内容，凭空造一行等于
绕过入库校验往审批队列里塞东西。

### 5.1 查一组审核记录
```
GET /api/testclaw/results/:resultId/reviews
```

`resultId` 可以是自增 `id`（页面详情就是这么传的），也可以是 `result_id` 字符串。
返回该结果的全部审核记录，含异常类型/描述（页面不用再拼查询）：

```json
{
  "success": true,
  "reviews": [{
    "id": 3, "result_id": "20261026211628_f565bbdb", "anomaly_id": 230,
    "disposition": "product_issue", "confidence": "high",
    "evidence_snapshot": ["dmc 进程 03:12 重启", "无 OOM 记录"],
    "diagnosis_snapshot": "排查了重启前后日志与 coredump……",
    "prompt_used": "现在审核的是异常 #230：……",
    "status": "pending", "decided_by": null, "decision_note": null,
    "anomaly_type": "进程异常重启检查", "anomaly_description": "……"
  }]
}
```

排序：`pending` 在前，其余按 id 升序。`status` ∈ `pending/approved/rejected/superseded`。
驳回后重审会新开一行、旧行标 `superseded`，所以同一异常可能有多条（历史不丢）。

每条还带 `pending_actions`：该异常上**已裁决、还没入批**的 `queued` 动作
（`[{id, item_id, action, state, seq, group_id}]`，没有就是 `[]`）。

审核行只有 `next_action` 一段文字，说不出"这批到底会送哪几条动作"，
下发前预览就没法逐条列出，也没法在预览里撤回单条。已入批或 `running`
的动作不带出来——那些已经到执行机手里，撤不了。

### 5.2 解析审核会话
```
GET /api/testclaw/results/:resultId/review-session
```

会话按**这次检查**复用，不是每条异常一个。

| 情况 | 响应 |
|---|---|
| 有 `codex_thread_id`（运维会话） | `{ok:true, reused:true, hasContext:true, threadId:"...", reusedFrom:"own"\|"cluster"}` |
| 库里没记录，但设备上按目录反查到巡检会话 | `{ok:true, reused:true, hasContext:true, reusedFrom:"device_lookup"}`，并补写回本结果 |
| 两处都没有 | `{ok:true, reused:false, created:true, hasContext:false, threadId:"<新建>"}` |
| 结果不存在 | 404 `NOT_FOUND` |

**优先复用运维巡检的会话**：那条会话里有原始上下文（环境、测试套、账号、
当轮采集的日志路径），AI 执行下发动作时靠它才能接着干活。

- 巡检下发时 `POST /api/ai/chat` 会拿到 `session_id` 并当场写进
  `testclaw_results_new.codex_thread_id`（`ai.js` 的 `bindThreadToTask`），
  所以**新数据天然有运维会话**。
- 历史数据（修复前下发）没有记录，此时按 `directory=<工作区>` 列会话，
  取首条用户消息带 `env-ops` 的最新一条（不按标题，设备会把标题改写成
  「【审核结论】…」，按标题会挑错）。
- 实在找不到才新建。**新建的审核会话不写回 `codex_thread_id`**——那一列属于
  运维会话，写进去会把列表的「AI 会话」指向空会话，AI 下发也丢上下文。

### 5.3 回填新建会话
```
POST /api/testclaw/results/:resultId/review-session
{ "thread_id": "..." }
```

已有会话不会被覆盖（`UPDATE ... WHERE codex_thread_id IS NULL OR = ''`），
返回 `{updated: true|false}`。缺 `thread_id` → 400 `MISSING_THREAD_ID`。

### 5.4 裁决（含投递）
```
POST /api/testclaw/reviews/:id/decide
{ "status": "approved" | "rejected", "note": "驳回原因",
  "action": "recollect_log",              // 或 ["recollect_log", "recheck"]，按顺序执行
  "action_note": "重点看 /var/crash",
  "target_disposition": "product_issue", "target_verdict": "suspected_bug" }
```

`action` 传数组时，落库与投递文案都保留人的顺序（见 §五 `next_action`）。

**按钮即决策**：落库即生效，随后平台把裁决结论作为一条消息**投递到这次检查的会话**，
由执行机 codex 按处置路径去生成 issue / 经验草稿。人可以在此之前先在会话里询问、
补充信息，再点按钮。

- `status: rejected` 时 **`action` 必填**（见 §五 的 `next_action` 词表）——
  缺了 → 400 `NO_ACTION`，**整条不落库**（不能留下"理由存了、动作没有"的半截状态）
- 需要目标值的动作缺目标值 → 400 `NO_TARGET_DISPOSITION` / `NO_TARGET_VERDICT`
- `status: approved` 不需要动作（处置路径由趋向决定）
- 只能 `pending → approved/rejected`；重复裁决 → 409 `ALREADY_DECIDED`
- 其它 status → 400 `BAD_STATUS`；记录不存在 → 404 `NOT_FOUND`
- 无法识别当前用户 → 401 `NO_EMPLOYEE`（裁决必须留人）

驳回的投递文案会把动作翻成一句可执行的指令，例如 `recollect_log` →
「重新采集现场日志（调用 dfx-collect-log），补齐缺失的证据后再下结论。」
**老数据没有动作**时文案如实写「未指定」，不假装有指示。

动作落在 `ops_anomaly_review` 的 `next_action` / `next_action_note` /
`target_disposition` / `target_verdict` 四列上，所以 `redeliver` 重投时
不用人再选一遍。

**这四列会进整批下发的提示词**（`buildBatchPrompt`，与纠正行共用
`pushActionChain`），渲染成 `下一步动作：1) … 2) …`，多动作附
「按上面的顺序执行，不要调换」。此前建批的 SELECT 不取这四列，
驳回行在提示词里只剩一句「按审核意见重新排查」——人的结构化指令被丢掉，
是本次修复的核心。

**空动作链的驳回行不进批**：`createBatch` 标 `skipped: {reason:'no_action'}`；
若整批都因此落空，返回 409 并提示「请先补动作再下发」。

`validate` 另加三条约束（此前只有 `target_verdict` 有校验）：
`target_disposition` 必须是 `product_issue`/`non_product_issue`/`undetermined`
（否则 `BAD_TARGET_DISPOSITION`）；给了目标值但动作链里没有对应
`change_disposition`/`change_verdict` → `ORPHAN_TARGET_DISPOSITION`/
`ORPHAN_TARGET_VERDICT`。

返回体除了裁决结果，还带 `delivery`：

```json
{ "success": true, "status": "approved",
  "delivery": { "status": "delivered", "threadId": "..." } }
```

**「直接关闭」不投递**：动作集里只有 `close_ignore` 时不往执行机会话发任何东西——
它在入队时就落 `ignored`（`dispatchable=0`）并收口 lifecycle，执行机无事可做。
此时 `delivery_status='not_required'`，返回：

```json
{ "success": true, "status": "approved",
  "delivery": { "status": "not_required" } }
```

动作集里还带其它动作时（例如驳回到 `diagnose`）照常投递——那些动作要靠执行机做。

**投递失败不回滚裁决**（人已经决定了），但会记 `delivery_status=failed` +
`delivery_error`，返回 `delivery.status='failed'`，页面显示「未送达」和「重投」：

```json
{ "success": true, "status": "approved",
  "delivery": { "status": "failed", "code": "DELIVERY_FAILED",
                "message": "裁决已记录，但未能送达会话",
                "detail": "本次检查没有会话（非平台下发），需先开会话再投递",
                "prompt": "【审核结论】..." } }
```

投递用到的是**执行机所有者**的 runtime 与 token，取自 `testclaw_results_new.run_owner_ref`
——审核人通常不是跑这次检查的人。常见失败码：`NO_SESSION`（非平台下发无会话）、
`NO_OWNER`（结果上没有所有者）、`NO_RUNTIME`（所有者工作区未就绪）、`NO_TOKEN`、
`DEVICE_REJECTED`。

### 5.4.1 重新投递
```
POST /api/testclaw/reviews/:id/redeliver
{ "note": "可选，覆盖投递文案里的审核意见" }
```

裁决成功但投递失败后重投。未裁决 → 409 `NOT_DECIDED`；重投成功会把
`delivery_status` 置为 `delivered`。

### 5.5 驳回后重新提审
```
POST /api/testclaw/reviews/:id/resubmit
{ "disposition": "product_issue", "disposition_confidence": "high", ... }
```

- 只有 `rejected` 的行能重审（否则 409 `NOT_REJECTED`）
- 必须带新的趋向，否则 400 `NO_DISPOSITION`
- 旧行标 `superseded`，新开一条 `pending`

### 5.6 报告里的趋向四字段（2.1 扩展）

异常条目新增：

| 字段 | 类型 | 说明 |
|---|---|---|
| `disposition` | string | `product_issue` / `non_product_issue` / `undetermined` |
| `disposition_confidence` | string | `high` / `medium` / `low` |
| `disposition_evidence` | string[] | 证据链（每条一句可核验的事实） |
| `diagnosis_note` | string | 做了哪些探查、结果是什么 |

**协议约束**：`verdict=pending` 的异常**必须**带全这四个字段，缺任一 → 422 拒收。
理由：没有原会话时 AI 只能依据报告数据说话，缺字段的记录入库后没法审。

报告顶层可带 `codex_thread_id`（平台下发任务的会话 ID），入库时 `COALESCE`
保留旧值，供 5.2 复用。

---

## 六、审核批次（整批下发）

### 6.1 为什么是整批，不是单条

一个人管 10 套环境、每套 15 条待确认，那是 150 条。逐条下发要排 150 次队，
人还得在会话里逐条等 AI 回话——实际不可用。所以流转单位是**环境**：

```
人逐条裁决待确认项（机器判不了的才需要人）
  ↓ 攒够
一次性下发整批 ──→ 执行机在同一会话里连续处理
  ↓                        ↓
环境状态 ai_processing    逐条回执（幂等）
  ↓                        ↓
批次 completed / partial_failed ← 平台记进度、存产出
```

**两套状态严格分开**：

| 字段 | 含义 | 取值 |
|---|---|---|
| 审核 `status` | 人对趋向的裁决 | `pending/approved/rejected/superseded` |
| `processing_state` | 裁决之后执行机处理到哪一步 | `not_required/pending/processing/done/failed` |

混在一起会出现"已通过但还没处理"表达不了的问题，也会让重复入库判断出错。

### 6.2 列批次
```
GET /api/testclaw/results/:resultId/batches
```
返回该结果的全部批次（新的在前），含 `status/total/done_count/failed_count/delivery_status`。

### 6.3 建批并下发
```
POST /api/testclaw/results/:resultId/batches
{
  "review_ids": [12, 13],      // 可选；不传=该结果所有"已裁决未处理"的行
  "correction_ids": [4, 5]     // 可选；不传=该结果所有待下达的纠正（status=pending 且未入批）
}
```

**一批混装两类条目**：审核行（按处置路径干活：提 issue / 沉淀经验 / 重新排查）
与纠正行（补做现场诊断）。合成一份提示词一次投给同一个会话——这就是纠正的下发
路径，纠正没有单独的下达入口。

审核行只有 `approved/rejected` 且 `processing_state != done` 且未挂批次才进得来；
纠正行只有 `status='pending'` 且未挂批次才进得来。其余进 `skipped` 并给原因
（审核：`not_decided` / `already_processed` / `already_in_batch`；
纠正：`not_pending` / `already_in_batch`，后者带 `kind:'correction'`）。
两类都空 → 409 `NOTHING_TO_PROCESS`，**不建空批**。只发纠正、不发审核也是合法批次。

`batch` 里带 `review_count` / `correction_count` 快照，`total` 是两者之和。

响应：
```json
{ "success": true,
  "batch": { "id": 3, "total": 17, "review_count": 15, "correction_count": 2,
             "status": "processing", "delivery_status": "delivered" },
  "delivery": { "status": "delivered", "threadId": "..." } }
```

提示词里纠正单独成节（`【纠正】…`）：开头声明这些判定**没经过
ops-unmatched-diagnose**，要求"实际去查、不要复述机器原判定"，动作链按序编号
并附"不要调换"的说明。混进审核段会让 AI 拿处理审核的眼光看纠正——按既有结论
往下走，这条纠正就白提了。

**投递失败不回滚**：批次留库（`status=pending`、`delivery_status=failed`），
人工已完成的审核结论不会丢，可 `redispatch` 重投；纠正行也留 `pending`，
随下一批走。失败时**不改 `env_status`**——没送到就不该显示「AI 处理中」，
否则页面会卡在假状态。

**同异常上排队的动作行随批绑定**：老批按审核行组批，但同一条异常上还可能有
新一代的排队动作行（`ops_anomaly_action.state='queued' AND batch_id IS NULL`）。
组批时会把它们一并 `batch_id` 绑到这批、投递时 `queued → running`，回执按
`action_id`/`uuid` 落到动作行。不这样做的话动作行永远 queued，页面「待下发」
卡死：人点了下发也还是待下发。三处出口都要同步：建批绑定（上文）、投递推进
（本节）、取消/超时回收时退回 `queued` 并解绑（6.7）。

「这条动作算不算待下发」的判据**只有一条**：动作行 `state='queued' AND batch_id IS NULL`。
前端计数与 `POST …/batches-v2` 的选择必须用同一个判据——任一侧多叠加条件，
就会出现"前端说没有待下发、后端却取走了这条"，两边对不上。

**前端批次进度栏的展示规则**（`testclaw-detail.js` `tcRenderBatchHistory`）：

- 常驻位只放**还没结束**的批（`processing`，或 `pending` 且投递失败待重投）。
- 跑完的批（`completed` / `partial_failed` / `cancelled`）**不再常驻**，收进
  「历次下发（N）」弹窗，默认收起。以前无论状态都把最近一批钉在操作栏，
  跑完之后「批次 已完成 3/3」一直挂着，人分不清是"上一批跑完了"还是
  "这一批还在动"；下一批下发时又被直接顶替，前一批的成败就再也看不到。
- 有进行中的同时有历史 → 进行中那条 + 「历次下发」入口并存。

### 6.4 查批次详情
```
GET /api/testclaw/batches/:id
```
返回 `{ batch, items, corrections, actions }`。`items` 每条含 `processing_state`、
`result_summary`（经验 markdown / issue 草稿 / 重查说明，页面直接预览）、
`process_error`。`corrections` 是单独一路——纠正没有裁决/处置路径，有的是
`verdict_snapshot`、`next_action`，字段与审核行不同，不硬套成同一张表。

`actions` 是这一批实际下发的动作，供页面「历次下发 → 详情」回答“下发了什么、
失败的是哪条”：每条含 `anomaly_id`（问题唯一 ID）、`description`、`action`、
`state`、`note`（下发时的人工补充说明）、`error`（失败原因）、
`diverged` / `diverged_reason`（结论不符原因）、`artifact_id`、时间戳。

### 6.5 动作回执（执行机调用）
```
POST {dfx_ops_console_base_url}/api/testclaw/batches/:id/receipt
{ "envelope": { "version": 2, "receipt_id": "uuid", "item": { "anomaly_id": 231 },
                "kind": "issue", "outcome": "ok" },
  "payload": { "title": "...", "body_md": "...", "repo": { "project": "dfx" } } }
```

**平台会把完整 URL 和批次号写进下发的提示词**（`【回执方式】` 段），
执行机照抄即可，不要自己拼。这条不是可选项——现场出过执行机自行构造
`/api/testclaw/actions/result`（该路由不存在，404）而把整轮回执丢掉的事故。
提示词里同时写明「不要自己拼」和四个 `kind` 的必填字段。

为什么必须由平台给：执行机不知道平台在哪。技能 `ops-review-process` 的
`SKILL.md` 里也把地址写死为 `http://example.internal`（不再是占位符）。地址取配置
`shenma.yaml` → `dfx_ops_console_base_url`（同为 `http://example.internal`）；未配置时提示词退回占位符写法
（不拼半截 URL——只有路径没有 host 的地址失败起来更难查）。

定位字段三选一：`source_item_key` / `source_uuid` / `anomaly_id`。
（历史数据里 251 条异常只有 50 条带 `source_item_key`，所以必须留兜底。）
提示词只列**真有值**的标识，并把 `anomaly_id` 写全——很多异常的
`source_uuid` / `source_item_key` 是 NULL，写成"任一即可"会让执行机拿空值去试。

回执分**信封**（`envelope`）和**内容**（`payload`）两层。信封通用且稳定，
内容按 `kind` 变化——这样加一种产物不用动校验和写库的形状。

`kind` = **产出了什么**，`outcome` = **干成没有**，两者正交：

| `kind` | 含义 | payload 主字段 |
|---|---|---|
| `issue` | issue 草稿 | `title` / `body_md` / `labels[]` / `repo` |
| `experience_draft` | 经验草稿 | `title` / `body_md` |
| `diagnosis` | 重查结论 | `disposition` / `verdict?` / `evidence[]` / `summary` / `issue_draft?` / `experience_draft?` |
| `no_output` | 查完了，不需要产物 | `summary` |
| `error` | 干失败了 | `error` / `stage` |

| `outcome` | 含义 |
|---|---|
| `ok` | 做完了 |
| `partial` | 动作链只走了一部分（`payload.summary` 写清停在哪一步） |
| `skipped` | 判断这条不需要做（**必须给 `payload.summary` 说理由**） |
| `error` | 做失败了（**必须给 `payload.error`**） |

**`failed` 不再是 `kind`。** 原文把"失败"当成一种内容类型，导致
「issue 生成失败」既不是 issue 也不是 failed；现在报 `kind=issue, outcome=error`。
同理 `close_as_invalid` 以前只能塞进 `rediagnosed`，现在是 `kind=no_output`。

**幂等**：同一条 `envelope.receipt_id` 重发不会建第二份产物（`uk_receipt`），
审核行覆盖 `result_summary`，不新增记录、不重复计数。

**`diverged`**：人要求 `change_disposition → non_product_issue`，执行机查完得出
`product_issue`——**不拒收**（丢回执更糟），而是 `diverged: true` +
`diverged_reason`。**结论不符不是下发失败**：动作按产物照常落
`diagnosed` / `*_draft_ready`，批次按 done 计、照常 `completed`，不会因为
结论不同就变成 `partial_failed`；失败只保留“没下发到会话”和“会话一直没回执”。
差异写进审核行的 `diverged` / `diverged_reason`，并把审核行退回 `pending`，
人在正常审核界面里裁决（可直接接受 AI 结论、驳回或提交草稿），
而不是只能“选动作重新下发”。人重新裁决后这两个字段清空。
不给理由会被 400 拒（`DIVERGED_WITHOUT_REASON`）：半条信号没法裁决。
`diverged=false` 时 `diverged_reason` 可省。

**`acted[]`**：实际走了哪几步，供人核「我要的 3 步，它走了几步」。
与 `diverged` 分开——**动作走对了结论也可能不一致**。

### 6.5.1 回执的字段契约（执行机侧必须遵守）

| 字段 | 要求 |
|---|---|
| `envelope.version` | 2 |
| `envelope.receipt_id` | 建议（uuid，用于幂等） |
| `envelope.item` | `action_id` / `anomaly_id` / `source_item_key` / `source_uuid` 至少一个。**有 `source_uuid` 就优先带**；老数据没有时用 `anomaly_id` / `source_item_key` 兜底，值必须与提示词异常行一致，不要自己拼 |
| `envelope.item.action_id` | **v2 批次首选定位方式**。同一条异常可能两轮都是 `diagnose`（同名不同 id），同批也可能两条 `diagnose`——只有 `action_id` 唯一。必须是正整数，否则 `BAD_ACTION_ID` |
| `envelope.kind` | 必须是上表五值之一 |
| `envelope.outcome` | 必须是四值之一 |
| `envelope.diverged` | 布尔；true 时必须给 `diverged_reason` |
| `envelope.acted[]` | 可选，超过 32 条只留前 32 |

`payload` 按 `kind` 校验（缺了 400）：

| `kind` | 必填 | 约束 |
|---|---|---|
| `issue` | `title`、`body_md` | `title≤200`、`body_md≤40KB`；`repo.project` 必须命中服务端白名单 |
| `experience_draft` | `title`、`body_md` | 同上长度限制 |
| `diagnosis` | `disposition` | `disposition ∈ {product_issue, non_product_issue, undetermined}`；`verdict` 若给必须是 `suspected_bug`/`known_non_bug`；`issue_draft` / `experience_draft` 若给，形状同对应 `kind` 的 payload |
| `no_output` | `summary` | `summary≤2000` |
| `error` | `error` | `error≤500`；`stage ∈ {collect, render, submit, unknown}` |

`outcome=skipped` 且缺 `summary` → `SKIPPED_WITHOUT_REASON`（先于其它校验报）。
`kind=error` 配 `outcome=ok` 自相矛盾 → `BAD_OUTCOME_FOR_ERROR`。

**404 `REVIEW_NOT_FOUND` 是终止信号，不是可重试错误。** 它表示平台已按超时
结束/回收了该批、动作行已解绑，继续重发永远不会成功。执行机应停止重试、
不要重复执行动作，把已产出的 `issue_url`/附件和 404 原文写在会话最后交人工处理。
幂等重发只适用于**还没收到 404** 的场景。

**`repo` 只保留 `baseUrl` / `project`。** 回执里塞的 `token` / `password` 一律丢弃——
凭据只由服务端按仓库地址从 `credential_store` 取，绝不采信执行机送来的地址或凭据。

**`diagnosis` 回执可以一对多带草稿。** 诊断技能在给出定性的同时就要给出对应草稿
（这是诊断的产出物，不是额外步骤），所以一次重查回执可能同时带
`payload.issue_draft` 和 `payload.experience_draft`。平台按 `artifactKindsOf`
展开成多份产物，分别落 `ops_anomaly_artifact` 并分别回填 `action_id`：

| 定性 | 必须 | 可选 | 平台处理 |
|---|---|---|---|
| `product_issue` | `issue_draft` | `experience_draft` | 两稿都留 |
| `non_product_issue` | `experience_draft` | `issue_draft`（结论与人工要求不一致时的备选） | 有就留 |
| `undetermined` | `issue_draft` | — | 必留（人工审核后提交排查），`experience_draft` 不收 |

**无法定性也必须给 issue 草稿**：没结论就什么都不给，人只能反复“重新下发”，
条目会一直卡住；草稿里注明“定性未定、待人工确认”，由人审核后决定是否提交。
平台只看**有无**，不校验草稿质量（合不合格由人判断）。定性→草稿的分叉在技能侧
`validate_diagnosis.py` 里已硬校验，这里是防御第二道。

**已提交的动作不再产草稿。** 回执按 `action_id` 落到动作行时，平台先看这个动作
有没有真把事情做完：

| 动作 | 回执里带 `issue_url` / `experience_id` | 产物 |
|---|---|---|
| `submit_issue` / `submit_exp` | 是 → 已交出去 | **不建草稿**；动作落 `issue_valid` / `exp_submitted`，`lifecycle.close()` 记链接并闭环 |
| `revise_then_submit_*`（`review_before_submit=0`） | 是 | 同上 |
| `revise_then_submit_*`（`review_before_submit=1`） | 是 | 同 `submit_*`：已提交收口，不建草稿 |
| `revise_then_submit_*`（`review_before_submit=1`） | 否（只回正文） | 建草稿，落 `*_draft_ready` 等人复核 |
| `gen_issue_draft` / `gen_exp_draft` | 否 | 建草稿 |
| `diagnose` / `change_disposition` | — | 按定性建草稿 |

`revise_then_submit_*` 落 `*_draft_ready` 时，回执必填字段是
`title + body_md`（草稿正文），**不是** `issue_url` / `experience_id`；
落 `*_submitted` / `issue_valid` 时才要求提交凭据。必填字段按目标状态定，
不按动作名一刀切。此前校验一律要求提交凭据，勾了复核的执行机交草稿会被判
`INCOMPLETE_PAYLOAD`，只能直接提交，复核形同虚设（anomaly 67481）。

反过来的冲突也留痕：`gen_*_draft` 回执却带了提交凭据 → 草稿照建，但把
`「动作 X 不提交，回执里却带了提交凭据」` 写进动作行 `error_text` 并记日志。
勾了 `review_before_submit=1` 却收到已提交回执，同样按已提交收口但把
`执行机跳过了「提交前再复核」` 写进 `error_text`，便于追责和统计。

历史事故：执行机按 `submit_issue` 真建了 GitLab issue 并回报，平台又把这份回执
建成 `proposed` 草稿，页面同屏出现「已提交」和「提交」两个入口，异常永远停在
`needs_decision`（anomaly 271）。

**草稿不自动提交**：`issue` / `experience_draft` 落 `ops_anomaly_artifact`，
`status='proposed'`，等人在页面上点「直接提交」/「修改后提交」（下发执行机），
或应急用平台直连 GitLab 的灰色回退入口。同一条异常、同一种 kind 只保留
**最新一份** `proposed`——重新诊断带出新草稿时，旧的 `proposed` 自动置 `discarded`
（`retireOlderDrafts`），页面上不会同时挂两张同类卡。`submitted`/`published`
的历史不受影响。

### 6.5.2 老格式兼容（过渡期）

没有 `envelope` 键的回执走老路径：按 `kind` 映射成新结构的等价物
（`issue`/`experience_draft` → `payload.body_md`；`rediagnosed` → `diagnosis`；
`failed` → `kind=error, outcome=error`）。

老格式**不建 artifact**：正文只有 `body_md`、没有 `title`/`repo`，建出来也提交不了，
页面上就是个点了会报错的按钮。这类回执只进 `result_summary`，
页面给「手动整理成 issue」的兜底。**这是过渡期，不是终态。**

执行机侧实现在技能 `ops-review-process`（见 skills-dev）。

### 6.5.3 异常产物（artifact）接口

```
GET   /api/testclaw/anomalies/:id/artifacts   一条异常的全部产物
PATCH /api/testclaw/artifacts/:id             人直接改草稿（proposed 的 title / body_md；issue 另可改 labels / repo）
POST  /api/testclaw/artifacts/:id/submit      平台直连 GitLab 提交（应急回退，人工、不可逆）
POST  /api/testclaw/artifacts/:id/adopt       平台直连经验库采纳（应急回退，人工）
POST  /api/testclaw/artifacts/:id/discard     丢弃（留着行做审计）
```

产物状态机：`proposed → submitted | published | discarded`，提交失败落 `failed`（可重试，
保留 payload）。**只有 `proposed` 与 `failed` 能被提交、修改或丢弃**——`failed` 是提交失败的
中间态，允许人在失败后修复再重试；已提交的不能丢弃（`ALREADY_OUT`），已丢弃的不能再提交（`DISCARDED`）。
页面把 `failed` 草稿单独渲染在「提交失败草稿（已保留，可重试）》，显示失败原因并提供逐条重试/手动编辑入口。

**标准流程是下发执行机，不是平台直连。** `submit` / `adopt` 这两个路由是应急回退：
执行机不可用时，人需在页面二次确认后才用。正常路径是右栏「直接提交 issue」/
「修改后提交 issue」等动作下发执行机，回执再回来落 artifact 状态。

`PATCH` 只接受 `title` / `body_md`，且只对 `status='proposed'` 或 `status='failed'` 生效；
`kind` / `status` / `external_url` 一律不接受（否则人能把产物改成任意状态）。
请求体（全部可选，至少给一个）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `title` | string | issue / 经验标题 |
| `body_md` | string | 正文 Markdown |
| `labels` | string[] | **仅 issue**。空数组表示清空；入库前去空、去重 |
| `repo` | string | **仅 issue**。仓库 `project`（必须是 `gitlab.yaml issue_repos` 里的值）；空字符串表示回默认仓库（删掉 `payload.repo`） |

`experience` 草稿带了 `labels` / `repo` → `409 WRONG_KIND`。非 `proposed` / `failed` → `409 NOT_PROPOSED`；
无字段可改 → `400 NOTHING_TO_UPDATE`；字段类型不对 → `400 BAD_TITLE` / `BAD_BODY` /
`BAD_LABELS` / `BAD_REPO`；不存在 → `404 NOT_FOUND`。
仓库白名单在提交时（`submit`）再校验一次，这里只保证形状。
人改草稿后**直接进入提交**（人改的就是最终稿，不再走 AI 复核）；
要走 AI 改则用右栏「修改后提交」，两者互斥不并存。

成功响应体除 `{success:true, id, payload}` 外，另带
`inflight_submit`（boolean）：这条异常还有**已入批、未回执**（`queued` / `running`）的
提交类动作时为 `true`。此时人刚改的内容不在已发出的提示词里，执行机仍按旧稿提交——
前端据此提示"需要重新下发才会用新稿"，而不是直接报"已保存"。

`submit` 的失败码：`WRONG_KIND`（不是 issue）、`INCOMPLETE_PAYLOAD`（缺 title/body_md）、
`REPO_NOT_ALLOWED`（仓库不在白名单，一个字都不提交）、`NO_CREDENTIAL`（取不到 token）、
`SUBMIT_FAILED`（GitLab 抛错或没回地址，产物落 `failed`）。

提交成功 → `artifact.status='submitted'`、写 `external_url`，然后走
`lifecycle.close(reason='issue_filed')`：`anomaly.issue_url` + `lifecycle_state='done'`。
**不闭环就是假完成**——产物出去了、异常还挂在 `needs_decision`。

`submit` 成功响应在 `{success:true, ...}` 之外还带 `direct_action_id`（直接提交同步结算出的
`submit_issue`/`issue_valid` 动作 id，已存在为 `null`）与 `review_sync`（来源待审核行被同步
置为 `approved` 的裁决结果）：直接提交 issue 后动作与审核行同步结算，异常不再卡在待审核。

### 6.5.4 经验产物的出口：采纳 → 发布 → 闭环

`adopt` **只建草稿**（`anomaly_experience_draft`，`status='draft'`），
artifact 落 `submitted` + `external_url='draft:<id>'`。后续 render → review →
publish 走经验库已有的那条流水线——**发布是不可逆的，闸门在那边，这里没有**。

采纳失败码：`WRONG_KIND`（不是经验）、`NOT_ADOPTABLE`（已丢弃/已采纳/已发布；
重复采纳会生成第二份草稿）、`INCOMPLETE_PAYLOAD`（缺 title/body_md）、
`ANOMALY_NOT_FOUND`、`ADOPT_FAILED`。

**闭环发生在这里**：`publish` 路由只建 `ops_ai_action`（`status='publishing'`），
真正发布由外部 worker 领取执行，结果回报到 `POST /api/testclaw/actions/:id/result`。
`applySuccess` 处理 `publish_*` 时（`experience_draft.js`）：

1. 从 `result.experience_id`（没有则退回 `published_experience_id`）取真实经验 id；
2. 把该异常的 experience artifact 推到 `published`、`external_url=<经验 id>`；
3. `lifecycle.close(reason='experience_published', experienceId)` →
   `anomaly.experience_id` + `lifecycle_state='done'`。

**没有 `experience_id` 就不闭环**——`close` 会以 `NO_EVIDENCE` 拒，
这是有意的：无法指认的经验等于"我以为发布了"。
闭环阶段抛异常也只是记日志、**不回滚**：经验真的进仓库了，
回滚只会让 worker 重试一次真实的重复发布。

### 6.6 收尾
```
POST /api/testclaw/batches/:id/finalize
```
逐条回执会自动把批次算完，这条用于执行机明确宣告结束。
全部有结论 → `completed`（无失败）/ `partial_failed`（有失败），同时把
`env_status` 从 `ai_processing` 改回 `completed`。

### 6.7 重投
```
POST /api/testclaw/batches/:id/redispatch
POST /api/testclaw/batches/:id/cancel         取消批次（可带 reason）
POST /api/testclaw/batches/:id/release        把没跑完的条目放回待处理
```
- `redispatch`：投递失败后重投；只能对 `pending` 批次操作。
- `cancel`：把批置 `cancelled`，**未回执**的条目解绑 `batch_id` 退回 `pending`，
  已有结论的条目原样保留；`env_status` 回 `completed`。已终结的批 →
  `ALREADY_TERMINAL`。取消原因写 `delivery_error`（批次表没有独立备注列）。
- `release`：批次已终结但行还挂着 `batch_id` 时的出口——`batch_id` 非空
  进不了新批（建批要求 `batch_id IS NULL`）。释放**保留** `approved`/`rejected`
  与动作链：人要再跑一次，不是重审一遍。还在跑的批 → `BATCH_RUNNING`
  （否则会出现"行在新批、旧批还在等它回执"）。

### 6.7.1 批次超时回收（自动）

`server.js` 的定时任务每分钟跑 `reclaimStale(pool)`。超时**不再只看
`dispatched_at`**：采 core、传附件这类动作可能跑一个多小时，固定 30 分钟会把
仍在处理的任务误判成失联，后续回执还会因为动作行被解绑而永远 404。

判定分四步（阈值都可用环境变量覆盖）：

1. 下发满 `OPS_BATCH_PROBE_MINUTES`（默认 5）分钟后开始探测会话忙闲；
2. 会话 `active` → 还在处理，**不回收**，并把空闲计时清零；
3. 会话空闲：空闲满 `OPS_BATCH_IDLE_NUDGE_MINUTES`（默认 5）分钟仍无回执 →
   往同一会话补一句「催回执」（只催回执，不重发任务，避免重复造 issue/草稿），
   记 `nudged_at`；空闲满 `OPS_BATCH_IDLE_TIMEOUT_MINUTES`（默认 10）分钟 →
   才按超时回收；
4. 探测不到会话状态（无 thread / 无 runtime / 无 token / 设备不可达）→
   等满 `OPS_BATCH_STALE_MINUTES`（默认 30）分钟按原规则兜底回收，网络抖一下
   不会误杀。

`idle_since` / `nudged_at` 落 `ops_review_batch`；收到任何合法回执都会清空这
两个字段（回执即"会话在汇报"）。回收动作本身不变：未回执行 → `failed`
（`process_error` 写原因）→ 同批绑定的动作行置 `failed` 并解绑
（否则动作行挂着一个终结批的 `batch_id`，既不在「待下发」也不会再被任何回执
settle，人就彻底看不见它）→ `recomputeBatch`（批落 `partial_failed`）→
`env_status='completed'` → 批内异常逐个 `syncLifecycle`（从 `dispatched`
退回 `needs_decision`）。已落终态（如 `issue_valid`）的动作行不动，避免把人
已提交的产物退回队列。

三条纪律：

1. **只改状态，不自动重发。** 重发会再造一份 issue/经验草稿，必须人来点。
2. **用平台的 `dispatched_at`，不用执行机回的 `started_at`。** 执行机时钟不可信，
   一台钟慢一小时的机器会把批次永远钉在"处理中"。
3. **全都回执了只是没重算的批不算超时。** 那是另一个 bug，不该被超时逻辑掩盖。
4. **`busy` 不等于失联。** 会话还在跑就不回收；催办也只补一句"回执"，绝不
   重发任务。探测不到状态才退回时间阈值。

没有这一步时，执行机一断，这条结果就永远停在 `env_status='ai_processing'`：
`recomputeBatch` 只在批完成时清它，页面既不结束也不报错。

### 6.7.2 `not_required` 不计入批次分母

`processing_state='not_required'` 是"这条不需要做"（人 dismiss 的纠正、
执行机报 `outcome=skipped`），不是"还没做完"。`recomputeBatch` 把它排除在
`total` 之外——算进分母的话，批永远收不了尾。

### 6.8 已处理不再重审

`ensureReviewRow` 建待审记录前多查一道：该异常已有 `processing_state='done'`
的审核行 → 返回 `skipped: 'already_processed'`，不入队。

报告可能重推（内容修订、执行机重跑），异常会带着趋向上来第二次。没有这道判断，
人前一天审完、AI 也处理完的条目，第二天又被要求重审一遍。
**只看 done**：`failed` 的仍要重新排队（上次没处理成，得再看一眼）。

---

## 七、异常纠正（给未诊断的结论补做诊断）

平台两条处理路径，覆盖的异常**不重叠**：

| 路径 | verdict | 含义 |
|---|---|---|
| 审核（§五） | `pending` **且有定性趋向、审核未完结** | `ops-unmatched-diagnose` **跑过了**，定不了性，正等人工裁决 |
| 纠正（本节） | `suspected_bug` / `known_non_bug` / `known_bug` / `manual_processing`；**`pending` 但无定性趋向**；**审核已完结的任何结论** | 见下 |

为什么后者需要纠正：这些结论看的是"经验库里有没有类似案例"，不是"这台机器
现在到底怎么了"。一条 `known_non_bug` 可能只是两条弱经验压过了现场证据。
而诊断层压根没看过它们——`select_candidates.py` 对 `not_bug` + 门通过、
`known_issue_linked` 无新矛盾的情形直接跳过，不产生 `diagnose` 结果。

**分界线是"进没进过诊断层"，不是 verdict 的字面值**。`pending` 有两种来源，
长得一样但性质相反：

- **有定性趋向** → 诊断层跑过、明确判了"定不了性"。
- **没有定性趋向** → 经验匹配挑不出结论就直接落成"待确认"，现场一次都没查过
  → 与上面四种同类，**可以纠正**。这类在真实数据里不少（本机 debug 库有 35 条），
  以前在页面上既不能审核也不能纠正，等于卡死。

用 `disposition` 是否有值区分这两类：诊断层定不了性时会写下趋向快照，
哪怕值是 `undetermined`——那是"我判过了，就是定不了"。空串按无趋向处理。

**审核已完结的也放开纠正。** 完结口径：
`status ∈ {approved, rejected}` 且 `processing_state ∈ {not_required, done}`。
理由是裁决时看的证据可能后来不成立了，而"完结"只说明流程走完了，不等于结论对。

不放开的三类（都不算"有结论"）：

| 情形 | 为什么不放开 |
|---|---|
| 审核 `pending` | 正在等人裁决，此时提纠正会绕开正在进行的审核 |
| `processing_state = failed` | 那轮后续动作没落地，结论还没成型，提纠正会和它抢同一件事 |
| `status = superseded` | 被取代不是"有结论"，是"这一版不用管了" |

所以唯一仍被 `NOT_CORRECTABLE_PENDING` 挡住的，是"`pending` + 有趋向 +
**审核正在进行**"这一种。

**注意"没有审核行"不等于"审核未完结"。** 没有审核行意味着没人能裁决，
这时拦住纠正会把异常锁死（审核说"去纠正"、纠正说"先去审核"，两条路互指）。
因此无审核行时**允许纠正**；重查得出的结论会自动回流成一条待裁决审核行，
详见 §8.5。

所以纠正的产物**不是"改判定"**，是**补做一次现场诊断**。链路与驳回一致：
**人给指示 → 攒进待下发 → 随批次下达 → 执行机采证重查 → `kind=diagnosis` 回执
→ 写回异常本身**。

可纠正范围见 `anomaly_correction.js` 的 `CORRECTABLE_VERDICTS`（那四种），
`pending` 的两分支由 disposition 判断，前端 `tcCanCorrect()` 与后端逻辑一一对应，
两边不一致会出现"按钮能点但 409"或"该能点却没按钮"。

### 8.1 为什么单开一张表

`ops_anomaly_review` 的语义是「AI 给了趋向、等人裁决是否成立」，状态机是
`pending/approved/rejected/superseded`。纠正的语义是「机器已经定了、人不同意」，
起点、状态机、列表口径都不同。混进来会让「待审队列」和「待纠错」互相污染，
也会让 `already_processed` 判断出现歧义。所以用 `ops_anomaly_correction`。

**但两者可以进同一个批次**：批次是"这一轮要发给执行机的活"，不是一张表。
纠正行加 `batch_id` 就能和审核行混装，投递时合成一份提示词、分节措辞，
回执侧共用一套定位逻辑。这是"纠正也走批量下发"的落点，不用把行搬进审核表。

### 8.2 动作清单
```
GET /api/testclaw/actions
```
返回 `next_action` 词表（`{key, label, need}`）与 `verdict` 合法取值。
后端出，**前端不另抄一份**。

### 8.3 提纠正
```
POST /api/testclaw/results/:resultId/anomalies/:anomalyId/corrections
{
  "reason": "只有两条弱经验就判了非 bug，漏看了 coredump",
  "action": "change_verdict",
  "action_note": "重点看 /var/crash",
  "target_verdict": "suspected_bug"
}
```

| 字段 | 说明 |
|---|---|
| `reason` | 人认为哪里不对（必填，会一并交给 AI） |
| `action` | 下一步动作（必填，同 §五 词表）。**可为数组，按顺序执行**：`["recollect_log","recheck"]` |
| `action_note` | 补充说明 |
| `target_disposition` / `target_verdict` | 动作需要目标值时必填。`target_verdict` 用报告侧字面 `suspected_bug`/`known_non_bug` |
| `dispatch` | **默认 `false`：只建单、不下达**，与审核一致。传 `true` 才会建完立即投 |

- verdict 是 `pending` **且有定性趋向、审核正在进行中**（存在 pending 审核行）
  → 409 `NOT_CORRECTABLE_PENDING`（该先在审核里裁决）。
  `pending` 无趋向、无审核行、或审核已完结的，都可以纠正
- verdict 不在 `CORRECTABLE_VERDICTS` → 409 `NOT_CORRECTABLE_VERDICT`
- 动作非法 → 400 `BAD_ACTION`；缺目标值 → 400 `NO_TARGET_*`
- 异常不存在 / 不是当前版本 → 404 `ANOMALY_NOT_FOUND`
- 同一异常已有 `pending`/`dispatched` 的纠正 → 409 `ALREADY_CORRECTING`
  （人点两下不该派两次活；已结案的不挡）

**默认不下达，纠正随批次一起走。** 建单后纠正停在 `pending`，等页面点
「🚀 下发整批处理」时**与同环境已裁决的审核条目混装成一批**，一份提示词一次投出去
（见 §6.4 `correction_ids`）。此前 `dispatch` 默认 `true`（建完立即投），结果是审完
15 条投一次、纠正 3 条要投三次，同一个会话里挤进好几个回合。

响应默认不带 `delivery`：

```json
{ "success": true,
  "correction": { "id": 4, "anomaly_id": 231, "status": "pending" },
  "delivery": null }
```

显式传 `dispatch: true` 时才会当场投，响应形态与批次下发一致
（`delivery.status` 为 `delivered` / `failed`）；投递失败不改状态，纠正留
`pending`、记 `delivery_status=failed`，仍可随下一批下发。

### 8.4 重投 / 撤回
```
POST /api/testclaw/corrections/:id/dispatch    // 投递失败后重投
POST /api/testclaw/corrections/:id/dismiss     // 人收回这条指示
```

只有 `pending` 的纠正能重投；`resolved`/`dismissed` 不能再撤回
（→ 409 `ALREADY_CLOSED`）。

### 8.5 查纠正
```
GET /api/testclaw/results/:resultId/corrections
GET /api/testclaw/results/:resultId/corrections/pending   // 只列待下达（页面计数用）
```
第一条返回该结果全部纠正记录（新在前），页面据此在异常行上标 `✋已下达 / 已纠正`。
第二条只返回 `status='pending'` 且未入批的纠正，页面把它与审核的"待下发"合在
同一个数字里显示——纠正不再有独立的下达入口，人看到的就是"这一批要发几条"。

### 8.6 回执
纠正现在**也挂在批次上**（建批时写 `batch_id`、随批下达），但执行机回执时
**不需要区分**：仍发到 `POST /api/testclaw/batches/:id/receipt`。
平台在批次里找不到审核行时，
按 `(result_id, anomaly_id)` 兜底找 `dispatched` 的纠正。

回执要求与 §6.5.1 **完全一致**——同一个 `receipt_envelope.normalize()`，
纠正侧不再自己解一遍。纠正场景额外看重：

| 情况 | 要求 |
|---|---|
| 动作是「改机器判定」 | `payload` 里带 `verdict`（`suspected_bug`/`known_non_bug`），否则页面还显示原判定，等于没纠正 |
| 结论是「查完没问题」 | `kind=diagnosis` + `payload.disposition`（机器原趋向可以不变），不必硬改判定 |
| 顺手产出了 issue / 经验草稿 | `kind=issue` / `kind=experience_draft`，payload 带 `title`+`body_md`——**纠正路径同样建 artifact**，页面上有提交按钮 |
| `kind=error, outcome=error` | 退回 `pending`，**可重投**（不能卡在 dispatched），原判定不动 |

`payload.disposition` 是 `diagnosis` 的必填项（见 §6.5.1），所以纠正回执总会带一个
趋向值：写回的规矩是**给了什么写什么**，不做"保留旧值"的隐式处理。

老格式（无 `envelope`）的 `rediagnosed` 仍能收：映射成
`{kind:'diagnosis', outcome:'ok', payload:{disposition:new_disposition, verdict:new_verdict, evidence}}`，
但不建 artifact（老格式没有 title/repo，建了也提交不了）。
回执里没带定位字段时，平台用 URL 上的 `correctionId` 补齐——定位信息本来就在这行上。

### 8.7 纠正状态

| status | 中文 | 含义 |
|---|---|---|
| `pending` | 待下达 | 已建单，**等随批次一起送出**（页面上的主要停留态） |
| `dispatched` | 已下达 | 已随批次送出，等回执 |
| `resolved` | 已重查 | 回执已到，结论已写回异常（**只表示查完了，不表示异常结束**） |
| `dismissed` | 已撤回 | 人收回（`pending` / `dispatched` 都能撤） |

`pending` 与 `dispatched` 都能撤回。撤回一条已随批次送出的纠正时，
平台会重算该批次的进度——否则那条永远停在 `processing`，批次收不了尾。
`batch_id` 保留不置空（留痕：这条曾经在本批里）。

**`dispatched` 且 `batch_id IS NULL` 是历史遗留**（早先"点了就单条投"）。
这类消息里没有批次号，执行机回执时无批次可指，只能猜地址（实测拼出
`/api/testclaw/actions/result`，404）。补救接口：

```
POST /api/testclaw/corrections/:id/requeue
```
把它拉回 `pending` + `delivery_status='failed'`（标 failed 而非清空：
投递确实没成功），之后随下一批重发、带上正确的回执地址。
已挂批的不许拉回（`IN_BATCH`，会和本批抢同一件事）；已结案的给 `BAD_STATUS`。
页面在纠正区块里对这类记录显示「拉回待下达后重发」。

### 8.8 重查结论回流成待裁决记录

纠正**不是**第二条独立流程，它的结论必须回到审核这条唯一的裁决线上：

```
纠正回执 payload.disposition / payload.verdict 有值
  → 自动建一条 ops_anomaly_review（status=pending）
  → prompt_used 注明「这条结论来自人工纠正 #N 后的重新排查」
  → lifecycle 从 needs_decision 变成 reviewing，页面出现「通过 / 驳回」
```

为什么必须回流：纠正只有入口没有出口——纠正完这条异常既不能进审核
（没有审核行），也不能再纠正（旧规则认为"审核未完结"），页面上一个能点的
下一步都没有。回流之后两条路都通：通过按趋向出 issue，驳回再查一轮。

细节：

- **幂等**：已有 `pending` 审核行就不重复建；
- **允许重开**：旧审核行若已 `done`，先置 `not_required` 再建——
  重查带回来的是新证据，正需要再裁一次（`already_processed` 是为
  "报告重推防重复审批"设的，此处语义相反）；
- **不建情形**：回执没有 disposition/verdict（如 `kind=no_output` 且只有 summary），
  没有新趋向可裁；
- 建审核行失败只记日志，**不影响回执本身**——纠正已经查完了，
  写不出审核行是后续问题。

### 8.9 `no_output` + `non_product_issue` 直接闭环

"查完了，不是问题"是合法终局。回执 `outcome=ok`、`kind=no_output` 且
`payload.disposition=non_product_issue` 时，平台直接
`lifecycle.close(reason='invalid')`：

| 回执 | 结果 |
|---|---|
| `no_output` + `non_product_issue` | `lifecycle_state=done`、`done_reason=invalid` |
| `no_output` + `undetermined` | 仍 `needs_decision`（查不出结论不能算闭环） |
| `no_output` + `product_issue` | 仍 `needs_decision`（该提 issue 才能闭环） |

---

## 八、状态流转

| env_status | 中文 | 含义 |
|---|---|---|
| `pending` | 🔵 查询中 | 已下发巡检，等待报告推送 |
| `completed` | ✅ 已完成 | 报告已推送回来 |
| `failed` | ❌ 失败 | 巡检执行失败或 AI 发送失败 |
| `timeout` | ⏱ 超时 | 系统超时（4 小时未收到回调） |
| `ai_processing` | 🤖 AI 处理中 | 审核批次已下发，执行机正在处理审核结论 |

**流转路径**：
- `POST /api/testclaw/tasks` → pending
- `POST /api/reports/json`（带 task_id 匹配）→ completed
- `PATCH /api/testclaw/tasks/:task_id/status`（失败时）→ failed
- on-read 超时标记（pending 超 4 小时，GET `/api/testclaw/results` 触发）→ timeout
- `POST /api/testclaw/results/:resultId/batches` 投递成功 → ai_processing
- 批次全部回执完成 → completed

`ai_processing` 是审核批次驱动的，报告自身执行时间推不出这个状态，
所以列表/详情页的状态推导**不能覆盖它**。

---

## 九、异常闭环状态（lifecycle_state）

`env_status` 说的是"这次报告跑完没有"，**不是**"这条异常处理完没有"。
一条异常现在散在五处（anomalies / env_status / review / correction / batch），
单看任何一处都答不出"这条到底结束没有"。第九节起用 `testclaw_anomalies.lifecycle_state`
作为**唯一对外状态**，页面/列表/告警只读它；审核行、纠正行、批次降级为过程流水（审计用）。

### 9.1 取值

| lifecycle_state | 中文 | 含义 | 下一步是谁 |
|---|---|---|---|
| `idle` | 待处理 | 机器没给出趋向，等人提纠正或下一轮报告 | 人（或下一轮报告） |
| `reviewing` | 审核中 | 有待裁决的审核行，或纠正还没下发 | 人 |
| `dispatched` | 已下发 | 有批次在本异常的条目上 processing | 执行机 |
| `needs_decision` | 需处理 | 有失败/分歧/部分失败/产物待提交，或"处理完了但没有闭环证据" | 人 |
| `done` | 已闭环 | 有终局结论 | — |

**优先级**（`Service/dfx_platform/lifecycle.js` 的 `derive()`，先命中先返回）：

```
done(有证据) > done(无证据→needs_decision) > 批次在跑 > 失败行 > 分歧
> 批部分失败 > 产物待提交 > 待裁决 > 纠正未完成 > 已处理未闭环 > idle/reviewing
```

`derive()` 是**纯函数**，不查库不写库：同样的输入永远同一个状态，可以单测，
也能回答"为什么这条是这个状态"（返回值里带 `reason`）。

### 9.2 `done` 必须有证据

```js
isClosed(a) = a.lifecycle_state === 'done'
           && (a.issue_url || a.experience_id || a.done_reason ∈ {invalid, duplicate})
```

- 只有 `done` 没有证据 → 对外报 `needs_decision`
  （"标记为已闭环但缺少证据，需要人工确认"），**不**当成 idle 悄悄带过，
  也**不**当成 done 假装完成。
- `done` 只有一条写入路径：`lifecycle.close(pool, id, {reason, issueUrl|experienceId})`。
  写库前校验原因白名单和证据，缺证据直接 `NO_EVIDENCE` 拒绝。
- `lifecycle.sync()` 即使推导出 `done` 也不落库——闭环必须走 `close()`，否则绕过证据校验。

**`done` 只表示"有终局结论"，不表示"没出错"。** 失败/超时/分歧一律 `needs_decision`。
历史上 `env_status` 卡在 `ai_processing`、页面却显示"处理中"，就是假完成的教训。

### 9.2.1 重新打开（`done` → `reviewing`）

`POST /api/testclaw/anomalies/:anomalyId/reopen`

闭环是人对这条的最终判断，但判断可能错——以前没有任何退回的入口，`done` 是单向门。
这条接口把结论退回重审：

```json
// 成功
{ "success": true, "ok": true, "reopenedFrom": "issue_filed",
  "review": { "id": 36, "disposition": "non_product_issue" },
  "stage": "review_pending_diagnosed" }
```

| 情况 | code | HTTP |
|---|---|---|
| 异常不存在 | `NOT_FOUND` | 404 |
| 本来就没闭环（含 `done` 但缺证据的假闭环） | `NOT_CLOSED` | 409 |

**一次要动四处，少一处就会卡住或立刻被打回**（`anomaly_review.reopenAnomaly`）：

1. `lifecycle.reopen` —— `lifecycle_state='reviewing'`、`done_at=NULL`、
   `done_reason` 改成 `reopened`（**保留**上次为什么收口，方便事后查
   "当初是不是当成重复关掉的"）；
2. 该 item 下还活着的动作全部置 `cancelled`。
   **这一条最容易漏**：`item_action.deriveStage` 只看动作表，全部终态就返回 `closed`。
   只清 anomalies 的话，下一次 `refreshStage` 就把页面打回已闭环，人点了等于没点。
   动作行本身保留（审计线索不能丢）；
3. 旧审核行 `processing_state='done'` → `not_required`，状态压成 `superseded`。
   前者是给 `ensureReviewRow` 的 `already_processed` 让路，否则建不出新待审行；
   后者避免同一异常出现两条 pending；
4. `ensureReviewRow` 建新 pending 行 + `syncLifecycle` 落回 `reviewing`。

**已提交的 `issue_url` / `experience_id` 一律保留**：issue 确实建了、经验确实发了，
那是既成事实。重新打开只是说"这一轮的结论要重审"，不是否认提过。要不要关掉那个
issue 是人在 GitLab 那边的事——页面的确认弹窗写明了这一点。

「无需处理」组（`known_bug` / `known_non_bug` / `manual_processing`）本来就不建审核行，
重新打开后也不硬塞：直接落回 `no_review`，人从那儿重新诊断。

### 9.3 谁维护它

不是各处手写 UPDATE，而是每次状态变更后调 `review_batch.syncLifecycle(pool, anomalyId)`：

| 触发点 | 位置 |
|---|---|
| 投递批次成功（行变 processing） | `review_batch.dispatchBatch` 尾部，按批内条目逐个同步 |
| 审核回执 | `review_batch.receiveReceipt` → `recomputeBatch` 之后 |
| 纠正回执 | 同上（兜底路径） |
| 撤回纠正 | `anomaly_correction.dismiss` → `recomputeBatch` 之后 |
| 新建异常 | `report_ingest` 写入初值：有趋向 `reviewing`，否则 `idle` |

批次是**按行上的 `batch_id` 关联**取回来的，不是按 `result_id` 全捞——
同一环境下别的异常的批次会让这条错显示成"执行机处理中"。

同步失败**不影响主流程**（少一个状态字段好过整张回执被吞），但会打 error 日志。

### 9.4 详情接口返回

`GET /api/testclaw/results/:id` 的 `anomalies[]` 每项多两个字段：

```json
{
  "id": 234,
  "lifecycle": { "state": "needs_decision", "reason": "1 条处理失败，需要重新下发", "closed": false },
  "review_next_action": "[\"recollect_log\",\"recheck\"]"
}
```

- `lifecycle.reason` 是给人看的一句话，页面直接显示，不要自己再拼条件。
- `review_next_action` 是**最近一条已裁决**审核行的动作链（原始 JSON 字符串）。
  裁决后详情里原先只剩一句"已驳回"和一段 result_summary，人回头看不知道自己要求过什么。
- `artifacts[]` 是执行机交回的产物（`id` / `kind` / `status` / `payload` / `externalUrl` /
  `errorText` / `assignee` / `repoName`），其中 `repoName` 是 issue 草稿对应仓库的展示短名
  （按 `gitlab.yaml issue_repos` 匹配，未命中回退 `group/name`）。列表接口同样带，方便一次渲染完。

页面（`frontend/src/modules/testclaw-detail/TestclawDetailPage.vue` 及同目录子组件/Model）：
- 表格新增「闭环」列（`tcRenderLifecycleCell`），可排序可筛选；
- 详情弹窗顶部新增闭环状态条（`tcRenderLifecycleBar`），一行说明"结束没有 + 卡在哪"；
- 产物卡片（`tcRenderArtifactCard` / `tcRenderDraftPane`）：展开式详情卡，
  `status='proposed'` 时才出「编辑」。**主操作在右栏裁决区**（下发执行机），
  卡片底部只有一行灰色小字的应急入口（平台直连 GitLab / 经验库），点击前二次确认；
- 闭环面板（`tcRenderClosedPane`）带「↩ 重新打开」，二次确认后调 `reopen`；
- 驳回过的异常显示「上次要求的动作」（`tcRenderRequestedActions`）。

### 9.5 迁移

`database/migrations/20261029_160000_anomaly_lifecycle.sql`：

- 新增 `lifecycle_state`（默认 `idle`）/ `done_reason` / `done_at`；
- `experience_id` **本来就存在**（006 建表时用于经验匹配命中），本迁移不重复添加；
- 索引 `idx_anomalies_lifecycle (result_id, lifecycle_state)`；
- 回填：`is_current=1` 且有 `disposition` 的行 → `reviewing`，其余留 `idle`。
  **处理完但没有 issue_url/experience_id 的行故意不回填成 done**，由页面提示"已处理但未闭环"。

> 踩过的坑：迁移脚本一次发整文件，第一个报错会连同前面语句一起回滚，而 migrate.js 把
> `Duplicate column name` 当成幂等冲突**整份标记已执行**——结果一条列都没加上、锁表却说做完了。
> 所以本迁移每步都先查 `information_schema` 再用 prepared statement 条件执行。

---

更新时间：2026-10-29
