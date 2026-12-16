# 异常全流程闭环设计（目标态）

> 状态：**设计已定，P1 实施中**。本文描述"要变成什么样"，不是"现在是什么样"。
> 现状的完整记录（含所有缺口）见 `anomaly-lifecycle.md`；状态机图见
> `anomaly-lifecycle-machine.drawio`（导出图 `anomaly-lifecycle-machine.drawio.png`）。
>
> 一句话目标：**每个状态都有出口；每个产物都有下一步和负责人；人下达的动作必须
> 真的到执行机；"为什么算做完"只有一句话能答。**

---

## 一、当前缺什么（四处断点 + 若干无出口状态）

不是修一个提示词的事。四处断点叠加，导致"这条异常到底结束没有"没人答得出来。

### 断点一：人下达的指令到不了执行机（审核路径）

驳回时人选的动作链落库了，四列都在（`anomaly_review.js:167-176`，列来自
`20261027_200000_review_next_action.sql`）。但建批取审核行的 SQL **不取这四列**
（`review_batch.js:196-205`），提示词对驳回行只写固定一句「按审核意见重新排查」
（`:113`）。纠正路径同一套模型却走通了：SELECT 带全四列（`:231-233`），
用 `describe()` 展开（`:144-161`）。

**同一份 `review_action.describe()` 就摆在那儿，审核路径没调。**

### 断点二：产物没有出口

- 回执 `kind=issue` 只把 markdown 塞进 `result_summary`（`review_batch.js:466-472`），
  没有标题/描述/仓库/标签的结构化字段。
- 前端按纯文本渲染（`testclaw-detail.js:1766-1771`），**没有提交按钮**。
- 平台有建 issue 的能力（`POST /api/issues/create` → `createGitLabIssue`，
  `env.js:1354` / `env.js:1192`），但只被通用 Issue 页调用，
  **没有从异常过去的桥**。
- `kind=experience_draft` 产物**不进** `anomaly_experience_draft`（该表只由
  `experience_draft.js:166-171` 平台侧 AI 生成写入）。草稿流水线
  render→review→publish 全在（`experience_draft.js:302/381/463`），
  但异常侧产物接不进去。

### 断点三：闭环无人判定

没有任何代码在建 issue 成功或经验发布后回写 `testclaw_anomalies`。唯一写
`issue_url`/`developer_outcome` 的手工 `feedback-events`（`experience_draft.js:88-103`）
**全仓无前端调用**。`feedback_state` 与 `developer_outcome` **没有任何读取方**。

结果：异常"处理完了"只体现在 `processing_state='done'` + 一段自由文本，
而这条异常在 `testclaw_anomalies` 里跟"还没处理"**长得一样**。

### 断点四：卡死状态没有出口

| 卡死态 | 为什么出不来 |
|---|---|
| `env_status='ai_processing'` 且从不回执 | 只在批完成时清，**无超时回收**（对照 `pending` 有 `ops.js:3467`） |
| 审核行 `failed` + 批次已终态 | `batch_id` 非空 → 进不了新批；无清 `batch_id` 的路径 |
| 纠正 `dispatched` + 批次已终态 | 非 pending 不能重投、有 batch_id 不能入批、`requeue` 报 `IN_BATCH` |
| 纠正 `not_required` 在批内 | 被计入分母，批永远算不完 |
| 批 `cancelled` | 声明了、前端有文案，**无写入方也无取消接口** |

### 断点五：`target_disposition` 不校验

`review_action.validate()` 只校验 `target_verdict`（`:106-115`），
`target_disposition` 只要有值就放过（`:102-105`）。人可填任意字符串并落库，
执行机照着执行，最后写回一个非法的 `disposition` 值。

---

## 二、目标态：一条异常的唯一叙述

**核心决策：引入一个"对外状态"字段，全系统只认它。**

