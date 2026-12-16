# 异常生命周期：状态节点、扭转关系、关键输入输出

> 本文**只记录代码现状**，不描述理想态。每条转移都标了 `file:line`，可直接核对。
> 文末第五节列出**已识别的缺口**（死枚举、半截流程、无出口状态、动作链只存不用），
> 那是后续改造的依据，本文档不改变任何行为。
>
> 生成时间：2026-10-29。若代码改动后与本文不符，以代码为准并更新本文。

---

## 一、为什么需要这份文档

同一条"异常"（一条检查项不通过）在平台里有**四个存储位置、五个状态维度**：


| 存储位置 | 表                       | 它回答的问题                           |
| ---------- | -------------------------- | ---------------------------------------- |
| 判定     | `testclaw_anomalies`     | 机器认为这是什么问题？                 |
| 审核     | `ops_anomaly_review`     | 人对机器的判断服不服？                 |
| 纠正     | `ops_anomaly_correction` | 人认为机器判断没依据，要求它重查       |
| 批次     | `ops_review_batch`       | 这一轮要发给执行机的活，发出去了没有？ |

这四张表各自有状态字面值，且**同一维度可能分布在两处**（例如"处理到哪一步"
同时存在于 `ops_anomaly_review.processing_state` 与 `ops_anomaly_correction.processing_state`）。
它们之间没有统一的枚举定义，只靠散落在各 service 里的 `if` 与 SQL `WHERE` 维持一致。

结果是：想知道"这条异常现在到底卡在哪、下一步该谁做什么"，要同时看五个字段，
而**没有一个地方把这些字段的合法组合写下来**。这份文档补的就是这个空洞。

---

## 二、状态节点（按维度）

### 2.1 维度一：判定 `testclaw_anomalies.verdict`

决定"这条异常是如何被定性的"，也就决定了它走哪条主干。


| 取值                | 中文       | 谁写的   | 含义                         |
| --------------------- | ------------ | ---------- | ------------------------------ |
| `suspected_bug`     | 疑似问题   | 报告上报 | 机器倾向是产品问题，证据未足 |
| `known_bug`         | 已知问题   | 报告上报 | 匹配到已知缺陷               |
| `known_non_bug`     | 已知非问题 | 报告上报 | 命中既有经验，确认非产品问题 |
| `manual_processing` | 人工处理   | 报告上报 | 机器主动交给人               |
| `pending`           | 待确认     | 报告上报 | 机器定不了性                 |

写入点：`report_ingest.js:372-410`（报告 upsert）。可被纠正回执改写：
`anomaly_correction.js:375-392`。

配套字段 `disposition` 才是真正的分水岭（见 2.2）。

### 2.2 维度二：趋向 `testclaw_anomalies.disposition`


| 取值                | 中文       | 页面动作            |
| --------------------- | ------------ | --------------------- |
| `product_issue`     | 产品问题   | 提 issue            |
| `non_product_issue` | 非产品问题 | 沉淀经验            |
| `undetermined`      | 待定       | 提 issue 让开发排查 |
| `NULL`              | 没有趋向   | 机器根本没做判断    |

`disposition` 的有无，是"进没进过诊断层"的唯一凭据。这是全系统最重要的一条判定线：

- **有** disposition（哪怕是 `undetermined`）→ 机器判过了，人只能**审核**它
- **没有** disposition → 机器没判，人可以直接**纠正**（要求补查）

判定见 `anomaly_correction.js:123-144`。注意代码用的是"有值"而非"verdict 是 pending"：
`pending` + 空 `disposition` 属于"没判过"，可纠正；`pending` + 有 `disposition`
属于"判过但定不了性"，归审核。两种 `pending` 长得一样、性质相反。

`verdict = pending` 时 `disposition` 四字段为必填，否则报告上报返回 422
`pending_missing_disposition_fields`（`report_ingest.js:119-136`）。

### 2.3 维度三：审核 `ops_anomaly_review`

**`status`（人的裁决）**


