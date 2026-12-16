# cs-cloud task CLI 契约

## 调用入口

本 reference 是规则来源，不是每次操作前必须重新读取的运行步骤。已加载 skill 且命令形态明确时直接执行：`list` 使用 `cs-cloud task list --view agent-list --json`，`get` 使用 `cs-cloud task get <task_key> --json`。仅在未知 schema、未知参数/动作或需要校验动态候选 argv 时获取一次 `cs-cloud task help --json`；禁止依次尝试根命令帮助、`task --help` 和文本 `task help`。`list` 的 stdout 解析由 skill 捆绑的 `scripts/extract-task-list.mjs` 完成（要求 Node.js >= 18），见下方"输出解析"。

优先直接从 `PATH` 调用 `cs-cloud`；仅在 command-not-found 后定位一次可执行文件。不得通过枚举 skill 目录、读取 UI metadata、搜索用户目录或源码来发现命令。例行调用不输出过程播报。

`cs-cloud workflow deliverable submit` 与 `cs-cloud workflow task complete` 不属于 task catalog：argv 以任务目录内 `DELIVERY.md` 的预填命令为准（见"统一交付管线"），不得通过 `task help` 查询，也不得自行构造或改写参数。

## Catalog 与 argv

支持 `schema_version` 主版本 `1`。命令仅依赖 `name`、`capability`、`timeout_seconds`、`arguments`、`mutually_exclusive`、`confirmation_mode` 和 `outcomes`。

按 `arguments` 顺序构造 argv：位置参数直接追加；字符串和枚举 flag 使用 catalog 给出的完整 `flag`，并严格按 `value_style` 传值；`equals_or_unprefixed_separate` 可使用 `--flag=value` 或 `--flag value`，`repeatable_pair` 按 catalog 声明的成对顺序重复；值为 true 的布尔 flag 只追加 flag。执行前校验 `required`、`required_when`、`required_unless`、枚举值和互斥组。未知 `kind`、`type`、`value_style`、条件形式或 schema 主版本时停止，不猜测语法。

`list` 的 `--view` 是可选枚举参数，Agent 列表固定使用 `agent-list`。不传 `--view` 的完整结果只用于兼容现有调用方；不得因精简视图输出持久化而改回完整视图。`agent-list` 投影会随版本扩充上下文字段，但始终是精简投影，不返回完整 `remote`/`local`/`context`。

`value_style` 的合法组合只有以下三类：位置参数不声明 `value_style`；字符串或枚举 flag 使用 `equals_or_unprefixed_separate`；成对重复的字符串 flag 使用 `repeatable_pair`。布尔 flag 不声明 `value_style`，值为 `true` 时只追加 flag。catalog、候选 argv 和文档示例必须符合该组合；出现其它值或类型组合时按契约失败停止。

`task_key` 的 CLI 位置参数是字符串 `cloud_instance_id/workspace_id/node_run_id/role`，直接使用脚本产物 `bindings.json` 中绑定到所选序号的完整字符串；不要传 JSON 对象、`--task-key` flag、截断值、冒号分隔值或本地目录路径。传参前先用同一字符串做四段校验，校验失败不启动 CLI。

每次调用只传一个 `--json`，使用 catalog 的超时。以 argv 数组启动已解析的绝对二进制路径，不启用 shell。分别保留 stdout、stderr 和退出码，只解析 stdout；退出码 `2` 后不得换一种参数形式重试。禁止使用 `2>&1`、管道合并或把 stderr 重定向到 stdout；stderr 只用于诊断，不得参与 JSON、状态或成功判断。

### 输出解析

`list` 之外的命令（`get/handle/review/delete/recover`）：将 stdout 解析为一个 JSON 值，校验顶层信封字段，读取 `data.result` 对象；解析或类型校验失败立即报告契约失败并停止。禁止为同一 stdout 轮换解析器、猜测 `result` 所在层级、手工复制数组或通过第二次 CLI 调用"验证"输出。`workflow deliverable submit` 与 `workflow task complete` 不返回 task 信封，按"统一交付管线"的文本判读规则处理。

`list --view agent-list` 的 stdout 是唯一走脚本路径的输出：把 stdout 落盘，用当前 skill 基目录（加载 skill 时显示的 `Base directory for this skill`）下的 `scripts/extract-task-list.mjs` **绝对路径**对原始文件读取并解析一次，随后读取其产物 `manifest.json`、`bindings.json` 和有界分页文件。这些产物是列表的唯一事实来源：过滤/去重/分组/排序/序号绑定/展示推导全部由脚本完成，不得再解析原始 stdout，也不得由模型内联推导。脚本路径不得相对当前工作目录解析；脚本失败时立即停止并报告契约失败，不得换用临时解析代码或回退到内联解析。

