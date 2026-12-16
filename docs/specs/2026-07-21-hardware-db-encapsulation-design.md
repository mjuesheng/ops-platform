# 硬件数据库访问收编封装层 设计方案

## 背景

当前硬件数据库（`env_db` @ `198.51.100.37:30306`）的访问代码分散在 3 个文件：

1. **封装层** `Service/export_service/hardware_db.js` — 13 个对外函数，是"理论上的"统一入口
2. **绕过封装层的直接 SQL** 分布在：
   - `Service/dfx_platform/daily_report.js`（5 处）
   - `Service/dfx_platform/testclaw.js`（3 处）
   - `Service/api_server/modules/monitor.js`（4 处）

第 2 类代码导致后续换库时需要在多个文件分别改 SQL，违反"集中封装、单一改动点"原则。本方案把所有硬件库 SQL 收编到 `hardware_db.js`，未来换库只改这一个文件（外加 `config/database.yaml`）。

**配套文档**：新旧库字段映射详见 `docs/specs/2026-07-21-hardware-db-mapping.md`。本方案只负责"收编 SQL 到封装层"，不负责"换库"。换库时只需改 `hardware_db.js` 内部 SQL + `config/database.yaml` 连接配置。

## 改造范围

### 0. `hardware_db.js` 函数返回值的兼容映射规则

为了让业务层零改动，`hardware_db.js` 所有函数返回值保持旧字段名 + 旧取值约定：

- `product` 字段统一返回**小写**（旧库 `hci`/`scp`/`hci_sec` 取值风格），即使新库 `env_type` 是大写 `HCI`/`SCP`
- `hci_sec` 兼容映射：新库 `env_type='HCI'` + 版本号 `6.11.x` 时返回 `'hci_sec'`，让 `config.loadProductsConfig().hci_sec` 配置仍生效
- `cluster_status` 字段名保留旧名（新库叫 `status`），取值也按旧约定（旧 `idle`/`busy`/`warning` 映射到新 `ACTIVE`/`RELEASED`/`ERROR`，返回时仍按业务期望的语义给值 —— 这点待业务方明确）
- `user_info` 字段返回拼接字符串 `username+name`（旧库格式），不返回 `user_id`
- `group_info` 字段返回中文旧值（稳定性/性能/可靠性...），不返回新 enum
- `bmc_info` 字段返回拼接字符串 `bmc_usr/bmc_pwd`（旧库格式）

## 目标

- 所有硬件库 SQL（`FROM cluster`、`FROM node`、`FROM vnode`、`FROM component_*`）只出现在 `hardware_db.js` 中
- `daily_report.js`、`testclaw.js`、`monitor.js` 中不再有任何硬件库表名
- 函数语义明确对应业务用途，调用点代码可读性更高
- 不保留旧函数名兼容代码，一次性改完

## 改造范围

### 1. `hardware_db.js` 新增 9 个函数

| 函数签名 | 返回值 | 替代的原 SQL 位置 |
|---------|--------|------------------|
| `getBatchClusterBasicInfo(clusterIps)` | `Map<cluster_ip, {product, node_count}>` | `daily_report.js` L426-429 / L584-587 / L1218-1221 / L1517-1519 / L1550-1552 |
| `getBatchClusterArch(clusterIps)` | `Map<cluster_ip, arch>` | `daily_report.js` L417-424 / L609-616，`monitor.js` L1530-1537 |
| `getBatchClusterMaintainer(clusterIps)` | `Map<cluster_ip, user_info>` | `testclaw.js` L348-350 / L689-691 |
| `getBatchClusterProduct(clusterIps)` | `Map<cluster_ip, product>` | `testclaw.js` L581-583 |
| `getClusterProductAndNodeList(clusterIp)` | `{product, node_list} \| null` | `monitor.js` L847-850 |
| `getBatchNodeCount(clusterIps)` | `Map<cluster_ip, {node_count, vnode_count}>` | `monitor.js` L1549-1551 / L1555-1557 |
| `getNodeProductVersion(clusterIp)` | `string \| null` | `testclaw.js` L46-48 |
| `getNodesWithArch(clusterIp)` | `Array<{...node字段, arch}>` | `monitor.js` L873+ |
| `getAllNodesStatus()` (spec v2 补充) | `Array<{manage_ip, status, cluster_ip, is_virtual}>` | `env.js` L220-227 |

### 2. 业务文件改造

#### 各文件访问 `hardwareDb` 的方式

- `daily_report.js`：当前用 `hardwareDbPool`（L19 模块变量，由 `setHardwarePool(hwPool)` 注入）。改造时直接 `require('../../export_service/hardware_db')` 获取对象，**保留 `hardwareDbPool` 变量**因为可能后续还会用（但所有硬件表查询改走 `hardwareDb.*` 函数）。如果改完后 `hardwareDbPool` 完全没人用了，删掉。
- `testclaw.js`：通过 `externalService.hardwareDb` 获取（已有此模式，参考 L578 注释 `product 字段来自 hardware_db 的 cluster 表`）。
- `monitor.js`：当前用 `hwDbPool` 直接打 SQL，但 L1488 已有 `hardwareDb.getClusterAuthInfo(...)` 的引用 —— **这是个隐藏 bug**：`hardwareDb` 在该文件从未声明，运行时会抛 ReferenceError，被 catch 吞掉。改造时在文件顶部 `const hardwareDb = require('../../export_service/hardware_db')` 修复这个引用，同时新增的 4 处替换也用 `hardwareDb.*`。`hwDbPool` 和 `hwQuery` 函数如果改完后没人用了就删掉。

