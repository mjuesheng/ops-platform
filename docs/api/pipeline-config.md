# 流水线配置接口

本文档记录 pipeline_config 模块（`Service/dfx_platform/pipeline_config.js`）的 API。

---

## 一、流水线配置 CRUD

### 1.1 获取流水线配置列表
```
GET /api/pipeline-configs
```

**参数**：`page`, `limit`, `version`, `catalog`, `pipeline_name`, `is_active`

**响应**：`{ data: [...], total, page, limit }`

`env_ips` 字段自动解析为数组。

---

### 1.2 获取单个流水线配置
```
GET /api/pipeline-configs/:id
```

支持通过数据库 id 或 pipeline_name 查询。

---

### 1.3 创建流水线配置（本地 + 可选同步 CRH）
```
POST /api/pipeline-configs
```

**请求体**：`{ pipeline_id, pipeline_num, pipeline_name, type, env_ips, catalog, description, ecloud_branch, testclaw_branch, epoch_branch, tester, path, version, cpu_type, module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active }`

**注意**：pipeline_name 必填。

---

### 1.4 更新流水线配置（本地 + 同步 CRH）
```
PUT /api/pipeline-configs/:id
```

**请求体**：同创建，支持 `sync_to_crh`（默认 true）控制是否同步到 CRH。

---

### 1.5 删除流水线配置
```
DELETE /api/pipeline-configs/:id
```

---

### 1.6 批量导入流水线配置
```
POST /api/pipeline-configs/batch
```

**请求体**：`{ configs: [...], mode: 'merge' | 'replace' }`

- `merge`：合并环境 IP，更新其他字段
- `replace`：先删除再插入

---

### 1.7 获取筛选选项
```
GET /api/pipeline-configs/options
```

**响应**：`{ versions: [...], catalogs: [...] }`

---

## 二、环境流水线视图

### 2.1 获取环境流水线视图列表
```
GET /api/env-pipelines
```

**参数**：`page`, `limit`, `env_ip`, `status`, `purpose`, `search`

整合 hardware_db 和流水线配置，只展示已导入的环境（和 /api/envs 数据源一致）。
- 流水线配置的 `env_version` 支持别名前缀（如 `acg_stability_10.103.243.100`），关联环境时按末尾 IP 匹配 `env_info` 地址。
**响应**：`{ data: [{ env_ip, env_type, version, status, purpose, remark, product, user_info, catalogs: [...], pipelines: [...], pipeline_count }], total, page, limit }`
- `env_type` — 环境类型，来自 hardware_db `cluster.group_info`
- `version` — 产品版本，从 node/vnode 表 `product_version` 获取
- `product` — 产品名（HCI/SCP/SKE），来自 hardware_db `cluster.product`

**响应**：`{ data: [{ env_ip, status, purpose, remark, product, catalogs: [...], pipelines: [...], pipeline_count }], total, page, limit }`

---

### 2.2 获取环境详情
```
GET /api/env-pipelines/:env_ip
```

获取已导入环境的详细信息、关联流水线（按分类）和最近执行记录。

**响应**：`{ env_ip, status, purpose, remark, product, user_info, catalogs, pipelines, pipeline_count, execution_history }`

---

### 2.3 更新环境标签/备注
```
PUT /api/env-pipelines/:env_ip
```

**请求体**：`{ purpose, remark, user_info }`

---

### 2.4 为环境添加/移除流水线
```
POST /api/env-pipelines/:env_ip/pipelines
```

**请求体**：`{ pipeline_ids: [1,2,3], mode: 'add' | 'remove' }` 或 `{ pipeline_names: ['name1'] }`

---

## 三、可用流水线

### 3.1 获取可添加的流水线列表
```
GET /api/pipelines/available
```

**参数**：`env_ip`, `catalog`, `version`

过滤出尚未添加到此环境的流水线。

**响应**：`{ data: [...], grouped: { [catalog]: [...] }, total }`

---

## 四、批量环境管理

### 4.1 批量添加/移除环境 IP
```
POST /api/pipeline-configs/batch-env
```

**请求体**：`{ action: 'add' | 'remove', env_ips: ['ip1', 'ip2'], pipeline_ids: [1, 2] }`

如果不指定 pipeline_ids，则操作所有流水线。

---

更新时间：2026-05-04