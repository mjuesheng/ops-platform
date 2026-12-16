# 新旧硬件数据库对比报告

**生成时间**：2026-07-21
**旧库**：`env_db` @ `198.51.100.37:30306`（user=test）
**新库**：`fastapi_db` @ `198.51.100.38:3306`（user=reader，只读）

## 1. 表级差异

| 旧表 | 新表 | 状态 | 说明 |
|------|------|------|------|
| `cluster` | `environment` | 重命名+重构 | 字段大幅调整 |
| `node` | `node` | 同名重构 | 字段大幅调整，bmc/esn 移到 server 表 |
| `vnode` | `node`（`is_virtual=1`） | 合并 | SCP 虚拟节点用 `is_virtual` 标志位区分 |
| `component_cpu` | `component_cpu` | 同名重构 | `esn` → `server_id` 外键 |
| `component_disk` | `component_disk` | 同名重构 | `esn` → `server_id` 外键 |
| `component_memory` | `component_memory` | 同名重构 | `esn` → `server_id` 外键 |
| `component_nic` | `component_nic` | 同名重构 | `esn` → `server_id` 外键 |
| `component_ex_storage` | `component_ex_storage` | 同名重构 | 同上 |
| `component_gpu` | `component_gpu` | 同名重构 | 同上 |
| `component_hba` | `component_hba` | 同名重构 | 同上 |
| `component_power` | `component_power` | 同名重构 | 同上 |
| `component_raid` | `component_raid` | 同名重构 | 同上 |

**新表（旧库没有）**：`server`、`server_interface`、`environment_booking`、`environment_usage`、`external_storage`、`ip_plan`、`resource_pool`、`storage`、`storage_usage`、`switch`、`switch_port`、`task`、`user`

**旧表（新库没有）**：`apply_task`、`asset`、`audit_log`

## 2. cluster → environment 字段映射

| 旧字段 (cluster) | 新字段 (environment) | 备注 |
|------|------|------|
| `cluster_ip` (varchar 256, UNI) | `cluster_ip` (varchar 32) | 类型变小，仍可作为业务关联键 |
| `user_info` (varchar 256, "工号姓名") | `user_id` (int → JOIN `user`) | 关系改为外键，需要 JOIN user 表取 `username` + `name` 拼接 |
| `group_info` (enum: 稳定性/性能/可靠性...) | `resource_group` (enum: AUTOMATION/PLATFORM/DFX_RELIABILITY...) | 取值集变了 |
| `purpose` | `purpose` | 字段保留 |
| `product` (enum: hci/scp/ske...) | `env_type` (enum: HCI/SCP) | 字段重命名 + 取值集简化（只剩 HCI/SCP） |
| `node_count` | `node_count` | 字段保留 |
| `cluster_status` (enum: idle/busy/warning) | `status` (enum: ACTIVE/RELEASED/ERROR) | 取值集变了 |
| `node_list` (JSON 数组) | 无 | 新库通过 `node.environment_id` 反向查 |
| `remark` | 无 | 新库没有 remark 字段 |
| `id` (bigint) | `id` (int) | 类型变小 |
| 无 | `name` (varchar 64, UNI) | 新增，环境名（如 `FIXED-自动化-198.51.100.39`） |
| 无 | `env_scale` (enum CLUSTER/SINGLE) | 新增 |
| 无 | `version` (varchar 64) | 新增 |
| 无 | `arch` (enum X86/ARM/C86) | 新增 |
| 无 | `pool_id` (int) | 新增，关联 resource_pool |
| 无 | `cluster_mask` / `cluster_gateway` | 新增 |
| 无 | `auto_license` / `license_status` | 新增 |
| 无 | `resource_group` | 同上 |
| 无 | `is_fixed` (tinyint) | 新增，标识固定环境 |

## 3. node → node 字段映射

