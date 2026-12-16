# 2026-11-30 09:30 监控状态口径统一（环境管理 / 接入管理 / 监控看板）

## 一、问题

三处对“这台环境有没有监控”给出不同答案：

| 页面 | 原来依据 | 结果 |
| --- | --- | --- |
| 环境管理 | `env_info.monitor_enabled`（只有点「启用监控」才写 1） | 79 台全「未启用」 |
| 接入管理 | `platform_monitor_binding`（只有走绑定流程才有记录） | 仅 2 台「已绑定」 |
| 监控看板 | `monitor_nodes / node_ips / collect_ips` 有节点 | 40 台能出图 |

根因不是三张表，而是**同一张 `env_info` 里三个列都记节点、各产品写不同列**
（HCI/SCP 写 `monitor_nodes`，ACG 写 `node_ips`），而三处各看各的。

## 二、改法（判据只留一份）

`Service/api_server/modules/platform-monitor/env-nodes.js` 的 `nodesOf()` 早就是
「三列取并集」的唯一实现，看板与接入管理已在用。本次让环境管理也用它：

| 文件 | 改动 |
| --- | --- |
| `Service/dfx_platform/env.js` | require `nodesOf`，`/api/envs` 每行新增只读字段 `monitor_node_count`（1 行计算） |
| `Web_UI/pages/environments.js` | 列「监控」→「监控采集」，判据改 `monitor_node_count > 0`，文案「已启用/未启用」→「已采集/未采集」；节点数徽章同源；统计卡「已监控」→「已采集」 |
| `frontend/src/modules/monitoring/InventoryPanel.vue` | 列「绑定状态」→「采集状态」，判据 `env.bound` → `env.monitored`（接口早已返回） |

**未改动**：`monitor_enabled` 仍是「本平台有没有接管采集器安装」的动作状态，
继续驱动「启用/停用监控」按钮（`renderEnvActionMenuItems`、`key === 'actions'`）——
动它会误删 ACG 由监控平台安装的采集目标。

## 三、验证（逐台比对，不是抽样）

| 产品 | 环境管理「已采集」 | 接入管理 | 逐台不一致 |
| --- | --- | --- | --- |
| ACG | 9 / 9 | 9 / 9 | 0 |
| HCI | 19 / 56 | 19 / 56 | 0 |
| SCP | 12 / 14 | 12 / 14 | 0 |

- `node --check` 通过；`npm run build` 通过；服务 active、公网 `/test/` 200。
- UI 实测：环境管理 ACG 9 行均显示「已采集 (N节点)」，统计卡 19（HCI）；接入管理 9 行「已采集」；
  看板 ACG `acg-10-103-243-119` 10 张图正常。
- 资源版本：`pages/environments.js?v=20261130-st2`、`console.js/css?v=20261130-st1`。

## 四、已知残留（判据的“乐观”边界）

「已采集」= 登记了采集节点，不等于「真的有数据」。40 台已采集里有 5 台看板为空：

| 环境 | 原因 |
| --- | --- |
| `acg-200.201.11.200`、`acg-200.201.11.235` | 监控平台没采这两台，本机也无采集目标 |
| 1 台 SCP、2 台 HCI | 有采集目标但 Prometheus 里 `up=0`（机器不可达/采集器停） |

要更严格可把判据升级为「有采集目标」（38 台）或「`up=1`」（35 台），
但后者会让 `/api/envs` 依赖 Prometheus 可用性。本次未做，等决定。

## 五、回滚

```bash
cd /root
tar -xzf /root/backups/mon-status-20261130_092424/files.tar.gz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```
（备份含改动前 console-assets、app.html、env.js、environments.js、InventoryPanel.vue）