```sql
ALTER TABLE testclaw_anomalies
  ADD COLUMN lifecycle_state VARCHAR(24) NOT NULL DEFAULT 'idle'
    COMMENT 'idle/reviewing/dispatched/needs_decision/done',
  ADD COLUMN done_reason VARCHAR(32) NULL
    COMMENT 'issue_filed/experience_published/invalid/duplicate',
  ADD COLUMN done_at DATETIME NULL,
  ADD COLUMN experience_id VARCHAR(64) NULL COMMENT '闭环证据：经验库 id';
```

`issue_url` 复用为闭环证据。闭环判定只有一个定义：

```js
// Service/dfx_platform/lifecycle.js —— 全系统唯一口径
isClosed(a) = a.lifecycle_state === 'done'
           && (a.issue_url || a.experience_id || a.done_reason === 'invalid');
```

`done` 表示**有终局结论**，不表示"没出错"。失败/发散一律落 `needs_decision`，
不允许假完成。

### 2.1 状态机

```
        ○ idle ──上报带 disposition──► ○ reviewing
           │                              │
           └─人提纠正────────────────────►│
                                          │ 人点「下发整批」
                                          ▼
                                     ○ dispatched
                                          │
                     ┌────────────────────┼────────────────────┐
           kind=diagnosis           kind=issue/exp_draft    outcome≠ok
                     │                     │              / 超时 / diverged
                     ▼                     ▼                    ▼
              ○ reviewing          ○ needs_decision ◄───────────┘
                                          │
                      人提交 issue / 采纳经验 │  人点「重新下发」
                                          ▼         └──► ○ dispatched
                                     ○ done
                                          │
                                    人点「重开」
                                          └──► ○ reviewing
```

每个点的含义与出口见 `anomaly-lifecycle-machine.drawio`。三条铁律：

1. 每个点都有进有出，无孤立点。
2. 每条边都写明触发者（人 / 执行机 / 定时器），无隐式转移。
3. 写 `done` 只有一个函数 `closeAndStampAnomaly()`，判定只有一个 `isClosed()`。

### 2.2 五个存储位置的职责重新划分

| 位置 | 设计后职责 |
|---|---|
| `testclaw_anomalies` | 结论本体 + `lifecycle_state`（唯一对外状态） |
| `ops_anomaly_review` | 审核过程流水（审计） |
| `ops_anomaly_correction` | 纠正过程流水（审计） |
| `ops_review_batch` | 下发/进度流水（审计） |
| `ops_anomaly_artifact` | **新增**：产物出口，issue 与经验都走它 |

过程三表不再参与"是否完成"判定，只由 `deriveLifecycle()` 汇总。

---

## 三、动作链：一份契约，两条路径共用

收敛到 `review_action.js`，四个导出：

| 函数 | 作用 | 变化 |
|---|---|---|
| `validate(input)` | 补 `target_disposition` 白名单 + 三条约束 | 改 |
| `render(actions, ctx)` | 纯函数，返回 `lines[]`，审核/纠正共用 | 新 |
| `describeOne/describe` | `render` 内部调 | 不变 |
| `serialize/parseList` | 不变 | 不变 |

`validate` 补三条现状缺失的校验：

1. `target_disposition ∈ {product_issue, non_product_issue, undetermined}`，
   非法报 `BAD_TARGET_DISPOSITION`；
2. `target_disposition` 有值但链里没有 `change_disposition` → `ORPHAN_TARGET`；
3. `target_verdict` 同理（现在只查"有 change_verdict 却没给值"，
   没查"给了值却没 change_verdict"）。

建批取行：审核行 SELECT 补四列（`next_action`/`next_action_note`/
`target_disposition`/`target_verdict`）；`getBatch` 的审核行 SELECT 同样补，
否则批次详情页看不到审核行的动作。

提示词渲染：保持两节结构（`【纠正】`小节的"没经过诊断层"语义必须留着），
只把"要求：按审核意见重新排查"换成 `render()` 的展开结果：

