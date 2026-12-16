# 异常处理状态机重设计（动作状态 × 处理阶段）

> 本文取代 `anomaly-lifecycle-redesign.md` 里"审核 / 纠正 / 闭环"三分的那套状态口径。
> 那份设计的**数据通路**（信封回执、产物表、动作链、超时回收）继续有效，
> 被废掉的只是**状态命名与入口划分**。

## 零、为什么改

现行实现有两条平行的入口（审核、纠正），各有一套状态词
（`pending/dispatched/resolved`、`needs_decision/dispatched/done`），
再加上一个叫"处置路径"的概念。这三个维度互相正交却混在一起命名，结果是：

- 同一条异常在页面上同时出现「需处理」「未建单」「已纠正」三个判断，
  读者无法从中得出"现在该做什么"；
- "处置路径"假设一条异常只能走一条路（要么提 issue、要么提经验），
  但真实情况是**同一个问题既要有 issue 跟踪给开发、也要沉淀一条经验给下一轮自动识别**；
- 纠正查完了没有出口（因为纠正被当成独立终点），纠正与审核互指成死锁。

新的划分只保留两个正交维度，其余概念全部从状态里剔出去。

## 一、两个维度

### 1.1 入口分组：由"初始处理逻辑"决定，只有两种

| 分组 | 包含的机器判定 | 含义 | 入口 |
|---|---|---|---|
| **待审核** | `pending`（待确认）、`suspected_bug`（疑似问题）、`manual_processing`（待人工处理） | 机器没给出可信的最终定性，需要人先过一眼 | 审核入口 |
| **不用审核** | `known_bug`（已知问题）、`known_non_bug`（已知非问题） | 机器已按已知经验定性，人可以直接推翻或放行 | 纠正入口 |

分组只看**这一刻的机器判定**，不是流程的阶段，不写进状态机。
它只决定"点开这条时，默认给你哪个入口"。

### 1.2 动作状态 × 处理阶段

**每一个问题项同时持有若干动作**（可以多个，也可以一个都没有），
每个动作各自有一条独立的状态线；问题项本身有一个**处理阶段**。

```
处理阶段（question-level，同一时刻只有一个）
  待审核 → 补充处理 → AI处理中 → 待审核（回到循环）→ 通过待闭环 → 已闭环
                                      ↘ 驳回修正 ↗

动作状态（action-level，每个动作各一条）
  未下发 → AI处理中 → <该动作专有的结果态>
```

**刷新时机**（这三条是本次设计的核心运营规则）：

1. **每次下发前**刷新——问题项进队列、下发执行机前，重新算一遍处理阶段；
2. **每次返回结果后**刷新——执行机回执到达后，按回执更新该动作的状态，
   并据此重算问题项的处理阶段；
3. **每次前台点关键按钮后修改**——人点"通过/驳回/关闭"等闸门按钮时，
   直接改处理阶段，不等 AI。

刷新一律走同一个纯函数 `deriveStage()`，不允许各处手写 UPDATE。

### 1.3 动作清单（问题项上的可选动作）

| 动作 | 谁能选 | 下发后执行机做什么 | 该动作的结果态 |
|---|---|---|---|
| `diagnose`（重新诊断） | 补充处理、驳回修正 | 调 `ops-unmatched-diagnose`：产出趋向；能定性时同时产 issue 草稿 + 定位经验草稿 | 已诊断（可定性）/ 已诊断（待定） |
| `gen_issue_draft`（按现状生成 issue 草稿） | 补充处理 | 调 issue 技能产出草稿 | issue 草稿待审核 |
| `gen_exp_draft`（手动输入生成经验草稿） | 补充处理 | 调经验管理技能产出草稿 | 经验草稿待审核 |
| `submit_issue`（直接提交 issue） | 通过待闭环 | 提交到 GitLab | **有效 issue** / **无效 issue** |
| `submit_exp`（直接提交经验） | 通过待闭环 | 走经验发布流水线 | **经验已提交** |
| `revise_issue`（修改 issue 草稿） | 通过待闭环 | 按修改建议改草稿 | issue 草稿待审核 |
| `revise_exp`（修改经验草稿） | 通过待闭环 | 按修改建议改草稿 | 经验草稿待审核 |
| `close_ignore`（直接关闭） | 通过待闭环 | **不过 AI**（`dispatchable=0`，直接终态） | **已忽略** |
| `change_disposition`（改定性趋向） | 驳回修正 | 更新趋向与证据 | 改定性待审核 |