| 取值         | 中文     | 写入点                                        |
| -------------- | ---------- | ----------------------------------------------- |
| `pending`    | 待审核   | 建行即 `pending`（`anomaly_review.js:80-84`） |
| `approved`   | 通过     | `anomaly_review.js:167-176`                   |
| `rejected`   | 驳回     | 同上                                          |
| `superseded` | 已被取代 | `anomaly_review.js:307-308`                   |

进入审核的条件只有一个：**该异常有 `disposition`**（`anomaly_review.js:55`）。
不看 verdict 字面值。

**`processing_state`（下发后的处理进度）**


| 取值           | 中文     | 写入点                                    |
| ---------------- | ---------- | ------------------------------------------- |
| `not_required` | 无需处理 | 仅迁移回填默认值                          |
| `pending`      | 待下发   | 入批时（`review_batch.js:288-291`）       |
| `processing`   | 处理中   | 批次投递成功（`review_batch.js:374-376`） |
| `done`         | 已处理   | 回执（`review_batch.js:466-471`）         |
| `failed`       | 处理失败 | 回执（同上）                              |

`done` 是终态中最硬的一个：写入后该行**永不再进待审队列**，也永不再下发
（`anomaly_review.js:73-78`、`review_batch.js:214-218`）。`failed` 不是终态，
可重新排队（`anomaly_review.js:72` 注释、API 默认筛选含 `failed`）。

**`delivery_status`（裁决指令有没有送出去）**：`NULL` / `delivered` / `failed`，
写入点 `anomaly_review.js:272-277`。这是**审核自己的投递**，与批次投递是两个阶段。

### 2.4 维度四：纠正 `ops_anomaly_correction`


| `status`     | 中文   | 写入点                                                                                     |
| -------------- | -------- | -------------------------------------------------------------------------------------------- |
| `pending`    | 待下达 | 建单（`anomaly_correction.js:158-168`）、requeue（`:429-434`）、回执失败回退（`:364-370`） |
| `dispatched` | 已下达 | 单条投（`:329-334`）、随批投（`review_batch.js:366-373`）                                  |
| `resolved`   | 已纠正 | 回执（`:364-370`）                                                                         |
| `dismissed`  | 已撤回 | 人撤回（`:459-462`）                                                                       |

`processing_state` 取值集合同审核：`pending/processing/done/failed/not_required`。

`resolved` 与 `dismissed` 都是终态，`requeue` 与 `dismiss` 都拒绝它们
（`anomaly_correction.js:417-428`、`:455-458`）。

### 2.5 维度五：批次 `ops_review_batch`


| `status`         | 中文             | 写入点                                 |
| ------------------ | ------------------ | ---------------------------------------- |
| `pending`        | 已建批未投       | 建批（`review_batch.js:271-277`）      |
| `processing`     | 投递成功、处理中 | 投递（`:357-363`）、回算（`:537-544`） |
| `completed`      | 全部完成         | 回算（`:537-544`）                     |
| `partial_failed` | 部分失败         | 回算（`:537-544`）                     |
| `cancelled`      | 已取消           | **无写入点**（见第五节）               |

批次是唯一"混装"两类条目的容器：审核行按处置路径干活，纠正行补做现场诊断
（`review_batch.js:230-300`）。`total = review_count + correction_count`。

### 2.6 附：环境状态 `testclaw_results_new.env_status`

`unknown` / `pending` / `running` / `completed` / `failed` / `timeout` / `ai_processing`。

其中 `ai_processing` 由平台在**批次投递成功**时写入（`review_batch.js:387`），
批次全部完成时改回 `completed`（`:551`）。它不是报告带来的状态，而是平台叠加的，
所以前端做了一次特殊处理：`ai_processing` 不被报告时间推导覆盖（`testclaw-detail.js:189-191`）。

---

## 三、扭转关系

### 3.1 主干流程图

