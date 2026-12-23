# AI 对话接口

本文档记录 ai 模块（`Service/dfx_platform/ai.js`）的 API。

---

## 一、对话

### 1.1 发送对话消息
```
POST /api/ai/chat
```

**请求体**：
- OpenClaw 路径：`{ message, agent_id?, stream?, base_url, hook_token, task_id? }`
- CSC 路径：`{ message, agent_id: 'csc_assistant', backend: 'csc', cloud_ip, cloud_password, plugin_path, stream?, task_id? }`
- 本地 csc 路径：`{ message, backend: 'local_csc', session_id?, stream?, task_id? }`
- 工作区 agent（任意路径可加）：`{ workspace_id }` —— 按 3.4 的工作区取技能组与 agent 名

> 传 `workspace_id`（工作区 id 或名字）时：工作区不存在 → 404；工作区未初始化
> （`ready === false`）→ **409**，`detail: { init_status, init_error }`——
> 先去 3.4 的 `init-runtime` 把它初始化出来。初始化成功时技能组与 agent 名都取自该工作区。

CSC 分流条件：`backend === 'csc'` 或 `agent_id === 'csc_assistant'`
本地 csc 分流条件：`backend === 'local_csc'`

**本地 csc 路径**：调用平台服务器本机的 `csc` 二进制，工作目录 `/root/workspace/dfx-ops-console`，独立家目录 `/var/lib/dfx-ops-console/assistant`（与日常 csc 隔离），加载项目级 `.claude/skills/`，写操作走平台 API 携带工号。无需 `cloud_ip` / `cloud_password` / `plugin_path` / `base_url` / `hook_token`。会话标识通过 `session_id` 多轮透传。

当 `task_id` 非空时，会在消息末尾附加 `[ops_task_id: {task_id}]`，让 AI Agent 在推送报告时回传该字段。

**响应**：流式 SSE 或 JSON `{ success, content }`

---

## 二、CSC 测试

### 2.1 测试 CSC 连接
```
POST /api/ai/csc/test
```

**请求体**：`{ cloud_ip, cloud_password, plugin_path }`

**响应**：`{ ok: boolean, output?: string }`

SSH 连接到云端环境，执行 `csc --plugin-dir {plugin_path} --dangerously-skip-permissions -p "hi"`，验证 csc 可正常执行。

---

## 三、Agent 管理

### 3.1 获取可用 Agent 列表
```
GET /api/ai/agents
```

---

### 3.2 获取 AI 配置
```
GET /api/ai/config
```

**响应**：`{ config: { openclaw, csc, csc_runtime, agents, quick_actions, settings } }`

`csc_runtimes`：该用户的工作区绑定概况（脱敏，**不含 token/lk_key**）：
`[{ workspace_agent_id, workspace_name, cloud_ip, daemon_id, device_id, workspace_id, workspace_path, init_status, init_error, last_init_at, token_expiry_at }]`

> 字段名保留 `csc_runtimes` 是为了兼容旧前端；数据源已是 `ops_workspace_agent_runtime`，
> 不再有 `is_default` / `status` / `last_error`（改用 `init_status` / `init_error`）。

`agents`：`ai.yaml` 里的**老助手**列表，只含 `{ name, description, backend }`。
它们与「工作区 agent」**无关**——工作区 agent 在数据库里独立维护（见 3.4），
不声明技能、不参与对话的技能解析（除非客户端显式传老 `agent_id`）。

```json
{
  "reliability_helper": {
    "name": "运维助手",
    "description": "…",
    "backend": null
  }
}
```

---

### 3.3 保存 AI 配置
```
POST /api/ai/config
```

**请求体**：AI 配置对象（含 `openclaw`, `csc`, `quick_actions`, `settings`）

保存时若 `csc.cloud_ip` + `csc.cloud_password` 齐全，会同步执行一次 shenma 运行时绑定
（读 auth.json 取 token、解析设备、幂等创建/复用工作空间 `dfx_env_ops`），失败不影响配置保存，
仅记 `status`。

> `agents` 不走这个接口（老助手的技能声明已废弃），本接口收到 `agents` 会忽略。
> 工作区 agent 与技能组见 3.4。

---

### 3.4 工作区 Agent（模板公共 + 执行机个人）
```
GET    /api/workspace-agents
GET    /api/workspace-agents/:id
POST   /api/workspace-agents
PUT    /api/workspace-agents/:id
DELETE /api/workspace-agents/:id
GET    /api/workspace-agents/:id/users
POST   /api/workspace-agents/:id/init-runtime
POST   /api/workspace-agents/:id/check-baseline
POST   /api/workspace-agents/:id/restart-agent
POST   /api/workspace-agents/:id/repair
GET    /api/workspace-agents/:id/knowledge-status
PUT    /api/workspace-agents/:id/env-bindings
POST   /api/workspace-agents/:id/inject-knowledge-token
```

**两层，不能混**：

- **模板（公共）** `ops_workspace_agent`：`name`、`work_path`、`skills`、`items`、
  `description`、`required_env_vars`。大家共用同一份，类似一个配置模板。
  **不含任何机器信息，也不含任何凭据**。

  - `skills` 仍是 slug 字符串数组（下发门禁、经验同步等老调用方依赖它）。
  - `items` 是同一批条目的完整视图：`[{ slug, type: "skill"|"plugin", tags: ["巡检", ...] }]`。
    类型决定安装方式（技能装 `skills/<slug>`，插件由 skillhub 按插件布局安装）；
    **`tags` 是公共模板维护的自由文本，页面上称为「技能使用场景」**，说明这个
    技能/插件用在哪里；部署时按场景多选筛选（API 字段名保持 `tags`）。
    存于 `ops_workspace_agent.items_json`（`{slug:{type,tags[]}}`），没设场景的老条目默认
    `type=skill, tags=[]`。
  - 写模板时可只传 `skills`（老形状，全部按技能、无标签），也可传 `items` 带类型/标签。
    只传 `skills` 更新时，仍在组里的条目保留原标签，被移出的条目元数据一并清掉。
- **运行时（个人）** `ops_workspace_agent_runtime`：某人在自己的执行机上把这个模板
  初始化成 shenma 工作空间的结果。唯一键 `(employee_id, workspace_agent_id)`——
  一人一模板一份，**互不覆盖**；`(cloud_ip, workspace_path)` 也唯一（同机同路径不开两个）。
  一行同时容纳：`daemon_id` / `device_id` / `workspace_id` / `workspace_path`（去哪台机器、哪个目录）
  + `init_status` / `init_error`（能不能用）+ `shenma_token` / `shenma_refresh_token` /
  `token_state` / `token_expiry_at` / `base_url` / `lk_key`（用什么凭据）
  + `env_bindings`（**我为模板变量各选了哪条凭据**，见 §3.6.1）。

- **token 是"人级"的**：同一工号在任何机器上签出的 JWT subject 一致，所以一个人所有
  绑定行的 token 必然相同。取 token 按 `employee_id` 取任一行即可；刷新时按
  `employee_id` **整批回写**（只更新单行会让其余行留着已被换掉的 `refresh_token`）。
  因此**不需要** `is_default`，也不需要单独的"默认运行时"表。

**创建 = 创建 agent**：`POST /api/workspace-agents` 建的就是模板，没有"选 agent"或"绑定"动作。
与 `ai.yaml` 里的老助手**无关**，不迁移、不引用。

**预置模板**：环境运维强绑定"目录 + 技能组"，平台内置一条（`is_builtin=1`），
名字/路径/技能组在启动时从 `config/shenma.yaml` 的 `workspace_name` / `workspace_dir` /
`sync_skills` 同步（不硬编码）。**预置模板不允许删除、不允许修改**（403）。

**改/删权限**：非预置模板**只有创建人**能改、能删（`created_by` 对比当前工号，否则 403）。
删模板会连带清掉所有人对它的运行时记录，但**不动机器上的 shenma 工作空间**。

**POST /api/workspace-agents**

```json
{
  "name": "dfx_env_ops",
  "work_path": "/config/data/ops",
  "skills": ["env-ops"],
  "description": "环境运维用",
  "required_env_vars": [
    { "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token" },
    { "env_var": "OPS_CHECK_GIT_TOKEN", "description": "检查库写入 token" }
  ]
}
```

- `required_env_vars`（可选）：**模板声明这组技能需要哪些环境变量**，只有变量名和用途。
  **不含凭据**——模板是大家共用的，凭据是每个人自己的。具体用谁的哪条凭据来填，
  由每个使用者在自己的执行机上选（§3.6.1 的 `env_bindings`）。
  校验只查形状（`env_var` 必须是合法 shell 标识符、同一变量名不能重复；`description` ≤200）。
  **不传 = 不声明**（存量模板即如此，初始化时跳过注入）。

  预置模板 `dfx_env_ops` 初始化时默认声明五条（均 `type: codex_env`）：

  | 变量 | 用途 |
  |---|---|
  | `OPS_WIKI_TOKEN` | 经验库 |
  | `OPS_CHECK_GIT_TOKEN` | 检查库 |
  | `COLLECT_TOKEN` | 排障平台采集，`dfx-collect-log` 用 |
  | `GITLAB_TOKEN_GIT_SANGFOR_COM` | GitLab `https://example.internal` 的 PAT，`dfx-submit-product-issue` 提交 issue 用 |
  | `GITLAB_TOKEN_MQ_CODE_SANGFOR_COM` | GitLab `http://example.internal` 的 PAT，同上 |

  `COLLECT_TOKEN` 让日志采集在**无人值守**的审核批次里能直接取到 token——
  否则脚本会走到交互式 `input()`，会话里没人能回答，直接卡住。

  **GitLab 为什么按域名拆两个**：不同 GitLab 实例的 token 互不通用，共用一个
  `GITLAB_TOKEN` 必然跨域名拿错。变量名由域名规范化而来：取 host（含端口）、
  非字母数字换成 `_`、转大写。技能侧 `GitLabAPI(base_url=...)` 在没有显式
  `--token` / `--token-file` 时自动读对应变量。

- `name`：非空、≤120、无空白（同时是 shenma 工作空间名）、无控制字符；**全局唯一**。
- `work_path`：绝对路径、不含 `..`、≤500。
- `skills`：只记录技能/插件名（hub slug），不存内容、不存版本。
- `items`：`[{ slug, type: "skill"|"plugin", tags: [] }]`；类型与标签存在
  `items_json`，见上面的模板说明。加条目时可以不传 `type`，后端会用 hub
  识别（先技能后插件）。
- 名重复 → 409；其它非法 → 400。

**条目维护接口**：

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/api/workspace-agents/:id/skills` | 加条目，body `{slug, type?, tags?}` |
| PATCH | `/api/workspace-agents/:id/skills/:slug` | 改类型/标签，body `{type?, tags?}` |
| DELETE | `/api/workspace-agents/:id/skills/:slug` | 移除条目（元数据一并删除） |
| GET | `/api/workspace-agents/skills/check?slug=` | hub 校验，返回 `item_type`（技能或插件）与版本 |

**响应**（列表与单条同形状，**每条都带当前用户的运行时状态**）：

```json
{
  "id": 1,
  "name": "dfx_env_ops",
  "work_path": "/config/data/ops",
  "skills": ["env-ops", "cosknow"],
  "items": [
    { "slug": "env-ops", "type": "skill",  "tags": ["巡检"] },
    { "slug": "cosknow", "type": "plugin", "tags": ["知识库"] }
  ],
  "is_builtin": true,
  "description": "预置：环境运维使用的工作区…",
  "required_env_vars": [
    { "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token" }
  ],
  "created_by": "system",
  "my_runtime": {
    "cloud_ip": "198.51.100.34",
    "device_id": "…", "daemon_id": "…",
    "workspace_id": "ws-123", "workspace_name": "dfx_env_ops",
    "workspace_path": "/config/data/ops",
    "init_status": "ok",
    "init_error": null,
    "last_init_at": "…",
    "env_bindings": [
      { "env_var": "OPS_WIKI_TOKEN", "provider": "gitlab",
        "host": "example.internal", "label": "" }
    ],
    "ready": true
  },
  "ready": true
}
```

`required_env_vars` 是**模板的**（所有人都看到同一份）；`my_runtime.env_bindings`
是**我在这台机器上选的**（别人看不到、也不受别人影响）。

`my_runtime` 为 `null` = **我在自己的机器上还没初始化过它**。
`ready` = `my_runtime.init_status === 'ok' && !!my_runtime.workspace_id`——
是"**我**能不能用"，不是"这个模板好不好"。

**PUT /api/workspace-agents/:id**

可改 `name` / `work_path` / `skills` / `description` / `required_env_vars`。
预置模板与非创建人 → 403。
改模板不会清扫任何人的运行时记录；下次在那台机器上重新初始化即可对齐。
改 `required_env_vars` **不会动任何人已填的 `env_bindings`**——模板删掉一个变量，
使用方那行里的旧绑定仍留着（不主动删数据；下次注入时以模板为准忽略它）。

**GET /api/workspace-agents/:id/users**

谁在用这个模板——所有在它上面初始化过执行机的人。

```json
{ "success": true, "can_modify": true, "users": [
  { "employee_id": "59032", "employee_name": "张三", "cloud_ip": "198.51.100.34",
    "init_status": "ok", "last_init_at": "2026-10-23 18:00:00" } ] }