**`undetermined` 不是死路**：诊断给出待定时必须说明「推断思路 + 为什么无法确认 + 差哪些信息」。
人在「驳回修正」里可以把这些缺失信息补进“建议/理由”，然后重新诊断。
所以 `diagnose` 的入参除动作本身外还带 `note`（人的补充信息），提示词把它带上——
这是待定能往下走的唯一路径，不需要另设“接受待定并关闭”的出口。

**动作的最终态只有四个**：`经验已提交`、`已忽略`、`有效 issue`、`无效 issue`。
其余都是过程态。

### 1.4 两个必须由代码强制的顺序约束

1. **修改草稿与直接提交同一类产物同时存在时，提交排在修改之后**，
   且中间**不出现"草稿待审核"**——人已经决定要提交了，不需要再看一遍。
   `[revise_issue, submit_issue]` 是一个动作组，整组下发、整组回执。
2. **改定性趋向与重新诊断同时存在时，重新诊断排在改定性之后**。
   先按人的判断把趋向改对，再让 AI 去现场验证这个新趋向。
3. **`close_ignore` 与其他任何动作互斥**。选了直接关闭，其余动作一律不可选；
   后端必须在提交时二次拒绝组合（`CLOSE_EXCLUSIVE`），不能只靠前端置灰——
   前端置灰只是提示，接口才是闸门。

前两条不能只写在提示词里靠执行机自觉，必须在**选动作时**就合并成一个有序组
并存库，回执按组对账；第三条在**选动作时**就校验。

## 二、图

> 源文件 `anomaly-state-machine-v2.drawio`（可编辑），下节为同构的 Mermaid 版本便于在 Git 里看 diff。

### 2.1 问题项处理阶段总图

```mermaid
stateDiagram-v2
    [*] --> 待审核: 报告入库（verdict ∈ 待审核组）

    state 待审核 {
        [*] --> 未诊断待审核: diagnose_state = none
        [*] --> 诊断后待审核: diagnose_state = settled / undetermined
    }

    未诊断待审核 --> 补充处理: 只能选「生成issue草稿/生成经验草稿/重新诊断」
    诊断后待审核 --> 补充处理: 驳回（必须给理由）
    诊断后待审核 --> 通过待闭环: 通过

    补充处理 --> 已进队列: 选定动作（可多个）→ 动作 queued
    已进队列 --> AI处理中: 点「下发」(dispatching→processing)
    通过待闭环 --> 已进队列: 选定动作（可多个）→ 动作 queued
    驳回修正 --> 已进队列: 选定动作（可多个）→ 动作 queued

    AI处理中 --> 待审核: 有草稿产出（→草稿待审核）
    AI处理中 --> 通过待闭环: 全部动作到达最终态中的"待提交"侧
    AI处理中 --> 驳回修正: 有动作失败/发散
    AI处理中 --> 已闭环: 所有动作都是最终态

    AI处理中 --> 补充处理: 重新诊断带回结论（回流，见 2.3）
    通过待闭环 --> 已闭环: 点「直接关闭」（已忽略）
    通过待闭环 --> 待审核: 修改草稿回执（→草稿待审核）
    AI处理中 --> 已闭环: 提交类动作全部回执成功

    已闭环 --> [*]
```

### 2.2 「补充处理」的分支详解（未诊断待审核 / 驳回后）

```mermaid
flowchart TD
    A[补充处理阶段] --> B{人选择动作，可多选}
    B --> C[按现状生成 issue 草稿<br/>gen_issue_draft]
    B --> D[手动输入生成经验草稿<br/>gen_exp_draft]
    B --> E[重新诊断<br/>diagnose]

    C --> Q[进队列 → 下发执行机 → AI处理中]
    D --> Q
    E --> Q
    Q --> R[回执返回，逐动作更新状态]
    R --> S[issue 草稿待审核]
    R --> T[经验草稿待审核]
    R --> U[已诊断]

    S --> V[通过待闭环]
    T --> V
    U --> W[回到待审核·诊断后]
    V --> X[通过 → 通过待闭环]
    V --> Y[驳回 → 驳回修正]
```

### 2.3 「诊断后待审核」的两个按钮

```mermaid
flowchart TD
    A[诊断后待审核] --> P{人裁决}
    P -->|通过| B[通过待闭环]
    P -->|驳回，必须给建议/理由| C[驳回修正]

    B --> B1[直接提交 issue<br/>submit_issue]
    B --> B2[直接提交经验<br/>submit_exp]
    B --> B3[修改 issue 草稿<br/>revise_issue + 修改建议]
    B --> B4[修改经验草稿<br/>revise_exp + 修改建议]
    B --> B5[直接关闭<br/>close_ignore，不过 AI]

    B1 --> R1[有效 issue / 无效 issue]
    B2 --> R2[经验已提交]
    B3 --> R3[issue 草稿待审核]
    B4 --> R4[经验草稿待审核]
    B5 --> R5[已忽略]

    C --> C1[改定性趋向<br/>change_disposition]
    C --> C2[重新诊断<br/>diagnose + 补充信息]
    C1 --> S1[改定性待审核]
    C2 --> S2[已诊断待审核]
```