```
                         ┌──────────────────────────┐
   报告上报 ─────────────►│ testclaw_anomalies       │
   (report_ingest)        │  verdict + disposition   │
                         └───────────┬──────────────┘
                                     │
                     ┌───────────────┴────────────────┐
                     │ disposition 有值？              │
                     └───────┬───────────────┬────────┘
                         有  │               │  无
                             ▼               ▼
              ┌──────────────────────┐  ┌──────────────────────────┐
              │ ops_anomaly_review   │  │ 可纠正                    │
              │ status=pending       │  │ ops_anomaly_correction   │
              │  待审核              │  │ status=pending（待下达）  │
              └──────┬───────────────┘  └────────────┬─────────────┘
                     │                               │
          ┌──────────┴──────────┐                    │
      通过│                     │驳回                │
          ▼                     ▼                    │
   ┌────────────┐      ┌────────────────────┐       │
   │ approved   │      │ rejected           │       │
   │ 按趋向出产物│      │ + 动作链(存库)     │       │
   └──────┬─────┘      └─────────┬──────────┘       │
          │                      │                  │
          │        ⚠ 动作链在这里断掉：              │
          │        next_action 存了，               │
          │        下发时不读（见 5.7）              │
          │                      │                  │
          └───────────┬──────────┴──────────────────┘
                      ▼
        ┌────────────────────────────────────┐
        │ 攒进批次 ops_review_batch           │
        │ 人点「🚀 下发整批处理」             │
        │ status: pending → processing        │
        │ 行: pending → processing            │
        │ env_status → ai_processing          │
        └────────────────┬───────────────────┘
                         │ buildBatchPrompt 逐条生成提示词
                         ▼
        ┌──────────────────────────────────────────────────┐
        │ 提示词（唯一契约载体，两种来源两条分支）          │
        │ 审核来源 → 按 status + disposition 定"要求"      │
        │   approved + non_product_issue → 经验草案        │
        │   approved + 其它            → issue 草稿        │
        │   rejected                  → 「按审核意见重新排查」│
        │   ⚠ 只写这一句，动作链没进去（5.7）              │
        │ 纠正来源 → 【纠正】节，写动作链 describe()       │
        │   （纠正的动作链是进去了的，审核的不是）          │
        └────────────────┬─────────────────────────────────┘
                         │ 执行机在同一会话处理
                         ▼
        ┌────────────────────────────────────┐
        │ 逐条回执                            │
        │ POST /api/testclaw/batches/:id/receipt │
        │ kind: issue / experience_draft /    │
        │       rediagnosed / failed          │
        └────────────────┬───────────────────┘
                         ▼
        ┌────────────────────────────────────┐
        │ 行: processing → done / failed      │
        │ 批次回算: completed / partial_failed│
        │ 全部完成 → env_status = completed   │
        └────────────────────────────────────┘
```

### 3.2 审核的转移表


| 从                            | 到               | 触发               | 约束                                                                      | 代码                             |
| ------------------------------- | ------------------ | -------------------- | --------------------------------------------------------------------------- | ---------------------------------- |
| —                            | `status=pending` | 报告带 disposition | 该异常已有 `processing_state=done` 则跳过（`already_processed`）          | `anomaly_review.js:73-84`        |
| `status=pending`              | `approved`       | 人点通过           | 必须是 `pending`，否则 409 `ALREADY_DECIDED`                              | `anomaly_review.js:163-176`      |
| `status=pending`              | `rejected`       | 人点驳回           | 同上，且必须带合法 `next_action`（`review_action.js` 校验，五个必填约束） | 同上 + `review_action.js:76-116` |
| `approved`/`rejected`         | `superseded`     | 报告重推           | —                                                                        | `anomaly_review.js:307-308`      |
| `processing_state=pending`    | `processing`     | 批次投递成功       | —                                                                        | `review_batch.js:374-376`        |
| `processing_state=processing` | `done`           | 回执非 failed      | 必须能在本批定位到该行                                                    | `review_batch.js:466-471`        |
| `processing_state=processing` | `failed`         | 回执 kind=failed   | 同上                                                                      | 同上                             |
| `processing_state=done`       | （不可逆）       | —                 | 无任何 reset 路径                                                         | —                               |

### 3.3 纠正的转移表