```
1. 异常 #101（anomaly_id=101，source_item_key=uuid:...）
   - 裁决：驳回
   - 趋向：suspected_bug → 疑似产品问题
   - 审核意见：证据链不成立
   - 下一步动作：按以下顺序依次完成：
     1) 重新采集现场日志（dfx-collect-log），补齐缺失证据后再下结论。
     2) 重跑该检查项，按本次实际结果重新判定，不要沿用上次结论。
     3) 修正定性趋向为 non_product_issue，并给出可核验的证据。
     （按上面的顺序执行，不要调换；某步得出矛盾结论时以现场证据为准，并在回执里说明。）
   - 补充说明：重点看 core dump 有没有越界写
```

多行缩进沿用纠正段已经踩过的坑（`review_batch.js:149-157`）：
`describe()` 自己加了两空格，续行要去掉再补到对齐位置。

**空动作链不进批**：驳回行的 `next_action` 为空或 `parseList` 解析后为空时，
建批闸门不放行，返回 `skipped: [{reason:'no_action'}]`，页面提示「先补动作」。

---

## 四、回执的信封（envelope）

**核心决策：把回执拆成"信封 + 内容"两层。信封通用且稳定，内容按类型变化。**

现在四个 `kind` 各自定义字段，`summary` 是一个万能字段——issue 草稿、经验正文、
重查结论、失败原因全塞进去，平台只能当纯文本存。加一个产物类型就要动一次校验
和写库；执行机也要为每种类型记不同的 body 形状。

```json
{
  "envelope": {
    "version": 2,
    "receipt_id": "uuid-v4",
    "batch_id": 12,
    "item": { "anomaly_id": 234, "source_item_key": "uuid:0c43...", "source_uuid": "..." },
    "kind": "issue",
    "outcome": "ok",
    "diverged": false,
    "diverged_reason": null,
    "acted": ["recollect_log", "recheck"],
    "executor": { "agent": "codex", "session": "..." },
    "started_at": "2026-10-29T14:01:00Z",
    "finished_at": "2026-10-29T14:06:12Z"
  },
  "payload": { }
}
```

### 4.1 `kind` = 内容类型（我产出了什么）

| kind | 含义 | payload 主字段 |
|---|---|---|
| `issue` | issue 草稿 | `title` / `body_md` / `labels[]` / `repo` |
| `experience_draft` | 经验草稿 | `title` / `body_md` / `experience_kind` |
| `diagnosis` | 重查结论（取代旧 `rediagnosed`） | `disposition` / `verdict?` / `evidence[]` / `summary` |
| `no_output` | 查完没有产物也不需要（如 `close_as_invalid`） | `summary` |
| `error` | 干失败了（取代旧 `failed`） | `error` / `stage` |

**关键变化：`failed` 从 kind 变成 outcome。** 原文把"失败"当成一种内容类型，
导致「issue 生成失败」既不是 issue 也不是 failed。拆开后 `kind` 只回答
"产出了什么"，`outcome` 只回答"干成了没有"，两者正交。
`close_as_invalid` 也因此有了明确归宿（`kind=no_output`）。

### 4.2 `outcome` = 处理结果

`ok` / `error` / `skipped` / `partial`。

- `skipped`：执行机判断这条不需要做。**必须给理由**，不能静默跳过。
- `partial`：动作链只走了一部分，`acted` 列出走过的，`summary` 写清停在第几步、为什么。

`outcome != 'ok'` 时：行 `processing_state` 落 `failed`（`skipped` 落 `not_required`，
不阻断批次），批按现有规则重算，`lifecycle='needs_decision'`。

### 4.3 `diverged` = 与人的要求不符

人要求 `change_disposition → non_product_issue`，执行机查完得出 `product_issue`。
不拒收、不静默，而是 `diverged: true` + `diverged_reason`。平台侧见 `diverged`
就把批置 `partial_failed`、`lifecycle='needs_decision'`，页面显示"执行机结论与你
要求的不一致，需要重新裁决"。

