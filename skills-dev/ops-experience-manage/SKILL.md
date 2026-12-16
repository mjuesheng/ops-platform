---
name: ops-experience-manage
description: 运维经验库的管理技能，负责运维经验的增删改查操作及经验情况统计。
version: 1.4.2
author: DFX Test Team
trigger: >
  当用户提到"经验管理"、"增加经验"、"修改经验"、"删除经验"、"经验维护"、"更新经验"、"添加经验"、
  "经验统计"、"经验情况统计"、"经验库统计"、"经验产出统计"时，使用此技能。
---
## 输出与思考语言（强制）

**思考过程（reasoning）和对用户的全部回复，必须使用中文。**
包括中间进度、命令解释、结论、报告正文，一律中文；只有在必须引用原文
（命令输出、日志片段、文件名、URL、代码、英文专有名词）时保留原文，
不要为了"显得专业"整段改回英文。

# 运维经验管理

## 一、核心要求（增删改查）

### 1.0 工作方式：技能自己操作仓库，两阶段 + 会话内人工审核

经验库的写入由**本技能自己**完成：技能持有一份 wiki 仓库克隆，自己同步、自己改文件、
自己算索引、自己 commit/push。**不依赖平台**——认证走 `--token` 或环境变量，
不改任何平台配置就能跑。

**审核就在当前这个 AI 会话里完成**：没有常驻进程可以阻塞等待，执行主体是会话，
所以分两个阶段——第一阶段把改动准备好并输出 diff，AI 把 diff 摆给用户看，
用户在当前会话里明确同意后，AI 才进入第二阶段做实际提交与合并。

```
阶段一 prepare：同步 → 改正文 → 重算索引 → 校验 → 输出 diff → 返回
                      ↓（AI 把 diff 展示给用户，在本会话里等一句确认）
阶段二 commit： 用户确认 → 本地 commit → 拉取/rebase 到远端 → 修正索引 → push
```

阶段二的顺序不能颠倒：**必须先本地提交，再 rebase，最后 push**。
`git rebase` 要求工作区干净，先 rebase 再提交只会得到"不能变基：您有未暂存的变更"，
"推前先 pull"就成了一句空话。所以顺序固定为：

1. 本地 `commit`（此时改动已经固化，rebase 才有干净的工作区）；
2. `git fetch` + `rebase origin/<branch>` 把本地提交回放到远端最新之上；
3. rebase 若产生冲突 → **脚本不合并，把 rebase 停在冲突点**，输出冲突原文交给 AI
   （见 1.2）。AI 改好文件后 `resolve` 登记、`proceed` 继续；绝不带着冲突标记推送；
4. `proceed` 里重算索引（一条经验一次提交，索引变化随本次提交一起走）；
5. `push`。被拒（远端又有人推了）→ 重新同步再推一次，重试时遇到冲突同样交给 AI，
   **永不 force**。

**AI 必须做的事**：阶段一结束后，把 `prepare` 输出里的 `diff` 完整展示给用户
（改动的文件、新增/删除的条目、索引数字变化），然后**等待用户在当前会话里回复**再执行阶段二。
用户没说同意，就不加 `--approved`。不得跳过审核，更不得自己替用户决定"通过"。

### 1.1 阶段一：准备待审

**经验ID（强制）**：每条经验的属性表第一行必须是
`| **经验ID** | <8位小写十六进制> |`。新增时由 `draft` 自动生成并写进正文、
随输出返回 `experience_id`；直接 `prepare` 时可用 `--expected-id` 传入草稿里的 ID，
不传则脚本生成。更新经验必须保留原 ID：条目里缺失 ID 直接拒绝（不会悄悄发新 ID），
`--expected-id` 与原 ID 不一致也拒绝，**经验ID 一旦分配不得更换**。
历史条目已由 `scripts/migrate_experience_ids.py` 统一补齐。

**create**（新增经验，正文由 AI 按 `经验维护.md` 写好再传入）：

```bash
python scripts/experience_write.py prepare \
    --op create \
    --file 00_ops_exp/03_告警检查经验库.md \
    --title "某告警的新处理办法" \
    --body-file /tmp/new_experience.md
```

**update / delete**（改动结构复杂，由 AI 直接编辑目标文件后跳过写入）：

