# AI 会话接口

本文档记录 ai_session 模块（`Service/dfx_platform/ai_session.js`）的 API。

该模块**复用 shenma cloud proxy** 读写用户运行时（csc 设备）上的 AI 会话，不新建会话引擎。
所有请求都基于**该用户在本人的执行机上对某个工作区的绑定**
（`ops_workspace_agent_runtime`，唯一键 `(employee_id, workspace_agent_id)`）：
`daemon_id` 与 `workspace_path` 取自该绑定行，token 也挂在同一行，转发到设备本地控制面：

```
{base}/cloud-api/cloud/device/{daemon_id}/proxy/api/v1/...
```

**前置条件**：该用户已在设置页对某个工作区点过「在我的执行机上初始化」
（`init_status = 'ok'`）且拿到 token。否则返回 412。

> **没有"默认运行时"了。** 早期实现里有一张 `user_csc_runtime`（一人一条）的默认绑定表，
> 与工作区绑定表职责重叠，已于 2026-10-23 合并：token 是人级的，改挂在
> `ops_workspace_agent_runtime` 的绑定行上。详见 `ai.md` §3.4。

### 按工作区切换（可选参数）

下面 1.1 / 1.2 / 1.3 / 1.4 / 1.6 以及 `/events` 都支持一个**可选**的
`workspace_agent_id`（GET 放 query，POST 放 body 或 query）：

- **不传**：用**预置工作区**（`ops_workspace_agent.is_builtin = 1`）在本人执行机上的绑定。
  语义与"选了预置工作区"完全相同，没有任何独立的默认绑定。
- **传了**：用**该工作区在本人执行机上**的绑定，即用那一行的 `daemon_id` 与
  `workspace_path` 去转发。这样同一个人初始化了多个工作区时，会话能按工作区分开看。
- 该工作区未就绪（不是 `init_status='ok'`，或没有 `workspace_id` / `daemon_id`）→ **412**
  `{ status: 'workspace_not_ready' }`，不转发。
- 该用户没有任何 token → 412 `{ status: 'unbound' }`。

前端工具栏的下拉框即用这个参数；`/events` 长连接也跟着切换（一条 SSE 覆盖该工作空间下所有会话）。

---

## 一、会话

### 1.1 列出会话
```
GET /api/ai/sessions
```
转发设备 `.../proxy/api/v1/conversations`。

---

### 1.2 新建会话
```
POST /api/ai/sessions
```
**请求体**：`{ directory?, task_id?, title? }`（`directory` 可选，默认取运行时 `workspace_path`）

`title` 可选，会话名称。**设备建会话时不接受 title**（实测传了也被忽略，仍生成
`New session - <时间>`），所以平台的做法是：建会话 → 成功后单独
`PATCH /api/v1/conversations/{cid}` `{title}` 改名。改名失败只记 warning，
不影响会话创建。`title` 本身不转发给设备。

命名约定：

| 来源 | 名称 |
|------|------|
| 运维巡检（手动下发 / 定时任务） | `<环境IP> <YYYY-MM-DD HH:MM>`，如 `198.51.100.127 2026-11-10 18:27` |
| 从「DFX环境运维经验库」触发的经验修改 | 固定 `运维经验修改` |

巡检会话以前都叫 `New session - <时间>`，同一天跑几台环境在列表里分不清；
加上环境 IP 后才能一眼认出是哪台的哪一次。

`task_id` 可选，巡检下发时带上（即 `POST /api/testclaw/tasks` 返回的 task_id）。
建会话成功后平台把设备返回的会话 id 回写到 `testclaw_results_new.codex_thread_id`
（`COALESCE` 保留已有值），同时写入本次运行时的 `codex_daemon_id` 与当前用户工号
`codex_employee_id`（与定时巡检下发口径一致；带产品请求时 `WHERE` 追加 `platform_product_code`）。
看门狗据此直连会话，不再按环境反查维护人。AI 运维历史列表据此给出「会话 ↗」直达链接。
该字段不转发给设备；回写失败只记 warning，不影响会话创建本身。

---

### 1.3 读取会话消息
```
GET /api/ai/sessions/:cid/messages
```
转发设备 `.../proxy/api/v1/conversations/{cid}/messages`。
前端以 SSE（1.6）为实时来源，本接口用于首次加载与生成结束时的收尾对账。

若这次请求经历过 codex 连接断开的自动恢复（平台重启过执行机 agent 并重试），
响应会多一个 `codex_recovered: true`，前端据此提示"断开期间的任务可能需要重新发起"。

**打开历史特别长的会话可能把执行机桥接读挂**：cs-bridge 的读循环有 64KB 单行上限，
旧会话里一旦存在超长输出，加载它的历史就会让读循环退出。此后同一请求可能返回
`agent backend GET ...: HTTP 404: conversation not found`，其余会话请求退化成
`agent backend did not handle ...`。平台对这两种 503 先做存活探针确认，确认断开后
自动重启 agent，但**不重试原请求**——原请求就是把桥读挂的那条，重试会立刻再次
撑爆，反而让其它会话一起不可用。前端会把失败原因写进消息区并显示恢复进度。

