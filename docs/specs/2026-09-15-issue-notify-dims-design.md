# issue 事件监听与 DIM 通知 — 设计文档

> 状态：历史设计方案。本文描述的是拟实施的结构，不代表当前仓库已经包含对应功能。当前未发现 `Service/export_service/issue_notify_scheduler.js`，请以实际代码和 `docs/api` 为准。


## 一、需求

扫描 `config/gitlab.yaml` 的 `issue_repos` 配置的仓库，当 issue 发生以下事件时，通过 DIM（example.internal，bot=DFX运维助手）发通知：

- **关闭**（state: opened → closed）
- **打开/重开**（state: closed → opened）
- **评论**（新增 note）

通知目标、事件开关按仓库分别配置（配置界面放在问题页面）。

## 二、配置模型（按仓库）

新建 `gitlab_issue_notify_config` 表（按 `repo_name` 一行）：

| 字段 | 类型 | 说明 |
|------|------|------|
| id | PK | |
| repo_name | varchar | issue_repos.name，UNIQUE |
| enabled | tinyint(1) | 总开关：是否发送通知 |
| event_closed | tinyint(1) | 关闭事件开关 |
| event_reopened | tinyint(1) | 打开/重开事件开关 |
| event_comment | tinyint(1) | 评论事件开关 |
| target_type | enum('group','personal') | 通知到群 / 个人 |
| target_value | varchar | group: DIM 群 handle(40hex) 或 channel_id；personal: 工号 |
| mention_author | tinyint(1) | 发群通知时是否 @ 提交人（默认 1） |
| update_time | datetime | |

初始：为 issue_repos 里每个仓库预置一行（enabled=0，事件全 0，target 空）。

**评论检测辅助表** `gitlab_issue_note_cursor`：

| 字段 | 类型 | 说明 |
|------|------|------|
| repo_name | varchar | |
| iid | int | |
| last_note_id | int | 已见最大 note id（游标） |
| note_count | int | 已知 note 总数 |
| update_time | | |
| PK (repo_name, iid) | | |

## 三、事件检测逻辑

### 关闭 / 打开
复用现有同步：`_syncAllReposToDb` → `upsertGitlabIssues`。但现有表只有"当前状态"，无历史。需要**对比上次快照**。两种做法：

- **方案 A**（推荐，改动小）：`upsertGitlabIssues` 改为 upsert 前先读该 `(repo_name, iid)` 的旧 `state`，若 `旧state≠新state` 且 `新state=closed` → 关闭事件；若反向 → 重开事件。`state` 列已存在，无需加列。
- （备选）加 `prev_state` 列，事件由列 diff 检测。

**采用方案 A**：在 upsert 时捕获状态变化并写入一个"待通知事件队列"表，或直接在 upsert 返回值里带出变化列表，供调度器取用。

### 评论
同步时对**已开启评论事件的仓库**的每个 opened issue，GET `/api/v4/projects/{proj}/issues/{iid}/notes?sort=desc&per_page=100`，取 `notes[0].id`（最新 note）：
- 若 `last_note_id` 为空（首次）→ 只初始化游标，不通知（避免存量评论轰炸）
- 若 `notes[0].id > last_note_id` 且 note 作者≠触发评论的本人… → 发"评论"通知，更新游标
- 特殊情况：issue 关闭时 GitLab 会自动加一条 system note；需排除 `system=true` 的 note，避免"关闭事件"与"评论事件"重复通知

## 四、通知内容与 @ 规则

- **发群**（target_type=group）：消息含 issue 标题、web_url、事件类型、提交人；若 `mention_author=1`，追加 ` @{工号}`（DIM 里 `@username` 文本），工号从 `issue.author` 取
- **发个人**（target_type=personal，target_value=工号）：DimAlert.sendToUser 私信，无 @
- 评论事件：消息注明"评论人 username + note 前若干字符"

**群 handle 解析**：target_value 若为 40hex name，用 `get_channel_id_by_name`（遍历 bot 加入的群）解析成 channel_id 再 sendToChannel；若 26 位直接视为 channel_id。

## 五、代码结构（仿 issue_sync_scheduler）

新增 `Service/export_service/issue_notify_scheduler.js`：
```
startIssueNotifyScheduler()
  → initIssueNotifyClock()（启动后 5s 首跑）
  → tick()（每分钟，读 sync-config interval 判断是否该跑；或独立 interval）
  → runOnce()
     1. 读全部 notify 配置
     2. 对 enabled=1 的仓库，复用 _fetchRepoIssues + upsert（带 state diff）
     3. 对开启评论的仓库，逐 issue 读 notes 更新游标 + 判事件
     4. 收集事件队列，逐条按配置发 DIM（群/个人）
待通知队列：内存数组即可（进程内），失败重试下次
```