`list --view agent-list` 的紧凑投影携带任务上下文字段：`workspace_slug`、`node_name`、`issue_number`、`issue_description`、`task_version`、`context_version`；其中 `issue_description` 在投影中按固定长度截断为摘要。脚本产物分页项暴露这些字段，并把标题去重、按约 40 runes 截断、无 Issue/序号限定符、同名消歧尾缀与阶段/下一步/角色/工作区/备注摘要组装为两个展示字段 `title_line` 与 `detail_line`（轮次版本、flag 提示与 `status_label` 仅保留为分页项数据字段，不再进入列表行）；展示直接采用脚本产物，不得从原始 stdout 内联推导这些字段。旧版紧凑 JSON（缺少这些可选字段）仍可解析。

## 信封

顶层必须是 `{schema_version, ok, data, error}`。成功 `data` 必须包含可验证的 `command`、`performed`、`outcome`、`observed_at`、`result` 和 `next_commands`；有任务的命令还必须有匹配的 `task_key`。退出码必须与 `ok` 一致。缺字段、类型错误、未知枚举、空 stdout 或无效 JSON 都视为契约失败，不执行建议动作。

序号快捷操作必须先绑定当前 `list` 返回的完整 `task_key`。执行后将请求绑定的 `task_key` 与返回的 `data.task_key` 做完全匹配（大小写和分隔符均不得改写）；缺失或不一致时按契约失败处理，停止任何 `next_commands`，先重新获取 `list`。不得使用 display_name、workspace、截断 UUID 或上一轮 task_key 代替完整匹配。

展示序号只在过滤、排序、去重后的最终列表上重新编号；CLI 原始数组下标不是用户序号。任何刷新或过滤都会使旧序号失效，除非当前绑定仍能完全匹配同一 `task_key`。

## 终态确认

审查与删除是预览+确认命令：首次调用不传 `--confirm`。展示 `data.result` 的完整结构化预览并明确尚未完成，然后单独询问用户。原始请求中的"直接通过/直接删除"不能代替预览后的确认。

预览必须恰有一个 `safety=requires_confirmation` 的候选。仅在当前会话保存预览、候选 argv 和二进制路径。用户确认后校验：

- argv 是非空字符串数组，以逻辑 `cs-cloud task <command>` 开头；
- 命令存在于当前 catalog，并与预览 `data.command`、`data.task_key` 匹配；
- `--json` 最多出现一次，其余参数可按 catalog 解析；
- 除替换首个可执行文件路径和补充缺失的单个 `--json` 外，不修改任何 token。

预览内容、候选 argv、目标命令变化，或返回 `preview_stale` / `review_snapshot_stale` 时，丢弃旧确认并重新预览。

## 统一交付管线（worker）

`task handle` 在任务目录内产出交付设施（仅 worker；critic 工作区没有，也不得给 critic 展示交付指引）：

- 代码仓检出在 `repositories/<identity>`，任务分支 `member-tasks/<nodeRunID>-<role>-<attempt>`（基于 BaseSHA 创建），已配置该仓推送凭据；
- 任务含文件类交付物时，交付仓检出在 `delivery/`，位于服务端 scaffold 的 node 分支，审查目标为 inst 分支。`task handle` 幂等重放会把该检出重置到远端分支顶端（`fetch + checkout -B`），未推送的交付改动随之丢弃，返工即重做；
- `DELIVERY.md` 是预填交付手册：逐仓的 `git add/commit/push` 与 `workflow deliverable submit` 命令（`--repo/--forge/--source/--target/--title` 已填好；`--deliverable` 是 `<deliverable_id>` 占位符，从清单代入或省略）、complete 指引、交付物清单（required/optional）。无代码仓的纯文件任务在手册中明确标注无代码仓，不误报缺失；
- `.cs-cloud.env`（任务目录根部，权限 0600）承载 `CS_CLOUD_BACKEND_URL`、`CS_CLOUD_TOKEN`、`CS_CLOUD_NODE_RUN_ID`、`CS_CLOUD_TASK_ID`、`CS_CLOUD_WORKSPACE_ID`、`CS_CLOUD_MEMBER_TASK_KEY`、`CS_CLOUD_GITEA_TOKEN`、`CS_CLOUD_GITEA_BASE_URL`，含交付仓时另有 `CS_CLOUD_GITEA_INST_BRANCH`、`CS_CLOUD_GITEA_NODE_BRANCH`。文件内含云端访问令牌与推送 PAT：禁止读取、回显、复制或编辑；workflow 子命令自动向上查找并加载该文件，agent 不得手动 `export`/`set` 任何 `CS_CLOUD_*` 变量。`CS_CLOUD_MEMBER_TASK_KEY` 是成员任务完成路由标记，由 prepare 写入，不得伪造。

