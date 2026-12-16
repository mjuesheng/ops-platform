---
name: cs-cloud-task
description: Use when a user mentions cs-cloud or Multica tasks, assigned work, task numbers, or cs-cloud task CLI output/errors and asks to list, inspect, prepare, deliver, review, recover, or delete a task; do not use for generic TODO or programming task management.
compatibility: "列表解析依赖 scripts/extract-task-list.mjs，要求 Node.js >= 18，跨平台（Windows/Linux/macOS）；其余命令只需 cs-cloud CLI。"
---

# cs-cloud 本地协作任务

按用户旅程推进：**查看任务列表 → 查看任务详情 → 在本地处理任务 → 交付完成（worker）或审查（critic）**。每轮只推进一个阶段；不要把"本地改完"当作交付完成，也不要把"处理并交付"当作交付确认。

执行效率目标是接近直接跑 CLI：每次用户目标只发起必要的最少 `cs-cloud` 调用；列表解析由脚本确定性完成，不依赖模型推导。底层命令、argv、信封、审查预览/确认、交付流程必须遵守 [CLI 契约](references/cli-contract.md)。

**交付统一走 git+PR 管线**：worker 本地 commit/push 后用 `cs-cloud workflow deliverable submit` 开 PR 并上报，再用 `cs-cloud workflow task complete --summary` 完成；具体命令以任务目录内 `DELIVERY.md` 预填为准。critic 的 `task review` 流程不变。

## 调用预算（happy path ≈ 4 次 CLI 调用）

| 阶段 | CLI 调用 | 确定性支持 |
|---|---|---|
| 列表 | `cs-cloud task list --view agent-list --json` ×1 | stdout 落盘 → `node "<skill 基目录>/scripts/extract-task-list.mjs" <文件>` ×1 → 读 manifest/bindings/分页 |
| 详情 | `cs-cloud task get <task_key> --json` ×1 | — |
| 处理 | `cs-cloud task handle <task_key> --workdir "<session cwd>" --json` ×1 | — |
| 交付（worker） | 按 `DELIVERY.md` 预填命令逐仓 `cs-cloud workflow deliverable submit …` ×N → `cs-cloud workflow task complete --summary "<摘要>"` ×1 | 命令已预填（`--deliverable` 从手册清单代入），照抄执行，不自行拼参数 |
| 审查（critic） | `review`（预览）×1 → 确认 `review --confirm <id>` ×1 | — |

worker happy path：`list → handle → 本地 commit/push → deliverable submit（逐仓）→ complete`；critic happy path：`list → handle → review(预览+确认)`。审查是契约强制的预览+确认闸门，不合并；交付命令没有预览闸门，直接执行但必须幂等可重试。除此之外不增加任何调用。

## 快速执行

- `list` 直接执行上面的命令，不要先调用 `--help`、`task --help` 或 `task help`。
- 已有可信序号绑定时，`get`/`handle` 直接用绑定的完整 `task_key`；不要重新 `list`。
- 列表解析只走一次脚本路径（落盘 → 跑脚本 → 读产物）；不读原始大文件、不内联重解析、不用第二次 CLI 调用"验证"。脚本路径必须用本 skill 基目录（加载 skill 时显示的 `Base directory for this skill`）拼出**绝对路径**，不得相对当前工作目录解析。
- 直接从 `PATH` 调用 `cs-cloud`；只有出现 command-not-found 时才做一次程序定位，不要搜索用户目录。
- 只有遇到未知 schema、未知参数/动作或契约明确要求重新获取 catalog 时，才调用一次 `cs-cloud task help --json`；不得尝试多种 help 形式。`workflow deliverable submit` / `workflow task complete` 不属于 task catalog，命令以 `DELIVERY.md` 预填 argv 为准。
- 不向用户播报"解析输出""跑脚本"等例行步骤；成功时直接给结果。

## 1. 查看任务列表

CLI 是事实来源。`list` 只调用一次，解析交给脚本，展示直接采用脚本产物：