#### `Service/dfx_platform/daily_report.js`
- L417-424、L609-616：替换为 `const archMap = await hardwareDb.getBatchClusterArch(envList)`
- L426-429、L584-587、L1218-1221、L1517-1519、L1550-1552：替换为 `const clusterMap = await hardwareDb.getBatchClusterBasicInfo(envList)`

#### `Service/dfx_platform/testclaw.js`
- L46-48：替换为 `await externalService.hardwareDb.getNodeProductVersion(clusterIp)`
- L348-350、L689-691：替换为 `await externalService.hardwareDb.getBatchClusterMaintainer(ips)`
- L581-583：替换为 `await externalService.hardwareDb.getBatchClusterProduct(cluster_ips)`

#### `Service/api_server/modules/monitor.js`
- 文件顶部添加 `const hardwareDb = require('../../export_service/hardware_db')` 修复隐藏 bug
- L847-850：替换为 `await hardwareDb.getClusterProductAndNodeList(clusterIp)`
- L873+：替换为 `await hardwareDb.getNodesWithArch(clusterIp)`
- L1122-1124：替换为 `await hardwareDb.getNodePassword(clusterIp)`，取 `.password`（已有函数返回 `{ip, password}`）
- L1530-1537：替换为 `await hardwareDb.getBatchClusterArch(ips)`
- L1549-1557：替换为 `await hardwareDb.getBatchNodeCount(ips)`
- 改完后如果 `hwQuery` 函数和 `hwDbPool` 变量无人引用，删掉

#### `Service/dfx_platform/env.js`（spec v2 补充，原 spec 漏列）
- L220-227 `/api/envs` 路由内的 `SELECT manage_ip, status, cluster_ip FROM node` 和 `FROM vnode` 两条直接 SQL：
  - 改为 `const allNodes = await hardwareDb.getAllNodesStatus();`（封装层新增函数，返回 `[{manage_ip, status, cluster_ip, is_virtual}]`，内部按 is_virtual 区分 HCI/SCP）
  - 业务层过滤：`isScp ? allNodes.filter(n => n.is_virtual) : allNodes.filter(n => !n.is_virtual)`
- 这是 spec v1 漏列的第 5 个绕过封装层的文件

#### `Service/api_server/modules/resource_leak.js`（spec v1 漏掉，补充）
- L329-336 `getClusterNodeIps`：删除整个函数，调用方改为 `await hardwareDb.getClusterNodeIps(clusterIp)`（封装层已有同签名函数，且内部已处理 product 分支）
- 文件顶部 `hwDbPool` 变量如果改完后无人引用，删掉

### 3. 删除冗余代码

- `hardware_db.js` 的 `getBatchEnvVersion` 是 dead code（无人调用），保留或删除待定（推荐删除，因为新库表结构未知，留着可能误导）

## 不在本次改造范围

- 不修改任何表的字段名（这是后续"换库"任务的工作）
- 不修改 `config/database.yaml` 的连接配置
- 不改 dfx_ops_console 主库（`pool`）的任何查询
- 不改 env_info 表的同步逻辑（`platform_db.js`）

## 实施步骤

1. **在 `hardware_db.js` 新增 8 个函数**，按上述签名实现，导出 module.exports
2. **改造 `daily_report.js`**：替换 5 处直接 SQL
3. **改造 `testclaw.js`**：替换 3 处直接 SQL
4. **改造 `monitor.js`**：替换 4 处直接 SQL + 顶部 require `hardwareDb` 修复隐藏 bug
5. **每改一个文件 `node --check` + 重启服务**，确认服务能正常起来
6. **回归验证**（详见下节"验证清单"）
7. **changelog**：`changelog/2026-07-21_<HHMMSS>_hardware_db_encapsulation.md`

## 验证清单

每条对应一个改动函数 → 一个真实业务接口 → 一个可观察现象。逐项验证，任何一项失败都立即回滚。

### A. `daily_report.js` 改动验证

| # | 改动函数 | 触发方式 | 验证接口 | 验证现象 |
|---|---------|---------|---------|---------|
| A1 | `getBatchClusterArch` | 浏览器访问"日报"页面，选若干环境 | `GET /api/daily-report/env-options` | 选项列表里环境都有架构信息（x86/arm），不出现"未知架构" |
| A2 | `getBatchClusterArch` + `getBatchClusterBasicInfo` | 点击"生成日报" | `POST /api/daily-report/generate` | 日报内容里"集群架构"列正确填充，"节点数"列正确显示，"产品"列正确显示 |
| A3 | `getBatchClusterBasicInfo` | 访问日报当天数据接口 | `GET /api/daily-report/today-data` | 返回的 JSON 中每个集群的 `product`、`node_count` 字段非空且与数据库一致 |