```

按 `init_status='ok'` 优先、`last_init_at` 倒序。删除模板前用它把名单摆给操作者：
`DELETE` 会连带删掉这些人的运行时绑定（机器上的工作空间目录不动），
不列出来就是让人盲删。列表接口的每条也有 `user_count`，卡片上直接显示人数。

**POST /api/workspace-agents/:id/init-runtime**

```json
{ "cloud_ip": "198.51.100.34", "cloud_password": "<REDACTED>", "upgrade": false }
```

在**当前登录用户自己的**执行机上初始化/刷新（**不改模板**）。工作空间名与目录取自模板，
机器取 body。可选 `upgrade`（默认 `false`，也接受 `"true"` / `"1"`）。

**顺序固定为：探测工具链 → [可选] 升级 → agent 基线 → 工作区/设备 → 能力同步 → 注入 → 落库。**
（升级如果在基线之后，替换二进制时的 config 迁移可能把刚设好的 `default_agent` 重置。）

**① 第一步先探测工具链**（`skill_sync.probeTools`，一次 SSH）：

```bash
bash -i -c '
  p=$(type -P codex); [ -z "$p" ] && [ -x "$HOME/.costrict/bin/codex" ] && p="$HOME/.costrict/bin/codex"
  echo "__PATH_codex=$p"; echo "__VER_codex__"; "$p" --version
  …（cs-cloud 同理）
' 2>/dev/null
```

**判定口径：运维人员手工 SSH 登录后能用，就算装好了。**
所以探测命令进 `bash -i`（交互 shell）执行——平台发的非交互 SSH **不读** `~/.bashrc`，
装好的 codex 也会报"没装"。实测 `bash -l` / `bash -lc`（登录 shell）也救不了：
它们走 `/etc/profile`、`~/.profile`，而安装目录通常只写在 `~/.bashrc`，只有 `-i` 才加载。

两个写法上的硬约束：

- **按名字查，不把路径喂给 `command -v` / `type -P`**。它们收到带斜杠的字符串时只检查
  那一个文件、不走 PATH，写死候选路径会漏掉装在 PATH 别处的机器。
- **用 `type -P` 而不是 `command -v`**：后者会返回 alias（实测某台机器 `csc` 就是一条
  alias），拿去当路径执行会失败。`type -P` 只给真实可执行文件。

查找顺序：`type -P <名字>`（走 PATH） → `$HOME/.costrict/bin/<名字>`（客户端默认安装位置）。
两头都覆盖：有的机器 codex 只在 PATH（`/config/.local/nodejs/bin`），
有的只在家目录（`~/.costrict/bin`），还有的 cs-cloud 不在任何 PATH 里。

**补充前缀**：`config/shenma.yaml` 的 `remote_path_prepend`（默认 `~/.costrict/bin`、
`/usr/local/nodejs/bin`、`/config/.local/nodejs/bin`、`/usr/local/bin`、`/usr/bin`）与
`remote_shell_rc`（默认 `.nvm/nvm.sh`、`.asdf/asdf.sh`）由 **`ssh.remotePathPrefix()`**
统一拼成前缀，追加到 PATH 前面，用于 `.bashrc` 里也没配、但装在常见目录的机器。
家目录项一律写 `~`，转成 `"$HOME"/"xxx"` 交远端展开，不绑死 `/root`。

> **PATH 只在 `ssh.execCommand()` 一处维护**，调用方不再各自拼前缀：
> 默认自动补；`{path:'none'}` 原样下发（`ssh_host` 转发宿主机命令、纯连通性探测）；
> `{path:'login'}` 额外加载 `.bashrc`（部分机器只把 PATH 写在这里）。
> 以前各模块各拼一套，同一台机器会出现"体检说没装 csc、安装却能装上"——
> 198.51.100.130 就是这么坏的。

**噪声处理**：`.bashrc` 可能打印横幅、交互 shell 会抱怨没有 job control。stderr 丢弃，
结果只用 `__PATH_<名字>=` / `__VER_<名字>__` 哨兵行输出，解析只认哨兵行，横幅混进来不影响判断。

- **codex 不存在 → 直接失败**：写 `init_status='failed'`，**412**
  `{ success:false, error:'CODEX_NOT_FOUND', message, detail:{ tools } }`，
  不再往下做设备解析（没有 codex 的执行机跑不了 agent）。
- 探测到的版本随绑定一起落库（`codex_version` / `cs_cloud_version` / `codex_path` /
  `tools_checked_at`），页面在工作区卡片上直接展示，排查"技能没生效"时先看版本。

**② [可选] 升级 cs-cloud**：body 里 `upgrade: true` 才跑 `cs-cloud upgrade`
（该命令不接受任何参数，`-y`/`--help` 都会被忽略）。默认不跑——`config auto-upgrade`
内置就是 `on`，daemon 自己会查更新，平台插手只多一次网络等待。超时 120s；失败/超时
记 `code` 但**不阻断**初始化（最坏是版本旧，不是不能用）。响应里 `upgrade` 形如
`{ ok, upToDate, version, message, code? }`，解析出的版本号同时写进
`agent_baseline.upgraded_to`。

**③ agent 基线（关键）**：`agent_baseline.ensure()` 确保执行机的默认 agent 是 `codex`。

> cs-cloud 的内置默认 agent 是 **csc**。一台机器 codex 装好了但 `default_agent` 是 csc，
> 初始化会"成功"，但之后所有会话都跑在 csc 上——技能、`shell_environment_policy`
> 全都不生效。所以这一步不能省。

- 已是 `codex` → 幂等，不发写命令（`changed:false`）；
- 需要改 → `cs-cloud config agent codex`，**写完再读回校验**（该命令是静默的，
  `rc=0` 不等于写成功）；
- **任何基线失败都阻断初始化**：写 `init_status='failed'` + `init_error`，**412**。
  基线不对，后面注入再多也白费。错误码按原因分两种：
  - `AGENT_NOT_INSTALLED`（`candidates.codex === false`）→ 对外报 **`CODEX_NOT_FOUND`**
    （与①一致：归根结底是没装 codex，提示去装）；
  - 其它（写了但读回仍是 csc / rc≠0 / 解析不出）→ **`BASELINE_FAILED`**，
    `detail: { baseline, upgrade, tools }`，`baseline` 里带实测的 `agent` / `candidates` /
    `code` / `message`。

结果（`agent / changed / candidates / checked_at / upgraded_to`）落 `agent_baseline` JSON 列，
页面「机器信息」里显示「默认 agent: codex ✓ / csc ⚠ / 未知」。

**④ 设备解析与工作区**：SSH 读 `auth.json` / `device_v2.json` 解析设备 → 幂等建/取工作空间 →
`mkdir -p` 实体化目录（失败不中断，原因在 `workspace_dir_error`）→ 写
`ops_workspace_agent_runtime`（目录、daemon、token、工具链版本全部落在该绑定的同一行）。

**⑤ 能力同步**：模板 `skills_json` / `items_json` 定义的技能与插件，用
`skill_sync.syncSkills` 直接装到这台执行机（`agent=codex`，落地 `~/.codex`）。
**绑定成功 ≠ 工作区能用**——没装能力的话用户进去会发现插件/技能都不在，
所以这一步必须在初始化里做完；幂等，已是最新的条目会跳过。
期望版本优先用本次刚拿到的 token/workspace_id 查 hub（首次初始化时 token 还没落库），
查不到就退化为"只保证已安装"。结果放 `capabilities`，
失败原因压成一句话放 `capability_error`；**能力同步失败不把 `init_status` 打成 failed**
（绑定本身是好的，页面还能点「更新能力到执行机」重试），但响应必须如实说明，
不能让"初始化成功"变成假绿。

**⑥ 凭据注入**（见下一节），结果放 `knowledge_inject`，
**注入失败不阻断初始化**（工作区本身可用，只是经验库同步会失败），状态如实上报。
放在能力同步之后：注入会重启 codex，让这次装上的能力与注入的变量一起在重启后加载。

- 成功：`{ success: true, workspace_agent, workspace_dir_error, tools, agent_baseline,
  upgrade, capabilities, capability_error, knowledge_inject }`，
  `tools = { codex: {installed, version, path}, cs_cloud: {installed, version, path},
  ok }`（`my_runtime.init_status='ok'`）。
  `capabilities` 为 `syncSkills` 的结果（`ok / installed / skipped / changed / failures / dir`），
  模板没有条目时为 `null`；`capability_error` 在没有条目或全部成功时为 `null`。
- 初始化失败：写 `init_status='failed'` + `init_error`，**502**：
  `{ success: false, error: 'INIT_FAILED', detail: { status, error } }`。
- 缺 `cloud_ip` / `cloud_password` → 400；无工号 → 401；同机同路径已被别的模板占用 → 409。

> 重复点"初始化"不会增加行：`(employee_id, workspace_agent_id)` 唯一，走 upsert 覆盖。
> 刷新失败时工具链与 token 列用 `COALESCE` 保留旧值，不会把上一次的好结果清空。

**POST /api/workspace-agents/:id/check-baseline**

检查执行机的 cs-cloud 默认 agent，**并写入库**。body 同 `{ cloud_ip, cloud_password }`
（缺省时从我的运行时 / CSC 配置里取，取不到 **412** `WORKSPACE_NOT_READY`）。

```json
{ "success": true, "ok": true,
  "required_agent": "codex", "agent": "csc",
  "candidates": { "codex": true, "csc": true },
  "saved": true, "save_error": null,
  "code": null, "message": "..." }