```bash
# 1) AI 先用编辑器改好目标文件（按 经验维护.md 的规范）
# 2) 再让脚本重算索引并开审核
python scripts/experience_write.py prepare \
    --op update --skip-write \
    --file 00_ops_exp/03_告警检查经验库.md \
    --title "某经验的更新说明"
```

输出关键字段：
- `stage: "awaiting_review"`
- `experience_id`：本条经验的 8 位 ID（回执/引用都用它）
- `diff`：**这段要完整展示给用户**，这是审核的全部依据
- `review_file`：待审记录落在仓库根下的 `.ops-experience/pending-review.json`（在库目录之外，
  不会被提交带进经验库），阶段二据此确认"确实审过"
- `conflicts.manual[]`：有冲突时（脚本不合并）需 AI 自行处理的文件清单

**索引数字只由脚本算**：不要自己在正文写"共 N 条"，也不要手改任何索引文件。

### 1.1-bis 草稿模式（供诊断 / 审核流程调用）

`ops-unmatched-diagnose`、`ops-review-process` 需要"经验草稿"时，调用
`experience_write.py draft`，**不要自己写经验正文，也绝对不要用 prepare 生成草稿**。

```bash
python3 scripts/experience_write.py draft \
  --title "现象一句话" --body-file /tmp/draft.md \
  --file 00_ops_exp/03_xxx.md \
  --applicable-scenario "..." --trigger-condition "..."
# 更新已有经验时加 --op update，正文里必须保留原「经验ID」行
```

- 输入：候选经验事实（现象、根因、处置、验证）。**调用方自行判断哪些候选值得沉淀**
  ——通常只有一条，不要把没定性的候选批量预生成。
- 执行：`draft` 是**纯本地**命令。它不克隆、不 fetch、不看工作区、不重算索引、
  不写待审记录、不碰任何 git 状态，因此不受经验库当前脏不脏影响，也不会污染库。
- 输出：`{"kind": "experience_draft", "experience_id": "<8位ID>", "title": ...,
  "body_md": ..., "applicable_scenario": ..., "trigger_condition": ...,
  "status": "draft"}`。`body_md` 的属性表里已经带上 `| **经验ID** | ... |`；
  后续 `prepare` 用 `--expected-id` 传同一个 ID，`commit` 输出也会回带。
- 后续：用户确认之后，**才**走 `prepare` → 展示 diff → `commit --approved`。
- **禁止**：用 `prepare` 出草稿（它会同步仓库、重算三处索引、写待审记录，
  既慢又会因库里的无关改动失败）；草稿阶段 commit/push。

为什么分开：以前规定草稿走 `prepare`，等于"只是想看一版文案"却触发了完整入库准备。
诊断阶段一次要出多条草稿时会连跑多次完整链路，其中任何一次撞上库里别人留下的
改动（产品索引写的 manifest、`.last-sync`）就整批失败。`draft` 把这个职责拆开。

`经验维护.md` 的模板、字段与校验的**唯一事实来源是本技能**。调用方只传事实、
接结果，不得复制这些规则，也不得自行校验草稿格式。

### 1.2 冲突处理：脚本不合并，交给 AI 判断

**脚本绝不自动合并冲突。** 冲突意味着两个人改了同一处，正确结果取决于这两段内容
到底在说什么——两条经验是否重复、结论是否矛盾、索引数字该是多少。机械地"两边都留下"
会把互相矛盾的结论同时写进经验库，比停在冲突更糟。

遇到冲突时脚本做的只有一件事：把 rebase **停在冲突点**，返回 `stage: "conflict"`
和每个冲突文件的原始内容（含 `<<<<<<< / ======= / >>>>>>>` 标记）。

AI 拿到后要做的：

1. 读完整文件（不只是冲突块），理解两边各自在讲什么；
2. 需要看某一侧的完整原版时，用 `git show :2:<path>`（我方）或 `:3:<path>`（远端），
   脚本在 `conflict_files[].ours_ref` / `theirs_ref` 里给了引用；
3. 自己改文件，写出**正确的最终内容**，确保不留任何冲突标记；
4. `--path <文件>` 逐个登记：`experience_write.py resolve`（脚本会检查标记是否清干净，
   有残留就拒绝，退出码 10）；