1. 执行 `cs-cloud task list --view agent-list --json`，把 stdout 落盘到临时文件（工具已持久化时直接用该路径）。
2. 调用脚本，路径必须是 **skill 基目录下的绝对路径**：`node "<skill 基目录>/scripts/extract-task-list.mjs" <落盘文件> --output-dir <全新临时目录>`（只调用一次；输出目录必须是不存在的新目录）。`skill 基目录` = 加载本 skill 时显示的 `Base directory for this skill`；不要相对当前工作目录写 `scripts/extract-task-list.mjs`。读取其产物：
   - `manifest.json`：`count`（需处理数）、`history_hidden`（隐藏历史数）、`phase_counts`（各阶段计数）、`page_files`、`bindings_file`；
   - `bindings.json`：序号 → 完整 `task_key`；
   - 分页文件：每页数组，每项含 `title_line`、`detail_line`（两行展示字段，直接照抄）与 `phase_label`、`status_label`、`recommended_action`、`secondary_actions`、`flag_hints` 等数据字段（供选项行与详情流程使用，不在列表行展示）。
3. **直接渲染**，不做任何推导、不人工排序/分组/编号：
   - 计数头用 `manifest` 拼：`当前需处理：<count> 项（成果审查 <A>｜返工 <B>｜首次执行 <C>；历史 <history_hidden> 项已隐藏）`；
   - 每个任务输出两行：第 1 行 `<序号>. <title_line>`，第 2 行缩进对齐输出 `<detail_line>`。两行内容全部照抄脚本产物（脚本已完成标题去重/截断/无 Issue 标记/同名消歧，以及阶段/下一步/角色/工作区/备注的组装与空字段省略），不做任何改写；轮次版本、flag 提示与 `status_label` 保留在分页项 JSON 中，不在列表展示；
   - 末尾提示：`列表不含完整要求；查看任务后展示目标、验收条件和前置成果。`
4. 末尾给可直接回复的选项，动作取自该任务 `available_actions`（用 `recommended_action` 作为首选，其余放入括号）：

```text
当前需处理：<N> 项（成果审查 <A>｜返工 <B>｜首次执行 <C>；历史 <M> 项已隐藏）

 1. <title_line>
    <detail_line>
 2. <title_line>
    <detail_line>
...
列表不含完整要求；查看任务后展示目标、验收条件和前置成果。

查看 2｜处理 2｜刷新
```

序号按 `bindings.json` 顺序编号，右对齐两位（` 1.`…`10.`）；`detail_line` 缩进 4 个空格，与 `title_line` 首字符对齐。

序号绑定以 `bindings.json` 为准。刷新或过滤后作废旧序号，要求用户重新选择，不得把旧序号套到新列表。已有可信绑定时后续 `get`/`handle` 直接用绑定 `task_key`，不要重新 `list`。脚本失败时停止并报告契约失败，不要回退到内联解析。

## 2. 查看任务详情

用户选择序号后，用绑定的完整 `task_key` 执行 `cs-cloud task get <task_key> --json`（1 次调用）；查看本身不得触发 `handle`/交付/`review`。动作前后都确认使用同一个完整 `task_key`，并核对返回的 `data.task_key` 完全匹配。

按固定顺序输出：

```text
任务：<标题>
这是：<首次执行｜返工｜成果审查｜待确认>；你的角色：<执行者｜审核者｜待确认>

要完成的结果：<objective/goal 的中文摘要>
完成标准：<acceptance_criteria>
需要交付：<required_deliverables>（标出缺失项）
前置成果/参考输入：<predecessor_results>
返工原因：<rework_reason，仅返工时展示>
本地位置：<local.directory，已准备时展示>

现在：<当前状态和 flags>
建议：<下一动作>
这一步会：<动作效果>
之后：<下一阶段>
```

