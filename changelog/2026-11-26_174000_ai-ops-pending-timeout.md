# 2026-11-26 17:40 修复「AI 运维状态一直是查询中」

## 一、现象

环境运维页的 AI 运维记录长期停留在"查询中"（`env_status='pending'`），不结束也不报错。

## 二、取证（与生产逐项对比）

### 2.1 状态分布

| | 生产 `ops_platform` | 测试 `dfx_ops_console` |
| --- | --- | --- |
| `pending` 记录 | **0 条** | **4 条**（11-26 14:38/15:28/16:37/16:57 手动触发） |
| manual 触发有 daemon_id | 3/9 | 3/11（比例一致） |
| manual 有 target_id | 0 | 0（一致） |

结论：`daemon_id`/`target_id` 空不是差异点，两边一致。

### 2.2 下发链路是通的

16:57 那次（task 6266）日志完整：

```
POST /testclaw/tasks            -> 200  （创建 pending）
POST /ai/sessions               -> 200  （会话 01a21715，daemon=3e085192…=10.103.93.186）
POST /ai/sessions/…/prompt      -> 200  （prompt 已下发）
```

会话确实创建了、prompt 确实发出去了（HTTP 200）。

### 2.3 但 AI 没有执行

`ops_ai_session_permission`（codex 每次执行工具都要申请权限）：

| 日期 | 权限记录数 |
| --- | --- |
| 11-18 ~ 11-24 | 每天 5,527 ~ 11,022 条（`source=auto`, `decision=always`） |
| **11-25 起** | **0 条**（最后一条 `2026-11-25T02:37:12Z` = 北京 10:37:12） |

## 三、根因（两条逻辑不一致，均为配置差异，非代码差异）

### 根因 A：`permission_auto_approve` 被关闭（直接原因）

| | 生产 | 测试 |
| --- | --- | --- |
| `config/permission_auto_approve.yaml` | `enabled: true` | **`enabled: false`** |
| 文件改动时间 | 11-16 | **11-25 10:46:03** |

时序完全吻合：10:37 最后一条自动审批 → 10:46 配置被关 → 之后零权限记录。

机制：codex 执行巡检时每条 bash 都要申请权限 → 生产由 `permission_auto_approve` 每 2 秒轮询并自动批准
（`decision: always`）→ 测试环境关闭后**无人批复**，codex 一直等 → 不执行、不提交报告 → 记录永远 pending。

该模块 `init()` 不受 `OPS_DISABLE_SCHEDULER` 约束，是靠 yaml 的 `enabled: false` 关掉的，
属于测试环境导入生产数据时"一刀切关闭自动操作"的连带影响，但 AI 巡检依赖它才能跑。

### 根因 B：90 分钟超时兜底不生效（导致连"失败"都看不到）

- 生产：`checkScheduledTasks()`（每分钟）把 `pending` 超过 `TC_TASK_TIMEOUT_MINUTES=90` 的记录标成
  `failed` + `error_msg='巡检超时：90 分钟内 AI 未提交报告'`。
- 测试：`OPS_DISABLE_SCHEDULER=1` → `startScheduledTasks()` 直接 return → 该扫描永不执行。
- 结果：记录在 90 分钟到 4 小时之间一直显示"查询中"（只有 list 接口的 4 小时 on-read 兜底最终会标 `timeout`，
  但那是另一套语义，且要等 4 小时）。

## 四、本次改动（代码，已完成）

把超时兜底做成 **on-read**，不依赖调度器：

1. `Service/dfx_platform/ops.js`
   - 导出 `tcTaskTimeoutMinutes: () => TC_TASK_TIMEOUT_MINUTES`（单一来源，仍是 90）；
2. `Service/dfx_platform/testclaw.js`（`GET /api/testclaw/results`）
   - 原"4 小时 → `timeout`"兜底改为"**90 分钟 → `failed` + 同一句原因 + `stop_reason='timeout'`**"，
     与生产 scheduler 的口径、状态、文案完全一致；
   - 阈值取自 `ops.tcTaskTimeoutMinutes()`，不再硬编码两份；
   - 保留 `${req.productCode ? 'AND platform_product_code = ?' : ''}` 产品隔离；
   - 在函数内延迟 `require('./ops')`（与本文件 830 行同风格，ops.js 无顶层副作用、不反向引用 testclaw）。

时序上：有调度器的生产仍由 scheduler 每分钟先跑；无调度器的测试由列表请求兜底，两边表现一致。