### 2.4 「不用审核」分组（纠正入口）

```mermaid
flowchart TD
    A[不用审核组<br/>known_bug / known_non_bug] -->|点「纠正」| C[补充处理]
    C --> C1[按现状生成 issue 草稿]
    C --> C2[手动输入生成经验草稿]
    C --> C3[重新诊断]
    C1 --> Q[队列 → AI处理中]
    C2 --> Q
    C3 --> Q
```

注意区别：**「待审核」组要先经过一次裁决（通过/驳回）才会进入补充处理**；
「不用审核」组**没有裁决这一步**——机器已按已知经验定性，
点「纠正」按钮直接进补充处理。两组从补充处理往后的流程**完全相同**。

### 2.5 动作组：顺序约束的落法

```mermaid
flowchart LR
    subgraph 合法组A
      A1[revise_issue] --> A2[submit_issue]
    end

    subgraph 合法组B
      B1[change_disposition] --> B2[diagnose]
    end

    subgraph 非法
      X1[submit_issue] --> X2[revise_issue]
      Y1[diagnose] --> Y2[change_disposition]
    end
```

组内**不产生中间审核态**：`[revise_issue, submit_issue]` 回执成功即
`有效 issue`，不停在"草稿待审核"。

### 2.6 一个完整例子

```mermaid
sequenceDiagram
    participant H as 人
    participant P as 平台
    participant E as 执行机

    Note over P: 报告入库，verdict=suspected_bug<br/>未被诊断过 → 未诊断待审核
    H->>P: 补充处理：选 [重新诊断, 生成issue草稿]
    P->>P: 下发前刷新：AI处理中
    P->>E: 下发动作组
    E->>E: ops-unmatched-diagnose → 定性 product_issue<br/>issue 技能 → 草稿
    E-->>P: 回执（diagnose: 已诊断 / issue: 草稿）
    P->>P: 返回后刷新：待审核（诊断后）+ 草稿待审核
    H->>P: 通过
    P->>P: 点按钮即改阶段 → 通过待闭环
    H->>P: 选 [修改issue草稿, 提交issue]
    P->>E: 下发动作组（顺序固定）
    E-->>P: 回执：已提交
    P->>P: 返回后刷新：有效 issue → 已闭环
```

## 三、状态词表（落地用，不再有别的状态名）

### 3.1 `ops_anomaly_item.stage`（问题项处理阶段）

| 值 | 人话 | 何时进入 |
|---|---|---|
| `review_pending_undiagnosed` | 待审核·未诊断 | 入库时未被诊断过 |
| `review_pending_diagnosed` | 待审核·诊断后 | 诊断回执到达，或改定性回执到达 |
| `supplement` | 补充处理 | 未诊断待审核选定动作前；驳回后 |
| `queued` | 已进队列·待下发 | 人选完动作、动作已入库，但批次还没发出去 |
| `ai_processing` | AI 处理中 | 批次已下发执行机 |
| `approve_pending` | 通过待闭环 | 人点通过；或草稿全部产出后 |
| `reject_fixing` | 驳回修正 | 人点驳回；或回执失败/发散 |
| `closed` | 已闭环 | 所有动作都在最终态 |

### 3.2 `ops_anomaly_action.state`（动作状态）

| 值 | 属于哪个动作 | 人话 |
|---|---|---|
| `queued` | 全部 | 已选中、已入库，**批次未下发** |
| `running` | 全部 | 已下发，执行机处理中 |
| `diagnosed` | `diagnose` | 已诊断 |
| `issue_draft_ready` | `gen_issue_draft` / `revise_issue` | issue 草稿待审核 |
| `exp_draft_ready` | `gen_exp_draft` / `revise_exp` | 经验草稿待审核 |
| `disposition_changed` | `change_disposition` | 改定性待审核 |
| `issue_valid` | `submit_issue` | 已提交且有地址可跟踪（**最终态**；有效性由后续从 issue 仓库回捞判定，不在本期内） |
| `issue_invalid` | `submit_issue` | 提交被拒/无效（**最终态**） |
| `exp_submitted` | `submit_exp` | 经验已提交（**最终态**） |
| `ignored` | `close_ignore` | 已忽略（**最终态**） |
| `failed` | 全部 | 动作失败 |
| `diverged` | 全部 | 结论与人要求不符 |

