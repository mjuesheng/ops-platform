# 经验沉淀闭环设计（对话即入口）

> 目标：运维结束 → 在平台上直接说"把这条记下来" → AI 基于**这段真实对话**起草
> → 人确认/让 AI 改 → 落 git → 下发时整份同步到执行机。
> 没有第二条写入路径，没有第二份存储。

## 一、现状问题（已核实）

1. **经验库和产品知识库物理上放在技能目录里**
   `reliability_helper/skills/ops-experience-match/references/experience`（308K / 38 文件）
   `reliability_helper/skills/ops-unmatched-diagnose/references/knowledge`（4.8M / 475 文件）
   技能升级、经验更新、产品资料更新三类变更混在同一个 git 提交里，改哪个都得走整个技能发布。
2. **两条沉淀路径并存**
   - 老：`anomaly_experience_draft` 草案链（`testclaw-detail.js:780+`）。最后一条停在 10-15，卡在 `publishing`。
   - 新：`ops_experience_write_job` 平台队列，直接改 git 并 push。已跑过 2 次（job:2、job:3，作者 lisi），
     但**没有审核**——`config/roles.yaml` 里 `experience_library_editor_all: true`，任何人都能写。
3. **`ops-experience-worker` 从未实机跑过**
   无调度器、无平台列表接口（`NO_ACTION_SOURCE`），只能手工喂 JSON。老链路的确定性渲染/hash/发布
   在新路径里已被平台 `experience_repo.js` 取代。

## 二、目标形态

```
                    ┌────────────────── 平台（唯一写入点）──────────────────┐
用户在与 AI 的对话里说         │                                                      │
"把这条记下来"          ──────▶│ ① 起草：后端拉这段会话的真实消息                       │
                              │ ② 生成经验正文（AI）+ 平台算索引/数字（脚本，不用 AI）  │
                              │ ③ 人工确认 / 对话里让 AI 改                            │
                              │ ④ 入队 → 改克隆 → commit → push                        │
                              └──────────────────────────────────────────────────────┘
                                          │
                                          ▼
                              testclaw-agents@<branch>
                              knowledge/experience/   ← 独立目录
                              knowledge/product/      ← 独立目录
                                          │
                                          ▼  下发前按 commit 同步整份工作副本
                                   执行机（只读消费）
```

**两条库独立出来，但仍在这个仓库里**——不另起仓库，因为下发同步的单位就是 commit，
拆仓库会引入"代码一个版本、经验另一个版本"的对齐问题。

```
testclaw-agents/reliability_helper/knowledge/
├── experience/                     ← 从 ops-experience-match/references/experience 迁出
│   ├── 00_ops_exp/
│   ├── 01_ops_cmds/
│   ├── 00_经验库索引.md
│   └── 经验查询.md
├── product/                        ← 从 ops-unmatched-diagnose/references 迁出
│   ├── sources/                    ← 白皮书切片
│   ├── releases/kb-<ts>/           ← 已发布的卡片版本
│   └── active.json
└── README.md                       ← 说明这两个目录由平台维护，不要手改
```

技能里只留一个软链或指针文件（`references/experience → ../../knowledge/experience`），
这样技能代码改动不再触碰经验内容。

## 三、对话式沉淀的具体机制

**入口**：不需要新页面。在 AI 会话里说"把这条经验记下来"，或者点会话顶部的
「沉淀为经验」按钮，都调同一个接口。

**后端起草**（新增 `POST /api/ai/sessions/:cid/experience-drafts`）：
1. 平台用自己的 token 读设备 `GET /api/v1/conversations/:cid/messages`——**这是真实对话原文**，
   不是 AI 记忆里复述的。这一步是整个设计成立的前提。
2. 取出可沉淀的片段：用户的症状描述、AI 的诊断结论、执行的命令和结果、最终处置。
3. 交给 AI 只做一件事：**写正文**。给它的输入是上面这些真实片段 + 目标文件的结构模板。
4. 正文之外的一切（归属文件判定、条目编号、三处索引的计数）由平台的
   `experience_repo.js` 里的脚本算——沿用现有 `applyOp`/`syncAllIndexes`/`verifyIndexes`，
   **AI 不碰数字**。

**人在对话里改**：草案先回给会话，以"待确认卡片"的形式显示正文 + 将要写入的文件 + 将变化的索引。
不满意就继续说「第三段改成…」，平台把这条修正意见连同当前正文再交给 AI 重写一次。
每一轮修正都记在草案的 `revision_history` 里，最终 commit 里带 `by:<user>`。

**留痕**：`ops_experience_write_job` 已有 `requested_by`/`commit_sha`/`changed_files_json`；
补三个字段：
- `session_id`（从哪段对话沉淀的）
- `draft_history_json`（每次 AI 重写的版本）
- `review_mode`（`direct` = 维护人直接写 / `conversation` = 对话起草后确认）

出问题时能回答：这条经验是谁、在哪个会话、改了几版、谁确认的、commit 是哪个。

## 四、权限

`config/roles.yaml`：
```yaml
experience_library_editor: []        # 实际维护人名单，填写工号
experience_library_editor_all: false # 生产必须 false
```

关闭 `_all`。当前是 `true`，等于全网可写。

## 五、产品知识库

沿用同一套：独立目录 + 平台为写入点 + git 为出口。
现有 `product_knowledge.js`（K01-K05）的草案/审核/发布三态可以保留，
但要把它写的目标从"技能目录里的 staging"改成 `knowledge/product/`，
并且和 experience 共用同一个 commit/push 通道。

`install_product_kb` 那条动作直接删——它现在只做一次"文件在不在"的探测，
不做任何安装，属于假动作。

## 六、要删的

| 对象 | 理由 |
|---|---|
| `ops-experience-worker` 整个技能 | 无调度、未实机运行；职能已被平台 git 链取代 |
| `ops_experience_draft` 旧草案链（`experience_draft.js` + `testclaw-detail.js` 的草案面板） | 与新链重复，最后一条卡死在 10-15 |
| `install_product_kb` 动作 | 只探测不安装 |
| `ops_skill_target` 表 | 已在上一轮确认无调用方（表可以留作历史，代码不再写） |

## 七、分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| 1 | 搬目录：experience / product 移出技能目录到 `knowledge/`，技能侧改指针 | 技能能跑、路径解析正确、git 历史保留 |
| 2 | 权限收紧 + 对话起草接口（读真实消息 → AI 写正文 → 脚本算索引） | 在一个真实会话里说"记下来"，得到一份草案 |
| 3 | 对话内修正（多轮重写 + history 留痕） | 连续说两次"再改"，草案版本递增，commit 带 by |
| 4 | 产品知识并入同一通道；删旧草案链、删 worker、删 install_product_kb | 老页面下线后无 404，全量测试绿 |
| 5 | 下发前同步整份 commit（沿用已定方案） | 改一条经验 → push → 派发 → 机器同步到该 commit |

## 八、需要你拍板的两点

1. **搬迁方式**：`git mv` 保留历史，还是复制新目录 + 旧目录留一份只读兼容？
   前者干净，后者对还没更新的执行机安全。
2. **第五阶段的优先级**：先把 1-4 做完（经验能写、能审、能留痕），还是同步把下发前同步一起做？
```
