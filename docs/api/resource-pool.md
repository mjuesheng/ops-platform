# 资源池接口

资源池模块封装 testclaw `resource-helper` 的 HTTP API 资源管理功能，提供资源查询、注册、释放、删除等能力，支持环境管理页面的"本地环境 / 资源池"双视图切换。

源文件：`Service/dfx_platform/resource_pool.js`（路由）、`Service/dfx_platform/resource_pool/client.js`（HTTP 客户端）、`Service/dfx_platform/resource_pool/hci_collector.js`（SSH 收集）、`Service/dfx_platform/resource_pool/hci_register.js`（HCI 自动注册）、`Service/dfx_platform/resource_pool/mapping.js`（本地映射表）

配置：`config/resource_pool.yaml`（资源 API 地址、请求超时、SSH 超时）

---

## 一、查询资源列表

### 1.1 查询资源列表

GET /api/resource-pool/list

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| filter | JSON string | 否 | 过滤条件，如 `{"descriptor.product":"hci","category":"RESOURCE"}` |

**响应**

```json
{
  "success": true,
  "data": [
    {
      "_id": "abc123",
      "category": "RESOURCE",
      "descriptor": { "product": "hci", "host": "198.51.100.154", "version": "..." },
      "status": "idle",
      "users": []
    }
  ],
  "total": 1
}
```

---

## 二、查询资源 Schema

### 2.1 查询指定类别 Schema

GET /api/resource-pool/schema

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| category | string | 否 | 资源类别，默认 `ALL_RESOURCE`。可选：`RESOURCE`、`NODE`、`STORAGE` 等 |

**响应**

```json
{
  "success": true,
  "data": [
    { "name": "host", "type": "string", "required": true }
  ]
}
```

### 2.2 查询本地已注册到资源池的 cluster_ip

GET /api/resource-pool/registered-locals

数据来源：本地 `resource_pool_mapping` 表（不查远程资源池 API，开销极小）。
用途：前端环境管理页面本地视图判断"注册到资源池"按钮状态（未注册显示"注册到资源池"，已注册显示"更新资源池"+"查看资源池详情"）。

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| product | string | 否 | 产品类型，默认 `hci` |

**响应**

```json
{
  "success": true,
  "data": ["198.51.100.12", "198.51.100.145"]
}
```

**说明**

- 仅返回通过 dfx-ops-console 注册过的 cluster_ip（依赖本地映射表，不查远程资源池）
- 若环境是他人直接在资源池网页注册的，本接口不返回该 IP，但点击"注册到资源池"后后端会幂等处理并自动同步映射表

### 2.3 本地环境 ⟕ 远程资源池（左连接视图）

GET /api/resource-pool/local-matched

数据来源：本地 `env_info` + `hardware_db.cluster` + 远程资源池 API。
用途：前端资源池视图——把**本地所有环境**与远程资源池做 left join：
- 本地所有 HCI 环境都返回
- 已在远程资源池注册的（按 `descriptor.cluster_ip` 或 `descriptor.host` 匹配本地 `cluster_ip`）附上远程信息（版本/状态/占用用户/资源 ID）
- 未注册的 `remote_id=null / is_registered=false`，前端展示"注册到资源池"按钮

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| product | string | 否 | 产品类型，默认 `hci` |

**响应**

```json
{
  "success": true,
  "total": 30,
  "data": [
    {
      "cluster_ip": "198.51.100.12",
      "local_product": "HCI",
      "local_status": "busy",
      "local_version": "V1.0",
      "local_user": "张三",
      "local_group": "组A",
      "local_tags": "",
      "collect_enabled": 1,
      "inspect_enabled": 0,
      "remote_id": "res_xxx",
      "remote_version": "V1.0",
      "remote_status": "idle",
      "remote_users": [],
      "remote_descriptor": { "version": "V1.0", "cluster_ip": "198.51.100.12", "...": "..." },
      "remote_update_time": "2026-07-25T...",
      "is_registered": true
    },
    {
      "cluster_ip": "198.51.100.145",
      "local_product": "HCI",
      "local_status": null,
      "local_version": null,
      "local_user": "",
      "collect_enabled": 0,
      "inspect_enabled": 0,
      "remote_id": null,
      "remote_version": null,
      "remote_status": null,
      "remote_users": [],
      "remote_descriptor": {},
      "remote_update_time": null,
      "is_registered": false
    }
  ]
}
```