`acted[]` 是这条的姊妹：人可以核"我要 3 步，它走了哪几步"。两个信号分开，
因为**动作走对了结论也可能不一致**。

### 4.4 `payload` 按 kind 校验

| kind | 必填 | 约束 |
|---|---|---|
| `issue` | `title`、`body_md` | `title≤200`；`body_md≤40KB`；`repo.project` 必须命中服务端 `gitlab.config` 白名单（**不接受任意 baseUrl/token**） |
| `experience_draft` | `title`、`body_md` | 同上长度限制 |
| `diagnosis` | `disposition`、`evidence[]` | `disposition` 三值枚举；`verdict` 若给必须是 `suspected_bug`/`known_non_bug`；`evidence` 每条一个可核验事实 |
| `no_output` | `summary` | `summary≤2000` |
| `error` | `error` | `error≤500`；`stage` ∈ `collect`/`render`/`submit`/`unknown` |

`payload.summary` 对所有 kind 都存在，进 `result_summary`（预览/审计），
**但不再是任何提交动作的数据源**。

### 4.5 向后兼容

`receiveReceipt` 先判有无 `envelope`：有 → 新路径（严格校验）；无 → 把老字段
映射成新结构的等价物，**不建 artifact**（没有结构化 title/repo，建了也不能提交），
页面给「手动整理成 issue」兜底按钮。这是过渡期，P3 上线后设期限切掉。

---

## 五、产物出口

**决策：落新表 `ops_anomaly_artifact`；提交由人点按钮。**
经验不是新造链路——**采纳后直接进既有的 `anomaly_experience_draft` 流水线**。

```sql
CREATE TABLE ops_anomaly_artifact (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  anomaly_id BIGINT NOT NULL,
  result_id VARCHAR(64) NULL,
  batch_id BIGINT NULL,
  review_id BIGINT NULL,
  correction_id BIGINT NULL,
  receipt_id VARCHAR(64) NULL COMMENT '执行机回执 uuid，用于幂等',
  kind VARCHAR(24) NOT NULL COMMENT 'issue/experience',
  status VARCHAR(16) NOT NULL DEFAULT 'proposed'
    COMMENT 'proposed/submitted/published/discarded/failed',
  payload_json JSON NOT NULL COMMENT 'envelope.payload',
  envelope_json JSON NULL COMMENT '整个信封，审计用',
  submitted_by VARCHAR(64) NULL,
  submitted_at DATETIME NULL,
  external_url VARCHAR(512) NULL,
  error_text TEXT NULL,
  create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_receipt (receipt_id),
  KEY idx_artifact_anomaly (anomaly_id, kind, status)
);
```

`ops_anomaly_review` / `ops_anomaly_correction` 各加三列，
让 `diagnosis`/`no_output` 类回执也落得下发散信号：

```sql
ALTER TABLE ops_anomaly_review
  ADD COLUMN receipt_json JSON NULL COMMENT '最近一次回执信封',
  ADD COLUMN diverged TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN diverged_reason VARCHAR(512) NULL;
-- ops_anomaly_correction 同样三列
```

| 产物 | 按钮 | 后端 | 成功回写 |
|---|---|---|---|
| issue | 「提交到 GitLab」 | `POST /api/testclaw/artifacts/:id/submit`：用 `credential_store.withAuth()`（`credential_store.js:205`）按 project 取 token → 调 `createGitLabIssue`（`env.js:1192`） | `status='submitted'`，`anomaly.issue_url`，`lifecycle='done'`，`done_reason='issue_filed'` |
| 经验 | 「采纳为经验」 | `POST /api/testclaw/artifacts/:id/adopt`：用 artifact 内容填 `anomaly_experience_draft`（复用 `experience_draft.js:166-171` 的 INSERT 形状） | publish 结果回报里回写 `experience_id`，`lifecycle='done'` |