worker 交付命令（照抄 `DELIVERY.md` 预填 argv）：

- `cs-cloud workflow deliverable submit --repo <clone_url> --forge <gitea|gitlab|github> --source <分支> --target <分支> --title '<标题>' [--deliverable <id>…]`：每仓一次。在任务目录树内运行即可——env 由 CLI 向上查找加载，预填命令不带 `--task`。`--deliverable` 可重复；缺省时服务端自动创建 agent-defined deliverable。命令先做预检（源分支已在 forge 存在、diff 非空、mergeable），随后直连 forge 开 PR 并把 PR URL 上报落表。幂等：同名源/目标分支已存在 PR 时收到 409 并复用（提示 reused），重跑安全。报 `… have merge conflicts` 时（CLI 本次调用已多次复核 mergeability）稍候原样重跑一次，仍失败才检查分支实际差异。
- `cs-cloud workflow task complete --summary "<摘要>"`：必须在任务目录（或其子目录）内运行。CLI 检测 env 中的 `CS_CLOUD_MEMBER_TASK_KEY` 后，把完成信号经本机 daemon 转发到云端成员任务完成端点（`POST /api/member/tasks/<nodeRunID>/<role>/complete`）；未检测到标记时走 agent 任务链路——成员任务绝不能落到那条路径。`--pr-url` 在成员任务分支被忽略并提示（PR 链接由 deliverable submit 上报）。产出为 stdout 文本而非 task 信封：`outcome: completed`（或 `already_completed`，重放幂等视为成功）+ 固定文案 "Task completion delivered. You may stop."。完成即释放 worker 任务并触发 critic 派发，之后不得再对该任务执行任何写命令。

critic 出结论仍用 `cs-cloud task review`（预览 + `--decision approve|reject`，reject 必填 `--reason`，`--confirm` 执行）；`workflow task approve/reject` 是 agent 任务链路命令，成员任务不适用。

## 审查材料

审查输入物化形态：`handle` 把云端 `previous_results` 携带的 worker 提交写入 `input/previous-results/`（前置链路写入 `input/predecessors/`），每个交付物一个 `.md` 文件，文件名按 deliverable ID → 标题 → slug 取安全形式，均不可用时以名称的确定性摘要（16 个十六进制字符）兜底；PR 类交付的 PR 链接记录在任务 manifest 对应条目的 `origin.source_url`，物化文件本身可能是 summary 形态。展示审查材料时列文件名与 PR 链接，不把 summary JSON/md 混杂文件当作被审产物转述。

材料准备失败时，正文不可用使用 `material_content_unavailable`；已落盘的 reference-only 材料摘要变化使用 `input_material_modified`。网络中断或确认响应丢失时保留本地结果，使用原 operation 执行恢复，不创建新的 submission。

## 建议动作

每个 `next_commands` 元素必须包含非空 argv 和已知 safety：

| safety | 处理 |
|---|---|
| `observe_only` | 最多自动执行一个只读观察 |
| `preview_only` | 最多执行一个新预览，随后等待确认 |
| `idempotent_recovery` | 先说明，再恢复一次原 operation |
| `requires_confirmation` | 取得新的明确确认后执行 |

未知 safety、重复 `--json`、未知命令或无效 argv 一律不执行。失败后不盲目重跑写命令；超时后先终止并等待原进程退出。

调用失败处理：同一用户请求的首次调用若返回退出码 `2`、`invalid_arguments`、`invalid_task_key` 或参数解析错误，立即终止该请求；不得改用另一种参数形式、追加 `--help`、猜测分隔符、搜索内部目录或重复调用。只读命令也适用此规则。只有拿到新的可信输入（用户明确修正、重新获取的 catalog/契约，或 CLI 返回的 `next_commands`）后，才可发起新的调用；新的调用必须作为新请求重新校验。

## 禁止事项

- 访问 Daemon HTTP/SSE、配置端口或 local secret；
- 读取、回显、复制或修改任务目录内 `.cs-cloud.env`（内含云端访问令牌与推送 PAT），或手动设置任何 `CS_CLOUD_*` 变量；
- 使用 curl、PowerShell Web cmdlet 或内部状态目录回退；
- 拼接 shell 字符串、解析或执行 stderr 文本；
- 使用 `2>&1`、管道或其它方式合并 stdout 与 stderr；
- 把预览、查询、无输出或 `performed=false` 描述为已完成；
- 在展示预览的同一阶段替用户确认；