```

**不动机器配置**：不执行 `config agent <name>`、不重启——只读一个值。
但**读到的结果会落库**（只更新 `agent_baseline` 一列，不动 init_status / token /
工具链版本），所以刷新页面后仍能看到上次查到什么。

「检查」和「入库」不分开：用户只想知道"现在是什么"，存不存不该他操心。
真正改机器（把 csc 纠正成 codex）只在 `init-runtime` 里做。

- 读成功且有登录工号 → `saved: true`；
- 读成功但机器还没初始化过（没有绑定行可存）→ `saved: false`，页面如实标「未能存库」；
- 读失败 → 不写库（不覆盖上次结论，可能只是网络抖了一下），`success:false`，
  `code` 为 `NO_HOST` / `CLI_NOT_FOUND` / `PARSE_FAILED` / `CLI_FAILED`。

`success` / `ok` 是同一值：**读成功**，不代表 `agent` 已经是 codex——页面拿
`required_agent` 和 `agent` 自己对比显示（`codex ✓` / `csc ⚠` / 未知）。
**不回密码**，凭据不出服务端。

**POST /api/workspace-agents/:id/restart-agent**

只重启 **codex 子进程**（`cs-cloud restart-agent`），**不动 daemon**。
body 同 `{ cloud_ip, cloud_password }`。

> **这是会中断会话的危险操作**——页面必须二次确认，并说明"正在跑的 AI 会话会短暂中断"。
> 平台**只**提供 `restart-agent`，不提供 `cs-cloud restart`（那会重启 daemon，
> 中断该机器上所有会话）。

响应 `{ success, ok, code, message }`。命令失败时仍是 **200** 但 `success:false`
（与 read 一致：HTTP 成功 = 请求处理了，`success` 才是结果），页面据 `success` 显示成败。
找不到机器地址/密码 → 412 `WORKSPACE_NOT_READY`。

**POST /api/workspace-agents/:id/repair**

一键修复，**只用于已经异常的执行机**。按固定顺序执行四步，每条命令前都
`export COSTRICT_BASE_URL='https://example.internal'`（与命令同一次 SSH，
分两次不生效）：

| # | step | 命令 | 失败码 |
|---|---|---|---|
| 1 | `upgrade` | `cs-cloud upgrade` | `UPGRADE_FAILED` / `UPGRADE_TIMEOUT` / `CLI_NOT_FOUND` |
| 2 | `config_agent` | `config agent codex` **+ 读回校验** | `AGENT_SET_FAILED` / `AGENT_READ_FAILED` |
| 3 | `restart_agent` | `cs-cloud restart-agent` | `RESTART_AGENT_FAILED` |
| 4 | `restart_daemon` | `cs-cloud restart` | `RESTART_DAEMON_FAILED` |

顺序有原因：先升级（新版本可能改 config 字段或默认值），再纠正基线，
最后才重启；`restart-agent` 动不了 daemon 环境，要 daemon 级环境变量
（`COSTRICT_BASE_URL`、`profile.d` 注入）生效必须 `restart`。

**任一步失败立即中止**，不"继续往下试"——后面每步都建立在前一步成功上，
没装上 codex 就重启只会把坏状态固定下来。

响应 `{ success, ok, code, message, steps: [{step, ok, message, code?, detail?}], failedStep }`。
失败仍是 **200** + `success:false`，`failedStep` 指明停在哪。
body 可传 `{ cloud_ip?, cloud_password?, base_url? }`。

> 第 4 步会中断该机器上**所有**会话，页面必须二次确认并把这一点说在最前面。
> 这是异常修复手段，不是初始化的替代品。

#### 3.6.1 凭据 → 执行机环境变量注入（两层）

**平台不认识任何具体技能。** 而且「需要什么变量」与「用谁的凭据填」**是两件事**，
必须分开存，否则一改就波及所有人：

| 层 | 表 | 内容 | 谁改 |
|---|---|---|---|
| **需求**（模板） | `ops_workspace_agent.required_env_vars` | `[{env_var, description, type, path?}]` | 模板维护人 |
| **绑定**（个人） | `ops_workspace_agent_runtime.env_bindings` | `[{env_var, provider, host, label}]` | 每个使用者 |
| **字面值**（平台） | 无（运行时算出） | `{env_var: value}` | **平台自动提供** |

**值的来源（`source`）——两种**

一条模板声明的值是**从哪来的**，与它**落到哪**（`type`）正交，是两个独立维度：

| source | 值从哪来 | 谁提供 | 需要用户配置 |
|---|---|---|---|
| `credential` | `ops_credential` 里某条凭据的明文 | 每个人为自己的机器选 | 是（`env_bindings`） |
| `platform` | 平台按 aTrust 登录态算出的**白名单字段** | 平台自动提供 | 否，选不了 |

`source` 缺省 `credential`，老数据零迁移（读时补默认值，库里不回填）。

`source: platform` 时必须再给一个 `platform` 字段名，指向平台**明确允许暴露**的白名单：

| `platform` | 值 | 说明 |
|---|---|---|
| `employee_name` | 姓名；缺失时用工号兜底 | aTrust `username` / `user_name` |
| `employee_id` | 工号 | aTrust `name` / `userid` |
| `employee_email` | `<工号>@example.internal` | 用工号拼，工号唯一稳定 |
| `employee_group` | 所属组（多级用 `/` 分隔） | aTrust `group` |

白名单在 `Service/dfx_platform/inject/system_identity.js` 的 `PLATFORM_FIELDS` 里维护，
**只能引用这四个字段名**。aTrust 用户对象里的其它字段（`desc` / `role` / `userid` 之外的私有字段）
一律不下发到执行机——`isExposedField` 只认白名单，新增可暴露字段就加一条并附取值函数。

**模板声明需求**（公共，所有人都一样）：

```json
[ { "env_var": "OPS_WIKI_TOKEN",     "description": "经验库访问 token", "type": "codex_env" },
  { "env_var": "OPS_CHECK_GIT_TOKEN","description": "检查库写入 token", "type": "git_config" },
  { "env_var": "OPS_SKILL_TOKEN",    "description": "技能按约定路径读取",
    "type": "file", "path": "/root/.ops-experience/token" },
  { "env_var": "OPS_USER_NAME",  "description": "提交人姓名", "type": "codex_env",
    "source": "platform", "platform": "employee_name" },
  { "env_var": "OPS_USER_EMAIL", "description": "提交人邮箱", "type": "codex_env",
    "source": "platform", "platform": "employee_email" },
  { "env_var": "OPS_USER_ID",    "description": "提交人工号", "type": "codex_env",
    "source": "platform", "platform": "employee_id" } ]