5. 全部处理完调 `experience_write.py proceed`：重算索引 → 继续 rebase
   （可能又冒出新冲突，仍会原样返回给 AI）→ push。

索引文件冲突同样交给 AI 判断：脚本不会"取远端"。索引数字不许手改，
`proceed` 里会重算，但如果两边都新增了条目，**内容两边都得在**，这是只有读懂才能决定的。

`prepare` 和 `commit` 两个阶段都会走这套；`commit` 时若有冲突，
本轮提交已经落到本地（rebase 要求工作区干净），但**不会推送**，等 AI 处理完再 `proceed`。

**绝不 force push。** push 被拒说明远端有新提交，脚本会自动重新同步并再推一次；
仍然失败就报错让人处理，不会覆盖别人的提交。

**中文文件名不受影响**：内部所有 git 读路径的命令都关了 `core.quotepath`，
拿到的路径是真实的 `03_告警检查经验库.md`，不会变成 `\345\221\212...` 这类转义，
展示给用户的 diff 也能直接看到中文路径。

### 1.3 阶段二：用户在会话中确认后提交推送

用户在会话里明确同意本次改动后：

```bash
python scripts/experience_write.py commit --approved --approved-by <确认人>
```

脚本会：
1. 确认存在待审记录且带了 `--approved`，**否则一律拒绝提交**（退出码 7）；
   这是流程约束：AI 不得在用户没同意时加 `--approved`；
2. 再校验索引一致（退出码 6）；
3. 检查远端：没有远端就推不出去 → 直接失败（退出码 13），**不做本地 commit**；
4. **本地 commit**（先固化改动，rebase 才有干净工作区）；
5. 拉取并 rebase 到远端目标分支，冲突在本地解决；
   解决不了 → 中止并报人工处理（退出码 8），**已提交的本地 commit 保留、不推送**；
6. 冲突改动重算索引并并入这次提交，然后 push，输出 `stage: "pushed"` 和 `commit`。

若 rebase 后本地改动被远端完全覆盖（双方提交了同样内容），输出 `stage: "noop"`，
这是正常结果，不需要重试。

没有远端时的返回是**明确的失败**：`ok: false`、`stage: "not_pushed"`、退出码 13；
不要把它当成本地提交成功。经验必须真正 push 到远端才算入库，回执只能用
`stage: "pushed"` 的 `commit` sha。

**认证**：git 凭据来自 `--token`，其次配置文件 `~/.ops-experience/token`
（平台注入的位置），再次环境变量 `OPS_WIKI_TOKEN` / `OPS_EXPERIENCE_GIT_TOKEN`；
都没有时交给 git 自身的凭据配置（credential helper、SSH key）。技能不向任何平台
索取凭据，也**不要**把 token 写进命令行。

**提交人身份（溯源）**：`--user` / `--email` 缺省取环境变量 `OPS_USER_NAME` /
`OPS_USER_EMAIL`，**由平台按 aTrust 统一身份登录态注入**（姓名 + 工号拼的邮箱），
不需要也不应该手填。规则：

- 姓名和邮箱**成对生效**。只给一个时整组不注入，避免产生
  `郝伟59032 <user7@example.com>` 这种半人半机的署名。
- `author` 与 `committer` **强制同值**（脚本已保证），rebase 后不会分叉。
- 提交信息带 `[by:<审核人> author:<提交人>]`：`by:` 是会话里点同意的人，
  `author:` 是实际署名的人。**审核人不能顶替提交人**。
- 环境变量缺失时回落执行机 `git config`，此时提交信息没有 `author:` 标签，
  说明这条提交没有平台注入的身份——事后据此判断"查不到具体的人"。
- 身份**只由平台注入**，AI 不得自行用 `--user` 指定别人的名字。

### 1.4 经验类型与存放位置

- 简单经验按检查类型落 `01-04` 合集：
  `01_环境初始化经验库.md` / `02_日志检查经验库.md` / `03_告警检查经验库.md` / `04_专项检查经验库.md`
- 复杂经验落 `99_复杂经验库/`（一条一个文件）
- 临时经验落 `98_临时经验库/`（带过期时间）
- 正文结构（匹配条件/执行动作/结论）按
  `skills/ops-experience-match/references/experience/经验维护.md` 生成

### 1.5 确认完成