---

### 1.3.1 删除会话
```
DELETE /api/ai/sessions/:cid
```
转发设备 `.../proxy/api/v1/conversations/{cid}`。

设备与工作流 web 读的是**同一份数据**，因此删除会同时从工作流 web 上移除该会话，不可恢复。

**响应**：`{ deleted: true, already_gone: boolean, id }`

失败时返回 409/503：

- `409 SESSION_NOT_REMOVED`：设备回 `thread not found`，但会话列表里该 id **仍然存在**
  （执行机重启后旧会话不在内存里，删除接口只认已加载的会话，实际没删掉）。
  旧逻辑把 `thread not found` 当“已经没了”，会谎报删除成功，刷新后会话又回来。
  message 末尾会追加 `原因：<设备原始返回>`。
- `503 CODEX_BRIDGE_DOWN`：删除这条会话把执行机桥接读挂了（历史过大），平台已自动
  重启执行机，但会话没有被删除。
- 其它设备失败返回 `DELETE_FAILED` + 可读 `error`，`detail` 带设备原始响应。
  常见原因是设备回 `no rollout found`（会话仍在运行 / 没有可删除的历史记录，
  需等会话结束或重启执行机）或 `thread not loaded`（执行机尚未加载该会话）。

设备错误统一经 `deleteFailureError()` 翻译：`no rollout found` / `thread not loaded` /
`thread not found` 给中文处置建议，其它原样带出 `执行机返回 <status>: <原文前 300 字>`。
**不再只回一个状态码**——页面要把原因显示给用户。

只有确认列表里已经没有该 id 才返回 `already_gone: true`。

删除成功后平台会一并清理该会话的权限审批记录
（`ops_ai_session_permission`），然后再拉一次会话列表，把该执行机上
「已经没有对应会话」的审批记录一起清掉（列表为空或拉取失败时只删目标，
不做全量清理）。清理失败只告警，不影响删除结果。

---

### 1.3.2 批量删除会话
```
POST /api/ai/sessions/batch-delete
Body: { cids: string[], include_children?: boolean }   // include_children 默认 true
```

**父子语义**（这个接口存在的理由）：

| 选中 | 结果 |
|------|------|
| 父会话 | 连同它下面**所有层级**的子会话一起删除 |
| 子会话 | 只删它自己，**父会话不受影响** |

**为什么由平台展开子会话，而不是指望设备级联**：设备的
`DELETE /api/v1/conversations/:cid` 只删指定那一条，不会带走子会话。若不展开，
父会话删掉后子会话的 `parentID` 指向一个不存在的会话，前端会把这些"孤儿"平铺到
顶层——看起来就像"删了父会话，子会话全冒出来了"。

**父关系来源**：设备会话列表里的 `parentID`（也接受 `parent_id`）。只认列表里真实
存在的父级，与前端分组逻辑一致。

**执行顺序**：按层级从深到浅（先删孙、再删子、最后删父）。设备若将来改成级联删除，
这个顺序也不会因为父先没了导致子删除报错。

`parentID` 成环时用"已访问"集合截断，不会无限展开，也不会重复删除同一个会话。

**响应**：
```json
{
  "success": true,
  "requested": 1,
  "expanded": 3,
  "deleted": ["g1", "c1", "p1"],
  "failed": []
}
```

- `requested`：去重后用户实际勾选的个数
- `expanded`：按父子关系展开后真正要删的个数（含子会话）
- `success`：只有 `failed` 为空才为 true——**部分失败不会谎报成功**
- `failed` 每项为 `{ cid, status, error }`：`error` 是可读原因
  （`deleteFailureError()` 翻译后的中文，或设备原文），页面据此逐条展示。
  "设备说删了但列表里还在"也进 `failed`，并带上原因，而不是静默当作成功。

**错误**：

| 状态 | code | 含义 |
|------|------|------|
| 400 | — | `cids` 不是非空数组，或全是空串 |
| 502 | `LIST_FAILED` | 读不到会话列表，无法确定子会话范围（此时一条都不删） |
| 4xx | — | 当前账号没有就绪的执行机 |

批量删除成功后，平台按 `deleted` 列表一次性清理这些会话的权限审批记录
（`DELETE ... WHERE session_id IN (...)`），然后按删除后剩余的会话列表清理
该执行机上已经没有对应会话的记录（`session_id NOT IN (...)`），失败只告警，
不影响删除结果。

---

### 1.3.3 会话的权限审批记录
```
GET /api/ai/sessions/:cid/permissions
```

返回平台自动接收权限时落库的记录（按审批时间倒序，最多 200 条）：

```json
{
  "permissions": [
    {
      "permission_id": "0",
      "asked_at": 1763200000000,
      "daemon_id": "...",
      "tool": "bash",
      "command": "Run command: /bin/bash -lc 'sudo true'",
      "decision": "always",
      "source": "auto"
    }
  ]
}
```