| 旧字段 (node) | 新字段 (node) | 备注 |
|------|------|------|
| `id` (bigint) | `id` (int) | 类型变小 |
| `manage_ip` (varchar 256, UNI) | `manage_ip` (varchar 32, UNI) | 类型变小，仍可作为关联键 |
| `manage_usr` | 无（移到 `server.manage_usr`） | 要 JOIN server 拿 |
| `manage_pwd` | `manage_pwd` | 保留 |
| `manage_port` | 无 | 新库没有该字段，固定 22？需确认 |
| `bmc_ip` | 无（移到 `server.bmc_ip`） | 要 JOIN server 拿 |
| `bmc_info` | 无（移到 `server.bmc_*`） | 要 JOIN server 拿 |
| `os_info` | `os_info` | 保留 |
| `product_version` | `product_version` | 保留 |
| `node_type` (enum: hci/scp/ske...) | `node_type` (enum: HCI/SCP) | 取值集简化 |
| `cluster_ip` (varchar) | `environment_id` (int → JOIN `environment`) | 关系改为外键 |
| `esn` (JSON 数组) | 无（移到 `server.esn`，单值） | 要 JOIN server 拿，且新库 esn 是字符串不是 JSON |
| `pool_type` (enum: dfx/general/special) | 无 | 字段取消 |
| `status` (enum: online/offline/idle...) | `is_idle` (tinyint) + `is_healthy` (tinyint) | 拆成两个布尔字段 |
| `change_log` (JSON) | 无 | 字段取消 |
| `remark` (text) | `remark` (varchar 512) | 类型变小 |
| 无 | `is_virtual` (tinyint) | **新增，区分 SCP 虚拟节点（旧库用 vnode 表）** |
| 无 | `server_id` (int, MUL) | 新增，关联 server 表 |
| 无 | `user_id` (int, MUL) | 新增 |
| 无 | `pool_id` (int, MUL) | 新增 |
| 无 | `arch` (enum X86/ARM/C86) | 新增 |

## 4. vnode → node（is_virtual=1）

旧库 `vnode` 表在新库合并到 `node` 表，用 `is_virtual=1` 标识。查询 SCP 虚拟节点：`SELECT * FROM node WHERE is_virtual=1`。

旧 `vnode` 字段映射：
- `manage_ip`/`manage_pwd`/`os_info`/`product_version`/`cluster_ip` → 同上 node 表映射
- `source_cluster_ip` → 无对应字段（新库是否记录来源集群待确认）

## 5. component_* 系列字段映射（统一变化）

**核心变化**：所有 `component_*` 表的 `esn` 字段被替换为 `server_id` 外键。

| 旧字段 | 新字段 | 备注 |
|------|------|------|
| `esn` (varchar 256) | `server_id` (int, MUL) | 关联键改变，需要 JOIN server 才能拿到 esn |

其他字段（如 `slot`/`model`/`vendor`/`capacity`/`arch` 等）名称保留，类型从 `varchar` 变为 `text`，业务逻辑不受影响。

## 6. 新增 server 表（核心硬件信息汇总）

`server` 表汇总了旧库分散在 `node` 和各 `component_*` 表的字段：

| 字段 | 来源（旧库） | 备注 |
|------|------------|------|
| `id` | - | 主键 |
| `esn` (varchar 64, UNI) | 旧库 `node.esn`（JSON 数组） | 新库单值字符串 |
| `asset_code` (varchar 64, UNI) | 旧库 `asset` 表 | 移到 server |
| `manage_ip` / `manage_usr` / `manage_pwd` | 旧库 `node.manage_*` | 移到 server |
| `bmc_ip` / `bmc_usr` / `bmc_pwd` | 旧库 `node.bmc_ip` + `bmc_info` | 移到 server |
| `brand` / `vendor` / `model` | 旧库 `asset` 表 | 移到 server |
| `arch` (enum X86/ARM/C86) | 旧库 `component_cpu.arch` | 移到 server（也可从 component_cpu 查） |
| `server_type` (enum BARE_METAL/VIRTUALIZATION_BASE) | - | 新增 |
| `mainboard_model` / `bios_version` / `bmc_version` / `ipmitool_version` / `platform_type` / `numa_number` | - | 新增 |
| `resource_group` | 旧库 `cluster.group_info` | 移到 server |
| `floor` / `rack_column` / `rack_number` | 旧库 `asset` 表 | 移到 server |
| `status` (enum ONLINE/OFFLINE/MAINTENANCE/RETIRED) | - | 新增 |
| `user_id` | - | 新增 |

## 7. 关键查询模式变化

### 7.1 取集群信息（旧 → 新）

```sql
-- 旧
SELECT cluster_ip, user_info, product, node_count, cluster_status
FROM cluster
WHERE cluster_ip = ?;

-- 新
SELECT e.cluster_ip, CONCAT(u.username, u.name) AS user_info,
       e.env_type AS product, e.node_count, e.status AS cluster_status
FROM environment e
LEFT JOIN user u ON e.user_id = u.id
WHERE e.cluster_ip = ?;
```

### 7.2 取节点信息（旧 → 新）

