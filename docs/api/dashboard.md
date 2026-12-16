# Dashboard 接口

本文档记录 dashboard 模块（`Service/dfx_platform/dashboard.js`）的所有 API。

---

## 一、概览与统计

### 1.1 获取看板汇总数据
```
GET /api/dashboard/summary
```

**参数**：`version`（可选，版本过滤）

**响应**：
```json
{
  "suite": { "total", "running", "completed", "pending", "failed", "interrupted" },
  "env": { "total", "idle", "inUse", "error" },
  "issue": { "total", "open" },
  "byType": [{ "type", "count" }],
  "byOwner": [{ "owner", "total", "running", "completed", "failed" }]
}
```

---

### 1.2 获取看板概览数据
```
GET /api/dashboard/overview
```

**响应**：`{ totalEnvs, idleEnvs, busyEnvs, warningEnvs, todayTasks, runningTasks }`

---

### 1.3 获取看板统计数据
```
GET /api/stats
```

---

## 二、问题管理

### 2.1 获取问题列表
```
GET /api/issues
```

**参数**：`status`, `severity`, `limit`, `offset`

**响应**：`{ data: [...], total }`

---

### 2.2 获取问题统计
```
GET /api/dashboard/issue-stats
```

**参数**：`days`（默认7）

**响应**：
```json
{
  "recent": { "total", "urgent", "high", "medium", "low", "pending", "processing", "resolved" },
  "byEnv": [{ "env_ip", "count" }],
  "total": { "total", "pending" }
}
```

---

## 三、任务与环境

### 3.1 获取最近任务
```
GET /api/dashboard/recent-tasks
```

**参数**：`limit`（默认10）

**响应**：`{ data: [{ id, task_name, status, priority, create_time, env_ip, pipeline_name }] }`

---

### 3.2 获取环境使用趋势
```
GET /api/dashboard/env-trend
```

**参数**：`days`（默认7）

**响应**：`{ data: [{ date, total_tasks, completed_tasks, failed_tasks }] }`

---

### 3.3 获取环境巡检状态
```
GET /api/dashboard/env-status
```

**参数**：`days`（默认7）

**响应**：`{ stats, notInspectedEnvs, failedEnvs, latestInspect, latestCollect }`

---

### 3.4 获取执行器状态
```
GET /api/dashboard/executors
```

**响应**：`{ data: [{ id, name, ip, port, status, last_heartbeat, running_tasks, online }] }`

---

### 3.5 获取环境列表
```
GET /api/environments
```

---

## 四、对比与活动

### 4.1 版本对比数据
```
GET /api/dashboard/compare
```

**响应**：`{ versions: [...], data: [{ version, suite: {...}, issue: { open } }] }`

---

### 4.2 最近活动时间线
```
GET /api/dashboard/recent-activities
```

**参数**：`version`（可选）, `limit`（默认10）

**响应**：`{ data: [{ type, id, title, status, operator, time, version, summary, timeStr }] }`

---

## 五、概览汇总（dashboard 顶部卡片）

### 5.1 监控概览
```
GET /api/dashboard/monitor-summary
```

**说明**：返回环境总数、已启用监控数，以及最近 24 小时采集失败的环境 IP 列表。

**响应**：
```json
{ "total": 10, "monitored": 3, "collectErrors": ["10.x.x.x"] }
```

### 5.2 环境健康概览
```
GET /api/dashboard/health-summary
```

**说明**：统计环境总数、有存储告警的环境数、有节点离线告警的环境数（解析 `env_info.alerts` JSON）。

**响应**：
```json
{ "total": 10, "storageAlerts": 1, "offlineAlerts": 0 }
```

### 5.3 运维概览
```
GET /api/dashboard/ops-summary
```

**说明**：统计 `env_info` 表中 `inspect_enabled` / `collect_enabled` 启用情况，以及关联 `env_ip` 的 `issue_info` 数量。

**响应**：
```json
{ "total": 10, "inspectEnabled": 5, "collectEnabled": 3, "anyEnabled": 7, "issueCount": 12 }
```

### 5.4 Issue 统计汇总
```
GET /api/dashboard/issue-summary
```

**说明**：返回 `issue_info` 表的状态汇总、按严重程度分组、按负责人 Top 5 分组。

**响应**：
```json
{
  "status": { "total": 30, "openCount": 10, "closedCount": 15, "processingCount": 5 },
  "severity": [{ "severity": "高", "count": 8 }],
  "owners": [{ "owner": "张三", "count": 6 }]
}
```

### 5.5 异常事件列表
```
GET /api/dashboard/anomalies?limit=6
```

**参数**：`limit`（int，默认 6）——返回的最大异常事件数。

**说明**：聚合最近 24 小时内的异常事件：流水线失败（`pipeline_build` 表 status='failed'）、AI 巡检待确认（`testclaw_results_new` 表 pending>0），按时间倒序返回。

**响应**：
```json
{
  "success": true,
  "data": [{ "time": "...", "env_ip": "10.x.x.x", "level": "critical", "message": "流水线「xxx」失败" }]
}
```

---

更新时间：2026-07-21