- `permission_id` 是 **codex 会话内序号**，不同会话可能都为 `0`，展示时以
  `session_id + permission_id + asked_at` 为准；
- `decision` 与 shenma 页面下发的值一致：`once`（只允许一次）/ `always`
  （本会话始终允许）/ `reject`；`source` 为 `auto`（平台自动接收）或 `manual`；
- 记录只覆盖平台自己发过 prompt 的会话（见 `ai.md` 3.9.1 的会话白名单）；
- 会话删除时记录随之清理。

前端在 AI 助手会话页工具栏「审批记录」按钮打开弹窗查看当前会话的记录。

单条删除的"必须确认真删掉"语义在这里逐条沿用：设备回 `not found` 时会再列一次
确认，会话仍在就记为 `failed`，绝不谎报。

---

### 1.6 生成事件流（SSE）
```
GET /api/ai/sessions/events
```
透传设备的 `Accept: text/event-stream` 事件流（不在 OpenAPI 声明中，实测可用）。

事件类型：`server.connected` / `session.status{busy|idle}` /
`message.updated`（带 `time.completed`）/ `message.part.updated`（建立 part，text 常为空）/
`message.part.delta`（**逐字增量**，`delta` 为新增片段）/ `server.heartbeat`。

---

### 1.4 发送消息
```
POST /api/ai/sessions/:cid/prompt
```
**请求体**：`{ parts: [{ type: 'text', text }], agent? }`

转发设备 `.../proxy/api/v1/conversations/{cid}/prompt/async`。

若这次发送触发过 codex 连接断开的自动恢复（平台重启执行机 agent 后重试成功），
响应会多一个 `codex_recovered: true`。

---

## 二、辅助

### 2.0 codex 连接状态 + 主动恢复
```
GET /api/ai/sessions/codex-status
```
探活设备上的 codex app-server：查一个不存在的 thread
（`/api/v1/conversations/00000000-0000-0000-0000-000000000000`）。

- 连接正常 → 设备回 503 `UNAVAILABLE thread not loaded`，判定存活；
- 连接断开 → 回 503 `codex: connection closed`，平台**后台**触发恢复
  （`cs-cloud restart-agent`，只替换 codex 子进程），本接口不等待恢复完成。

**响应**：`{ alive: boolean, recovering: boolean }`

会话列表（`thread/list`）在连接断开时会降级成 200（只返回 live threads），
所以列表接口看不出问题。前端进入运行时会话页 / 点刷新时调用本接口，
`recovering: true` 就在页面顶部显示恢复进度并每 3 秒轮询，恢复后自动刷新会话列表；
超过约 60 秒仍未恢复则提示手动刷新或联系管理员。

不能用 `/api/v1/agents` 做探活：读取循环已死时它仍报 `session_active`。

### 2.1 Agent / 模型列表
```
GET /api/ai/sessions/agents
```
转发设备 `.../proxy/api/v1/agents`。

---

### 2.2 我的工作区绑定 + shenma 跳转链接
```
GET /api/ai/sessions/runtime
```
返回当前用户的**全部**工作区绑定（不筛状态，失败原因要能在页面上看到）。
**响应**：
```json
{ "runtimes": [{ "workspace_agent_id": 6, "workspace_name": "dfx_env_ops", "cloud_ip": "…",
  "daemon_id": "…", "device_id": "…", "workspace_id": "…", "workspace_path": "/config/data/ops",
  "init_status": "ok", "init_error": null, "last_init_at": "…", "session_url": "…" }] }
```
不含 `is_default`（概念已取消），也不含 token。

`session_url` 为 shenma 会话页跳转链接，格式：
`{base}/workflow-web/{slug}/sessions?source={workspace_id}\n{device_id}\n{workspace_path}`
（`source` 为换行分隔三元组）。供「在 shenma 打开」按钮使用。

---

### 2.3 我可选的工作区（按工作区切换会话用）
```
GET /api/ai/sessions/workspaces
```
返回当前用户在**自己执行机上已就绪**的工作区，供会话页下拉框使用。
只列 `init_status='ok'` 且有 `workspace_id` 的——未就绪的在 codex 那边定位不到目录。

**响应**：
```json
{ "workspaces": [{
  "workspace_agent_id": 6,
  "name": "dfx_env_ops",
  "template_work_path": "/config/data/ops",
  "skills": ["env-ops"],
  "is_builtin": true,
  "cloud_ip": "198.51.100.34",
  "device_id": "…", "daemon_id": "…",
  "workspace_id": "ws-123", "workspace_name": "dfx_env_ops",
  "workspace_path": "/config/data/ops",
  "last_init_at": "…"
}] }
```

数据源是 `ops_workspace_agent_runtime`（JOIN 模板拿名字与技能组），
所以一个人初始化多个工作区时能全部列出。

---

更新时间：2026-10-22