挂载：`Service/api_server/server.js:405` 旁，`startScheduledTasks()` 加一段 require + start。

复用：
- 仓库/issue 拉取：`env.js::_fetchRepoIssues`（导出或用 http 客户端）→ 优先把拉取+upsert 逻辑抽到 `export_service/gitlab.js` 共享
- DIM 发送：`export_service/alert.js` 的 `DimAlert`（getUserIdByUsername/createMeet/sendToChannel）；群 handle 解析逻辑抽一个 helper

## 六、后端接口

- `GET /api/issues/notify-config` → 全部仓库配置（含 issue_repos join 后的仓库列表）
- `POST /api/issues/notify-config` → 保存（单仓库或批量）
- `GET /api/gitlab/project-notes`（可选，调试：拉某 issue notes）
- 配置读写走 `platform_db.js` 新增函数（读/写 notify_config + note_cursor）

## 七、前端（问题页面）

`Web_UI/pages/issues.js` 加"通知设置"区域（折叠面板）：
- 仓库下拉（issue_repos）
- 开关：启用通知、关闭事件、打开事件、评论事件
- 目标：群 handle（文本框）/ 个人（工号下拉或输入）
- @提交人 开关（群模式下显示）
- 保存 → POST /api/issues/notify-config
- 初次进入自动预置仓库行

## 八、文档与测试

- `docs/api/env.md` 追加 notify-config / scheduler 说明；同步 testclaw-agents 副本
- `tests/api/issues.test.js` 追加：配置 CRUD、state-diff 关闭检测（mock）、notes 游标逻辑（mock）

## 九、容量与规模化评估

### 9.1 请求负担模型（每次 tick）

GitLab API 频控：`makeRequest` 直连 GitLab REST，默认 IP 频控约 **600 请求/分钟**（认证 token 上限更高，通常 2000+/分钟）。

每轮同步（间隔 T 分钟）请求数：

```
仓库数 R，每仓库 issue 数 I_i（GitLab 每页 100 条）
列表请求 = R × ceil(平均 I_i / 100)     // 列表接口需翻页，取全量
评论检测额外请求 = Δ（本轮 state 未变但 updated_at 变化的 issue 数，通常 0~个位数）
```

### 9.2 支撑规模结论

| 维度 | 建议上限 | 依据 |
|------|---------|------|
| 仓库数 R | **50 个** | 每 5 分钟一轮：50 仓库 × 每仓库 5 页(500 issue) ≈ 250 请求/5min = 50 请求/min，远低于 600/min 频控 |
| 单仓库 issue 数 | **500+**（需翻页改造） | 现 `_fetchRepoIssues:891` 只取 per_page=100 第一页，**超过 100 会丢 issue**，需加翻页。改造后无硬上限 |
| comment 检测负担 | 不随总 issue 数放大 | 用 updated_at 增量（列表接口自带字段），仅对"本轮变化"的 issue 额外 GET notes，避免对每个 issue 打请求 |
| DB 存储 | **百万+ 行** | gitlab_issues 约 500B/行，100 仓库×500 issue=5 万行≈25MB，索引齐全 无压力 |

### 9.3 需要配套的改造

1. **翻页**：`_fetchRepoIssues` 改为循环读 `X-Next-Page` / `page` 参数直到取完（现仅 1 页）。这同时修复现有 `/api/team/issues` 超过 100 条就丢数据的问题。
2. **updated_at 入表**：`gitlab_issues` 加 `updated_at` 列，同步时写入，作为评论/动态检测的增量基准。
3. **频控保护**：若未来 R>50，建议把同步间隔调到 10 分钟，或对 note 详情加内存缓存。

### 9.4 当前实际量

生产 issue_repos 共 7 个仓库（`config/gitlab.yaml:13-45`），每仓库 issue 数十~数百不等。每 5 分钟一轮 × 7 仓库 ≈ 10~35 请求/轮，负担可忽略。

## 十、待确认点

1. 评论检测方案 B 的 notes 读取，每次全量拉 has opened issue 的 notes 是否有性能问题（仓库 issue 多时）。当前 issue 量小（几十个），per 100 一次请求可接受；量大再优化（按 updated_at 增量）。
2. 需要你提供**一个目标群的实际 handle**（如 1a4f51aa... 那个就是 HCI 群）用于验收；个人目标用 00000 即可验收。
3. GitLab token：生产 `gitlab.yaml:8` token 为空，`issue_repos` 多域名（example.internal + example.internal）。监听需 token 能访问对应仓库 — 现状 `_fetchRepoIssues` 401 会静默跳过。验收时需确认生产 token 已配置（DEPLOY.md 提示部署机填 token）。这会影响功能是否实际生效。