英文目标、验收条件和交付物要给中文摘要，必要时保留原文依据，不直接倾倒 JSON。缺少目标、验收条件，或任务声明为必需的交付物/前置成果实际不可用时，明确标记"任务说明不完整"，暂停准备并建议查看详情或联系任务发起人。任务未声明前置成果时不得误判为缺失。

## 3. 在本地处理任务

只有用户明确要求开始处理后才执行 `handle`（1 次调用）。**"处理 N" 直接 handle，不再强制先 get**；从列表行补一句任务背景（Issue/标题/阶段），用户需要完整要求时再 `get`。

执行前检查 CLI 返回的动作和 flags：`cloud_state_unverified`、`write_authority_lost`、`dirty` 或目录冲突会阻断可能覆盖本地成果或推进云端的操作；`offline` 会阻断云端写入和需要联网的准备，但已准备目录仍可继续本地编辑。不要覆盖、回滚、清理用户修改。

调用时必须显式传入当前会话的绝对工作目录：`cs-cloud task handle <task_key> --workdir "<session cwd>" --json`，不要依赖执行工具的隐式进程 cwd。准备结果中的 `directory` 是任务实际目录。它不会提交或覆盖云端结果。

准备前置成果时要求同一版本的正文、SHA256 和来源（provider、repository、ref、commit、path）。正文不可用且没有明确空正文标记时停止并报告 `material_content_unavailable`。准备前后摘要不一致时报告 `input_material_modified`，不得提交旧材料或覆盖本地修改。

准备成功后固定报告：

```text
本地任务已准备：<实际目录，可在 IDE 打开>
已准备：<任务材料、前置成果及版本/来源>
交付物：<required/optional 清单，标出缺失项>
交付设施：<worker 时：DELIVERY.md 预填交付命令；含文件交付物时：delivery/ 交付仓检出（node 分支）；代码仓已检出任务分支并配好推送>
当前：<可编辑｜返工中｜离线可编辑等>
下一步：在本地完成后按 DELIVERY.md 交付并完成（worker）。
```

worker 工作区由统一交付管线产出：代码仓检出在任务分支 `member-tasks/<nodeRunID>-<role>-<attempt>` 上（已配好推送凭据）；含文件交付物时 `delivery/` 内是交付仓 node 分支的检出（审查目标为 inst 分支）；`DELIVERY.md` 是预填好的交付手册；`.cs-cloud.env` 承载任务上下文与推送凭据，内含令牌——禁止读取、回显或编辑。critic 工作区没有这些交付设施，也不要给 critic 展示交付指引。

重新 `handle` 会把 `delivery/` 检出重置到分支顶端：已推送的工作保留，未推送的交付改动会丢失，返工意味着重做。返工再 `handle` 前先向用户说明这一点；用户要求保留未推送改动时，先复制到安全位置。

## 4. 交付或审查

根据 CLI 返回的角色和动作选择一个分支：worker 交付成果，critic 审查成果。

### 交付成果（worker）

严格按任务目录内 `DELIVERY.md` 的预填命令执行，不自行构造或改写参数：

1. 在对应检出内完成修改后提交推送：代码仓在其任务分支上 `git add -A && git commit && git push origin <任务分支>`；含文件交付物时在 `delivery/` 检出内提交推送到 node 分支。
2. 逐仓运行预填的 `cs-cloud workflow deliverable submit --repo <clone_url> --forge gitea --source <分支> --target <分支> --title '<标题>' --deliverable <id>`（`<id>` 从手册交付物清单代入，可省略）。在任务目录树内运行即可（CLI 自动加载 `.cs-cloud.env`，不需要 `--task`）。该命令开 PR 并上报：重复执行幂等（PR 已存在时复用并提示 reused），失败重跑安全。
3. 在任务目录内运行 `cs-cloud workflow task complete --summary "<业务摘要>"`。它把完成信号路由到成员任务链路；`--pr-url` 不用于成员任务（PR 链接由 deliverable submit 上报，传了会被忽略并提示）。outcome 为 `completed`；`already_completed` 是重放幂等，视为成功。