## 五、验证

- `node --check`：`ops.js`、`testclaw.js` 通过；服务 active；无 `SyntaxError/ReferenceError/MODULE_NOT_FOUND`。
- `GET /api/testclaw/results` → 200。
- 修复效果（4 条历史卡单）：

| id | 已过 | 结果 |
| --- | --- | --- |
| 6263 | 149 分 | `failed` + `巡检超时：90 分钟内 AI 未提交报告` |
| 6264 | 98 分 | `failed` + 同上 |
| 6265 | 30 分 | 仍 `pending`（未超阈值，符合预期） |
| 6266 | 10 分 | 仍 `pending`（符合预期） |

即：不再无限"查询中"，超时后给出与生产一致的失败原因。

## 六、未做（需要确认）

**根因 A 未处理**：`config/permission_auto_approve.yaml` 属 `config/*.yaml`（变更红线），且开启后
平台会**自动批准** AI 对真实环境（含 ACG 10.103.243.100 等）执行的所有命令。影响面：

- 谁会受影响：所有 AI 运维/巡检会话（手动 + 定时）、执行机 `3e085192…`(10.103.93.186) 等；
- 风险：AI 拿到全权限后可能对真实环境执行写操作；测试环境当前"只读验证"的约定会被打破；
- 备选：只在需要跑 AI 巡检时临时开启，跑完关闭；或改为人工在 AI 会话里逐个批准。

## 七、涉及文件

- `Service/dfx_platform/testclaw.js`
- `Service/dfx_platform/ops.js`

## 八、回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1735-timeout
cd /root/workspace/ops-platform-v2
cp $BK/testclaw.js Service/dfx_platform/testclaw.js
cp $BK/ops.js Service/dfx_platform/ops.js
systemctl restart ops-platform-v2-test
```
## 2026-11-26 17:45 补充：按"与生产保持一致"开启权限自动审批

用户要求「和生产环境保持一致」，据此把根因 A 一并处理。

### 改动

`config/permission_auto_approve.yaml`：`enabled: false` → `enabled: true`（仅此一行，第 13 行）。

改后与生产逐行 `diff` **完全一致**（无输出），YAML 解析确认 `enabled=true, decision=always, interval_ms=2000`。

### 边界（重要：只开了这一个，没有连带放开定时任务）

| 配置 | 处置 | 理由 |
| --- | --- | --- |
| `permission_auto_approve.enabled` | **改为 true** | 它是"AI 会话请求权限时的运行时批复助手"，本身不主动发起任何对环境的操作；不开则 AI 巡检永远卡在等审批 |
| `inspect.enabled` / `collect.enabled` / `pipeline_sync.enabled` / `monitor` 等 | **保持 false** | 这些是"自动发起对真实环境的采集/巡检/同步"，测试环境导入生产数据后必须保持关闭；且 `OPS_DISABLE_SCHEDULER=1` 本身已使调度器不启动，属双保险 |

### 验证

- 重启后启动日志：`[PERM] 自动接收权限已启动 interval=2000ms decision=always`（此前为"已关闭"）；
- 服务 active，公网 `/test/` 200；
- 观察 45 秒内无新权限记录 —— 符合预期：`permission_auto_approve` 只轮询**近期活跃**的执行机会话
  （`ops_ai_session_owned.last_seen_at`），而 6265/6266 的会话自创建起就没有活动，早已失效；
- 因此历史卡单**不会自动恢复**，需要重新发起一次 AI 巡检才能验证批复链路。

### 后续验证方式

在环境运维页对任一环境点一次「AI 巡检」，观察：

```bash
# 权限是否恢复自动批复
mysql -e "SELECT COUNT(*) FROM ops_ai_session_permission WHERE created_at >= DATE_SUB(NOW(), INTERVAL 10 MINUTE)"
# 新任务是否推进
mysql -e "SELECT id,env_status,stage,last_progress_at FROM testclaw_results_new ORDER BY id DESC LIMIT 3"
```

预期：权限记录重新开始增长（11-24 前的水平约每分钟数条至数十条），新任务从 `pending` 推进到
`ai_processing`/`ready`。

### 附带说明

6265（16:37）与 6266（16:57）两条旧 `pending` 会在各自满 90 分钟时由本次新增的 on-read 兜底自动标为
`failed` + `巡检超时：90 分钟内 AI 未提交报告`，无需人工清理。