**为什么必须人工**：issue 进 GitLab、经验进仓库都不可逆。核心诉求是"每个产物
有确定下一步和负责人"——把人放在这个不可逆环节，同时保证页面上**永远有那个按钮**。

**经验回写的位置**：`publish` 是异步队列（`experience_draft.js:463-500` 只建
`ops_ai_action`，worker 通过 `POST /api/testclaw/actions/:id/claim` 领取）。
所以回写 `experience_id` 必须放在**结果回报处理器**里，而不是 publish 路由本身。
这依赖 worker 侧回报形状，见第九节未知项 1。

---

## 六、状态机收敛：留什么、废什么

| 字段 | 决策 | 理由 |
|---|---|---|
| `verdict`/`disposition`/`disposition_evidence`/`diagnosis_note`/`is_current` | 保留 | 结论本体 |
| `issue_url` + 新增 `experience_id` | 保留且首次真正被写 | 闭环证据 |
| 新增 `lifecycle_state`/`done_reason`/`done_at` | 新增 | 唯一对外状态 |
| `feedback_state` | 停写，标 deprecated | 全仓零读取（`unhandled`/`linked` 连写入都没有） |
| `developer_outcome` | 停写，标 deprecated | 同上 |
| `root_cause_status` | 停写，标 deprecated | 同上 |
| `td_url` | 保留列、不写 | 历史导出在用 |
| `ops_review_batch.status='cancelled'` | 补 `cancelBatch` API | 前端已有文案，缺的只是入口 |
| `env_status` | 保留 + 加超时回收 | 结果粒度的处理信号仍有用途 |

**不删表、不合并三张过程表**：过程流水有审计价值（谁在什么时候要求了什么、
执行机回了什么）。合并成通用事件表会双写 + 语义混淆。收敛的是"对外状态"
和"是否闭环"，不是审计明细。

**代价**：`lifecycle_state` 要与三张过程表保持一致——由 `deriveLifecycle()` 纯函数
在每次状态变更后重算，而不是各处手写 UPDATE。这是唯一的纪律成本。

---

## 七、每个卡死状态的出口

新增 `lifecycle.reclaimStale(pool, now)`，挂在 `server.js:364` 已有的 `setInterval`
上。**只改状态 + 写原因，不自动重发**（重发是人点）。

| 卡死态 | 判定条件 | 释放动作 |
|---|---|---|
| `ai_processing` 无回执 | 批 `processing` 且 `dispatched_at < now-30m` 且批内还有 `pending/processing` | 批 → `partial_failed`(TIMEOUT)；未回执行 → `failed`；`env_status='completed'`；`lifecycle='needs_decision'` |
| 审核行 failed + 终态批 | 批终态且行 `batch_id` 非空 | `releaseForRetry`：`batch_id=NULL`，保留 `approved/rejected`，`processing_state='pending'` |
| 纠正 dispatched + 终态批 | 同上 | `batch_id=NULL`，`status='pending'`（动作链保留） |
| 纠正 `not_required` 在批内 | 建批时过滤 + `recomputeBatch` 分母排除 | `dismiss` 的纠正不入批 |
| 批 `cancelled` | 人工点「取消」 | `POST /api/review-batches/:id/cancel`：批内 `pending/processing` 审核行 → `batch_id=NULL`；纠正 → `dismissed` |
| 审核行动作链空/非法 | `next_action IS NULL` 或 `parseList` 为空 | 建批闸门不放行，提示「先补动作」 |

---

## 八、闭环可见性

详情弹窗顶部新增**闭环状态条**，四个形态对应四个 `lifecycle_state`：

```
✅ 已完成（已提 issue）  issue ↗  ·  10-29 14:02
⏳ 已下发（批次 #12 · 3/5）          [查看进度] [取消]
⚠️ 需处理：执行机回执失败（超时）      [重新下发]
📋 待决定：已取回经验草稿             [采纳为经验] [丢弃]
```