**匹配逻辑**

- **本地 product → 远程 category 映射**：
  - `hci` → `CLUSTER`（HCI 集群在资源池里属于 `CLUSTER` 类目，**不是 `RESOURCE`**——`RESOURCE` 类目是 acg/fastgpt 等独立资源）
  - `scp` → `SCP`（SCP 在资源池里有独立类目）
  - 其他 product → 直接用 `product.toUpperCase()` 作为 category
- 远程条目按 `descriptor.cluster_ip` → `descriptor.host` → `descriptor.ip` 优先级取 IP
- 同一 IP 有多条远程记录时保留 `update_time` 最新的
- 远程资源池 API 不可达时仅返回本地信息，所有条目 `is_registered=false`

**说明**

- 这个接口的开销主要在远程资源池对应 category 查询
  - `CLUSTER` 类目：280ms（2806 条，~2MB）
  - `SCP` 类目：~200ms（587 条）
- 列表展示本地全部目标 product 环境，远程未匹配的条目（资源池里有但本地没有）**不显示**，避免看到不认识的集群
- 注意：远程匹配时按 cluster_ip 严格匹配，避免本地的 HCI 集群被误匹配到远程的 SCP 服务器（即使 IP 相同也是不同设备）

---

## 三、注册资源

### 3.1 注册资源（通用流程）

POST /api/resource-pool/register

**请求体**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| category | string | 是 | 资源类别：`RESOURCE`/`NODE`/`STORAGE`/... |
| descriptor | object | 是 | 资源描述符。若 `category=RESOURCE` 且 `descriptor.product=hci`，走 HCI 自动注册流程（见 3.2） |

**响应（通用）**

```json
{
  "success": true,
  "data": { "_id": "新注册资源 ID" }
}
```

### 3.2 HCI 集群自动注册

当 `category=RESOURCE` 且 `descriptor.product=hci` 时，后端自动走 HCI 注册流程：

**请求体**

```json
{
  "category": "RESOURCE",
  "descriptor": {
    "product": "hci",
    "cluster_ip": "198.51.100.154",
    "password": "<REDACTED>",
    "version": "可选，留空则自动收集",
    "overrides": {
      "version": "可选，用户编辑后的版本",
      "gateway": "可选，覆盖收集到的网关",
      "manage_interface": "可选",
      "...其他可编辑字段见 3.3"
    }
  }
}
```

**`overrides` 字段**

注册前用户可在前端模态编辑的字段。后端 SSH 收集集群信息后，会用 `overrides` 中的非空值覆盖对应字段，再执行注册流程。允许覆盖的键：`version`、`cluster_ip`、`gateway`、`netmask`、`manage_interface`、`vs_interface`、`vxlan_interface`、`is_virtual`、`serial_number`、`arch`、`master_node`、`user_name`、`password`、`ssh_password`、`language`、`vs`。

**流程**

1. SSH 连接集群（root/22，密码 = 前台密码 + `<REDACTED>` 后缀）收集版本、节点、网关、存储等信息
2. 应用 `descriptor.overrides` 覆盖收集到的字段（仅非空值生效）
3. 查询集群是否已注册（按 `descriptor.host` 匹配）；已注册则返回现有 ID
4. 注册每个 NODE 资源（含全部服务端强制必填字段）
5. 注册 RESOURCE 集群（关联所有 NODE）
6. 注册 STORAGE（VS）资源
7. 写入 `resource_pool_mapping` 表（cluster_ip ↔ resource_id）

**响应**

```json
{
  "success": true,
  "data": {
    "cluster_ip": "198.51.100.154",
    "cluster_id": "RESOURCE._id",
    "version": "自动收集的版本",
    "node_count": 3,
    "registered_at": "2026-07-24T..."
  },
  "message": "HCI 集群注册成功"
}
```