```

保存模板时 `normalizeRequiredEnvVars` 校验：`source` 必须是 `credential` / `platform`（否则 **400**）；
`source: platform` 时 `platform` 必须是白名单字段名（否则 **400**，错误信息列出可选字段）；
只有 `source: platform` 才持久化 `source` / `platform`，`credential` 的条目存回时这两个键不落库。

**`value` 字段：只有 `source: platform` 会带回实际值**（姓名 / 工号 / 邮箱 / 所属组）。
那是当前登录人自己的信息、页面上随处可见，不是秘密；页面靠它把「变量来源」列
显示成实际内容，而不是一句空话"平台自动提供"。**凭据类条目的 `value` 恒为 `null`**，
明文绝不下发。

`platform` 条目的值由 `system_identity.literalsFor(required, identity)` 在 `initRuntime` /
`knowledge-status` / 重新注入三处算出（以**请求上下文里的 aTrust 身份**为准，不是补录时的快照），
作为 `literals` 传给注入器（`knowledge_inject.resolveEntries` 第四个参数）。

用途是**经验库提交溯源**：技能侧 `--user` / `--email` 默认读这两个环境变量，
git author 才会写成真人；不注入时 author 会回落成执行机的机器账号（`dfx-ops-console`）。

- 解析到字面值的变量 `source` 记为 `platform`、`provider` 记为 `platform`、`host` 为空，
  对外视图带 `literal: true`；`platform` 字段名原样回显（页面据此显示"平台自动提供"）；
- 用户**不需要**给它们选凭据，前端也不展示它们的绑定、不计入"待绑定"计数；
- 值为空串时报 `EMPTY_LITERAL`；`platform` 字段名缺失报 `NO_PLATFORM_FIELD`；
  不在白名单报 `UNKNOWN_PLATFORM_FIELD`（三者都不静默当成功）。

**注入方式（`type`）——四种，各走不同物理路径**

「把凭据给到执行机上的程序」不止一种方式，生效机制差别很大，所以**类型在模板里声明**，
使用方只管选凭据。`type` 缺省 `codex_env`：老数据零迁移——**读**的时候补上默认值
（`parseRequiredEnvVars`），库里存的仍是原样，不回填。所以默认值将来要改只需改代码。

| type | 落点 | 生效方式 | 需要重启 | 危险度 |
|---|---|---|---|---|
| `codex_env` | `~/.codex/config.toml` 的 `[shell_environment_policy.set]` | codex 拉起工具子进程时施加 | `restart-agent`（只换 codex） | 低 |
| `file` | 模板指定的任意绝对路径（权限 600） | 写文件即生效 | 不需要 | 低 |
| `git_config` | `~/.git-credentials` + `credential.helper=store` | git 命令自动读 | 不需要 | 低 |
| `system_env` | `/etc/profile.d/dfx-ops-console-env.sh` | 新的登录 shell | **`restart`（重启 daemon）** | **高，中断该机器所有会话** |

校验（保存模板时，`normalizeRequiredEnvVars`）：

- `type` 必须在上述四个值里 → 否则 **400**，错误信息列出可选值；
- `type: 'file'` 时 `path` 必填，且必须通过静态安全检查（见下）→ 否则 400；
- 非 `file` 类型即使传了 `path` 也会被丢弃（避免跨类型误用）；
- 同一 `env_var` 只能出现一次（与类型无关）。

**`file` 的路径安全**（`inject/fsguard.assertSafePath`）：必须是绝对路径、
不含 `..` / `.` 段、不在伪文件系统（`/proc`、`/sys`、`/dev`、`/run`）、
不在敏感系统文件清单（`/etc/passwd`、`/etc/shadow`、`/etc/sudoers`、`/etc/ssh/*`、
`/etc/pam.d/`、`/etc/profile.d/` 等）。唯一例外是 `/etc/profile.d/dfx-ops-console-env.sh`
（平台自己的文件）。**执行机上还会再查一次**：符号链接、目录、非普通文件一律拒绝
（`PATH_SYMLINK` / `PATH_IS_DIR` / `PATH_NOT_REGULAR`）。

**`file` 内容不写标记行**：文件里只有 `secret + "\n"`。技能若把整个文件当 token 读
（`open(p).read().strip()`），注释会被拼进凭据就坏了。归属靠模板声明判定；
已存在且不是平台写过的文件一律 `FOREIGN_FILE` 拒绝覆盖（旧版带 `# dfx-ops-console managed`
标记的文件视为我们写的）。

**`git_config` 不覆盖别人的 helper**：helper 为空才设成 `store`；已是 `store` 不动；
是其它值（`manager` / `cache` …）→ `GIT_HELPER_CONFLICT` **且不写文件**——
改全局 helper 影响这台机器上所有 git 操作，该由人决定。`.git-credentials` 只替换
我们这个 host 的行，其它 host 原样保留。

**使用方为自己的机器选凭据**（每人一份，互不影响）：

```json
[ { "env_var": "OPS_WIKI_TOKEN",      "provider": "gitlab",
    "host": "example.internal", "label": "" },        // 空 = 个人默认凭据
  { "env_var": "OPS_CHECK_GIT_TOKEN", "provider": "gitlab",
    "host": "example.internal", "label": "检查库" } ]
```

为什么必须拆：模板里写死"用 gitlab@host/label 那条"，等于把某个人的凭据
塞进公共模板；换个人用就得改模板，而改模板影响所有人。**声明需求、各自填值**才成立。

平台只做三件与技能无关的事：按模板声明的变量逐个去 `env_bindings` 找绑定 →
按 `(provider, host, label)` 从 `ops_credential` 取明文（个人 + **平台共享**都允许）→
按 `env_var` 重命名写进执行机。加一个技能要新 token = 模板加一条声明、各人加一条绑定，
**不改代码**。

**为什么 `codex_env` 写 codex 配置而不是 OS 环境**：技能脚本是 codex 启动的子进程，
只能拿到 codex 给它的环境。执行机上的 codex 由 cs-cloud daemon 拉起，实测这些路都不通：
`.profile` / `.bashrc`（daemon 不走登录 shell，`.bashrc` 首行 `[ -z "$PS1" ] && return`）、
`BASH_ENV`（只对 bash 自己的 `-c` 生效）、SSH 会话 export（传不进 daemon 进程环境）、
daemon 自身的 `CS_CLOUD_*`（它自己用，不下传）。`shell_environment_policy.set.<VAR>`
是 codex 构造工具子进程环境的官方入口，实测有效。

**`system_env` 的诚实判定（重要）**

`system_env` 写 `/etc/profile.d`，**但 codex 继承的是 daemon 的环境，daemon 从不重读
profile.d**。所以「写文件」和「进程真拿到」是两件事：

| 状态 | 含义 | 算不算已注入 |
|---|---|---|
| `WRITTEN` | 文件里有托管块 | **不算** |
| `LOGIN_OK` | 新 ssh 登录 shell 里 `bash -lc 'echo $VAR'` 有值 | **不算**（只是新 shell 能读） |
| `LIVE` | `/proc/<codex_pid>/environ` 里真有该变量 | **唯一算数** |

只到 WRITTEN 时 status 报 `WRITTEN_NOT_LIVE`，页面显示「⚠ 已写入未生效」。
`inject` 对 `system_env` 返回的 `entries[].ok` **恒为 false**（因为没重启 daemon 就一定
不是 LIVE），并回 `needs_restart: true, restart_scope: 'daemon'`。
**平台不会自动重启 daemon**——那会中断该机器上所有会话，只如实告知（`restart_message`）。

这是之前一次事故的教训：codex 挂了，而平台因为「文件有内容」报了「已注入」。

**`codex_env` 的托管块**

写入执行机 `~/.codex/config.toml` 的**带标记托管块**：

```toml
# >>> dfx-ops-console env injection (managed, do not edit) >>>
[shell_environment_policy.set]
OPS_WIKI_TOKEN = "<REDACTED>"
OPS_CHECK_GIT_TOKEN = "<REDACTED>"
# <<< dfx-ops-console env injection (managed) <<<
```

- 块外内容（`model`、`model_providers`、`[projects.*]`）原样保留；
- 重复注入**整块替换**，不会长出第二个块；模板删掉某个变量后该变量随之消失；
- `chmod 600`；写后**回读校验**块里确实有这些变量名。

**逐条失败不拖垮整体**：某个变量没绑或绑了取不到时，其它变量照常注入，
失败的那个单独在 `entries[]` 里报错。否则一条没填就把整台机器的环境废掉。

失败码分得很细，因为**处置方式不同**：

| code | 含义 | 该做什么 |
|---|---|---|
| `NO_REQUIREMENT` | 模板没声明任何变量 | 无需操作（不是错误） |
| `NO_BINDING` | 模板要求了，这台机器还没为它选凭据 | 去页面选凭据 |
| `NO_CREDENTIAL` | 选了凭据，但 `ops_credential` 里查不到 | 补录/换一条凭据 |
| `LOOKUP_FAILED` | 查库本身失败 | 查数据库 |
| `UNSUPPORTED_TYPE` | 某条声明带了不认识的 `type` | 改模板（正常保存时已拦成 400） |
| `WRITE_FAILED` / `VERIFY_FAILED` | 没能写进执行机 | 查 SSH / 权限 |
| `PERM_VERIFY_FAILED` | 写进去了但权限不是 600 | 查 umask / 手改回来 |
| `FOREIGN_FILE` | 目标文件已存在且不是平台写的 | 换路径，或人工确认后删除 |
| `FOREIGN_TABLE` | `config.toml` 块外已有 `[shell_environment_policy.set]` | 手动合并那一节再重试 |
| `DUPLICATE_BLOCK` | `config.toml` 出现多个托管块 | 手动删到只剩一个 |
| `GIT_HELPER_CONFLICT` | 全局 `credential.helper` 是别的值 | 人工决定是否换 `store`；**未写文件** |
| `NO_PLATFORM_FIELD` | `source: platform` 但没给 `platform` 字段名 | 改模板 |
| `UNKNOWN_PLATFORM_FIELD` | `platform` 字段名不在白名单 | 改模板，只能用白名单字段 |
| `WRITTEN_NOT_LIVE` | 文件写了，但当前进程没拿到（`system_env`） | 需重启 daemon 才生效 |
| `PATH_*` | 路径静态检查不过（`PATH_NOT_ABSOLUTE` / `PATH_TRAVERSAL` / `PATH_PSEUDO_FS` / `PATH_PROTECTED` …） | 改模板路径 |
| `ALL_FAILED` | 全部变量都取不到 | 修好上述原因后重试 |

**只有所有声明的变量都达到各自类型的最高档，`injected` 才为 true**；只要有一条没过，
就**不报"已注入"**——半成功也不许显示成功（否则和"codex 挂了却显示已注入"是同一类错）。
一个都没备好时**一个字节都不写**。

**逐条隔离**：主流程按 `type` 分桶，每桶外层 `try/catch`，桶内异常只把该桶条目标
`WRITE_FAILED`，其它桶照常。handler 内部再逐项 try（一个文件写失败不拖累同类型其它文件）。
最终 `entries` 按 `env_var` 合回模板声明顺序。

**重启让配置生效**（只对 `codex_env` / `system_env` 有意义）：`codex_env` 写完执行
`cs-cloud restart-agent`——只替换 codex 子进程，**不动 daemon**，正在进行的会话会中断，
所以手动重新注入时页面先弹确认；变量没有变化时不重启。`system_env` **平台不自动重启**
（要重启的是 daemon，见 3.6.1 的诚实判定），只在 `restart_message` 里告知。
`file` / `git_config` 不需要重启。

**codex 连接断开的自动恢复**：cs-bridge 按行读取 app-server 的 stdout，单行超过
64KB（大量命令输出）会让读取循环退出，此后**所有**会话接口都返回 503
`codex: connection closed`——不是只有出错的那个会话。平台在会话代理处识别这一种错误
（`codex: connection closed` / `connection closed before write completed`），
自动执行一次 `cs-cloud restart-agent`（只替换 codex 子进程，不动 daemon），
探活成功后把原请求重试一次。冷却时间 `codex_recovery_cooldown_ms`（默认 60s）
防止请求风暴反复重启；取不到执行机 SSH 凭据、重启失败或其它 5xx 均原样返回。

**进页面也会主动探活**：连接断开时 `GET /api/v1/conversations`（会话列表）并不会报错，
cs-bridge 会降级成"只返回 live threads"的 200，前端只是历史会话变少。所以会话页
进入 / 刷新后会调 `GET /api/ai/sessions/codex-status`（见 `ai-session.md` 2.0）探一次
真实 app-server：连接正常回 503 `UNAVAILABLE thread not loaded`，断开则回
`codex: connection closed`，命中断开即后台触发恢复。页面据此显示恢复进度条并轮询，
恢复后自动刷新列表；按请求触发的恢复（发送 / 读消息重试成功）由响应字段
`codex_recovered: true` 提示用户。不能用 `/api/v1/agents` 探活——读取循环已死时
它仍报 `session_active`。

**长会话会直接把桥读挂**：旧会话里只要有超过 64KB 的单条输出，切到它加载历史就会
让读循环退出。该请求本身报 `agent backend ...: HTTP 404: conversation not found`，
之后所有会话请求退化成 `agent backend did not handle ...`。平台对这两种 503 会先
探活确认再恢复，且**不重试原请求**（重试会立刻再次撑爆，连累其它会话）；页面会
在消息区显示加载失败原因，并展示自动恢复进度。冷却时间已从 60s 调整为 15s，
避免用户连续点旧会话时长时间无法恢复。真正修复仍需 CSC 团队提高 scanner 单行上限。

**响应与日志永不含明文**，只有 `env_var / provider / host / label / shared / type / ok /
code / message`。`shared` 由 `owner_id === ''` 判定（此前读 `cred.shared` 字段，该字段
不存在，导致"共享"标记从未生效过——已修）。

**GET /api/workspace-agents/:id/knowledge-status**

只读，不改执行机任何文件。未初始化的绑定返回 `initialized:false`。

```json
{ "success": true, "initialized": true,
  "required_env_vars": [
    { "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token", "type": "codex_env",
      "source": "credential", "platform": null },
    { "env_var": "OPS_USER_NAME",  "description": "提交人姓名", "type": "codex_env",
      "source": "platform", "platform": "employee_name" }
  ],
  "env_bindings": [
    { "env_var": "OPS_WIKI_TOKEN", "provider": "gitlab",
      "host": "example.internal", "label": "" }
  ],
  "knowledge_inject": {
    "codex_config": "/root/.codex/config.toml",
    "injected": false,
    "by_type": {
      "codex_env": { "type": "codex_env", "label": "codex 环境变量", "count": 1, "ok": 1, "code": null },
      "file":      { "type": "file", "label": "凭据文件", "count": 1, "ok": 0, "code": "NO_BINDING" }
    },
    "present": ["OPS_WIKI_TOKEN"],
    "entries": [
      { "env_var": "OPS_WIKI_TOKEN", "description": "经验库访问 token", "type": "codex_env",
        "source": "credential", "platform": null, "literal": false, "value": null,
        "provider": "gitlab", "host": "example.internal",
        "label": "", "shared": false,
        "state": "live", "ok": true, "code": null, "message": null },
      { "env_var": "OPS_USER_NAME", "description": "提交人姓名", "type": "codex_env",
        "source": "platform", "platform": "employee_name", "literal": true,
        "value": "郝伟",
        "provider": "platform", "host": "", "label": "",
        "state": "absent", "ok": true, "code": null,
        "message": "平台已算出值，尚未写入执行机" }
    ],
    "code": "NO_BINDING",
    "message": "已注入 1/2 个变量（file: NO_BINDING）",
    "restart_message": null,
    "checked_at": "2026-10-26T09:12:44.118Z" } }
```

`entries` 是**以模板声明为驱动**逐条列出：模板要几个变量就有几条，
每条带"我选了哪条凭据 / 取到没有 / 执行机上有没有"。

`state` 是分类型的现状档位，取值固定为 `live` / `written_not_live` / `absent` /
`written_but_broken` / `written_but_stale` / `unknown`。`by_type` 是同一结论的按类型汇总
（`{type, label, count, ok, code}`）。

`types` 是**每种类型的描述表**，页面的类型名与落点都从这里取：

```json
"types": {
  "codex_env":  { "label": "codex 环境变量", "target": "~/.codex/config.toml 的 [shell_environment_policy.set]",
                  "needs_restart": true,  "restart_scope": "agent",  "dangerous": false },
  "file":       { "label": "凭据文件", "target": "模板为每条声明指定的绝对路径（权限 600）",
                  "needs_restart": false, "restart_scope": null,     "dangerous": false },
  "git_config": { "label": "git 凭据", "target": "~/.git-credentials（+ credential.helper=store）",
                  "needs_restart": false, "restart_scope": null,     "dangerous": false },
  "system_env": { "label": "系统环境变量", "target": "/etc/profile.d/dfx-ops-console-env.sh",
                  "needs_restart": true,  "restart_scope": "daemon", "dangerous": true }
}
```

**落点不是统一的一处**：只有 `codex_env` 落在 `config.toml`，`file` 落在模板为**每条声明**
指定的路径（所以界面上落点必须逐条显示，不能在整个表下面统一写一句）。
`label` 的单一来源是各 handler 的 `describe().label`，前端不要另写一张表。
`injected` 只有在**所有条目都到各自最高档**时才为 true（`system_env` 的最高档是
`live`，即 `/proc/<codex_pid>/environ` 里真有，不是文件里有）。

三层结论分开：`entries[].state` 是"执行机上到底有没有（且有没有效）"，
`entries[].ok` 是"这条是否达标"，`code` / `message` 是最先失败那条的原因。
取到凭据但没注入 ≠ 凭据坏了。

**`platform` 条目的 `ok` 与 `state` 要分开读**：`ok` 只表示"**值算得出来**"，
`state` 才表示"**写进执行机没有**"。平台字段（姓名/工号…）恒算得出 → `ok: true`；
但尚未对该机器重新注入时 `state` 仍是 `absent`（值有了、还没落地），此时页面显示
"平台自动提供 · 未生效"，`injected` 仍为 false。**"已生效 N/M" 一律按 `state === 'live'` 计数**，
不能用 `ok`（否则会像以前那样把"值算得出"误报成"已生效"）。

`required` 为空时仍会探测一次 `codex_env`，把历史残留的托管块报成
「历史残留: VAR」——否则模板删空之后页面上看不到残留。

**PUT /api/workspace-agents/:id/env-bindings**

保存**我自己的**凭据选择（只影响这台机器，不改模板）。权限：任何有该模板运行时记录的人
都可改自己那份。必须先初始化（没有运行时行 → **412**）。

```json
{ "bindings": [
    { "env_var": "OPS_WIKI_TOKEN", "provider": "gitlab",
      "host": "example.internal", "label": "" }
] }
```

校验：

- `env_var` 必须是**模板已声明**的变量 → 否则 400（防止绕过模板偷偷注入）；
- `host` 必填 → 否则 400（空行整体跳过，不算错误）；
- 查**不查凭据是否存在**——可以先选、后补录凭据；查不到时注入会报 `NO_CREDENTIAL`。

响应 `{ success: true, env_bindings: […] }`。保存后**不自动注入**：要另外点
「重新注入」（因为注入会重启 codex，打断正在跑的会话）。

**POST /api/workspace-agents/:id/inject-knowledge-token**

换凭据后、或初始化时没注进去时手动重试。权限同改模板（维护人/创建人）。
按**当前模板声明 + 我的绑定**注入。body 可传 `{"restart": false}` 只写配置不重启。
成功 `{ success: true, knowledge_inject }`。

### 3.7 初始化/刷新 shenma 运行时绑定（兼容入口）
```
POST /api/ai/csc/init
```

> **与 3.4 的关系**：3.4 是"按工作区模板初始化"（推荐，支持一个运行时承载多个工作区）。
> 本接口是**兼容入口**：内部就是 `initRuntime(预置模板 id, …)`，等价于在预置工作区
> （`shenma.yaml` 的 `workspace_name` / `workspace_dir`）上点一次初始化。
>
> **"默认运行时"已取消**（2026-10-23）：早期这里会往 `user_csc_runtime` 写一条
> `is_default=1` 的独立绑定，与工作区绑定表职责重叠。现在 token 与人级的目录信息
> 全部落在 `ops_workspace_agent_runtime` 的那一行上，不再有第二份。

**请求体**：`{ cloud_ip, cloud_password }`

SSH 读取运行时机器上的 `auth.json`（取 casdoor token，用户级）与 `device_v2.json`
（取设备 daemon_id），解析 shenma 设备并幂等创建/复用工作空间 `dfx_env_ops`，结果落库
`ops_workspace_agent_runtime`。

工作空间建立后还会 SSH 执行 `mkdir -p <workspace_dir>` 把目录实体化——shenma 只登记路径、
不创建目录，目录缺失会让 daemon 的 filewatcher 持续报 `failed to watch directory`。
该步骤失败不中断绑定（`status` 仍为 `ok`），原因放在 `workspace_dir_error`。

**响应**：
```
{ success, status, error, device_id, daemon_id, device_display_name,
  workspace_id, workspace_name, workspace_path, workspace_dir_error, token_expiry_at }
```

`status` 取值：`ok | no_auth | user_mismatch | refresh_failed | device_unresolved | create_failed`。
安全门：auth.json 中 token 的工号必须与当前登录用户一致，否则 `user_mismatch`，不落库 token。

---

### 3.7.1 把技能同步到执行机
```
POST /api/workspace-agents/:id/sync-skills
body: { force?: boolean, agent?: string, tags?: string[],
        cloud_ip?: string, cloud_password?: string }
```

把某个工作区的**技能组**同步到这台工作区在**我的执行机**上的绑定所在机器。
这是通用能力 `Service/dfx_platform/skill_sync.js` 的一个调用方——它只回答
"把哪些技能装到哪台机器的哪个 agent"，与"环境运维"没有耦合，将来其他场景
（下发前预检、批量修复）复用同一份实现。

**实现方式：SSH 到执行机执行 cs-cloud CLI**，不派发 `ops_ai_action` 动作：

```
cs-cloud skillhub status  --agent <agent> --json                    # 读本机已装版本
cs-cloud skillhub search  <slug>   --json                          # 按名字查条目编号
cs-cloud skillhub install <id>     --agent <agent> --json          # 用编号装
```

**安装前先自己解析编号，不能把 slug 直接交给 `install`。**
2026-11 实测：`ops-all-check` / `ops-experience-match` / `ops-complex-verify` 三个技能
用 `install <slug>` 会报 `no visible cloud item matches`，但同一批技能 `search` 能搜到、
**按编号能查到也能装**。所以 `installOne` 先调 `resolveSkillId` 拿编号再装。

**只认绝对匹配**：`search` 本身是模糊的，会带回 `ops-report-x` 这类相邻结果。
`resolveSkillId` 只取 `slug === 目标` 且 `itemType=skill`、`status=active` 的那一条；
查不到就报 `SKILL_NOT_FOUND`，**不退回模糊匹配**——宁可报错，也不能把名字相近的别的技能装上去。

版本比对与磁盘校验同样是完全匹配：前者是拿 slug 直接查字典键
（`versions[slug]`），后者拼的是精确路径 `skills/<slug>/SKILL.md`，均无前缀/包含式比较。

之所以不用动作派发：worker 的 `experience_worker.py` 目前**没有**从平台拉取
动作的能力（`main()` 直接返回 `NO_ACTION_SOURCE`），派出去的动作没人认领。

**关键约束**：

- `agent` 是 cs-cloud 认的**后端类型**（`csc` / `opencode` / `codex` / `dsh`），
  **不是**工作区名。默认值来自配置 `skill_sync_agent`（当前 **`codex`**），
  传工作区名会报 `has no registered capability activation layout`。
- **为什么是 `codex` 而不是 `csc`**：技能必须落在 codex 实际读取的目录。
  `--agent codex` → `capabilityDirectory = ~/.codex`，技能装到 `~/.codex/skills`；
  `--agent csc` → `~/.costrict/skills`（会带上工作区子目录，如
  `~/.costrict/skills/<workspace>`），codex 不读那里。响应里的 `result.dir`
  就是 `capabilityDirectory`，页面显示 `→ <dir>/skills` 便于核对。
- 目标机器取自"我在这个工作区上的绑定"（`ops_workspace_agent_runtime`），
  前端传的 `cloud_ip` 只能覆盖、不能指向任意机器。
- 密码来源优先级：请求体 → `user_config.csc_cloud_password`。
  都没有 → 412 `NO_CREDENTIAL`（当前使用场景（tags）范围内没有条目时不要求凭据）。
- 只有维护人/创建人能调（403）。预置工作区限 `owner_id`。

**`force`（强制覆盖）**：默认 `false`，只装"未安装"或"版本与 hub 不一致"的。
传 `true` 时**连最新版本也重新下载覆盖**，用于修复文件损坏、registry 与磁盘
不一致等"看起来是最新但其实坏了"的情况。代价是要重走一遍逐条资产下载，
容易撞 429，所以必须显式勾选，不做默认。

**`tags`（按标签收窄范围）**：公共模板里给每个技能/插件打的标签，部署时多选。
不传/空数组 = 全部条目；传了则**命中任一标签即入选（OR）**，一个都没命中的条目不安装。
页面把用户选中的标签存在 `localStorage`（按工作区），状态查询、安装、调试共用同一组
标签，避免"页面只看 3 个、实际装了 11 个"。

**插件（`type=plugin`）**：与技能同属 hub 条目，区别在安装与校验：
- 安装仍走 `skillhub install <id> --agent <agent>`，编号按 `itemType=plugin` 精确匹配；
  同名 slug 的技能条目不会被当成插件装（反之亦然）。
- 落盘位置由 skillhub 的 marketplace 布局决定，**平台不猜**；校验优先看
  `skillhub status --json` 的 `localPath`（`[ -d localPath ]`），status 没给
  `localPath` 时信任注册表，避免把"已装"误判成"没装"而反复重装。
- git 兜底装的插件不会登记进 cs-cloud 注册表，所以校验还会问
  `codex plugin list --json`：codex 明确报 installed 的插件直接补进版本表，
  版本取安装时写在 marketplace 目录下的 `.ops-install-meta.json`。否则
  会出现「CLI 报安装成功，但复验说找不到安装目录」。
- 强制覆盖时备份到 `<localPath>.bak-<ts>`，不用 `skills/<slug>` 那套路径。
- **git 兜底取分支当前 HEAD**：hub 条目里的 `gitSha` 可能是上次解析时的旧值，
  直接用它会出现「更新完还是旧版本、状态一直提示需更新」。兜底前先
  `git ls-remote <repo> refs/heads/<ref>` 取当前 HEAD 写进 marketplace.json。
- **不回写 cs-cloud 的 `state.json`**：执行机可能从未用 cs-cloud 装过该插件，
  往它的注册表写版本会让人误以为是 cs-cloud 装的。实际版本只写 marketplace
  目录下的 `.ops-install-meta.json`（`version/gitSha/repo/ref/installedAt`）；
  平台复验优先用这个标记覆盖 cs-cloud 可能过期的版本。
- **执行机信息刷新**：`POST /api/workspace-agents/:id/refresh-tools`，只 SSH
  探测 codex / cs-cloud 版本并写回 `codex_version`、`cs_cloud_version`、
  `codex_path`、`tools_checked_at`，不重做初始化、不动技能；页面「刷新信息」
  按钮走这个接口。cs-bridge / codex 安装流程结束时也会自动按机器 IP 刷新
  （同一台机器的所有绑定一起更新）。
- **模型命令**：`cs-cloud switch setup` 在新版已废弃（`switch` 只是 `gateway`
  兼容别名），初始化时优先执行
  `cs-cloud gateway connect --agent codex --model <model>`，老版本没有
  gateway 子命令时退回 `switch setup`。默认 agent 仍然通过
  `cs-cloud config agent codex` 设置，这个动作依然有效。
- **同名独立技能清理**：插件安装/校验通过后，读取插件自带技能清单
  （`~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/skills`，
  hub 下载目录兜底），把执行机上 `itemType=skill && origin=direct` 的同名
  技能删掉：先 `skillhub delete <slug>`，若注册表删了目录还在、且路径确实
  是 `<capabilityDirectory>/skills/<slug>`，再兜底 `rm -rf`。同名时 codex
  可能加载到旧的独立副本，表现为「插件更新了但技能行为没变」。只删同名项，
  用户自装的其他技能不动；清理失败不影响安装结果。

#### 198.51.100.117 流式进度 `GET /api/workspace-agents/:id/sync-skills/stream`

与上面的 POST 做同一件事，但边做边报进度。同步一个技能要几十秒（大技能
逐个下载几百个资产、还会 429 退避），只给最终响应的话页面只能干等。

query：`force=1|true`、`agent=<后端类型>`、`tags=<逗号分隔>`（按标签收窄范围）。
**凭据不接受 URL 传**（会进访问日志），一律用服务端已存的。

用 `EventSource` 消费（它只支持 GET），事件两种：

```
event: progress
data: {"phase":"install","slug":"ops-report","index":1,"done":0,"total":4,"message":"安装 ops-report（1/4）"}

event: done
data: {"ok":true,"result":{ ... }}
```

`phase` 取值：`prepare`（取 hub 版本）→ `status`（读本机已装）→
`install` / `retry`（429 退避，让用户知道没卡死）→ `installed` →
`verify`（复验落盘）→ `cleanup`（删除同名独立技能）→ `done`。

- `done` 事件里 `ok:false` 时带 `message`（人话）与 `result`（含部分成功的
  `installed`），页面据此展示部分成功。
- 校验失败（403/404/412）**直接返回 JSON**，不建立 SSE 通道——避免页面
  拿到一个永远不结束的空流。
- 客户端断开时**不中止**远端安装（装一半的技能让它装完，否则下次更易撞 429）。
- 服务端 15s 发一次 `: ping` 注释帧保活。

**成功响应**：
```json
{ "success": true, "result": {
  "agent": "codex", "dir": "/root/.codex",
  "before": { "env-ops": { "version": "8.0.0+3ae3579" } },
  "installed": [], "skipped": ["env-ops"], "changed": [], "after": { ... },
  "duplicatesRemoved": [{ "slug": "env-ops", "plugin": "cloud-dfx-ops" }],
  "cleanupFailures": [] } }
```
`before` **只包含磁盘上真实存在的技能**。`repaired: ["x"]` 表示注册表说装了、
文件却不在，本次已补装成功（装完复验仍不在则返回 `INSTALL_FAILED`，见上）。
文件一直在时 `repaired` 恒为空——不能把它当"需要重装"的内部信号往外报，
否则每次点更新都会显示"补装"，哪怕什么也没坏。
`reason: "NO_SKILLS"` 表示技能组为空，未执行 SSH。

**失败响应**（502，`result` 里保留已装部分）：
`{ success:false, error, message, result }`，`error` 取值：

| error | 含义 |
|---|---|
| `NO_HOST` / `NO_CREDENTIAL` | 缺执行机地址 / SSH 密码 |
| `SSH_FAILED` | SSH 连不上 |
| `CLI_NOT_FOUND` | 执行机上找不到 `cs-cloud`（CoStrict 未装或不在 `$HOME/.costrict/bin`） |
| `CLI_FAILED` / `BAD_JSON` | CLI 非零退出 / 输出无法解析 |
| `SKILL_NOT_FOUND` | hub 里没有与 slug **完全同名**的技能（`search` 拿不到绝对匹配）|
| `SKILL_NOT_AVAILABLE` | 存在同名条目但不可装（不是 `itemType=skill` 或 `status≠active`）|
| `SEARCH_FAILED` / `SEARCH_BAD_JSON` | 解析编号时 CLI 失败 / 输出无法解析 |
| `SSH_UNREACHABLE` | SSH 传输层抖动（`kex_exchange_identification` / `Connection reset by` 等），已按 `skill_sync_install_retry` 退避重试仍失败。执行机 sshd 默认 `MaxStartups 10:30:100`，并发未认证连接偏多时会随机掐断握手——**不是**技能或安装本身的问题 |
| `INSTALL_FAILED` | 安装本身失败，`detail` 带原始输出；`phase='verify'` 表示 CLI 报成功但文件没落盘 |
| `RATE_LIMITED` | hub 网关对单连接的资产请求数有上限（实测第 65 个文件起 429），退避重试耗尽后仍失败 |

> `CLI_NOT_FOUND` 的判定只认"找不到可执行文件"，不能因为输出里有 `not found`
> 就判——hub 上没有某个技能时也会说 `skill not found`，那是安装失败。

**429 限流与退避重试**：hub 对资产是逐条下载的，而网关限制**同一条连接**上的
请求数，实测第 65 个文件开始返回 429（换一条连接就又能下——把请求改成每个都新建
连接后，一个 183 文件的插件 184 个请求全部 200）。所以：

- 单个技能（文件数 < 65）不会撞上限，能正常安装；
- 插件（如 `cloud-dfx-ops` 183 个文件）必撞上限；
- cs-cloud 失败后**不会续传**，每次重试都从第一个资产重新下载，所以调大重试
  次数/退避时间**都不能让它过去**（实测种 staging、等 5 分钟、关 HTTP/2 均无效）。
  已装好的 `staging` 文件也不会被跳过。

`installOne` 仍对 429 退避重试，只为消化偶发限流（例如同时有别的同步在跑），
次数与基数由配置控制（不写死在代码里）：

| 配置项 | 默认 | 含义 |
|---|---|---|
| `skill_sync_install_retry` | `3` | 单个技能最多重试几次（总尝试 = 1 + retry） |
| `skill_sync_retry_backoff_ms` | `5000` | 退避基数，第 n 次重试等待 `base × n` 毫秒 |

非 429 的错误立即返回，不重试（避免把真正的安装失败拖成几十秒）。
重试耗尽仍 429 → `RATE_LIMITED`，页面提示"拆成单个技能安装，或让 hub 维护方
调大网关单连接的上限"。

> 排查方法备忘：249/203 上没有 strace，可以把 `example.internal` 指到本地
> 127.0.0.1、用自签证书 + `SSL_CERT_FILE` 做 TLS 代理记录请求（Go 认
> `SSL_CERT_FILE`），就能看到 `/cloud-api/api/items...` 的逐条资产请求和 429 边界。

**磁盘校验（重要）**：`skillhub status` 读的是 cs-cloud 自己的**注册表**，不是文件系统。
目录被人删掉后它照样报 `status=Downloaded` + 原版本号，于是同步会误判"已是最新"
直接跳过——这就是"明明没装，点更新还说已是最新 N 个"的原因。

所以每次读状态后都会再探一次磁盘：

```
for f in <capabilityDirectory>/skills/<slug>/SKILL.md; do [ -f "$f" ] && echo "OK $f"; done; true
```

- 注册表说有、磁盘没有 → 从 `before` 里剔除，放进 `stale`，强制重装；
- 装完再校验一遍，仍然不在 → **失败**（`phase='verify'`、`INSTALL_FAILED`），
  不能把 CLI 的成功回执当成安装成功；
- 命令末尾的 `; true` 是必须的：循环体最后一条 `[ -f ]` 为假时整个 `for` 退出码是 1，
  会被误判成"探测失败"并退回信任注册表，那正是要避免的。
- 磁盘探测本身失败（SSH 抖动）时返回 `null`，退回只信注册表——这是降级，不是常态。
- **插件（itemType=plugin）不能拿 `localPath` 去 `[ -d ]`**：cs-cloud 实际返回的是
  `plugin:<slug>@<marketplace>` 这种标识，不是路径，`[ -d ]` 永远为假，于是插件
  每次都被判成没装、反复重装（大插件重装就是反复 429）。现在改成用
  `codex plugin list --json` 判断 `installed`，并额外校验
  `marketplaceSource.sourceType=local` 时那个目录还在；命令失败时信任注册表。
  插件目录布局（codex 自己 clone 出来的）：

  ```
  ~/.costrict/cs-bridge/hub/downloads/plugin/<slug>/            # cs-cloud 下载的仓库内容
  ~/.costrict/cs-bridge/hub/codex-plugin-marketplaces/<slug>/    # 本地 marketplace 描述
      └── .claude-plugin/marketplace.json                        # {name, plugins:[{name, source:{url,ref,sha}, version}]}
  ~/.codex/plugins/cache/<marketplace>/<slug>/<version>/         # codex 从 git 拉下来的插件本体
  ~/.codex/config.toml                                           # [marketplaces.*] + [plugins."<slug>@<marketplace>"]
  ```

  绕开 hub 限流的做法（已验证）：写好上面那个 `marketplace.json`，然后
  `codex plugin marketplace add <该目录>` + `codex plugin add <slug>@<marketplace>`，
  codex 直接用 `git clone` 拉仓库（183 个文件 0.4 秒），完全不经过 hub 资产接口，
  `codex plugin list` 和 `cs-cloud skillhub status` 都能识别。

  平台已内置这条兜底：插件安装最终 429 时，`installOne` 调 `gitInstallPlugin`，
  从执行机上读 `sourceRepoUrl/ref/sha`，自动写 marketplace.json 并执行上面两条
  codex 命令，成功后按安装成功返回（`via:'git'`）。

  仓库地址从 hub 条目接口取，适用于任意插件/技能，不依赖执行机上的安装产物：

  1. `GET /workflow-web/api/items?type=plugin&search=<slug>` 按 slug + 类型精确
     匹配，条目里的 `sourceRepoUrl/sourceRepoRef/gitSha` 就是仓库地址；
  2. 列表条目没带 `sourceRepoUrl` 时，再用
     `GET /workflow-backend/api/items/{id}` 补完整 install 元数据。

  这两个接口是公开读（实测无 Cookie、无 Authorization 也返回 200），不要求
  shenma 登录态；平台有 token 时会顺手带上，兼容私有 registry。

  之前只在执行机上翻 `.hub-work/**/install.json`：hub 限流时 cs-cloud 会原地
  退化成独立技能、旧安装也没有该目录，于是报「没有读到 cs-cloud 的
  install.json（拿不到仓库地址）」，git 兜底形同虚设。

### 3.7.2 查执行机上技能实际装了几个（只读）
```
GET /api/workspace-agents/:id/skill-status?tags=巡检,运维
```

`tags`（可选，逗号分隔或重复参数）按公共模板的标签收窄查询范围，口径与安装一致：
不传 = 全部条目；传了 = 命中任一标签的条目。选中的标签在页面上按工作区持久化
（localStorage），刷新后仍然生效。范围为空时直接返回 `expected:0 / installed:[]`，
不当作"未初始化"。

页面加载工作区列表时逐个调一次，把"平台记录 8 个、机器上只有 3 个"这种偏差
直接暴露出来。**只读**：SSH 过去跑一次 `skillhub status` + 磁盘校验，不装任何东西。

判定逻辑与 3.7.1 共用 `skillSync.readInstalled`，所以"注册表说有、文件不在"
同样算未安装（进 `stale`），不会被当成已装。

**成功响应**：
```json
{ "success": true, "ready": true, "cloud_ip": "198.51.100.13",
  "expected": 8,
  "installed": ["env-ops", "ops-all-check", "..."],
  "missing": ["ops-report"],
  "versions": { "env-ops": { "version": "8.0.0" } },
  "stale": ["qianliu-ci"],
  "tags": ["巡检"],
  "items": [
    { "slug": "env-ops",     "type": "skill",  "tags": ["巡检"], "state": "current",  "local_version": "8.0.0", "latest_version": "8.0.0" },
    { "slug": "ops-all-check","type": "skill", "tags": ["巡检"], "state": "outdated", "local_version": "2.1.0", "latest_version": "2.2.0" },
    { "slug": "cosknow",     "type": "plugin", "tags": ["巡检"], "state": "missing",  "local_version": null,    "latest_version": "2.6.24" }
  ],
  "outdated": ["ops-all-check"],
  "versions_checked": true,
  "ok": false }