需补的信息断点：

1. **裁决后看不到自己要求了什么**：详情接口 SELECT（`testclaw.js:503-560`）不含动作列，
   详情弹窗裁决后走 `tcRenderProcessBlock`（`testclaw-detail.js:1749-1772`）
   只显示状态和 `result_summary`。→ 返回 latest review 的 `actions[]`，页面渲染成 chip。
2. **批次面板看不到审核行动作**：`getBatch` 审核 SELECT 缺列。
3. **产物预览**：`result_summary` 现在纯 `escHtml` 文本 → 改为渲染 artifact
   （预览 + 提交/采纳按钮）。
4. **列表过滤**：表格加「闭环」列，默认隐藏 `done`。

---

## 九、技能侧（执行机）同步适配

**前提事实：技能不在本仓库。** 执行机侧是
`skills-dev/ops-review-process/SKILL.md`（446 行），在 `testclaw-agents` 仓库。
它和平台共享**回执契约**——契约一变，两边必须同一期改，否则两套并存。

### 9.1 现文档与目标设计的六处冲突

| # | SKILL.md 现在怎么写的 | 目标设计要什么 | 不改的后果 |
|---|---|---|---|
| 1 | §3.2「`summary` 放完整草稿文本」「有 issue 链接附在 summary 末尾」 | 信封 + payload 分层 | 平台拿不到 title/repo，**无法提交** |
| 2 | §3.2 示例写 `"new_verdict": "not_bug"`，同一节又禁止用 `bug`/`not_bug` | 只能用 `suspected_bug`/`known_non_bug` | 技能**自相矛盾**，照示例发就写脏 `verdict` |
| 3 | §1.1「纠正不挂在批次上」 | 纠正自 `20261028_190000` 起可挂批 | 执行机不发 `batch_id` → 回执定位失败 |
| 4 | §4.2 断点续做读 `items[]` | 返回 `{batch, items, corrections}` | **漏掉纠正行**，重复劳动 |
| 5 | 全文无「批次可能被判超时」 | `reclaimStale` 30 分钟置 `partial_failed` | 平台收到"批已终结还在收"的矛盾状态 |
| 6 | §2.3 只说「在 summary 里说明」 | `envelope.diverged` | 平台读不出结构，**无法提示人** |

### 9.2 改法

- **§1**：驳回行示例补动作链展开（`1) … 2) …`）；删 §1.1「纠正不挂在批次上」。
- **§3**：整节重写为信封格式；修 `not_bug` 示例；新增 `diverged` 判定方法
  （`acted` 与下发动作链逐条比对，目标值不同即 diverged）；
  新增 `outcome` 四值各什么时候用。
- **§4**：`items[]` → `{items, corrections}`；新增「若返回 `BATCH_TIMED_OUT`
  或批状态已 `partial_failed`：停止处理、如实报告、**不要重发**」。
- **新增 §5 动作执行不了的三种情况**：

| 情况 | 怎么回 |
|---|---|
| 要求的动作做不了（缺工具/权限） | `kind=error, outcome=error, stage=<哪步>` |
| 做了但结论与要求不符 | `kind=diagnosis, diverged=true, diverged_reason=...` |
| 判断这条不需要做 | `kind=no_output, outcome=skipped, payload.summary=理由` |

### 9.3 运营问题

技能文档改完不会自动生效——执行机上跑的是**已安装的旧版技能**。P1/P3 上线后
必须有一次「技能同步」。**验证手段**：看回执里有没有 `envelope.version=2`，
没有就是旧技能在跑，页面要能看出来。

---

## 十、分期落地