### 3.3 SSH 收集集群信息（注册前预填表单）

POST /api/resource-pool/collect

注册流程第 1 步：用户在模态输入 SSH 密码后调用，后端 SSH 收集集群信息但不写库，返回可编辑字段及默认值。前端用此数据预填表单，用户改完字段后再调 3.2 注册。

**请求体**

```json
{
  "cluster_ip": "198.51.100.154",
  "password": "<REDACTED>"
}
```

**响应**

```json
{
  "success": true,
  "data": {
    "cluster_info": {
      "cluster_ip": "198.51.100.154",
      "master_node_ip": "198.51.100.155",
      "node_count": 3,
      "vs_count": 2,
      "raw_version": "xxx_yyyymmdd"
    },
    "editable_fields": {
      "cluster_ip": "198.51.100.154",
      "version": "xxx_yyyymmdd",
      "arch": "x86",
      "gateway": "198.51.100.154",
      "netmask": "255.255.255.0",
      "manage_interface": "eth0",
      "vs_interface": "eth5",
      "vxlan_interface": "eth3",
      "is_virtual": false,
      "serial_number": "free",
      "master_node": "uuid-of-master-node",
      "user_name": "admin",
      "password": "<REDACTED>",
      "ssh_password": "<REDACTED>",
      "language": "zh",
      "vs": true
    }
  }
}
```

---

## 四、更新资源

### 4.1 更新资源描述符

PUT /api/resource-pool/update

**请求体**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| id | string | 是 | 资源 ID |
| descriptor | object | 是 | 更新内容 |
| force | boolean | 否 | 是否强制更新（占用中也可更新），默认 false |

**响应**

```json
{ "success": true, "data": { "r_ids": ["abc123"], "msg": "" } }
```

**资源被占用时的错误响应**（HTTP 409）

```json
{
  "error": "资源正在使用中，无法修改",
  "error_code": "RESOURCE_IN_USE",
  "details": {
    "status": "using",
    "occupied_by": "user_name",
    "hint": "请先释放资源或等待占用者完成测试后再更新；也可在前端调用"释放"按钮强制释放后重试"
  },
  "raw": "ModifyResourceInUseError: ... (前 500 字 traceback)"
}
```

`force=true` 时绕过占用检查。强制更新会中断占用者的测试，前端默认 `force=false`，需用户明确勾选"强制更新"复选框。

---

## 五、释放资源

### 5.1 释放资源占用

POST /api/resource-pool/unlock

**请求体**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| user | string | 否 | 释放该用户占用的所有资源 |
| r_ids | string | 否 | 释放指定资源 ID（多个用逗号分隔） |

`user` 与 `r_ids` 至少传一个。

**响应**

```json
{ "success": true, "data": { "r_ids": ["abc123"], "total": 1 } }
```

---

## 六、删除资源

### 6.1 删除资源（支持 dry-run 二次确认）

DELETE /api/resource-pool/delete

**请求参数**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| id | string | 是 | 资源 ID |
| dry_run | string/bool | 否 | 传 `1`/`true` 时只返回关联资源列表，不真正删除 |

**dry_run 响应**（HCI 集群）

```json
{
  "success": true,
  "dry_run": true,
  "data": {
    "cluster": { "_id": "abc123", "host": "198.51.100.154", "version": "..." },
    "nodes": ["node_id_1", "node_id_2"],
    "storages": [{ "_id": "vs_id", "name": "vs_vol_1" }]
  }
}
```

**正式删除响应**（HCI 集群，级联删除 STORAGE → NODE → RESOURCE）

```json
{
  "success": true,
  "data": {
    "deleted_cluster": true,
    "deleted_nodes": ["node_id_1", "node_id_2"],
    "deleted_storages": ["vs_id"]
  }
}
```

**说明**

- 删除 HCI 集群时，按 `references/hci_resource_relations.md` 顺序级联：先 STORAGE，再 NODE，最后 RESOURCE
- 删除成功后同步清理 `resource_pool_mapping` 表对应记录
- 非集群资源（如单独的 NODE/STORAGE）直接调用资源 API 删除

更新时间：2026-07-24