### B. `testclaw.js` 改动验证

| # | 改动函数 | 触发方式 | 验证接口 | 验证现象 |
|---|---------|---------|---------|---------|
| B1 | `getNodeProductVersion` | 触发版本同步流程 | `fetchVersionFromHardware(clusterIp)` 内部调用 | 返回的 `product_version` 字符串与原 SQL 查询结果一致（不能是 null 或空） |
| B2 | `getBatchClusterMaintainer` | 测试套页面查看流水线列表 | testclaw 渲染流水线时（L348/L689）调用的接口 | 维护人字段正确显示，与 `cluster.user_info` 一致 |
| B3 | `getBatchClusterProduct` | testclaw 内部渲染 | testclaw L581 调用点 | `product` 字段正确显示（HCI/SCP） |

### C. `monitor.js` 改动验证

| # | 改动函数 | 触发方式 | 验证接口 | 验证现象 |
|---|---------|---------|---------|---------|
| C1 | `getClusterProductAndNodeList` | 监控页面启用监控 | `POST /api/monitor/enable` | 启用流程能正确取到 product 和 node_list，节点列表能 SSH 上去装 exporter |
| C2 | `getNodesWithArch` | 监控页面查询节点 | `GET /api/monitor/status/:clusterIp` 或 `/api/monitor/stats/:clusterIp`（都调 `getEnvNodes`） | 节点列表中 `arch` 字段正确填充（x86_64/aarch64），不再回退到默认值 |
| C3 | `getNodePassword` | 触发监控重启 | `POST /api/monitor/restart`（L1122 调用点） | 能拿到正确密码并 SSH 重启 exporter，不出现认证失败 |
| C4 | `getBatchClusterArch` | 监控列表接口 | `GET /api/monitor/list` | 返回的每个集群 `arch` 字段正确，与硬件库 `component_cpu.arch` 一致 |
| C5 | `getBatchNodeCount` | 同上 | `GET /api/monitor/list` | 返回的 `node_count` 和 `vnode_count` 与硬件库实际行数一致 |
| C6 | **隐藏 bug 修复**：L1488 `hardwareDb.getClusterAuthInfo` | `GET /api/monitor/query` 接口或监控启用时 | 调用 `getClusterAuthInfo` 不再抛 ReferenceError | 修复前：监控端口回退默认值；修复后：能从硬件库取到正确的 SSH 端口 |

### D. 全局验证

| # | 项 | 命令 / 操作 | 预期 |
|---|----|-----------|------|
| D1 | 无残留直接 SQL | `grep -rE "FROM (cluster|node|vnode|component_\|cpu\b\|memory\b)" Service --include="*.js" \| grep -v node_modules \| grep -v hardware_db.js` | 0 行 |
| D2 | 服务无报错 | `journalctl -u dfx-ops-console.service --since "5 min ago" \| grep -i error` | 无新增 ERROR（hardware_db.js 的连接错误除外，那是配库问题） |
| D3 | API 回归测试 | `npm test -- tests/api/monitor.test.js tests/api/ops.test.js tests/api/report.test.js` | 全部通过 |
| D4 | 主页加载 | 浏览器打开 dfx-ops-console 首页 | 不出现 500，菜单正常 |
| D5 | env_info 表的 product_version 同步 | 触发 env_health 流程 | env_info.product_version 字段仍能正确更新（因为实际走 SSH，不依赖 hardware_db.product_version） |

### E. 边界场景

| # | 场景 | 预期行为 |
|---|------|---------|
| E1 | 集群 IP 在 hardware_db 中不存在 | `getBatchClusterBasicInfo` 返回的 Map 不含该 IP；调用方按业务逻辑跳过或显示"未知" |
| E2 | clusterIps 数组为空 | 所有 `getBatch*` 函数返回空 Map，不打 SQL（避免 `IN ()` 语法错误） |
| E3 | 某个集群的 `esn` 字段为 NULL | `getBatchClusterArch` 返回该集群的 arch 为 `null` 或 `未知`，不影响其他集群 |
| E4 | 某个集群是 SCP 产品（用 vnode 而非 node） | `getBatchNodeCount` 同时返回 `node_count` 和 `vnode_count`，调用方按产品类型选择使用 |

## 风险与回滚

- **风险**：改造涉及多文件，函数签名不对会导致运行时报错
- **缓解**：
  - 每改一个文件就 `node --check` + 重启验证
  - 改完后立即跑验证清单 A/B/C 中的至少一项再继续下一文件
  - `monitor.js` 隐藏 bug 修复要单独验证（C6），避免改完后端口取不到但日志不报错
- **回滚**：`git revert` 单次提交即可
- **回滚时机**：任一验证项失败 → 立即回滚该文件的改动，分析原因后再改

## 验收标准

- 验证清单 A/B/C/D 共 14 项全部通过
- D1 检查输出 0 行
- D3 测试全部通过
- 服务重启后无 ERROR 日志