```

**每个技能落三种状态之一**：

| `state` | 含义 | 判定 |
|---|---|---|
| `missing` | 未安装 | 技能：磁盘上没有 `SKILL.md`；插件：`localPath` 不存在（status 没给 localPath 时信注册表）。即使注册表报 Downloaded 也算缺失 |
| `outdated` | 已安装需更新 | 装了，但本机版本 ≠ hub 最新版本 |
| `current` | 已安装最新 | 装了，且版本一致 |

- `installed` 包含 `current` **和** `outdated`（都算"装上了"）；`outdated`
  是它的子集，单独列出是为了让页面区分"补装"和"升级"。
- `ok` = 既没有 `missing` 也没有 `outdated`，即**全部处于最新状态**。
- `versions_checked`：是否取到了 hub 最新版本。取不到（该用户没有可用 token、
  或 hub 查不到该 slug）时为 `false`，此时**一律不判 `outdated`**，全部按
  `current` 处理并在页面提示"本次只判断是否安装"。宁可少报，也不能因为拿不到
  hub 版本就每次刷新都诱导用户重装。
- 版本比对默认按字符串比较（`8` 与 `'8'` 视为一致）。例外：git 兜底装的
  插件（`source:'codex'`，版本来自 `.ops-install-meta.json`）比较主版本
  `x.y.z`，忽略 `+sha`。因为 git 装的是分支当前 HEAD，hub 条目里的 sha 可能
  落后；再要求完全一致会导致同步完仍显示"需要更新"、每次同步重复 clone。
  本地主版本更新也算最新，只有主版本落后才提示更新。

`ready` 表示"查到了"，`ok` 表示"全部最新"——两者不要混。查不到时
`ready=false` 并给 `reason`：

| reason | 含义 | `missing` 怎么给 |
|---|---|---|
| `NOT_INITIALIZED` | 我在这个工作区上还没初始化执行机 | 全部（未查） |
| `NO_CREDENTIAL` | 没存 SSH 密码（`user_config` 为空） | 全部（未查） |
| `SSH_FAILED` / `CLI_NOT_FOUND` / `BAD_JSON` | 查过程失败，`detail` 带原始输出 | 全部（未查） |

> **查不到 ≠ 没装**。`reason` 存在时页面显示原因（如"执行机上没找到 cs-cloud"），
> 不能渲染成"缺 8 个"——否则一次 SSH 抖动就会诱导用户重装全部技能。
> 权限：登录即可（只查自己的执行机）；未登录 401。

### 3.7.3 技能/插件调试模式：把执行机上的条目切到某个分支

`skillhub install` 装的是云端**已发布**版本，没有分支概念（`cs-cloud skillhub install`
没有 `--version` / `--branch`）。技能作者改完一个分支想在真机上验证，只能等发布或
手工 SSH。这一组接口是**旁路**：执行机直连 GitLab 拉分支代码覆盖上去，验证完一键恢复。

> 每个技能本身是一个独立仓库 `<GIT_BASE>/<slug>.git`（`GIT_BASE` =
> `https://example.internal/u-zuUCORCP`，匿名可读）。
> 实现见 `Service/dfx_platform/skill_debug.js`。