判读：deliverable submit 打印 PR URL（新建或 reused）即上报成功；complete 输出 `outcome: completed`（或 `already_completed`）与 "Task completion delivered. You may stop." 才算完成。完成后 worker 任务即释放、critic 自动派发——不要再对该任务执行任何写操作，也不要把 complete 当作可重复的刷新动作。

失败处理：deliverable submit 报 "merge conflicts" 时（CLI 本次调用已多次复核 mergeability）稍候原样重跑一次再判断；持续报错才检查两分支实际差异。complete 失败时输出文本会给出指引，按指引原样重跑同一命令即可，不会产生重复完成。

### 审查成果（critic）

首次 `review` 只生成预览（1 次调用），展示被审查成果、验收条件对应情况、拟通过/退回结论、退回原因和对后续角色的影响。退回必须有明确原因；确认后才执行结论。

被审查成果以 CLI 物化的形态呈现在 `input/previous-results/`（前置链路为 `input/predecessors/`）：每个交付物一个 `.md` 文件（按 deliverable ID 的安全形式命名，ID 不安全时以其摘要命名）；PR 类交付的 PR 链接记录在任务 manifest 对应条目的 `origin.source_url`，物化文件本身可能是 summary 形态；旧数据回退为 `<deliverable_id 前 16 位>.md` 单文件。展示审查材料时列文件名与 PR 链接，不要把 summary 形态的 JSON/md 混杂文件当作被审产物转述。

critic 出结论用 `task review`；`workflow task approve/reject` 属 agent 任务链路，成员任务不要用。

### 共同闸门

- 审查与删除保持预览+确认闸门：预览内容、候选 argv 或快照变化，或出现 `preview_stale`/`review_snapshot_stale` 时，丢弃旧确认并重新预览。
- 交付命令（`workflow deliverable submit` / `workflow task complete`）没有预览闸门，直接执行；二者幂等，重跑优于猜测状态。
- 出现 `context_version_stale` 时先执行一次 `task get`；若 flags 含 `reprepare_required`，保留任务目录中的成果，重新用当前会话 cwd 执行 `handle`，然后重新生成交付或预览。`local_changes_present` 表示 CLI 正在保护本地成果，不得删除、清空或覆盖文件；先把成果复制到安全位置，再由用户决定是否重新准备。
- `previewed`、`performed=false`、超时、网络中断或响应丢失均表示结果尚未确认；保留本地成果，优先恢复原 operation，不创建重复提交。
- 删除、强制丢弃和恢复也必须遵守契约中的预览、风险提示和幂等规则。

## 状态、失败与输出

只根据 CLI 的 `available_actions`、`outcome`、`performed` 和 flags 推导用户状态，不照抄内部枚举。`observed` 表示仅查询，`previewed` 表示尚未执行，`completed` 且 `performed=true` 才能报告完成；`recovered` 和 `already_completed` 按实际含义说明。

`task` 命令按信封判读；`workflow deliverable submit` 与 `workflow task complete` 不返回 task 信封：以 stdout 文本判读（PR URL/reused 提示、`outcome:` 行、"delivered" 文案），只解析 stdout，非零退出即失败。

调用首次返回退出码 `2`、`invalid_arguments`、`invalid_task_key`、无效信封或未知协议时立即停止本次请求：不换参数形式、不追加 `--help`、不猜分隔符、不搜索内部目录、不重复调用。只有获得新的可信输入后，才作为新请求重新校验。

异常回答不超过三段中文，并回答：**发生了什么、我的本地文件是否还在、现在能做什么**。错误代码只能作为括号中的辅助信息，不能替代业务语言。

禁止访问 Daemon HTTP/SSE、配置端口、local secret 或内部状态目录；禁止读取、回显或修改任务目录内 `.cs-cloud.env`（内含云端与推送令牌）；禁止使用 curl、PowerShell Web cmdlet、shell 字符串拼接、stderr 推断状态或 `2>&1`。