```sql
-- 旧（HCI 节点）
SELECT manage_ip, manage_pwd, manage_port, bmc_ip, bmc_info, os_info,
       product_version, esn
FROM node
WHERE cluster_ip = ?;

-- 新（HCI 节点，is_virtual=0）
SELECT n.manage_ip, n.manage_pwd, '22' AS manage_port,
       s.bmc_ip, CONCAT(s.bmc_usr, '/', s.bmc_pwd) AS bmc_info,
       n.os_info, n.product_version, s.esn
FROM node n
JOIN environment e ON n.environment_id = e.id
LEFT JOIN server s ON n.server_id = s.id
WHERE e.cluster_ip = ? AND n.is_virtual = 0;

-- 新（SCP 虚节点，is_virtual=1）
SELECT n.manage_ip, n.manage_pwd, n.os_info, n.product_version
FROM node n
JOIN environment e ON n.environment_id = e.id
WHERE e.cluster_ip = ? AND n.is_virtual = 1;
```

### 7.3 按 esn 查硬件（旧 → 新）

```sql
-- 旧
SELECT * FROM component_cpu
WHERE esn = ?;

-- 新
SELECT c.* FROM component_cpu c
JOIN server s ON c.server_id = s.id
WHERE s.esn = ?;
```

### 7.4 取集群 CPU 架构（旧 → 新）

```sql
-- 旧
SELECT n.cluster_ip, c.arch
FROM node n
JOIN component_cpu c ON JSON_CONTAINS(n.esn, JSON_QUOTE(c.esn))
WHERE n.cluster_ip IN (?) AND c.arch IS NOT NULL AND c.arch != ''
GROUP BY n.cluster_ip, c.arch;

-- 新（两条路径：从 server.arch 或从 component_cpu）
-- 推荐：直接用 node.arch（新库 node 表有 arch 字段）
SELECT n.manage_ip, n.arch
FROM node n
JOIN environment e ON n.environment_id = e.id
WHERE e.cluster_ip IN (?) AND n.is_virtual = 0;
```

## 8. 业务层影响清单

### 8.1 `hardware_db.js` 各函数改造要点

| 函数 | 改造点 |
|------|--------|
| `getClusterInfo(clusterIp)` | `cluster` → `environment`，`user_info` 改 JOIN user 拼接 `username+name`，`product`→`env_type`（返回时仍用 `product` 字段名保持兼容），`cluster_status`→`status`（返回时仍用 `cluster_status` 名） |
| `getClusterList(filters)` | 同上，过滤条件 `product`/`cluster_status` 字段名映射到 `env_type`/`status`；`group_info` 过滤映射到 `resource_group`（取值集按 8.3 映射） |
| `getNodeInfo(clusterIp)` | JOIN `environment` 拿 `cluster_ip` 关联，JOIN `server` 拿 `bmc_ip`/`bmc_info`/`esn`，过滤 `is_virtual=0`；`bmc_info` 拼接 `bmc_usr/bmc_pwd` 保持旧格式 |
| `getVnodeInfo(clusterIp)` | 改查 `node WHERE is_virtual=1`，JOIN environment 拿 cluster_ip 关联 |
| `getNodes(product, ip)` | 按 product 决定 `is_virtual` 0（HCI）或 1（SCP） |
| `getClusterNodeIps(ip)` | JOIN environment 过滤，按 product 加 `is_virtual` 条件 |
| `getNodePassword(ip)` | 直接 `node.manage_pwd`（字段名不变），HCI 节点过滤 `is_virtual=0` |
| `getVnodePassword(ip)` | 同上但 `is_virtual=1` |
| `getClusterAuthInfo(ip)` | product 从 `environment.env_type` 取，密码从 `node.manage_pwd` 取，端口按产品固定：HCI=22，SCP=22345（不再依赖 `manage_port` 字段） |
| `getClusterArch(product, ip)` | 改用 `node.arch` 字段（新库 node 表已有），不再 JOIN `component_cpu` |
| `getNodeHardwareByEsn(esn)` | `WHERE esn=?` 改成 `JOIN server s ON c.server_id=s.id WHERE s.esn=?` |
| `getClusterHardwareOverview(ip)` | `cpu`/`memory` 表的 `node_ip` 关联键没了。改造路径：`environment` → `node`（按 cluster_ip 关联）→ `server`（按 server_id）→ `component_*`（按 server_id） |
| `getAllNodesCredentials(ip)` | `cluster` JOIN `node` 改成 `environment` JOIN `node` |
| `getBatchEnvVersion(ips)` | 删除（dead code，无人调用） |

### 8.2 字段缺失影响与处理

