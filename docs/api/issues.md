# 问题管理接口（issues）

本文档记录问题管理模块接口（`Service/dfx_platform/issues.js` 内的团队 issue 聚合、设置与 GitLab issue 列表）以及问题创建/模板渲染的接口口径。

- 所有问题管理路由均经过产品范围守卫：`req.productCode` 非空且不是 `hci`（HCI&SCP）时返回 `400 { "error": "问题管理仅支持 HCI&SCP 产品" }`；未指定产品（null）保持可用。
- 人员、仓库、责任田设置存于平台库 `config` 表（键 `issue_settings.members` / `issue_settings.repos` / `issue_settings.responsibility`），首次启动时用 `config/team.yaml` 与 `config/gitlab.yaml` 的默认值引导。
- 同步的 GitLab issue 写入 `gitlab_issues` 表，同步状态写入 `gitlab_issues_sync_config` 表；定时同步由 `config/issue_sync.yaml` 的 `issue_sync` 任务驱动（见 `ops.md` 定时任务配置）。

---

## 一、团队 Issue 聚合与同步

### 1.1 获取团队 Issue 列表
```
GET /api/team/issues
```

**说明**：优先返回 `gitlab_issues` 表中团队成员提交的 issue；库中无数据时尝试内存缓存，再否则实时拉取所有配置仓库并回写数据库。

**查询参数**：

| 参数 | 类型 | 说明 |
|------|------|------|
| lean | string | 传 `1` 或 `true` 时列表不返回 `description` 字段（前端列表只展示元数据，展开某行时再调 `GET /api/team/issues/detail` 取描述）；不传则保持完整字段 |

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "iid": 234,
      "title": "集群升级后节点异常",
      "state": "opened",
      "author": "zhangsan",
      "author_name": "张三",
      "created_at": "2026-12-01T08:00:00.000Z",
      "web_url": "https://code.example.com/group/project/-/issues/234",
      "labels": ["集群升级"],
      "repo_name": "HCI-issue",
      "repo_project": "HCI/hci-issue"
    }
  ],
  "source": "db",
  "count": 1
}
```

`source` 取值：`db`（数据库）、`memory-cache`（内存缓存）、`gitlab-fresh`（实时拉取，附 `syncResult`）、`db-empty`（团队成员名单为空，附 `warning`）。

**错误**：
- `500 { "error": "..." }`

---

### 1.2 同步 GitLab Issue 到平台
```
POST /api/team/issues/sync
```

**说明**：拉取 `config/gitlab.yaml`（含设置覆盖）中全部 `issue_repos` 仓库的 issue，按 `${repo_project}#${iid}` 去重后写入 `gitlab_issues`；仓库改名时清理旧仓库遗留记录；成功后更新 `gitlab_issues_sync_config.last_sync_*` 并失效内存缓存。响应中的 `data` 为最新团队列表，不含 `description`（详情走 `GET /api/team/issues/detail`）。

**响应**：
```json
{
  "success": true,
  "total": 8480,
  "teamCount": 1234,
  "upsertCount": 8480,
  "repos": 12,
  "data": []
}
```

**错误**：
- `500 { "error": "..." }`（同时写入 `last_sync_status = 'failed'`）

---

### 1.3 获取单条问题描述
```
GET /api/team/issues/detail?repo_name=<仓库名>&iid=<issue iid>
```

**说明**：团队列表 `lean=1` 时按需取某条 issue 的 `description`（展开行时调用）。`repo_name` 取列表项的 `repo_name`。

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| repo_name | string | 仓库名（必填） |
| iid | number | issue 编号（必填，正整数） |

**响应**：
```json
{ "success": true, "description": "## 问题描述\n..." }
```

**错误**：
- `400 { "error": "缺少 repo_name 或 iid 参数" }`
- `400 { "error": "问题管理仅支持 HCI&SCP 产品" }`
- `404 { "error": "问题不存在" }`
- `500 { "error": "..." }`

---

## 二、问题管理设置

### 2.1 读取设置
```
GET /api/team/settings
```

**响应**（`canEdit` 恒为 `true`，设置不限制管理员权限）：
```json
{
  "success": true,
  "canEdit": true,
  "members": [
    { "code": "19112", "name": "李静", "gitlab_username": "lijing" }
  ],
  "repos": [
    { "name": "HCI-issue", "project": "HCI/hci-issue", "description": "HCI/SCP 问题仓" }
  ],
  "responsibility": [
    { "l1": "VT团队", "l2": "平台团队", "owner": "李静19112", "repo": "HCI/hci-issue", "tags": ["集群升级", "主控"] }
  ]
}
```