四个接口**共用同一套前置校验**（`resolveDebugContext`）：

| 检查 | 失败响应 |
|---|---|
| 未登录 | 401 `UNAUTHENTICATED` |
| 工作区不存在 | 404 `WORKSPACE_NOT_FOUND` |
| `slugs` 里有不在**本工作区技能组（或当前使用场景范围）**里的条目 | 400 `SKILL_NOT_IN_WORKSPACE` |
| 我在这个工作区的执行机没初始化 | 412 `WORKSPACE_NOT_READY` |
| 没有 SSH 凭据 | 412 `NO_CREDENTIAL` |

`slugs` 会拼进远端路径和仓库地址，所以**白名单取自平台数据（技能组 + 使用场景范围），
不是请求体**；不传 `slugs` 时默认当前使用场景（`tags`）范围内的全部条目。`tags` 与部署页一致：
不传 = 全部，传了 = 命中任一标签。

调试目标目录：技能是 `<capabilityDirectory>/skills/<slug>`；插件**只认**
`skillhub status --json` 的 `localPath`，还没装正式版的插件直接报 `NOT_INSTALLED`
（不猜路径，避免往错误位置写文件）。

#### 198.51.100.142 查调试状态 + 探测分支

```
GET /api/workspace-agents/:id/skills/debug?branch=<分支名>&tags=<逗号分隔>
```

只读、幂等。两件事一起返回：当前哪些技能正跑调试分支（读执行机上的
`.debug-branch.json`），以及给定分支在各技能仓库里存不存在（一次 SSH 里
`for` 循环跑 `git ls-remote --heads`，不是每技能一条连接）。

调试链路的**只读探测**（定位能力目录、读标记、`git ls-remote`）遇到 sshd
握手瞬断（`kex_exchange_identification` / `Connection reset by … port 22` /
`Broken pipe` / `Connection timed out`）会间隔 600ms 重试一次，避免并发连接
被 `MaxStartups` 拒绝时把执行机误判成不可达；安装/恢复这类写操作不自动重放。

```json
{ "success": true,
  "state": { "ops-report": { "branch": "79579/scc", "commit": "cf0ac8d", "at": "2026-11-10T05:16:42Z", "type": "skill" } },
  "branch": "79579/scc",
  "branch_ok": true,
  "branch_error": null,
  "results": [
    { "slug": "env-ops",    "type": "skill",  "exists": true,  "commit": "ced98690" },
    { "slug": "ops-report", "type": "skill",  "exists": true,  "commit": "cf0ac8d5" },
    { "slug": "cosknow",    "type": "plugin", "exists": false, "commit": null }
  ],
  "items": [{ "slug": "env-ops", "type": "skill", "tags": ["巡检"] }],
  "candidates": ["env-ops", "ops-report", "..."] }
```

- 不带 `branch` 时只查调试状态，`results` 为空数组（不白跑 ls-remote）。
- `branch_ok=false` 表示命令整体失败（常见是执行机连不上 GitLab），
  `branch_error` 带原始输出，此时 `results` 里只能确认到的都标 `exists:false`。