| 从                     | 到           | 触发                        | 约束                                              | 代码                            |
| ------------------------ | -------------- | ----------------------------- | --------------------------------------------------- | --------------------------------- |
| —                     | `pending`    | 人提纠正                    | verdict 与 disposition 组合合法、无其它进行中纠正 | `anomaly_correction.js:123-168` |
| `pending`              | `dispatched` | 随批投递                    | 必须 `status=pending` 且未入批                    | `review_batch.js:366-373`       |
| `pending`              | `dispatched` | 单条投递（`dispatch:true`） | 同上                                              | `anomaly_correction.js:329-334` |
| `dispatched`           | `resolved`   | 回执非 failed               | —                                                | `anomaly_correction.js:364-370` |
| `dispatched`           | `pending`    | 回执 kind=failed            | —                                                | 同上                            |
| `dispatched`（无批次） | `pending`    | 人点「拉回待下达」          | 必须 `batch_id IS NULL`，否则 `IN_BATCH`          | `anomaly_correction.js:417-434` |
| `pending`/`dispatched` | `dismissed`  | 人撤回                      | `resolved`/`dismissed` 拒绝                       | `anomaly_correction.js:455-462` |

### 3.4 批次的转移表


| 从           | 到               | 触发                                 | 代码                      |
| -------------- | ------------------ | -------------------------------------- | --------------------------- |
| —           | `pending`        | 人点下发                             | `review_batch.js:271-277` |
| `pending`    | `processing`     | 投递成功                             | `:357-363`                |
| `pending`    | `pending`        | 投递失败（`delivery_status=failed`） | `:345-349`                |
| `processing` | `completed`      | 回算：无剩余且 `failed_count=0`      | `:535-544`                |
| `processing` | `partial_failed` | 回算：无剩余且 `failed_count>0`      | 同上                      |
| 任意         | 重算覆盖         | 每次回执都重算                       | `:521-544`                |

注意批次状态是**每次回执重算得出的**，不是事件累加，所以它可能被后续回执覆盖。

---

## 四、关键节点的标准输入输出

以下只列平台自身的边界：HTTP 接口与执行机的消息契约。

### 4.1 报告上报 → 判定

```
POST /api/reports/json
输入：报告 JSON（含 anomalies[]，每条带 verdict、可选的 disposition 四字段）
输出：落库 testclaw_anomalies
失败：verdict=pending 但缺 disposition 四字段 → 422 pending_missing_disposition_fields
副作用：完整报告会把本次未出现的旧异常置 is_current=0；partial 报告不置
代码：report_ingest.js:119-136（校验）、:372-410（upsert）、:429-430（退场）
```

### 4.2 人提纠正 → 待下达

```
POST /api/testclaw/results/:resultId/anomalies/:anomalyId/corrections
输入：{ reason, action | action[], action_note?, target_disposition?, target_verdict?, dispatch?:false }
输出：{ success, correction: {id, anomaly_id, status:'pending'}, delivery: null }
约束：见 3.3 第一行
错误码：NOT_CORRECTABLE_PENDING / NOT_CORRECTABLE_VERDICT / BAD_ACTION /
        NO_TARGET_DISPOSITION / NO_TARGET_VERDICT / BAD_TARGET_VERDICT /
        ALREADY_CORRECTING / ANOMALY_NOT_FOUND
代码：anomaly_review_api.js（路由）→ anomaly_correction.js:123-168（校验落单）
```

`dispatch` 默认 `false`：**只建单、不投递**。要单条立即投必须显式传 `true`。

### 4.3 人裁决 → 记录动作链

```
POST /api/testclaw/reviews/:id/decide
输入：{ status: 'approved'|'rejected', note?, action | action[],
        action_note?, target_disposition?, target_verdict? }
输出：{ success, review, action: { actions, note, target_disposition, target_verdict } }
约束：status 必须 pending；rejected 必须带合法动作
代码：anomaly_review.js:141-176（校验）、review_action.js:76-116（动作校验）
```

**动作链的七个取值**（`review_action.js:14-22`，枚举，不是自由文本）：