`FINAL_STATES = [issue_valid, issue_invalid, exp_submitted, ignored]`。

### 3.3 阶段推导（`deriveStage`）

输入：该问题项下所有动作的 `state`。纯函数，**唯一**的阶段来源。

```
if 动作数为 0:
    stage = 首次进入（未诊断 ? review_pending_undiagnosed : review_pending_diagnosed）

# 组内部分完成：按"最靠前的进度"算
#   例：[revise_issue, submit_issue]，前者回执 issue_draft_ready、后者仍 running
#   → stage = ai_processing（还有动作在跑）
#   等后者也回来（issue_valid）→ 两个都在最终态 → closed
#   issue 与经验是两条独立的状态线，不互相覆盖
if 存在 running:
    stage = ai_processing          ← 已下发执行机
if 存在 queued 且无 running:
    stage = queued                  ← 进了队列还没下发（见 3.4）
if 同时存在 queued 与 running:
    stage = ai_processing           ← 项级别按"最靠前的进度"算，队列详情由 3.4 的视图给

if 全部动作 ∈ FINAL_STATES:
    stage = closed

if 存在 failed/diverged:
    stage = reject_fixing

if 存在 done 侧（diagnosed/disposition_changed）且无草稿:
    有诊断结果 → review_pending_diagnosed
    只有改定性 → review_pending_diagnosed

if 存在 issue_draft_ready / exp_draft_ready:
    stage = approve_pending  ← 草稿齐了，等人决定提交还是再改

其他: supplement
```

**关键点：`closed` 只在"所有动作都是最终态"时成立。**
只要还有一个动作没到最终态（比如 issue 提交了但经验还是草稿），
就不算闭环——这正是"一个问题可以同时提 issue + 提经验"的落点。

### 3.4 第三个粒度：批次（下发前后怎么区分）

问题项的阶段和动作的状态都只回答"这条处理到哪了"，**回答不了"这批发出去了没有"**。
整批下发是一个独立动作，它有自己的中间态，必须单独建模，否则页面上"在队列里还等着发"
和"已经发给执行机了"会显示成同一个东西——现在就是这个毛病
（`deriveStage` 把 `queued` 和 `running` 都归进 `ai_processing`）。

#### 三个粒度的分工

| 粒度 | 表 | 回答的问题 | 页面上在哪看 |
|---|---|---|---|
| 批次 | `ops_review_batch` | 这批发了没、发了多久、几个回来 | 批次面板（顶部一行） |
| 问题项 | `ops_anomaly_item` | 这条整体到哪个阶段 | 列表行 + 详情阶段条 |
| 动作 | `ops_anomaly_action` | 这条的每个动作各自到哪了 | 详情里的动作清单 |

#### 批次状态（与动作状态正交）

| `ops_review_batch.status` | 人话 | 何时进入 |
|---|---|---|
| `pending` | 尚未下发 | 批已建、还没投递到执行机 |
| `processing` | 已下发·处理中 | 投递成功，等回执 |
| `completed` | 全部回执 | 批内动作全部收到回执 |
| `partial_failed` | 部分失败 | 有动作失败或发散 |
| `cancelled` | 已取消 | 人取消 |

**`pending → processing` 就是"下发前后"的分界。**
`pending` 是既有状态（现在只在投递失败时才会停留），这里把它的语义明确成
"批还没发出去"，不再新增状态——建批与下发是否拆成两次调用是接口细节，
不需要在数据库里多存一个值。

#### 动作与批次的关系

- 动作入库即 `state='queued'`、`batch_id` **立即写入**（属于哪个批是确定的）。
  批次未投递（`pending`）期间动作保持 `queued` —— 这就是"选了动作但整批还没下发"；
- 投递成功后：批次 `pending → processing`，批内动作 `queued → running`；
- 回执到达：动作按结果落各自状态，批次不动，直到批内全回执才转终态。

**判据只有一条**：看动作的 `state`，不看 `batch_id` 是否为空。
`state='queued'` = 已选动作·待下发，`state='running'` = AI 处理中；
这样即使批被取消、动作解绑，状态也不会说谎。

#### 显示规则只有一条：按动作，不分来源

「已选动作·待下发」的判据是**动作的 state**，不是它来自审核还是纠正。

现在的实现是分叉的，这是要修掉的：

| 来源 | 现在怎么判 | 现在显示 | 问题 |
|---|---|---|---|
| 审核 `ops_anomaly_review` | `processing_state='pending'` | 「待下发」 | 只对已裁决的审核行显示；没审核行的异常什么都不显示 |
| 纠正 `ops_anomaly_correction` | `status='pending'` | 「待下达」 | 同一个含义用了另一个词；而且 `status='pending'` 还包含"人根本还没给指示"，两种情形糊在一起 |