**错误**：
- `500 { "error": "..." }`

---

### 2.2 保存设置
```
PUT /api/team/settings
```

**请求体**：
```json
{
  "members": [
    { "code": "19112", "name": "李静", "gitlab_username": "lijing" }
  ],
  "repos": [
    { "name": "HCI-issue", "project": "HCI/hci-issue", "description": "HCI/SCP 问题仓" }
  ],
  "responsibility": [
    { "l1": "VT团队", "l2": "平台团队", "owner": "李静19112", "repo": "HCI/hci-issue", "tags": ["集群升级"] }
  ]
}
```

**说明**：任意登录用户均可保存（不校验 `settings_admins`）；`repos` 中 `project` 若为 issue 列表页地址会被拒绝并提示改用仓库地址；`responsibility.repo` 必须来自本次提交的仓库列表；`responsibility` 省略时保留已有责任田。

**响应**：
```json
{
  "success": true,
  "members": [],
  "repos": [],
  "responsibility": []
}
```

**错误**：
- `400 { "error": "..." }`（成员/仓库/责任田校验失败，如“人员数量过多（最多 300）”“仓库名称和项目地址都必须填写”“责任田仓库不在仓库列表中: ...”“仓库「x」地址疑似 issue 列表页：...；请改为 ...”）
- `503 { "error": "设置存储未就绪，请稍后重试" }`
- `500 { "error": "..." }`

---

## 三、同步配置

### 3.1 读取同步配置
```
GET /api/issues/sync-config
```

**响应**：
```json
{
  "data": {
    "interval_minutes": 60,
    "last_sync_at": "2026-12-23T06:00:00.000Z",
    "last_sync_status": "success",
    "last_sync_count": 8480,
    "last_sync_msg": "同步 12 个仓库，共 8480 条 issue"
  }
}
```

---

### 3.2 保存同步配置
```
POST /api/issues/sync-config
```

**请求体**：
```json
{ "intervalMinutes": 60 }
```

**响应**：
```json
{ "success": true }
```

**错误**：
- `400 { "error": "intervalMinutes 必须是数字" }`
- `500 { "error": "..." }`

---

## 四、GitLab Issue 实时查询

### 4.1 按项目查询 GitLab Issue
```
GET /api/gitlab/issues
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| project | string | 仓库路径（可带命名空间）或完整 URL（必填） |
| state | string | `opened` / `closed`（可选） |
| labels | string | 标签，逗号分隔（可选） |

**请求头**：`x-gitlab-token` 可传 GitLab token；缺省依次使用当前登录人凭据表（个人 > 共享）与仓库配置 token。

**响应**（仅列表元数据，不含 `description`；单页最多 100 条，`per_page=100` 为固定值）：
```json
{
  "data": [
    {
      "iid": 234,
      "title": "集群升级后节点异常",
      "state": "opened",
      "author": "zhangsan",
      "author_name": "张三",
      "created_at": "2026-12-01T08:00:00.000Z",
      "web_url": "https://code.example.com/group/project/-/issues/234",
      "labels": ["集群升级"]
    }
  ]
}
```

**错误**：
- `400 { "error": "请指定项目 project 参数" }`
- `401 { "error": "需要GitLab Token认证" }`
- `404 { "error": "项目不存在" }`
- 其它非 2xx：`{ "error": "GitLab 返回 <status>" }`
- `500 { "error": "..." }`

---

## 五、关联的创建与渲染接口

以下接口位于 `Service/dfx_platform/env.js`，问题管理页「新建 Issue」与流水线产品动态共用：

### 5.1 渲染 Issue 模板
```
POST /api/issues/render-template
```

**请求体**（字段见 `env.md`）：
```json
{
  "template_type": "hci_ulog",
  "log_data": { "id": 1, "inspection_id": 2 },
  "env_ip": "198.51.100.10",
  "ssh_info": null,
  "version_info": "7.0.1"
}
```

**响应**：
```json
{ "code": 0, "markdown": "## 问题描述\n..." }
```

### 5.2 创建 GitLab Issue
```
POST /api/issues/create
```

请求体、产品仓库校验与错误口径见 `env.md` 对应章节。

---

更新时间：2026-12-24
