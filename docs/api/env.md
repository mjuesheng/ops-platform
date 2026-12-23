# 环境管理接口

本文档记录 env 模块（`Service/dfx_platform/env.js`）的 API。

---

## 一、硬件信息

### 1.1 获取环境硬件信息
```
GET /api/hardware/env/:ip
```

---

### 1.2 获取节点硬件信息
```
GET /api/hardware/node/:esn
```

---

### 1.3 搜索集群
```
GET /api/hardware/clusters/search
```

### 1.4 列出所有有 server 的楼层
```
GET /api/hardware/floors
```
返回 hardware 库中所有 server 表里出现过的楼层（去重升序）。

**响应示例**：
```json
{ "data": [22, 24, 25, 26] }
```

### 1.5 某楼层的 server 拓扑
```
GET /api/hardware/topology/:floor
```
按楼层返回所有 server 的物理位置 + 关联环境信息。一台物理机有多个 node 时只取第一个非虚拟节点 + 第一个环境。

**响应示例**：
```json
{
  "floor": 24,
  "data": [
    {
      "server_id": 61, "esn": "...", "model": "...", "brand": "Huawei",
      "manage_ip": "198.51.100.146", "arch": "x86_64",
      "floor": 24, "rack_column": "C", "rack_number": 5,
      "status": "ALLOCATED", "resource_group": "...",
      "node_id": 88, "node_type": "hci", "is_virtual": false,
      "is_healthy": true, "is_idle": false, "product_version": "...",
      "env_id": 12, "cluster_ip": "198.51.100.147", "env_name": "xxx环境"
    }
  ]
}
```

### 1.6 单 server 硬件详情
```
GET /api/hardware/server/:id
```
返回单个物理机的硬件详情（含 nic/hba/cpu/memory/disk）。

**响应示例**：
```json
{
  "data": {
    "server": { "id": 61, "manage_ip": "198.51.100.146", "model": "...", "floor": 24, "rack_column": "C", "rack_number": 5, ... },
    "node": { "env_id": 12, "cluster_ip": "...", "env_name": "..." },
    "nics": [{ "dev_name": "eth4", "model": "...", "max_speed": "25000", "vendor": "Huawei", "link_status": "yes" }],
    "hbas": [{ "model": "...", "vendor": "...", "controller_chip_model": "..." }],
    "cpus": [{ "model": "Intel(R) Xeon(R) CPU E5-2640 v4", "core_count": 10, "thread_count": 20 }],
    "mems": [{ "model": "...", "capacity": "16GB", "slot": "DIMM1" }],
    "disks": [{ "model": "...", "capacity": "960GB", "type": "SSD" }]
  }
}
```

### 1.7 某楼层的存储设备拓扑
```
GET /api/hardware/storage-topology/:floor
```
返回指定楼层的所有存储设备（external_storage 表）拓扑位置。

**响应示例**：
```json
{
  "data": [
    {
      "id": 1,
      "asset_code": "ST-0001",
      "storage_type": "EDS",
      "manage_ip": "198.51.100.148",
      "floor": 24,
      "rack_column": "C",
      "rack_number": 5,
      "status": "ONLINE"
    }
  ],
  "floor": 24
}
```

### 1.8 已导入环境的硬件配置（按节点）
```
POST /api/hardware/imported-summary
Content-Type: application/json

请求体: { "cluster_ips": ["198.51.100.57", "198.51.100.54", ...] }
```
返回这些 cluster_ip 对应环境的所有节点（server），每个节点一行，含 environment 信息 + 本节点的 nics/cpus/mems/hbas/disks。

**响应示例**：
```json
{
  "data": [
    {
      "cluster_ip": "198.51.100.54",
      "env_name": "稳定性8节点-198.51.100.54",
      "env_purpose": "700稳定性X86测试",
      "env_type": "HCI",
      "node_count": 8,
      "node_id": 268,
      "node_type": "HCI",
      "is_virtual": false,
      "is_healthy": true,
      "server_id": 282,
      "manage_ip": "198.51.100.149",
      "esn": "F6H4CDJ176",
      "model": "XFUSION_C622_ASERVER-R-2305",
      "nics": [...],
      "cpus": [...],
      "mems": [...],
      "hbas": [...],
      "disks": [...]
    },
    // ... 同一环境的其它节点也作为独立行返回
  ]
}
```