- `candidates` 就是技能组，页面据此画勾选框，不自己拼技能名。

#### 198.51.100.143 拉分支到执行机

```
POST /api/workspace-agents/:id/skills/debug
body: { "slugs": ["ops-report"], "branch": "79579/scc", "tags": ["巡检"] }
```

技能逐个执行（拼成一条 `&&` 链，任一步失败即中断）：

1. `git clone --depth 1 --branch <branch> <repo> "$TMP/r"`
2. `rm -rf "$DEST"/* "$DEST"/.[!.]*` —— 先清空，避免分支已删除的文件残留
3. `cp -a "$TMP/r/." "$DEST/"` 覆盖
4. `rm -rf "$DEST/.git"` —— skillhub 装出来的目录本来就没有 `.git`
5. 删掉 **`item.json` / `.bundle.json`** —— 留着 `skillhub status` 会继续报"已装正式版"，
   页面上看不出这是调试代码
6. 写 `.debug-branch.json`（`{branch, commit, at}`）
7. `test -f SKILL.md` —— 缺了说明这个分支不是合法技能

```json
{ "success": true,
  "result": { "ok": true, "branch": "79579/scc", "dir": "/root/.codex/skills",
              "installed": [{ "slug": "ops-report", "commit": "cf0ac8d" }],
              "failures": [] } }
```

状态码：校验类失败（`INVALID_BRANCH` / `NO_SKILLS`）400；**任一技能失败即 502**
（部分成功也返回 502，`installed` 列出成了的、`failures` 列失败原因），
`failures[].detail` 是执行机 stderr 原文（分支不存在 / 连不上 GitLab / 没有 SKILL.md）。

**分支名校验**（`isValidBranch`，唯一的外部输入）：`^[A-Za-z0-9._/-]{1,200}$`，
且不含 `..`、不以 `-` 或 `/` 开头；拼进 shell 时再用单引号转义。两层都做。

**插件与技能的区别**：插件先把分支内容 clone 到临时目录，再把原安装目录整体挪到
`<localPath>.debug-backup`，最后 `mv` 暂存目录到 `localPath`——任何一步失败都会把
backup 挪回去，不会停在半截状态。标记文件多一个 `"type":"plugin"` 和
`"backup":"<localPath>.debug-backup"`。插件仓库地址仍按
`<GIT_BASE>/<slug>.git` 探测；仓库不存在时 `exists=false`，不影响技能。

#### 198.51.100.144 恢复正式版

```
POST /api/workspace-agents/:id/skills/debug/restore
body: { "slugs": ["ops-report"], "tags": ["巡检"] }
```

只动**带 `.debug-branch.json` 标记**的目录（没被调试过的条目不会被整目录删掉）。
插件如果存在 `<localPath>.debug-backup`，先整体还原再重装；没有备份则删目录后重装。
然后对这些条目调 `skillSync.syncSkills({ items, force: true })` 从 skillhub 重装
（`items` 带类型，插件走插件安装方式）。

```json
{ "success": true,
  "result": { "ok": true, "removed": ["ops-report"], "sync": { "ok": true, "installed": ["ops-report"] } } }
```

- 一个都没删时**不触发重装**，`removed` 为空数组并带
  `note: "没有处于调试状态的条目，未做任何修改"`。
- 重装失败时 `ok=false`，此时技能目录已经被删掉（处于"什么都没装"的状态），
  接口返回 502 并提示"请点「更新技能到执行机」重试"。

### 3.8 执行机配置保存与体检
```
POST /api/ai/csc/config        # 保存「CSC 执行机基础配置」（IP / 密码 / 插件目录）
POST /api/ai/csc/check         # 体检：SSH / cs-bridge / codex 三项各自独立给结果
POST /api/ai/csc/ssh-check     # 只验 SSH（老的单项接口，保留）
POST /api/ai/csc/test          # 老 SSH 调用方式的完整链路（会真跑一次 csc）
```

#### 3.8.1 保存执行机配置 `POST /api/ai/csc/config`

body: `{ cloud_ip, cloud_password?, plugin_dir? }`，写进该用户的
`user_config`（`csc_cloud_ip` / `csc_cloud_password` / `csc_plugin_dir`）。

- **密码可缺省**：只改 IP 或插件目录时不必重填，沿用库里已有的；
  从没存过密码且本次也不填 → 400，不写库。
- **合并写入**：只覆盖这三个 key，不动同一行里的 `base_url` / `hook_token`。
- 保存成功后会**重新绑定预置工作区**（`initRuntime`），因为地址变了旧绑定可能
  已指向错的机器；绑定失败不回滚配置，只在响应 `binding` 里报。
- 响应 `{ success, cloud_ip, plugin_dir, password_set, binding }`，**不回显密码**。
- 未登录 401。

> 与 `POST /api/ai/config` 分开：那个只写 openclaw（`base_url` / `hook_token` /
> 快捷操作 / settings），**不碰** CSC 配置。两个子页各存各的。
> 之前的实现是 CSC 搭着 OpenClaw 的保存一起写库，而 CSC 子页没有保存按钮，
> 于是出现"工作区初始化过、库里却没有密码"→ 技能状态/同步全部 `NO_CREDENTIAL`。

#### 3.8.2 体检 `POST /api/ai/csc/check`

body: `{ cloud_ip, cloud_password }`，返回：

```json
{ "ok": false, "ip": "198.51.100.34",
  "checks": {
    "ssh":   { "ok": true,  "label": "SSH 连通", "detail": null, "elapsed_ms": 213 },
    "bridge": { "ok": false, "label": "cs-bridge", "detail": "机器上没找到 cs-bridge（~/.costrict/bin/cs-cloud）",
               "version": null, "path": null },
    "codex": { "ok": true,  "label": "codex 客户端", "version": "0.153.4",
               "path": "/usr/bin/codex", "detail": "当前 v0.153.4，最新 v0.166.0，建议升级",
               "latest_version": "0.166.0", "up_to_date": false } } }
```

`latest_version` 以内网制品库 `sf-codex-release` 实际发布的版本为准，直接查
artifacts 服务的 package 接口（带上写死的 `RepositoryToken`）：

```
GET http://example.internal/api/artifacts/package/by_remote_repository_name/sf-codex-release?package_name=codex-linux-x64
  X-INTEGRATION-TOKEN: <REDACTED>
  RepositoryToken: <写死的 token>
→ data.latest_version
```

响应约 2KB、50ms 返回，**不触发整包下载**。拿不到（网络不通/接口变更）时
`latest_version` 为 `null`，`up_to_date` 也为 `null`，不影响 `ok`。不再使用
公网/内网 npm 的版本号，因为它可能比制品库新，导致“提示升级但装不到”。

**三项独立，互不覆盖**——这是与 `ssh-check` 的本质区别：

- SSH 失败时，`bridge` / `codex` 照样返回 `ok:false`，但 `detail` 是
  **"无法检查，SSH 未连通"**，不是"没装"。把"查不了"说成"没有"会误导人重装。
- 其中某项失败不影响另外两项给出各自的结论。
- `codex` 复用 `skill_sync.probeTools`（与工作区初始化、技能同步同一套判定）。
- `bridge` 与 `codex` 走**同一套判定**：`bridge` 用 `skill_sync.locateBins`
  查 `cs-cloud`（内部同为 `bash -i` + `type -P`），查不到再按安装脚本固定落点
  `~/.costrict/bin/cs-cloud` 兜底；`codex` 用 `skill_sync.probeTools`。
- 体检检查的是 **cs-bridge**，不是 `csc`：`csc` 只是 CoStrict CLI，新流程不要求装。
- 只探测，不安装、不改配置、不在响应里出现密码。
- 缺 IP / 密码 → 400（三项都标"无法检查"）。

#### 3.8.2a 一键安装 `POST /api/ai/csc/setup`

body: `{ cloud_ip, cloud_password }`。**不接收 model** —— 模型清单要等 cs-bridge
启动后才下发，安装阶段无从选择，因此选择放在流程最后单独一步（见 3.8.2c）。

装的是 **cs-bridge**（实体 `~/.costrict/bin/cs-cloud`）和 codex，不是 `csc`。
`csc` 是 CoStrict CLI，两者不是同一个组件；新版流程不再要求安装 csc。
立即返回，不阻塞，拿 `session.id` 轮询进度。

```json
{ "ok": true, "ip": "198.51.100.32",
  "session": { "id": "198.51.100.32-1730...-ab12", "host": "198.51.100.32",
    "done": false, "error": "", "login_url": "", "login_state": "pending",
    "steps": [ { "id": "base_url", "title": "设置 COSTRICT_BASE_URL",
                 "state": "skipped", "detail": "已满足，跳过" } ] } }
```

`GET /api/ai/csc/setup/:sid` 返回同样的 `session`；会话不存在（服务重启过）→ 404。
`session.models` / `session.current_model` 在走到最后一步时填充，供前端渲染选择。

**登录步骤的日志回传**：`cloud_restart` 处于 `pending`（等待浏览器登录）时，
`session.login_log` 会带上执行机 `/tmp/csc-cloud-restart.log` 的尾部原文
（最多 4000 字符，已剥 ANSI），前端渲染在登录框下方。

为什么给原文而不只是提取链接：各版本 csc 的提示措辞不固定，已实测到
`Didn't open? Visit https://…`、`Login URL: https://…` +
`Please open the URL above manually.`、`Could not open browser: exec: "xdg-open"…`
三种，靠正则猜永远滞后一步。`login_url` 仍然是首选（提取成功时给可点的 `<a>`），
提取不到就退回原文——人从输出里看到链接自己会去访问。
登录完成后 `login_log` 置空。

#### 3.8.2b 查可用模型 `POST /api/ai/csc/models`

body: `{ cloud_ip, cloud_password }`，返回：

```json
{ "ok": true, "ip": "198.51.100.32",
  "models": ["Qwen3.6-VL", "GLM-5.2", "DeepSeek-V4-Flash",
             "DeepSeek-V4.1-Flash", "DeepSeek-V4.1-Flash-Reasoning",
             "DeepSeek-V4-Flash-Reasoning"],
  "current": "DeepSeek-V4.1-Flash-Reasoning" }
```

数据源是执行机上的 `/root/.costrict/cs-bridge/codex/model-catalog.json`
（由 cs-bridge 启动/升级时从服务端下发）。**没装 cs-bridge 时返回
`ok=false, models: []`**，不是错误——安装流程正是用来装 cs-bridge 的，
此时前端回落到默认模型。安装流程自己会调它（装完并重启 cs-bridge 之后），
结果直接写进 `session.models`；
这个独立接口留给"只想看看有哪些模型"的场景。

#### 3.8.2c 选定默认模型 `POST /api/ai/csc/setup/:sid/model`

body: `{ model, cloud_password }`。安装走到 `model_switch` 状态为 `waiting_model`
时调用；服务端校验 `model` 在该机器的清单里，然后写入 `~/.codex/config.toml`
（改前备份为 `config.toml.bak.<ts>`），并把 `model_switch` 置为 `ok`、`session.done=true`。

返回 `{ ok, session }`；模型不在清单、会话不存在、缺密码 → 400。

**步骤**（顺序执行，某步失败即中止并置 `done=true`）：

| id | 做什么 | 跳过条件 |
|---|---|---|
| `base_url` | **第一步**：写 `/etc/profile.d/costrict.sh` 设 `COSTRICT_BASE_URL`。远端命令都用 `bash -l` 并 source `/etc/profile`，后面 install/upgrade/setup 才能统一读到该域名 | 文件已含目标值 |
| `install_bridge` | 跑官方 `cs-bridge/install.sh` 装桥接层 | `~/.costrict/bin/cs-cloud` 可执行 |
| `bridge_upgrade` | `printf 'y\n' \| cs-cloud upgrade`（新版不认 `-y`） | **总是执行** |
| `bridge_setup` | `cs-cloud setup` 注册 `cs-bridge` 命令 | `~/.bashrc` 已有托管块 |
| `agent_codex` | `cs-cloud config agent codex` | 当前 agent 已是 codex |
| `codex_binary` | 缺 sfspm 先装 → `sfspm auth <token> --url=http://example.internal` → `sfspm download sf-codex-release codex-linux-x64 --target_path=<临时文件>`（**不传 `--version`**，默认取 latest）→ 解压到 `~/.costrict/bin`；**失败直接报错，不回退旧 zip** | 本地 `codex --version` 与制品库 `latest_version` 一致 |
| `codex_path` | 软链到 `/usr/local/bin/codex` | 该路径已可执行 |
| `codex_permissions` | 用 shell+awk 在 `~/.codex/config.toml` 根节写入 `sandbox_mode = "danger-full-access"`、`approval_policy = "never"`（改前备份，其余内容原样保留；不依赖 python3） | 两个键已存在且取值正确 |
| `cloud_restart` | `setsid nohup cs-cloud restart` 后台跑 | — |
| `model_switch` | `cs-cloud gateway connect --agent codex --model <当前值>`（老版本回落 `switch setup`），然后置 `waiting_model` 等用户选 | — |