- **`manage_port`**：按产品固定常量 —— HCI=22，SCP=22345。`getClusterAuthInfo` 内部硬编码常量。
- **`node_list` (JSON 数组)**：从 `node` 表反查（`SELECT GROUP_CONCAT(manage_ip) FROM node WHERE environment_id=?`）。
- **`source_cluster_ip` (vnode)**：丢弃。当前业务代码没使用。新库用 `node.server_id` JOIN `server.manage_ip` 拿宿主 IP，更精细，但当前业务不需要。
- **`bmc_info`**：拼接 `bmc_usr/bmc_pwd` 保持旧格式字符串返回。

### 8.3 取值集变化与映射

**product 取值集**（旧 9 → 新 2）：
- 业务代码硬编码的 `ske`/`hci_sec`/`vmware` 保留兼容（旧数据可能仍有），但新库只返回 `HCI`/`SCP`
- `hci_sec` 合并到 HCI，由版本号区分（如 `6.11.x` 是 hci_sec，`6.12.x` 是 hci）
- EDS 移到 `external_storage` 表，不影响 cluster/node 查询

**cluster_status 取值集**（旧 3 → 新 3）：
- `idle` / `busy` / `warning` → `ACTIVE` / `RELEASED` / `ERROR`
- 语义："是否在被使用"：ACTIVE=在用，RELEASED=已释放（未在用），ERROR=异常
- 业务代码和前端文案要按新取值集调整

**resource_group 取值集**：
| 旧值（中文） | 新值（enum） |
|----|----|
| 稳定性 | DFX_STABILITY |
| 性能 | DFX_PERFORMANCE |
| 可靠性 | DFX_RELIABILITY |
| 大集群 | DFX_LARGE_CLUSTER |
| 自动化 | AUTOMATION |
| 平台 | PLATFORM |
| SCC | DFX_SCC |

业务代码硬编码中文按此表替换。

### 8.4 product_version 字段格式

- 主要走本地 `env_info.product_version`（由 `env_health.js` SSH 同步），不依赖硬件库
- 只有 `testclaw.js:46` 是 fallback 直查硬件库 `node.product_version`
- `Service/utils/version.js#parseVersion` 已能解析新格式（`6.12.0_B\nbuild 2026-06-09 01:15:35` → 提取 `6.12.0`）
- 无需额外处理

## 9. 待确认事项（已确认）

1. ~~**`manage_port`**：新库没有该字段。是否所有节点 SSH 端口都是 22？~~
   **已确认**：按产品区分 —— HCI 默认 22，SCP 默认 22345。`getClusterAuthInfo` 内部按 product 选择端口常量。

2. ~~**`vnode.source_cluster_ip`**：新库没该字段。SCP 虚节点溯源是否还需要？~~
   **已确认**：新库用 `node.server_id` 表示 SCP 虚拟机的宿主机。JOIN `server.manage_ip` 可拿到宿主 IP，比旧库的 `source_cluster_ip`（集群级）更精细。当前业务代码没有使用 `source_cluster_ip`，迁移时直接丢弃。

3. ~~**product 取值集简化**：新库只有 HCI/SCP，旧库的 ske/hci_sec/vmware/eds 等产品类型如何处理？~~
   **已确认**：
   - EDS：移到 `external_storage` 表（独立模块，不影响 cluster/node 查询）
   - ske：不入库（不关心）
   - hci_sec：合并到 HCI，由版本号区分（不再作为单独 type）
   - vmware：不关心
   - 业务代码里如果硬编码了 `ske`/`hci_sec`/`vmware`，可以保留（兼容旧数据），但新库不会再返回这些值。

4. ~~**`cluster_status` 变 `status`**：idle/busy/warning → ACTIVE/RELEASED/ERROR 的语义映射？~~
   **已确认**：语义就是"这个环境是否在被使用"。映射：
   - ACTIVE = 在用
   - RELEASED = 已释放（未在用）
   - ERROR = 异常
   业务代码原先用 `idle`/`busy`/`warning` 的地方，要按 ACTIVE/RELEASED/ERROR 重新理解。前端展示文案也要改。

5. ~~**`group_info` → `resource_group`**：取值集变化大，业务代码里如果有按 group_info 过滤的逻辑要重新设计？~~
   **已确认**：取值集近似，只是 stability → DFX_STABILITY 这种重命名。映射：
   - 稳定性 → DFX_STABILITY
   - 性能 → DFX_PERFORMANCE
   - 可靠性 → DFX_RELIABILITY
   - 大集群 → DFX_LARGE_CLUSTER
   - 自动化 → AUTOMATION
   - 平台 → PLATFORM
   - SCC → DFX_SCC
   业务代码里硬编码的中文字符串要改为新的 enum 字符串，或者保持中英文映射表。