---

## 二、环境管理

### 2.1 导入环境
```
POST /api/environments/import
```

**请求体**：`{ clusters: [{ env_key?, cluster_ip?, env_id?, selected_node_ids? }] }`

**字段说明**：
- `env_key`（推荐）：抽象环境键，`cluster-{ip}` 或 `single-{env_id}`
- `cluster_ip`：兼容字段，集群环境用
- `env_id`：兼容字段，单节点环境用（hardware_db.environment.id）
- `selected_node_ids`：可选，节点 ID 子集（hardware_db.node.id）。**未传该字段 → 导入全部节点**（兼容现状）；传空数组 → 清空已选中节点；传非空数组 → 仅导入选中节点。选中节点会写入 `env_imported_node` 表，未传时该表无记录（= 全量）。

---

### 2.2 删除环境
```
DELETE /api/environments/:envKey
```

**路径参数**：
- `envKey`：抽象环境键（如 `cluster-198.51.100.49` 或 `single-46`），兼容旧 cluster_ip

**说明**：删除环境时一并清理 `env_imported_node` 表中该 env_key 对应的节点选中记录。

---

### 2.3 批量移除环境
```
POST /api/environments/batch-remove
```

**请求体**：`{ env_keys: string[] }`（推荐）或 `{ cluster_ips: string[] }`（兼容）

**说明**：批量移除时一并清理 `env_imported_node` 表中对应 env_key 的节点选中记录。

---

### 2.4 查询环境下的节点列表
```
POST /api/environments/nodes
```

**请求体**：`{ env_id?: number, env_key?: string }`（二选一）
- `env_id`：hardware_db.environment.id（SINGLE 环境可直接用 `/api/envs` 返回的 `env_id`）
- `env_key`：抽象环境键 `cluster-{ip}` / `single-{id}`（CLUSTER 环境用，因 `/api/envs` 的 `env_id` 是 `env_info.id` 不是 `hardware_db.environment.id`）

**响应**：
```json
{
  "success": true,
  "nodes": [
    {
      "node_id": 88,
      "manage_ip": "198.51.100.146",
      "node_type": "hci",
      "is_virtual": false,
      "brand": "Huawei",
      "vendor": "Huawei",
      "model": "XFUSION_C622_ASERVER-R-2305",
      "esn": "F6H4CDJ176"
    }
  ]
}
```

**说明**：从 hardware_db.node + server 联表查询，按 `is_virtual ASC, id ASC` 排序。环境不存在或无节点时 `nodes` 为空数组。同时传 `env_id` 和 `env_key` 时 `env_id` 优先。用于环境导入弹窗的展开行节点选择 UI 和环境管理页面列表的展开行节点展示。

---

### 2.5 查询环境已选中的节点 ID
```
POST /api/environments/imported-nodes
```

**请求体**：`{ env_key: string }`（ops 端 env_info.env_key）

**响应**：
```json
{
  "success": true,
  "node_ids": [88, 89, 90]
}
```

**说明**：从 `env_imported_node` 表读取该环境导入时勾选的节点子集。返回空数组表示该环境未做过节点子集选择（= 全量导入）。用于环境导入弹窗展开行回显已选中状态。

---

### 2.6 获取环境列表（供 detail.html 使用）
```
GET /api/envs
```

**响应**：
```json
{
  "data": [{
    "env_id": 214,
    "env_key": "cluster-198.51.100.136",
    "env_type": "CLUSTER",
    "cluster_ip": "198.51.100.136",
    "display_name": "198.51.100.136",
    "version": "6.12.0_B\nbuild 2026-04-28 10:57:08",
    "arch": "x86_64",
    "status": "空闲",
    "tags": "tag1,tag2",
    "product": "HCI",
    "node_count": 3,
    "node_health": "3/3",
    "monitor_enabled": 0
  }]
}
```

**字段说明**：
- `env_key` / `env_type`：抽象环境键和类型（CLUSTER / SINGLE）
- `cluster_ip`：集群有值，单节点为 `null`
- `display_name`：集群为 IP，单节点为 `单节点 #id`