新模型下 `ops_anomaly_action` 不区分来源，`state='queued'` 就是"已选动作·待下发"，
所以：**只要这条有问题项选了动作且批未投递，就显示；不存在按来源隐藏的情况。**
审核来的、纠正来的、以及未来任何新入口来的动作，显示规则完全一样。

`status` 那一层仍然要保留区分，但它不进页面主视图：
- 纠正"还没人给指示" = 问题项在 `review_pending_*` / `supplement`，没有动作；
- 纠正"给了指示未下发" = 有 `queued` 动作。

#### 页面必须能回答的三件事

```
批次面板：  批次 #14  [▲ 已组批·未下发  0/5 已回执]  [下发] [取消]
            批次 #13  [● 已下发·处理中    3/5 已回执]  10-29 14:02
            批次 #12  [✓ 全部回执        5/5]          10-29 13:11

列表行：    宕机检查 | 产品问题 | 已选动作·待下发   ← 动作还是 queued（来源：审核 或 纠正，显示一致）
            网络抖动 | 待确认   | AI 处理中          ← 动作有 running
            磁盘告警 | 已知非问题 | 已选动作·待下发  ← 来源是纠正，和审核来源显示同一个词

详情动作：  重新诊断      [已排队·未下发]
            生成issue草稿  [已排队·未下发]
```

三处读的是同一份数据（动作的 `state` 和批次的 `status`），不是三套各自维护的字段。

#### 三个必须定死的细节

1. **「已选动作·待下发」是动作状态，不是批次状态**。人点完动作，动作落 `queued`，
   页面就显示「已选动作·待下发」；整批投递后变 `running`，显示「AI 处理中」。
   批次那边只是 `pending → processing`，不需要额外状态，也不需要超时回收——
   批没发就是没发，`pending` 一行看得见。

2. **同一问题项不允许同时存在两组 `queued|running` 的动作**。
   否则两批各自下发、回执交错，动作状态会互相覆盖。
   提交动作时校验：该 item 已有 `queued|running` 的动作 → 拒绝并提示"这条已在队列中"。

3. **`pending` 批允许人工取消**（`cancelBatch` 已有），取消后批内动作落 `cancelled`，
   问题项回到 `supplement`。不做自动超时：批没投递不会造成执行机侧任何后果，
   人自己看得见、自己决定。

### 3.5 契约定稿（V1 之前定死，两边照它写）

**这三条不能再拖到实现时定。** 平台和技能脚本都由同一方改，不存在"等另一边对齐"，
但也正因为如此，边写边定极易出现一边叫 `issue_url`、一边叫 `url`。

#### 3.5.1 `action_id` 怎么传：随提示词下发

平台建批时把 `action_id` 写进提示词，格式固定成机器可解析的一行：

```
【动作】action_id=8821 action=submit_issue seq=2 group=g-7f3a target=product_issue
```

理由：回执要幂等，就必须能**唯一**指到某一条动作。按 `(batch_id, anomaly_id, action)`
查会撞——同一个 item 可能先 `revise_issue` 再 `submit_issue`，两条动作同名不同 id；
也可能同批出现两条 `diagnose`。只有 `action_id` 是唯一的。

`parse_actions.py` 只解析 `【动作】` 开头的行，不猜自然语言。

#### 3.5.2 回执信封：沿用现有结构，`payload` 按动作分化

`envelope` 四个字段沿用 `receipt_envelope.js` 的既有命名（`version`/`receipt_id`/
`item`/`kind`/`outcome`/`diverged`/`acted`），**新增 `action_id` 一个**：

```json
{
  "envelope": {
    "version": 2,
    "receipt_id": "<uuid4，脚本生成，不接受外部传>",
    "action_id": 8821,
    "item": { "anomaly_id": 234 },
    "kind": "issue",
    "outcome": "ok",
    "diverged": false,
    "diverged_reason": null,
    "acted": []
  },
  "payload": { ... }
}
```

`kind` 仍表示"产出了什么"，与 `action` 是多对一：`gen_issue_draft`/`revise_issue`
都是 `kind=issue`，靠 `action_id` 区分是"新生成"还是"改过"。

#### 3.5.3 `payload` 字段名（全部 snake_case，与现有实现一致）