| key                  | 中文               | 还要求                                                        |
| ---------------------- | -------------------- | --------------------------------------------------------------- |
| `recollect_log`      | 补充采集日志       | —                                                            |
| `recheck`            | 重跑该检查项       | —                                                            |
| `change_disposition` | 改判定趋向         | 必须给 `target_disposition`                                   |
| `change_verdict`     | 改机器判定         | 必须给 `target_verdict`（仅 `suspected_bug`/`known_non_bug`） |
| `submit_experience`  | 沉淀为经验         | 与 `submit_issue`/`close_as_invalid` 互斥                     |
| `submit_issue`       | 提 issue 给开发    | 同上                                                          |
| `close_as_invalid`   | 关闭（判定不成立） | 与除自身外**全部**动作互斥                                    |

多条动作按数组顺序存（`[recollect_log, recheck]` 与反过来不同），
每条的落库形状是 `review_action.serialize()` 出的 JSON；
`next_action` / `next_action_note` / `target_disposition` / `target_verdict`
落到 `ops_anomaly_review`（`anomaly_review.js:170-176`）。

裁决**不立即下发**，只落库。下发走 4.4——但见 5.7：**这条动作链在下发时没有被读**。

### 4.4 下发整批 → 执行机

```
POST /api/testclaw/results/:resultId/batches
输入：{ review_ids?: [], correction_ids?: [] }   都不传 = 取该环境全部可下发的
输出：{ success, batch: {id, total, review_count, correction_count, status, delivery_status},
        skipped: [], delivery: {status, threadId} }
可下发条件：
  审核行 status∈{approved,rejected} ∧ processing_state≠done ∧ batch_id IS NULL
  纠正行 status='pending' ∧ batch_id IS NULL
  两类都空 → 409 NOTHING_TO_PROCESS（不建空批）
副作用：批次→processing、行→processing、env_status→ai_processing
代码：anomaly_review_api.js（路由）→ review_batch.js:196-300（建批）→:305-390（投递）
```

投递失败不回滚：批次留 `pending` + `delivery_status=failed`，可 `redispatch` 重投；
纠正行留 `pending` 随下一批走。失败时**不改 `env_status`**——没送到不该显示「AI 处理中」。

**下发的提示词是唯一给执行机的契约载体**，包含：

- 批次号
- 完整的回执 URL（`{dfx_ops_console_base_url}/api/testclaw/batches/{id}/receipt`）
- body 形状与四个 `kind` 的必填字段
- 审核段逐条给"要求"（按 `status` + `disposition` 三选一，见 4.6）
- 纠正段另起一节，声明"没经过诊断、要实地查"，**并写完整动作链**

代码：`review_batch.js:56-170`（`buildBatchPrompt`）。注意批次 id 只有插入后才知道，
所以条款是"先插空提示词 → 拿自增 id → UPDATE 回填"（`:271-285`）。

⚠ **审核段与纠正段对动作链的处理不一致**：


| 来源     | 动作链存在哪                         | 下发时读到没有                                                                                           |
| ---------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 纠正     | `ops_anomaly_correction.next_action` | **读了**，`parseList` → `describe()` 逐条展开成 `下一步动作`（`review_batch.js:144-161`）               |
| 审核驳回 | `ops_anomaly_review.next_action`     | **没读**。建批的 SELECT 根本没取这几列（`:196-204`），提示词写的是固定一句"按审核意见重新排查"（`:113`） |

即：人在驳回时选的「先补日志 → 再重跑 → 才改判定」，以及 `target_disposition`
的具体值，**全部躺在库里没人用**。详见 5.7。

### 4.5 执行机回执

```
POST /api/testclaw/batches/:id/receipt
输入：{ anomaly_id | source_item_key | source_uuid, kind, summary, ... }
kind: issue | experience_draft | rediagnosed | failed
必填：
  rediagnosed → new_disposition（动作含改判定时另需 new_verdict）
  failed      → error
输出：{ success, ... }
定位顺序：先用 (batch_id, 标识) 找审核行；找不到再找该环境 status='dispatched' 的纠正
副作用：
  审核行/纠正行 → done|failed
  批次重算 → completed|partial_failed
  rediagnosed 会写回 testclaw_anomalies.disposition（及 new_verdict 时的 verdict）
  全部完成 → env_status = completed
代码：review_batch.js:400-520（回执）、:521-560（重算）、:475-490（写回异常）
```