**说明**：`version` ← `hardware_db.node.product_version`，`arch` ← `hardware_db.component_cpu.arch`（HCI 专属），`status` ← `hardware_db.cluster.cluster_status` 映射（idle→空闲, busy→使用中, warning→异常），`tags` ← `hardware_db.cluster.tags`

---

### 2.7 获取环境列表
```
GET /api/environments
```

---

## 三、GitLab 集成

### 3.1 获取 GitLab 配置
```
GET /api/gitlab/config
```

---

### 3.2 获取 GitLab 仓库列表
```
GET /api/gitlab/repos
```

---

### 3.3 获取 GitLab Issue 列表
```
GET /api/gitlab/issues
```

---

## 四、问题管理

### 4.1 创建 Issue
```
POST /api/issues/create
```
项目 `project` 可以是 GitLab 项目地址。若地址以 `/issues` 或 `/-/issues` 结尾（误填 issue 列表页），
提交返回 404 且去除该后缀后的父项目真实存在时，会自动按父项目重试一次并记录告警日志；仓库本身就叫
`issues`（如 `.../sddc/issues`）时父路径不存在，不会误改。

### 4.1.1 获取环境 HCI/SCP 真实版本信息
```
GET /api/issues/env-version?ip=10.x.x.x
```
复用操作日志 SSH 版本获取链路，按 auth-info 产品类型自动选择 HCI(22/root) 或 SCP(22345/sysadm)，用于泄露/操作日志提交 Issue 时填充 2.1/2.2 版本节。

**参数**：`ip`（string，必填）——环境 IP。

**响应**：
```json
{ "code": 0, "data": { "ip": "10.x.x.x", "product": "hci", "hci_version": "Bello ID... 内核信息...", "scp_version": "不涉及", "ssh_unreachable": false } }
```

**说明**：SCP 环境返回 `hci_version: "不涉及"`，`scp_version` 为真实版本；HCI 反之。

**降级逻辑**：当环境 SSH 不可达（关机/网络不通/账号暂不可用）导致版本获取失败时，`ssh_unreachable` 置为 `true`，对应版本字段降级为：登记版本（`hardware_db.environment.version`，形如 `6.12.0（SSH未连接，登记版本）`）；若无登记版本则为 `无法连接环境获取版本信息`。避免在 Issue 中显示类似 bug 的"获取失败: SSH连接超时"文案。

### 4.2 获取团队成员列表
```
GET /api/team/members
```
读取团队唯一来源 `config/team.yaml`，返回派生后的团队成员名单（同时含工号 + 姓名+工号，用于匹配 GitLab issue 的 author/author_name），用于问题页面「仅看团队」过滤。

**响应示例**：
```json
{ "members": ["00000", "sample-user00000"] }
```

**说明**：
- `team.yaml` 是团队成员唯一来源（`{code,name}`），此处由其派生，新增成员只需改 `team.yaml`
- 文件不存在或字段为空时返回 `members: []`，前端 toggle 仍可点击但无过滤效果
- 修改 `team.yaml` 后重启 `dfx-ops-console.service` 生效
- 不需要鉴权（团队成员名单非敏感信息）

### 4.3 获取团队成员提交的 Issue（聚合多仓库，DB 优先）
```
GET /api/team/issues
```
优先从平台数据库 `gitlab_issues` 表读取团队成员提交的 issue，DB 为空时才走实时拉取并写入 DB。

**请求头**：
- `x-gitlab-tokens`（可选）：JSON 字符串 `{"example.internal": "glpat-xxx", "example.internal": "glpat-yyy"}`，按 domain 索引的 token。仅在 DB 为空回退实时拉取时使用。

**响应示例**：
```json
{
  "data": [
    {
      "iid": 1,
      "title": "测试 issue",
      "description": "原始 markdown 描述",
      "state": "opened",
      "author": "00000",
      "author_name": "sample-user00000",
      "created_at": "2026-07-23T10:00:00Z",
      "web_url": "https://example.internal/...",
      "labels": ["P0"],
      "repo_name": "SCP-issue",
      "repo_project": "https://example.internal/69746/scp-issues/"
    }
  ],
  "source": "db",
  "count": 26
}
```

