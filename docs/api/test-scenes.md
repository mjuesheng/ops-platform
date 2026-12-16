# 测试场景接口

本文档记录 test_scene 模块（`Service/dfx_platform/test_scene.js`）的所有 API。

---

## 一、场景管理

### 1.1 获取场景列表
```
GET /api/test-scenes
```

**响应**：`{ data: [{ id, name, icon, description, sort, pipeline_count, pipelines: [{ pipeline_id, name, version, suite_type, status, issue_count }] }] }`

**注意**：pipeline_id 字段使用了 `utf8mb4_0900_ai_ci` 排序规则，JOIN 时需指定。

---

### 1.2 创建场景
```
POST /api/test-scenes
```

**请求体**：`{ name, icon, description, sort }`

**注意**：name 必填，缺少时报 400。

---

### 1.3 获取场景详情
```
GET /api/test-scenes/:id
```

**响应**：场景对象，包含关联的流水线列表

---

### 1.4 更新场景
```
PUT /api/test-scenes/:id
```

**请求体**：`{ name, icon, description, sort }`

---

### 1.5 删除场景
```
DELETE /api/test-scenes/:id
```

---

## 二、场景流水线

### 2.1 添加流水线到场景
```
POST /api/test-scenes/:id/pipelines
```

**请求体**：`{ pipeline_ids: ["id1", "id2"] }`

---

### 2.2 从场景移除流水线
```
DELETE /api/test-scenes/:id/pipelines/:pipeline_id
```

---

### 2.3 更新场景流水线
```
PUT /api/test-scenes/:id/pipelines
```

**请求体**：`{ pipeline_ids: [...] }`

---

### 2.4 获取所有场景的定时任务摘要
```
GET /api/test-scenes/timed-tasks-summary
```

**响应**：`{ data: [{ scene_id, envs: [...], cycle_text, task_count }] }`

**说明**：
- 数据来源：`pipeline_config.timed_tasks`（本地表，60s 服务端缓存）
- `envs` 包含场景 `env_ips` + 各 `timed_tasks[].variables.ENV_VERSION` 的合集
- `cycle_text` 例：`"每天 06:00 / 22:00"`、`"周一周三 09:00"`、空字符串表示未配置
- `task_count` 为该场景下所有流水线 timed_tasks 的总条数

### 2.5 场景级批量配置定时任务
```
POST /api/test-scenes/timed-tasks/batch
```

**请求头**：`x-crh-token`、`x-crh-auth`（CRH 令牌与 IPD 令牌）

**请求体**：
```json
{
  "items": [
    { "pipeline_info_id": 2392, "name": "xxx", "timed_tasks": [
      { "trigger_datetime_type": "week", "trigger_datetime": { "trigger_date": [1,2,3,4,5,6,7], "trigger_time": "06:00:00" },
        "repo_url": "https://...git", "branch": "master", "is_active": true,
        "variables": [ { "name": "ENV_VERSION", "value": "198.51.100.156" }, { "name": "custom_tag", "value": "198.51.100.156" } ] }
    ] }
  ],
  "repo_url": "https://...git",
  "repo_branch": "master"
}
```

**响应**：`{ results: { success: [{ name }], failed: [{ name, error }] } }`

**说明**：
- 前端把场景内每条流水线构造好的 timed_tasks 一次性提交，后端用有界并发池
  并行同步到 CRH，避免逐条串行 HTTP 请求
- 并发上限固定取 `min(6, batch_edit_concurrency, items.length)`，并给每个 worker
  加 `workerIdx * 80ms` 错峰启动 —— 并发池 20 全速齐射会触发 CRH 千流保存接口并发拒绝
  （返回 `code=-1 调用千流CI接口失败`，实测任务实际已写入，属假失败）
- 对瞬态错误（`千流CI接口失败 / 请稍后重试 / 超时 / 连接重置`）做 3 次指数退避重试，
  真正拿到成功响应，消除假失败
- 返回每条流水线的执行结果，前端可展示单条成功/失败
- `pipeline_info_id` 为该场景关联流水线在 `pipeline_info` 表的主键（`/api/test-scenes/:id` 返回的 `pipeline_info_id`）
- 后端在 CRH 编辑草稿内按 `oldTasks` 做 id 映射，分 DELETE / PUT / POST，无需前端预拉现有定时任务

---

## 三、环境与执行统计

### 3.1 更新场景环境列表
```
PATCH /api/test-scenes/:id/env-ips
```

**请求体**：`{ env_ips: "198.51.100.67,198.51.100.56" }`

### 3.2 获取场景执行统计
```
GET /api/test-scenes/execution-stats?days=30
```

**响应**：`{ data: [{ scene_id, scene_name, scene_icon, pipeline_count, stats, last_execution_time, pipelines: [...] }], days }`

---

更新时间：2026-08-07