### 4.6 各处置路径的执行要求（提示词里对执行机说的话）


| 来源                                      | 提示词要求                                                                                 | 代码                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------- |
| 审核通过 + `product_issue`/`undetermined` | 生成 **issue 草稿**回执 `issue`，**不要直接提交**                                          | `review_batch.js:117` |
| 审核通过 + `non_product_issue`            | 生成**经验草案**回执 `experience_draft`，不要直接提交仓库                                  | `:115`                |
| 审核驳回                                  | 按审核意见重新排查，得新趋向后回执 `rediagnosed`——**只有这一句，驳回落库的动作链不参与** | `:113`                |
| 纠正                                      | 按动作链实地采证（逐条展开 `下一步动作`），回执 `rediagnosed` + `new_disposition`          | `:124-166`            |

---

## 五、已识别的缺口

以下都是**现状中真实存在的不一致**，本文档只记录，不修复。

### 5.1 issue 草稿没有出口（半截流程）

`submit_issue` 这个名字说"提交"，实际产出的是草稿，且提示词明确写「不要直接提交」
（`review_batch.js:117`）。设计意图写在 `docs/api/testclaw.md:555`：「提交与否由人在
页面看过之后决定」。

问题是**页面没有"决定"的手段**：前端只把 `result_summary` 当文本渲染
（`testclaw-detail.js:1760-1780`），没有提交按钮，也没有承接草稿的接口。
而平台其实有提 issue 的能力（`POST /api/issues/create`，`env.js:1354`），只是没有桥。

结果：草稿进了系统就再也出不去。`processing_state` 已经是 `done`（终态），
但产物停在"草稿"。

同类情况还有经验草案：回执 `experience_draft` 后同样停在待审，没有后续提交入口。

### 5.2 死枚举


| 字段                                   | 值                  | 情况                                                                          |
| ---------------------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| `ops_review_batch.status`              | `cancelled`         | 声明于 `review_batch.js:29` 与迁移注释，**无任何写入点**，也没有取消接口      |
| `testclaw_anomalies.feedback_state`    | `linked`            | 声明在该列注释，代码只写 `deferred`/`reviewed`（`experience_draft.js:98-99`） |
| `testclaw_anomalies.developer_outcome` | 除 `unconfirmed` 外 | 列注释暗示多个取值，代码中未见枚举                                            |

### 5.3 同一维度分布两处

`processing_state` 同时存在于 `ops_anomaly_review` 与 `ops_anomaly_correction`，
取值集合相同、语义相同，但**没有任何约束保证两者一致**。批次进度靠
`recomputeBatch` 把两张表 UNION 起来数（`review_batch.js:521-534`），
一旦某处漏更新，批次会永远收不了尾。

### 5.4 无出口状态