- 阶段一：已把 `diff` 完整展示给用户，并明确询问"是否按此提交"
- 阶段二：用户明确同意后，`stage=pushed` 且有 `commit` sha
- 若 `conflicts.manual` 非空：必须把文件清单展示给用户，说明需要人工确认的内容

## 二、经验情况统计

### 2.1 触发条件

当用户提到"经验统计"、"经验情况统计"、"经验库统计"、"经验产出统计"等需求时，进入此分支。

### 2.2 强制要求

**必须调用** `scripts/analyze_experience_stats.py` 主入口。禁止 AI 自行统计经验数据、禁止跳过脚本、禁止编造统计数据、禁止对脚本产出的 report.md 做二次手工编辑（脚本一次性生成最终文本，含表格与分析观察，无 TODO 占位）。

### 2.3 调用方式

```bash
python scripts/analyze_experience_stats.py \
    --repo-root <仓库根路径> \
    --output-dir <输出目录> \
    [--product 可靠性]
```

示例：
```bash
python reliability_helper/skills/ops-experience-manage/scripts/analyze_experience_stats.py \
    --repo-root . \
    --output-dir /tmp/experience_stats
```

### 2.4 输出

- `{output_dir}/report.md` — Markdown 报告，3 个章节（脚本一次性生成最终文本，**无 TODO 占位、无需 AI 后处理，三章节均只含表格，不再附加观察文字描述**）：
  1. **总览** — 合并表：行=经验类别（简单经验 / 复杂经验 / 临时经验 + 合计），列=经验数 / 占比 / hci / scp / acg。同一张表既能看经验类型分布，又能看每类经验在三个产品上的覆盖数；一条经验适用多个产品时各计一次，故 hci/scp/acg 列合计大于经验总数
  2. **人视角总览统计**（行：author，列：经验分布）— 每个 author 在三大类经验上的归因总数，合计行列合计采用第一章 category_counts（当前工作区口径），保证与第一章数字一致
  3. **人视角新增/修改统计**（行：author，列：时段，单元格：新增 X / 修改 Y）— 单元格内同时呈现该 author 在该时段的新增数与修改数，避免拆成两张表；时段相互重叠（如本周⊂本月），故不设合计列
- stdout — JSON 摘要，含 `total` / `category` / `conclusion_dist` / `env_dist` / `category_env`（类别×产品交叉）/ `by_author_category` / `by_author_add` / `by_author_modify` / `report_path` 等字段

### 2.5 统计口径

- **经验条目计数**：简单经验（01-04 文件）按 `### 经验名称` 三级标题数计；复杂经验（99_复杂经验库）与临时经验（98_临时经验库）按 .md 文件数计（排除 `00_*索引.md`）
- **时段定义**：周一为周起始，1 日为月起始；以脚本运行日为基准日
- **新增 vs 修改**：
  - 新增 = 该经验条目在 git 历史中首次出现的 commit（按 commit date 归入对应时段）
  - 修改 = 后续 commit 中存在非空白/换行的有效内容变更（用 `git diff -w --ignore-blank-lines` 判定）
- **按人统计**：基于 git author，机器人（如 OpenClaw Agent）与真人同等对待
- **当前所有经验按人归因**：每条经验按其在 git 历史中**首次出现**的 commit 的 author 归因，并按所属经验类型（简单/复杂/临时）累加到该 author 名下
- **环境类型（产品）分布**：支持的产品为 hci / scp / acg。读取每条经验的 `**环境类型**` 字段归一化为上述产品（`HCI`→`hci`；`所有`/`全部`/`通用` 展开为 hci, scp, acg）；一条经验适用多个产品时各计一次，故环境类型分布的表内行合计不等于经验总数

### 2.6 AI 协作者工作流

1. 运行 `analyze_experience_stats.py`，捕获 stdout 的 JSON 摘要
2. 直接读取并交付脚本生成的 `report.md`（脚本已一次性写入表格与分析文字，**无需再填 TODO**）
3. 将 `report.md` 路径与关键统计摘要返回给用户

### 2.7 禁忌

- 不得跳过 `analyze_experience_stats.py` 直接生成报告
- 不得在报告中编造统计数据（必须基于脚本输出的 JSON 摘要）
- 不得对脚本产出的 report.md 做二次手工编辑或追加 TODO 占位
- 不得修改经验库数据文件（统计是只读操作）
