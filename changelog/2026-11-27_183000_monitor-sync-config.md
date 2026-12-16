# 2026-11-27 18:30 监控接入：采集目标同步（复用监控平台接入结果）

## 一、目标

运维平台不再手工维护 Prometheus 采集清单，而是把监控平台（ACG console）**已接入的环境**
自动同步成本机采集目标。采集器仍由监控平台安装，运维平台只「读接入结果」。

## 二、配置项（设置页 → 系统设置 → 监控接入，改完即时生效，不需重启）

| 配置 | 库字段 | 默认 | 说明 |
| --- | --- | --- | --- |
| 数据源地址（Prometheus） | `prometheus_url` | `http://127.0.0.1:9090` | 看板/告警/泄露检测查这里 |
| 监控平台地址（ACG console） | `console_url` | 已配 `http://10.103.243.125:8081` | 接入、跳转、同步清单 |
| 从监控平台同步采集目标 | `sync_environments` | 开 | 关闭后只用手工登记的采集目标 |
| 自动同步周期（分钟） | `sync_interval_minutes` | 30 | 1~1440，保存即生效 |
| 参与同步的产品 | `sync_products` | `acg` | 只接受 hci/scp/acg，不能为空 |
| 上次同步 | `last_sync_at` / `last_sync_report` | — | 只读展示：时间、发起人、环境/节点数 |

页面上有「立即同步」按钮；地址校验、401/403 提示沿用原逻辑。

## 三、改动文件

| 文件 | 变化 |
| --- | --- |
| `Service/api_server/modules/platform-monitor/sync.js` | **新增**：拉 OpenAPI `environments` → 按入口 IP / `acg-<IP>` 匹配 `env_info` → 写 targets → reload → 记摘要 |
| `Service/api_server/modules/platform-monitor/env-nodes.js` | **新增**：节点解析（JSON 数组/对象/逗号串）与端口查表 `portsOf(product)` 的唯一入口 |
| `Service/api_server/modules/platform-monitor/configuration.js` | 读写同步业务字段（`sync_environments/interval/products/last_sync_*`），新增 `recordSync()`；地址与同步字段可分别提交 |
| `Service/api_server/modules/platform-monitor/index.js` | 新增 `POST /configuration/sync`；注册自动同步定时器（1 分钟 tick，按周期判定） |
| `Service/api_server/modules/platform-monitor/service.js` | 看板端口改为 `portsOf(product)`（不再用 `env_info.monitor_port`） |
| `Service/api_server/modules/targets.js` | 新增 `readTarget()`（同步时保留已有 `process_names`） |
| `Service/api_server/modules/resource_leak.js` | 节点与进程端口改用 `env-nodes`；全平台进程名正则 `925[56]` → `925[567]`（覆盖 ACG） |
| `config/products.yaml` | 新增 `acg` 条目（`exporter_ports: node 9100 / process 9257`；其余字段与历史 hci 回退值一致，零副作用） |
| `config/monitor.yaml` | `targets_dir` 修正为 `/usr/local/prometheus/targets`（原指向空目录，装了采集器也看不到数据）；删除上一版临时的 `process_port_by_product` |
| `database/migrations/20261127_183000_platform_monitor_sync.sql` | 配置表新增 5 列 |
| `Web_UI/app.html` / `Web_UI/pages/settings.js` | 监控接入区块加同步开关、周期、产品勾选、立即同步、上次同步摘要（`settings.js?v=20261127-moncfg2`） |
| `docs/api/monitor.md` | 新增「十五、监控接入配置与采集目标同步」 |

## 四、验证

- `node --check` 全绿；远端 sha256 与本地逐一一致。
- 迁移已执行，配置表出现 5 个新列，默认 `1 / 30 / acg`。
- `GET /api/platform-monitor/configuration` 返回地址来源 + 同步字段 + 上次同步摘要。
- `POST /api/platform-monitor/configuration/sync` → `environments 7 / nodes 15 / remote_clusters 9`（ACG 9 个环境里 2 个没有对应远端集群，跳过）。
- 幂等：连跑两次结果一致，ACG 相关 target 仍 36 条、无重复；HCI/SCP 的 191 个 process 目标未被改动。
- 端口来源改为 products.yaml 后：SCP `10.84.48.100`（登记值是错的 9100）由「无数据」变为 88 条序列；
  ACG `acg-100` 67 条、`acg-105` 89 条、HCI `10.84.10.76` 266 条，均正常。
- ACG 泄露检测 `10.84.48.10` → 189 个进程 normal；全平台进程名 619 条（含 9257）。
- 非法值 400（周期 0 / 未知产品 / 空产品数组）、未登录 401；UI 保存与「立即同步」实测通过，
  修掉「同步成功后上次同步行不刷新」的交互缺陷。
- 一次性清理：删除上一版手工生成的 `node_acg_*.json` / `process_acg_*.json`（38 个），避免重复抓取。

## 五、边界

- 自动同步尊重 `OPS_DISABLE_SCHEDULER=1`：测试环境不自动跑（日志已提示），只能点「立即同步」；生产会按周期自动同步。
- 只读监控平台，不在被监控机上装任何东西；采集器安装仍在「监控中心 → 接入管理」。
- 同步不删除目标：监控平台移除环境后，本机 targets 不会被自动清掉（避免误删手工登记的目标），需人工删或后续迭代补。
- 勾选 HCI/SCP 需谨慎：这两个产品的采集器由本平台安装，同步会重写其 node/process 目标（会保留原 `process_names`）。

## 六、回滚

```bash
cd /root
tar -xzf /root/backups/mon-cfg-20261127_182434/files.tar.gz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```

新增的两列可保留（旧代码不读，无副作用）；如需彻底回退：
`ALTER TABLE platform_monitor_configuration DROP COLUMN ...` 五列。