| 期 | 内容 | 解掉 | 迁移 |
|---|---|---|---|
| **P1 动作链单一契约** | `validate` 补 target_disposition；建批 SELECT 补四列；提示词驳回行改 `render`；`getBatch` 补列；空动作链不进批。**技能侧：§1 示例 + 删「纠正不挂批」** | 断点一、五、技能冲突 3 | 无 |
| **P2 闭环状态 + 可见性** | `lifecycle.js:deriveLifecycle`；四列；详情/批次返回动作；页面闭环条 + 列表列 | 断点三的可见部分、第八节 | 加 4 列 |
| **P3 信封 + issue 产物** | `receiveReceipt` 拆信封/内容 + 老格式兼容；`ops_anomaly_artifact`；`receipt_json/diverged` 列；`artifacts/:id/submit`；`closeAndStampAnomaly`。**技能侧：§3 重写 + §4 返回形状** | 断点二（issue 一半）、技能冲突 1/2/4 | 新表 + 两表各 3 列 |
| **P4 经验产物出口** | `artifacts/:id/adopt` 填 `anomaly_experience_draft`；publish 回报回写 `experience_id` | 断点二（经验一半） | 无 |
| **P5 卡死出口 + 分歧信号** | `reclaimStale`；`releaseForRetry`；`cancelBatch`；`recomputeBatch` 排除 `not_required`；`diverged` → `needs_decision`。**技能侧：§4 超时 + 新增 §5** | 断点四、技能冲突 5/6 | 无 |
| **P6 清死字段** | `feedback_state`/`developer_outcome`/`root_cause_status` 停写 | 断点三的冗余 | 停写 |

**建议顺序** P1 → P5 → P2 → P3 → P4 → P6。理由：P1 最小收益最直接；P5 独立可并行、
解决"卡住没人知道"；P3 是契约分水岭，须先有 P2 的 `lifecycle_state` 才知道
什么时候算 done，且技能侧必须同批上线。

---

## 十一、明确不做

1. **不自动提交 issue / 不自动发布经验**。不可逆动作留给人。
2. **不合并三张过程表、不建通用事件表**。会双写 + 语义混淆。
3. **不回执硬校验动作一致性**。发散记 `diverged` 并升级 `needs_decision`，不丢回执。
4. **不改 `env_status` 语义**。只补超时回收。
5. **不做多批并发**。同一 result 同时只允许一个 in-flight 批。
6. **不删 `verdict=pending` 路径**。它是"经验匹配挑不出结论"的合法出口。
7. **不让信封承载业务状态**。`envelope` 只回答"产出了什么/干成了没有/是否违背要求"，
   不回答"这条异常现在处于哪个 lifecycle"——那是平台的事，执行机不该知道状态机。
8. **不做信封 v1/v2 双轨长期并存**。老格式映射只是过渡，P3 上线后设期限切掉。

---

## 十二、实现前必须先确认

1. **经验发布的执行方**：`ops_ai_action` 的 `publish_experience` 由谁领取执行？
   worker 在 `testclaw-agents` 仓库。**结果回报带什么字段**决定 `experience_id`
   能不能回写——直接决定 P4 能否成立。
2. **`createGitLabIssue` 的 token 来源**：现在要求调用方传 `token`
   （前端从 cookie 取）。P3 要改成服务端用 `credential_store.withAuth()`，
   需确认 `gitlab.config` 的 project 白名单与凭据 host 对得上。
3. **`env_status` 的实际写入面**：`collect_scheduler.js:93`、`ops.js:561` 也写
   `'running'` 到这个列（另一条采集链路），改超时回收前要确认不误伤。
4. **技能分发链路**：`skill_sync.js` 怎么推、推完执行机何时重读。
   **旧版技能在被替换前会一直发旧格式**，这个窗口多长决定要不要保留兼容层。
5. **时钟可信度**：`reclaimStale` 判超时用平台侧 `dispatched_at`（`NOW()`，
   `review_batch.js:357-363`），不用执行机的 `started_at`。执行机时钟不可信。