| 状态                                                                          | 为什么是死路                                                                                                                                                      |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ops_anomaly_review.processing_state='failed'`                                | 可重新排队（算有出口），但**若该行已入批且批次已 `partial_failed`**，`batch_id` 非空使它无法再入新批（`review_batch.js:219-222`），而代码没有清 `batch_id` 的路径 |
| `ops_anomaly_correction.status='dispatched'` 且 `batch_id` 非空，但批次已终态 | 同上：不能重投（非 pending）、不能入批（有 batch_id）、不能 requeue（`IN_BATCH`）                                                                                 |
| `verdict=pending` + 无 disposition + 审核未裁决                               | 可纠正，但纠正若失败，异常本身仍无 disposition，看起来仍"没判过"                                                                                                  |

### 5.5 状态推不出来

`env_status` 有三个来源相互覆盖：报告上报、批次投递、批次完成。
前端为了不让 `ai_processing` 被时间推导覆盖，写了一处特判（`testclaw-detail.js:189-191`）。
若批次投递成功但执行机从未回执，`env_status` 会永久停在 `ai_processing`——
代码里没有超时回收路径（对比 `env_status='pending'` 有超时置 `timeout`，`ops.js:3467`）。

### 5.6 判定线与注释不符

`anomaly_correction.js` 顶部注释写"分界是进没进过诊断层"，代码实现用的是
"`disposition` 是否有值"。二者大部分情况等价，但存在一种边界：
报告带了 `disposition` 但值是空串。代码按无趋向处理（`anomaly_correction.js:127`
显式 trim），这与注释描述一致，属于注释略简化、实现更严格，不构成 bug，但读文档的
人容易误解。

### 5.7 驳回的动作链只存不用（审核路径 vs 纠正路径不对称）

这是**当前最实质的断点**：同一套动作模型，纠正走通了，驳回没走通。

**存**：`decide` 时人选的 `action[]` / `action_note` / `target_disposition` /
`target_verdict` 确实落库了（`anomaly_review.js:170-176`），七个动作键都校验过
（`review_action.js:76-116`），页面上也显示"要求动作：…"（`testclaw-detail.js:1735`）。

**用**：`buildBatchPrompt` 渲染审核行时，输入对象里**没有这几个字段**——
建批的 SELECT 只取了 `r.status` / `r.disposition` / `r.decision_note` 等
（`review_batch.js:196-204`），提示词对驳回行只写固定一句：

```
- 要求：按审核意见重新排查，得出新趋向后回执 newDisposition 与实际依据。
```

（`review_batch.js:113`）。于是：


| 人在驳回时选的                                        | 执行机实际收到             | 后果                                   |
| ------------------------------------------------------- | ---------------------------- | ---------------------------------------- |
| 动作链 `[recollect_log, recheck, change_disposition]` | 「按审核意见重新排查」     | 顺序、步骤全丢，执行机自己决定查什么   |
| `target_disposition=non_product_issue`                | 无                         | 可能得出另一个趋向，人的指定值等于没提 |
| `target_verdict=known_non_bug`                        | 无                         | 同上                                   |
| `action_note`（"具体要查什么"）                       | 无（只有 `decision_note`） | 补充说明丢失                           |

注意 `decision_note`（审核意见）是送的——所以执行机不是完全没信息，只是**丢了结构化指令**。

**对照纠正路径**：`review_batch.js:144-161` 对纠正行调 `parseCorrectionActions` +
`describeCorrectionActions`，把动作链展开成 `下一步动作：…` 逐条列出，还带
"按上面的顺序执行，不要调换"的约束；`target_disposition`/`target_verdict` 也作为
`describe` 的入参被拼进句子（`review_action.js:132-135`）。**同一份
`review_action.describe()` 就在那里，审核路径没调用它。**

**为什么这不只是"显示问题"**：动作链的整个存在理由（`review_action.js:1-12`）
是"驳回时只写一句理由，执行机还得自己猜人想要什么，猜错代价是多跑一轮"。
现在的情况正是它要解决的：库里有答案，提示词里没有。

**修复方向**（未实施）：建批 SELECT 补 `r.next_action, r.next_action_note, r.target_disposition, r.target_verdict`；渲染驳回行时与纠正行共用
`parseList` + `describe`，把"要求：按审核意见重新排查"换成展开后的动作链。

---

## 六、附：字段与表的对应速查


| 你想知道               | 看哪个字段                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 机器怎么判的           | `testclaw_anomalies.verdict`                                                                                                                 |
| 机器给出什么处置建议   | `testclaw_anomalies.disposition`                                                                                                             |
| 人服不服               | `ops_anomaly_review.status`                                                                                                                  |
| 人要执行机下一步干什么 | `ops_anomaly_review.next_action`（+`next_action_note`）**但下发时没被读**；纠正路径是 `ops_anomaly_correction.next_action`（会展开进提示词） |
| 裁决结论送到没有       | `ops_anomaly_review.delivery_status`                                                                                                         |
| 这一轮发出去没有       | `ops_review_batch.status` / `delivery_status`                                                                                                |
| 单条处理完了没有       | `ops_anomaly_review.processing_state` / `ops_anomaly_correction.status`                                                                      |
| 执行机交回了什么       | `result_summary`（`process_error` 为失败原因）                                                                                               |
| 这个环境整体在干什么   | `testclaw_results_new.env_status`                                                                                                            |