6. ~~**`environment.cluster_ip` 是否唯一**：可能有空值或重复？~~
   **已确认**：先忽略空值和重复，要用的数据都有值。`hardware_db.js` 查询时仍按 `cluster_ip` 关联，遇到空值/重复由业务自然处理。

7. ~~**`node.product_version` 字段**：新库格式 `"6.12.0_B\nbuild 2026-06-09 01:15:35"` 是否影响版本比较逻辑？~~
   **已确认**：`Service/utils/version.js#parseVersion` 已经能解析这种格式（注释里就是 `6.12.0_B\nbuild 2026-05-06 14:54:21` 的样例）。
   实际使用场景：
   - 主要走本地 `env_info.product_version`（由 `env_health.js` 定时任务 SSH 登录节点拉 `/sf/version` 同步，不依赖硬件库）
   - 只有 `testclaw.js:46` 是 fallback 直查硬件库 `node.product_version`（env_info 没记录时兜底）
   - 这处 fallback 用 `parseVersion(rows[0].product_version).version` 提取主版本号，新库格式不破坏。
   - 因此 `product_version` 字段格式变化不需要额外处理。

## 11. 本地 `env_info` 表与新库的关联问题

本地 `dfx_ops_console.env_info` 表只以 `cluster_ip` 字符串作为和硬件库的弱关联键，schema 不用改。但有 4 个潜在问题点要在收编时一起处理：

### 11.1 `cluster_ip` 关联键

- `env_info.cluster_ip` 是 varchar(64) UNI
- 新库 `environment.cluster_ip` 是 varchar(32) 无 UNI，但实际数据有值（确认事项 6 已说明先忽略空值/重复）
- **无影响**，env_info 不用改 schema

### 11.2 `product_version` 字段同步

- `env_info.product_version` 由 `env_health.js` 定时任务 SSH 登录节点拉 `/sf/version` 同步，不依赖硬件库
- **无影响**

### 11.3 product 字段大小写不一致 ⚠️

- 旧库 `cluster.product` 取值小写：`hci`/`scp`/`hci_sec`/`ske_business`
- 新库 `environment.env_type` 取值大写：`HCI`/`SCP`
- 业务代码硬编码是小写比较：`product === 'scp'`（resource_leak.js:330、env_health.js:90/129、monitor.js:853 等）
- **处理**：`hardware_db.js` 返回 product 字段时统一 `.toLowerCase()` 保持向后兼容

### 11.4 `hci_sec` 类型在新库不存在 ⚠️

- 旧库有 `product='hci_sec'`，新库只有 HCI/SCP，由版本号区分
- 业务代码 `config.loadProductsConfig()` 里有 `hci_sec` 单独配置（不同 ssh_user/ssh_port）
- **处理**：`hardware_db.js` 返回 product 时按版本号映射 —— 6.11.x → `hci_sec`，6.12.x → `hci`，其他 → 原值
- 这样业务层零改动，`config.loadProductsConfig()` 的 hci_sec 配置仍然生效

### 11.5 `resource_leak.js:329` 漏掉的直接 SQL ⚠️

设计文档原 spec 漏掉这个文件，需要补充进收编清单：

```js
// 现状（resource_leak.js:329-336）
const [cRows] = await hwDbPool.query('SELECT product FROM cluster WHERE cluster_ip = ?', [clusterIp]);
const product = (cRows[0].product || 'hci').toLowerCase();
const table = product === 'scp' ? 'vnode' : 'node';
const [nRows] = await hwDbPool.query(
  `SELECT manage_ip FROM ${table} WHERE cluster_ip = ? AND manage_ip IS NOT NULL AND manage_ip != ''`, [clusterIp]
);
```

**改造**：复用 `hardware_db.js` 现有的 `getClusterNodeIps(clusterIp)` 函数（该函数内部已经处理 product 分支）。

### 11.6 `installer.js` port 默认值硬编码

- `installer.js` 函数签名 `port = 22, product = 'hci'`，但 SCP 应该是 22345
- `config.loadProductsConfig().scp.ssh_port = 22345` 已配置好
- **处理**：`installer.js` 调用方传 port 时应从 `config.getExporterPorts(product).ssh_port` 或 `config.loadProductsConfig()[product].ssh_port` 取，不用硬编码 22
- 这是收编任务之外的次要问题，可作为 follow-up

### 11.7 `env_info.maintainer` 字段无人写入

- 表里有 `maintainer varchar(128)` 字段
- 全代码搜索 `UPDATE env_info SET maintainer` 0 个匹配
- 历史遗留字段，**不处理**