> **为什么要写 `sandbox_mode` / `approval_policy`**：执行机是无人值守的 SSH
> 会话，codex 若在运维命令上停下来等人审批，没有人能点确认，流程会直接卡死。
> `gateway connect` 可能整体重写 `config.toml`，所以配完代理后会再执行一次
> 同一份写入脚本确认；这一步标成 optional，失败只告警，不阻塞安装。
>
> 注意：shenma 平台启动 codex 时还会用启动参数覆盖 config.toml，所以这两个
> 键只是兜底；真正保证无人值守不卡审批的是下面的「权限自动接收」。

### 3.9.1 codex 权限自动接收（平台侧轮询）

shenma 会话页有一个「自动接收权限」勾选框，本质是**客户端**轮询桥接服务的权限接口：

```
GET  /api/v1/permissions
POST /api/v1/permissions/{id}/reply   {"decision":"always"}
# decision 取值与页面按钮一致：once（只允许一次）/ always（本会话始终允许）/ reject
```

桥接服务把回复转给 codex，挂起的工具调用会返回并继续跑（没有独立恢复接口）。

工作空间接口 `PUT /cloud-api/api/workspaces/{id}`，body
`{"settings":{"autoAccept":true}}` 只是把这个勾选框的**偏好**存到服务端，
让 shenma 页面下次打开时保持勾选状态。实测（autoAccept=true 后在新会话里执行
`sudo true`）后端仍会生成待审批，必须有客户端轮询并回复才会放行，所以
**不能只靠这个设置**。平台在首次取 token 时会顺手打开该开关
（`shenma.setWorkspaceAutoAccept`，每个工作区成功一次，失败 10 分钟冷却），但真正干活的是
`Service/dfx_platform/permission_auto_approve.js` 的轮询：

- `proxyToDevice` 每次带 token 访问执行机时登记 `daemonId`（运行开始、会话
  轮询、watchdog 都会续期）；
- **只批平台自己发起的会话（含子会话）**：`POST /api/v1/conversations/{cid}/prompt*`
  时把 `cid` 登记为白名单。权限条目的 `sessionID` 不在白名单时，会拉一次
  `GET /api/v1/conversations`（默认缓存 5 秒），沿 `parent`/`parentID` 往上回溯，
  父会话在白名单里就放行并把该子会话记进白名单（下一轮不再查列表）。同一台
  机器上别人在 shenma 页面开的会话、单纯浏览的会话都不碰；条目没有
  `sessionID` 时宁可跳过也不误批；
- 会话白名单同时落库到 `ops_ai_session_owned`：服务重启后内存为空，第一次
  访问某执行机时自动从库里恢复（按 `last_seen_at` 保留
  `owned_retention_days` 天）。否则长会话在重启后就没人接审批，日志里表现为
  重启后 `GET permissions` 一直 304、审批记录不增长；
- 每 2 秒对最近活跃的执行机 `GET .../proxy/api/v1/permissions`，对尚未回复的
  权限 POST `.../permissions/{id}/reply`，`decision` 取配置（默认 `always`，
  即页面上的「本会话始终允许」）；
- 去重键是 `sessionID:permissionId`（codex 的权限 id 是会话内序号，不同会话
  可能都是 `0`）；权限消失后清理，回复失败下一轮重试；
- 设备闲置超过 `device_ttl_ms` 后停止轮询并清空该设备的会话白名单
  （默认 2 小时），避免长期放开；
- 每次回复写 `[PERM] 自动接收权限 daemon=... session=... id=...` 操作日志，
  错误按设备限流；
- 放行成功的记录写入 `ops_ai_session_permission`，会话页工具栏「审批记录」
  可查看当前会话的记录，删除会话时一并清理（见 `ai-session.md` 1.3.3）。

开关在 `config/permission_auto_approve.yaml`：

```yaml
enabled: true
interval_ms: 2000
device_ttl_ms: 7200000
decision: always             # once（只批准这一次）/ always / reject
request_timeout_ms: 5000
conversations_cache_ms: 5000
owned_retention_days: 30     # 重启后恢复会话白名单的保留天数
```

`decision` 写成早期文档里的 `accept` / `acceptForSession` 也会被自动映射为
`once` / `always`。

接口响应兼容裸数组和 `{data:[...]}` 包装，权限 id 兼容 `id` / `permission_id`
/ `request_id`。该功能只对平台访问过的执行机生效，不扫全量设备。

> **为什么模型选择放在最后**：`model-catalog.json` 由 cs-bridge 重启时从服务端
> 下发，机器上还没 cs-bridge 时这个文件根本不存在。所以流程设计成「装完 → 读出
> 清单 → 停下等人选 → 写配置」，而不是一开始就问。读不到清单则跳过该步、
> 不改 model，明确告知「未改动 model」。

> **退出码**：所有远程命令都在 `set -o pipefail` 下执行。不开这个选项时
> `cmd | tail -20` 的退出码取自 `tail`（永远 0），命令实际失败也会显示成功——
> 曾出现 `/usr/local/bin/codex: No such file or directory` 后面仍打 ✅ 的情况。

**登录这一步是非阻塞的**，这是本接口最要紧的设计：

- `cs-bridge restart` 首次运行会打印登录 URL 然后等人点。后台没有浏览器，
  所以用 `setsid nohup` 起后台任务、输出落 `/tmp/csc-cloud-restart.log`，平台每 5s 读日志。
  命令用绝对路径 `"$HOME/.costrict/bin/cs-cloud" restart`：`cs-bridge` 只是
  `~/.bashrc` 里的 alias，非交互 SSH 读不到。
- 读到 `If the browser didn't open, visit:` 附近的链接 → 写入 `session.login_url`，
  前端渲染成可点链接。用户点完登录，执行机侧自己继续；平台靠 `Login successful.`
  判定完成，`login_state` 变 `ok`，流程自动往下走，不需要再点任何按钮。
- 已登录的机器不打印登录 URL，直接起服务；此时 `✓ started` / `Tunnel connected`
  出现即视为就绪。
- `failed to init agent` / `please check your agent_command` → 立即失败
  （说明 `codex` 对 daemon 不可见），不空等 10 分钟。
- csc 输出带 ANSI 颜色码，匹配前一律先剥离。
- `Login successful. Visit https://.../cloud` 里的地址是使用入口，**不是**待登录链接，
  不能展示给用户点。
- 等待上限 10 分钟（120 × 5s），超时置失败并保留 `login_url` 供重试。
- **重启任何一个环节失败**（启动失败 / 等不到登录 / 等不到就绪），
  `session.manual_action = "csc cloud restart"`，`error` 里带人工指引：
  到执行机上手动跑一次完成首次初始化，再回来重点安装（已完成步骤会自动跳过）。
  前端把 `manual_action` 渲染成可点击复制的命令块。其它步骤失败不带该字段。

**其它约束**：

- 同一 `cloud_ip` 已有进行中的会话时，重复 POST 返回**同一会话**，不并行安装。
- `model` 只在缺失或与目标不一致时修改；改前备份为 `config.toml.bak.<ts>`，
  `detail` 回报 `旧值 → 新值`。目标值当前为 `DeepSeek-V4.1-Flash-Reasoning`。
  （`model_catalog_json` 也以 `model` 开头，正则用 `^\s*model\s*=` 精确匹配，不会误伤。）
- 远端命令统一 **base64 解码后交给登录 shell**（`bash -l`）：远端 PATH 写在
  `/root/.bashrc`，非交互 SSH 直接执行找不到 `npm`；多行脚本直接传给 bash
  会被压成一行，`then` / `fi` 报语法错误。
- 密码只用于本次命令执行，不落库、不进 `session`、不回显。
- 缺 IP 或密码 → 400。需登录态。

#### 3.8.3 老的单项接口

| 接口 | 用在哪 | 输入 | 实际做了什么 |
|---|---|---|---|
| `ssh-check` | 仍可用于只验连通性 | `{ cloud_ip, cloud_password }` | `sshpass` + SSH 执行 `echo ok`，顺便探测 `csc` 是否在 |

**ssh-check 响应**：`{ ok, elapsed_ms, csc_installed }`；失败 502 `{ ok:false, error }`
（认证失败 / 连接超时 / 端口不可达 / 平台侧缺 `sshpass` 分别给可读文案）。
它**不**执行 csc、**不**要求 `plugin_dir`。页面已改用 `csc/check`（三项分开展示），
这个接口保留给脚本与排障。

| 接口 | 用在哪 | 输入 | 实际做了什么 |
|---|---|---|---|
| `test` | 「老的 SSH 调用方式」 | `{ cloud_ip, cloud_password, plugin_path }` | 见下 |

`test` 依次：检测 `$HOME`（`/config` 或 root）→ `source /etc/profile` 并补 `csc` PATH →
执行 `export IS_SANDBOX=1 && csc --plugin-dir <plugin_path> --dangerously-skip-permissions -p "hi"`
（超时 120s）→ 退出码 0 且 stdout 非空即成功。

**test 响应**：`{ ok, output }`。失败时按输出归类给文案：模型已下架 / `Connection error`、
`API Error`（外网不可达）/ `command not found`（未装 csc），其余原样返回。
成功时若 `csc auth status` 显示 `authMethod: none`，附一句"未登录但当前模式可执行"，
**不作为失败依据**（某些环境 auth 显示未登录仍能执行）。

> 前提：平台机器上必须安装 `sshpass`（`apt-get install sshpass`）。

### 3.9 专项检查目录（只读，`/api/testclaw/special-checks`）

数据源是 `wiki-ops-special-checks` 内容仓库的 `references/check-items.json`
（分支 `release`，不是插件里打包的副本）。同一仓库的 `special_check/` 包是
专项检查**执行/解析代码**（`API_VERSION`、`SpecialChecker`），执行机每轮从同一
快照动态加载，保证检查项和解析逻辑同 revision；平台自身只读检查项、不执行代码。
平台把仓库浅拉取到
`config/special_check_git.yaml` 配的 `work_dir`
（默认 `/var/lib/dfx-ops-console/work/wiki-ops-special-checks`），默认 120 秒内复用本地副本。
令牌回落到经验库的 git token，也可用环境变量 `OPS_CHECK_GIT_TOKEN` 覆盖。
拉取失败但本地有旧副本时返回旧数据并带 `stale: true` + `message`，前端照常展示。

| 接口 | 说明 |
|---|---|
| `GET /api/testclaw/special-checks/meta` | `revision`、`commitTime`、`count`、`syncedAt`；仓库不可用 → 502 `REPO_UNAVAILABLE` |
| `POST /api/testclaw/special-checks/sync` | 忽略 TTL 强制拉取一次（页面「刷新」按钮），响应同上 |
| `GET /api/testclaw/special-checks` | 列表摘要，支持 `q` / `env` / `type` / `dep` / `skipReliability=1\|0`；返回 `items`、`total`、`facets`、`revision`、`stale` |
| `GET /api/testclaw/special-checks/:id` | 按「序号」取详情，找不到再按名称精确匹配；404 `NOT_FOUND` |

列表项字段：`id/name/description/envs/types/deps/versions/scope/skipReliability`；
详情额外给出 `commands`（执行指令）、`expect`（通过条件转文本）、`fetch`（获取方式）、
`download`（输出文件下载定界符）、`precheck` / `skipReliability` / `longRun`（布尔）、
`timeout`、以及原始 `raw` 对象。布尔字段在服务端统一转成 boolean，前端不再猜字符串。

页面 `#special-check` 展示列表/筛选/详情。它属于运维巡检内容，入口在
「运维」和「环境」页头的「🧩 专项检查」按钮（与「📚 经验库」并列），
不占一级侧边栏。点「让 AI 修改此项」会打开
`#ai-assistant?tab=runtime&src=sc&prompt=...`，提示词要求使用
`ops-special-check-manage` 技能改 `wiki-ops-special-checks` 仓库并推送到
`release`。`src=sc` 让 AI 会话页按固定名称「专项检查修改」**完全匹配**找维护会话，
找不到就新建；经验库跳转（`src=el`）同理，固定名称「运维经验修改」。
会话定位不依赖浏览器本地缓存。
执行侧不读这个平台缓存：`ops-all-check` 每轮通过 `sync_check_items.py`
从同一个内容仓库拉自己的 run 级快照。

---

更新时间：2026-10-23