**说明**：
- `source` 字段：`db`（数据库）/ `gitlab-fresh`（DB 为空，实时拉取并写入）/ `db-empty`（团队成员为空）/ `memory-cache`（DB 读失败回退缓存）
- 私有仓库无 token 时该仓库的 issue 静默跳过（不影响其他仓库）
- `author` 是 GitLab username（纯工号），`author_name` 是姓名+工号，yaml 配置匹配任一字段都算团队成员
- 团队成员为空时返回 `warning` 字段

### 4.4 强制同步 Issue 到平台数据库
```
POST /api/team/issues/sync
```
从 GitLab 拉取所有 `issue_repos` 仓库的最新 issue 写入 `gitlab_issues` 表，并返回团队过滤后的最新数据。右上角"同步"按钮和定时调度器都调此接口。

**请求头**：
- `x-gitlab-tokens`（可选）：同 4.3

**响应示例**：
```json
{
  "success": true,
  "total": 200,
  "teamCount": 26,
  "upsertCount": 200,
  "repos": 4,
  "data": [/* 团队 issue 列表 */]
}
```

### 4.5 读取 Issue 定时同步配置
```
GET /api/issues/sync-config
```
返回 `gitlab_issues_sync_config` 表里的单行配置。

**响应示例**：
```json
{
  "data": {
    "interval_minutes": 30,
    "last_sync_at": "2026-07-24T06:40:32.000Z",
    "last_sync_status": "success",
    "last_sync_msg": "同步 4 个仓库，共 200 条 issue",
    "last_sync_count": 200
  }
}
```

### 4.6 保存 Issue 定时同步配置
```
POST /api/issues/sync-config
```
更新 `interval_minutes`，调度器每分钟检查一次，到期自动调 4.4 接口同步。

**请求体**：
```json
{ "intervalMinutes": 30 }
```
- `0` = 禁用
- `30 / 60 / 360 / 720 / 1440` = 30min / 1h / 6h / 12h / 24h

---

## 五、垃圾扫描（HCI）

### 5.1 执行垃圾扫描
```
POST /api/gc/scan
```

**请求参数：**
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| clusterIp | string | 是 | 集群管理 IP |

**返回：** `code: 0` 时 `data` 为结果数组，每项含 `id`, `name`, `type`, `scanUpid`, `deleteUpid`, `fileCount`, `totalSize`；无垃圾文件时 `message: "无垃圾文件"`；超时 `error: "扫描超时"`

### 5.2 查询可清理文件
```
GET /api/gc/files?clusterIp=&storageId=
```

**请求参数：**
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| clusterIp | string | 是 | 集群管理 IP |
| storageId | string | 是 | 存储 ID（来自 storelist 的 id 字段） |

**返回：** `code: 0` 时 `data` 为文件列表，含 `path`, `name`, `size`, `sugdeleted`

---

## 六、节点认证信息

### 6.1 获取所有节点认证信息
```
GET /api/envs/nodes/credentials
```

**查询参数：**
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| clusterIp | string | 否 | 按环境 IP 筛选 |

**响应：**
```json
{
  "code": 0,
  "data": [{
    "clusterIp": "198.51.100.21",
    "product": "hci",
    "manageIp": "198.51.100.150",
    "manageUser": "root",
    "managePassword": "Admin123.<REDACTED>",
    "managePort": 22,
    "bmcIp": null,
    "bmcUser": null,
    "bmcPassword": null,
    "bmcPort": 443,
    "osInfo": "4.19.90-89.23.v2401.osc.sfc.6.12.0.0150.ky10.x86_64",
    "nodeType": "hci"
  }],
  "total": 85
}
```

**字段说明：**
- `manageIp/user/password/port` — 前台管理 SSH 登录信息
- `bmcIp/user/password/port` — BMC/IPMI 带外管理信息

**说明：** 从 dfx_ops_console 获取环境列表，再查询 hardware_db 获取节点凭据

---

## 七、日志服务器

### 7.1 更新日志服务器 IP
```
PUT /api/envs/log-server
```

**请求体：**
| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| cluster_ip | string | 是 | 集群 IP |
| log_server_ip | string | 否 | 日志服务器 IP，传 null 清空 |

**响应：** `{ success: true }`

**说明：** 更新 env_info 表的 log_server_ip 字段，部署/清理日志服务器时自动调用

---

更新时间：2026-08-04