| action | kind | payload 必填 | 可选 |
|---|---|---|---|
| `diagnose` | `diagnosis` | `disposition`、`confidence`、`evidence[]` | `verdict`、`blocked_reason`（`undetermined` 时必填）、`issue_draft{title,body_md}`、`exp_draft{title,body_md}` |
| `gen_issue_draft` | `issue` | `title`、`body_md` | `labels[]`、`repo{project}` |
| `gen_exp_draft` | `experience_draft` | `title`、`body_md` | `experience_kind` |
| `revise_issue` | `issue` | `title`、`body_md` | `labels[]`、`repo{project}` |
| `revise_exp` | `experience_draft` | `title`、`body_md` | `experience_kind` |
| `submit_issue` | `issue` | **`issue_url`**、`project`、`issue_iid` | `labels[]` |
| `submit_exp` | `experience_draft` | **`experience_id`** | — |
| `change_disposition` | `diagnosis` | `disposition`、`evidence[]` | `summary` |
| `close_ignore` | — | 无（不过 AI，不发回执） | — |

`payload.summary` 对所有 kind 都存在，但**不是任何提交动作的数据源**（沿用旧约束）。

#### 3.5.4 组完成怎么表达：不加信号，平台自己算

不在回执里加"组完成"事件。平台收到任一 `action_id` 的回执后，重新查该 `group_id`
下全部动作的 state，用 `deriveStage` 推导——反正阶段本来就是推出来的，
多一个"组完成"信号反而多一个可能与推导结果不一致的真相。

`receipt.py` 只需按 `seq` 顺序逐条发，不做组级判断。

## 四、落地改造清单

### 4.1 数据层

新表（替代 `ops_anomaly_review` / `ops_anomaly_correction` 承担的"入口"职责；
两张表保留为**审计流水**，不再参与阶段判定）：

```sql
CREATE TABLE ops_anomaly_item (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  result_id VARCHAR(64) NOT NULL,
  anomaly_id BIGINT NOT NULL,
  entry_group VARCHAR(16) NOT NULL COMMENT 'review / correct（按入库时的 verdict 定）',
  stage VARCHAR(32) NOT NULL,
  diagnose_state VARCHAR(16) NOT NULL DEFAULT 'none'
    COMMENT 'none=没诊断过 / undetermined=诊断过但定不了性 / settled=诊断出确定趋向',
  diagnose_summary_json JSON NULL COMMENT '诊断结果：趋向/可信度/证据/待定原因',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_item (result_id, anomaly_id),
  KEY idx_stage (stage)
);

-- 这张表记录的是**人对这条异常做的决定**，不是"待下发的执行队列"。
-- 大部分动作会随批下发（queued → running → 结果态），
-- 但 close_ignore 永远不过执行机：它直接落 ignored 终态。
-- dispatchable=0 表示这个动作没有下发环节，deriveStage 见到它直接算最终态。
CREATE TABLE ops_anomaly_action (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  item_id BIGINT NOT NULL,
  action VARCHAR(32) NOT NULL,
  dispatchable TINYINT(1) NOT NULL DEFAULT 1
    COMMENT '0=不经过执行机（仅 close_ignore）',
  seq INT NOT NULL DEFAULT 0 COMMENT '同一动作组内的执行序号',
  group_id VARCHAR(64) NULL COMMENT '同一次点击产生的动作组',
  state VARCHAR(32) NOT NULL DEFAULT 'queued',
  batch_id BIGINT NULL,
  receipt_id VARCHAR(64) NULL,
  note VARCHAR(1024) NULL COMMENT '驳回理由 / 修改建议',
  target_disposition VARCHAR(32) NULL,
  artifact_id BIGINT NULL,
  error_text TEXT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  KEY idx_item (item_id),
  KEY idx_state (state)
);
```

`ops_anomaly_artifact` 继续用（草稿/提交产物都落在它上面），
补一列 `action_id` 指回产生它的动作。

### 4.2 动作校验（`review_action.js` → `item_action.js`）

- 词表换成 1.3 的 9 个动作；
- 新增 `ORDER_GROUPS`：`{revise_issue: submit_issue, revise_exp: submit_exp,
  change_disposition: diagnose}`，选动作时自动排序；
- 删除"提 issue 与提经验互斥"这条（新设计要求两者可以同时存在）；
- `close_ignore` 与任何下发类动作互斥（选了关闭就没有别的）；
- 保留 `target_disposition` 白名单校验。

### 4.3 回执

沿用信封（`{envelope, payload}`），但 `payload` 按动作类型分化：

| action | payload 必填 |
|---|---|
| `diagnose` | `disposition`、`confidence`、`evidence[]`；`undetermined` 时必给 `blocked_reason`（推断思路 + 为什么无法确认 + 差哪些信息）。`disposition` 为 `product_issue` 时须同时带 `issue_draft{title, body_md}` 与 `exp_draft{title, body_md}`（同一份排查过程抽象成"下次怎么快速认出它不是问题"的定位经验） |
| `gen_issue_draft` / `revise_issue` | `title`、`body_md` |
| `gen_exp_draft` / `revise_exp` | `title`、`body_md` |
| `submit_issue` | **`issue_url`（必填，真实 GitLab 地址）**、`project`、`issue_iid`；失败给 `error`。地址写进 `ops_anomaly_artifact.external_url` 与 `testclaw_anomalies.issue_url`——后续从 issue 仓库回捞状态靠它，漏了就永久失联 |
| `submit_exp` | `experience_id` |
| `change_disposition` | `disposition`、`evidence[]` |
| `close_ignore` | 无（不过 AI） |

回执按 `action_id` 对账，不再按 kind 猜。

### 4.4 前端

- 详情弹窗顶部：**一行阶段条** + 该阶段允许的动作按钮；
- 弹窗主体按"诊断结果 / 证据 / 草稿 / 待定原因"分区（见 4.5）；
- 驳回、修改草稿必须给理由（前端强制非空，后端二次校验）；
- 列表页加「阶段」列，可过滤；
- 「处置路径」相关文案与列全部删除。

### 4.5 诊断结果的展示分区（用户明确要求）

`diagnose` 回执的 `payload` 在页面上分三块，不许混在一起：

1. **定性结论**：趋向 + 可信度 + 结论一句话；
2. **证据链**：每条一个可核验事实（可折叠）；
3. **待定说明**（仅 `undetermined`）：推断思路 + 为什么无法确认 + 还差哪些信息。

第二块和第三块不能合并成一段自由文本——前者是"我查到了什么"，
后者是"我为什么查不出来"，读者要分别判断。

## 五、迁移策略：存量清空重建

现有审核/纠正/批次数据都是此前手工构造的测试数据，**不做迁移映射**，直接清空重建。

理由：这些记录没有动作语义——"人点过驳回"不等于"有一个 `change_disposition` 动作"，
硬映射只能编出一批假 action，让新状态机从一开始就装着脏数据。
新表从零开始，第一批进来的数据就是真实流程产生的。

清空范围（执行前先确认没有非测试数据）：

| 表 | 处理 |
|---|---|
| `ops_anomaly_review` | 清空 |
| `ops_anomaly_correction` | 清空 |
| `ops_review_batch` | 清空 |
| `ops_anomaly_artifact` | 清空 |
| `ops_anomaly_item` / `ops_anomaly_action` | 新建，空表 |
| `testclaw_anomalies` | **保留**（结论本体，报告会重新生成 item） |
| `testclaw_results_new` | 保留 |

`lifecycle_state` 列（P2 引入，前端有引用）保留一版，由 `deriveStage` 映射：
`closed → done`，其余 → 对应中间态。旧接口（`/batches`、`/corrections`）
保留一个版本供执行机过渡，提示词改为新动作组格式，回执双解析
（有 `action_id` 走新路径）。

## 六、分期落地

按"先把状态机立住，再补产物出口"的顺序。每一期都能独立上线并验证。

| 期 | 内容 | 完成标志 |
|---|---|---|
| **V1 数据底座** | 迁移建 `ops_anomaly_item` / `ops_anomaly_action`；`item_action.js` 动作词表 + 顺序组校验；`deriveStage()` 纯函数 + 单测（覆盖 3.3 全部分支） | `deriveStage` 单测覆盖每个阶段的进入条件；动作组顺序断言 `[revise_issue, submit_issue]` 自动排序 |
| **V2 入库与入口** | `report_ingest` 建 item、按 verdict 定 `entry_group`、`diagnosed` 初值；详情接口返回 `stage` + `actions[]`；只读展示，不给按钮 | 一条报告入库后能查到一个 item，stage 正确 |
| **V3 审核入口可用** | 待审核组：通过/驳回按钮（驳回必填理由）；补充处理选动作；**动作落 `queued` 作为「已选动作·待下发」，投递后变 `running`**；回执按 `action_id` 对账；三次刷新时机全接上 | 全链路：入库 → 未诊断待审核 → 补诊断 → 已诊断待审核 → 通过 → 通过待闭环；选了动作后行上显示「已选动作·待下发」，整批投递后变「AI 处理中」 |
| **V4 产物出口** | 草稿类动作落 `ops_anomaly_artifact`；通过待闭环的提交/改草稿；`close_ignore` 不过 AI；四类最终态 | 提交 issue 成功 → `issue_valid`；单个 item 上 issue+经验都到最终态才 `closed` |
| **V4.5 队列可见性** | 列表行区分「已选动作·待下发」与「AI 处理中」（按动作 state）；批次面板 `pending`/`processing`/终态；同一 item 禁止两组在队动作 | 选完动作未投递时行上是"已选动作·待下发"；投递后变"AI 处理中"；取消 `pending` 批后回 `supplement` |
| **V5 纠正入口 + 清空重建** | 不用审核组点「纠正」直接进补充处理；清空审核/纠正/批次/产物四张表（存量均为构造数据），新表从零开始；旧接口降级为兼容 | 清空后列表只剩真实数据；纠正入口可用 |
| **V6 技能侧同步** | ①`ops-review-process` 提示词改动作组格式，写清编排（诊断后调 `ops-experience-manage` / `dfx-submit-product-issue` 产草稿）；②**新增脚本 `parse_actions.py`**（把下发提示词解析成结构化动作组，不让 AI 自己读自然语言记顺序）；③**新增脚本 `receipt.py`**（按动作类型组装并发送回执，自己不手拼 JSON）；④单测覆盖 9 种动作的 payload 校验 | 执行机回执由脚本发出，`action_id` 必然带上；缺必填字段时脚本拒绝发送而非发出半成品 |

**顺序理由**：V1 是纯函数和表，没有行为变化，风险最低；V3 才让人真正能用；
V5 的清空重建放最后，因为要等前面几期语义稳定，否则清完又改表还得再清一次。

### 6.1 为什么技能侧必须有脚本（不能只改文档）

现状：`ops-review-process/` 里**只有一个 `SKILL.md`，没有任何脚本**。
回执是 AI 按文档手拼 JSON 再调接口 —— 它引用的 `render.py` 属于
`dfx-submit-product-issue`，只渲染正文，不发回执。

新契约下这条路走不通，原因是动作从 3 个变成 9 个，且 `payload` 按动作分化：

| 动作 | 必填字段 | 手拼的失败模式 |
|---|---|---|
| `diagnose` | `disposition`、`confidence`、`evidence[]` | 漏 `evidence` → 结论无法核验 |
| `submit_issue` | `issue_url`、`issue_iid` | 漏 `issue_url` → **后续无法从 issue 仓库回捞，永久失联** |
| `gen_issue_draft` / `revise_issue` | `title`、`body_md` | 拼进 `summary` → `INCOMPLETE_PAYLOAD` |
| `close_ignore` | 无（不过 AI） | — |

而且有几件事**必须由代码保证，不能靠提示词**：

1. `receipt_id` 唯一（平台按它做幂等）；
2. `action_id` 对得上（平台按它对账，提示词写"一定要带"不等于真带上）；
3. 动作组按 `seq` 顺序回执；
4. `payload` 必填项校验——缺了就拒绝发送，不发半成品。

**脚本设计**：

```
ops-review-process/scripts/
    parse_actions.py   读平台下发的提示词 → [{action, seq, group_id, target, note}]
    receipt.py         --action-id --state --field k=v ... → 校验后 POST 回执
```

`receipt.py` 的关键行为：
- 按 `--action` 查 PAYLOAD_SCHEMA，缺必填直接 `exit(2)`，**不发送**；
- 自己生成 `receipt_id`（uuid4），不接受调用方传；
- 从 `parse_actions.py` 的输出里取 `group_id`，组内全部完成才发"组完成"信号；
- `--state` 只接受该动作合法的目标态（如 `submit_issue` 只能 `issue_valid`/`issue_invalid`）。

**分期依赖**：这两个脚本的接口依赖平台的回执契约定稿（`action_id` 从哪来、
`payload` 字段名），所以写在 V6 而不是提前写——提前写就得改两遍。
但**不能省略**：不写脚本，9 种动作的手拼回执一定会出错，且出错是静默的
（`INCOMPLETE_PAYLOAD` 只让产物建不出来，不会有人报错给执行机看）。

## 七、明确不做

1. **不把"处置路径"换个名字留下**。这个概念本身被废除，不是重命名。
2. **不让 `closed` 容忍未完成动作**。只要有一个动作没到最终态就不算闭环。
3. **不靠提示词保证动作顺序**。顺序在选动作时合并成组存库。
4. **不在状态里表达"入口分组"**。分组只影响默认入口，是派生值。
5. **本期不判 issue 有效性**。`issue_valid` 只表示"提交成功、有地址可跟踪"，
   有效性要等后续从 issue 仓库回捞。本期只保证把 `issue_url` 存下来。
6. **不定义经验草稿的内容格式**。由 `ops-experience-manage` /
   `dfx-submit-product-issue` 决定，平台只收 `title`/`body_md`。
