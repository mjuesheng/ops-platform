# 监控中心后端接入重构：从「代理外部监控平台」改为「平台自建」

- 时间：2026-12-05 10:41–11:00
- 范围：只动测试服务 `ops-platform-v2-test`（`/root/workspace/ops-platform-v2`）
- 前端：**零改动**（`frontend/`、`Web_UI/`、`console-assets/` 未动一行）
- 生产：**未动**（只读拷贝 exporter 二进制）
- 备份：`/root/backups/monitor-refactor-20261205_104105/`
  （`source.tar.gz` 源码、`targets/` 399 个采集目标快照、`monitor_tables.sql` 三张表、`env_info_monitor.tsv` 79 行）

## 一、为什么改

原来「监控中心」自己不做监控：装采集器、查环境清单、登记看板，全都转发给外部监控平台
`http://10.103.243.125:8081` 的 openapi。外部平台一挂，接入与看板就瘫；而且 ACG 的采集器本来就由
设备自带（`node-exporter.service` 9100 + `acg-process-exporter.service` 9257），根本不需要外部平台去装。

生产一直是自己干活：本平台 SSH 装 exporter → 写 `/usr/local/prometheus/targets/*.json` → 直查 Prometheus。
本次把测试环境对齐到这条路，**接口与页面一字未改**。

## 二、改了什么

### 2.1 平台自建接入（`monitor.js` 新增，不改原有函数）

`enableEnvMonitoring({env, components, onStep})`：

| 产品 | 取节点 | 动作 |
| --- | --- | --- |
| HCI / SCP | hardware_db（沿用 `getEnvNodes`） | SSH 安装 node_exporter（`installNode`，与 `/api/monitor/enable` 同一原语）→ 写 targets → 记 `monitor_nodes` |
| ACG | `env_info.node_ips` | **不安装**：本机直连探测 9100/9257 → 写 targets → 记 `monitor_nodes` |

- 每步回调 `onStep`，由 `platform-monitor` 写进 `platform_monitor_attempt.steps`，前端进度轮询逻辑不变。
- 落库字段与生产不变式一致：`monitor_enabled=1 / monitor_enabled_at / monitor_port / monitor_nodes / series_estimate`。
- 无可探索引时保留「补建 env_info 行」的分支（与 `/api/monitor/enable` 一致）。
- `env_name` 标签用 `env_key`（与「采集目标同步」一致），避免同一环境出现两套标签。

`disableEnvMonitoring({env, onStep})`：只删本机 targets + 清空 `env_info` 监控状态，
**不在设备上卸载任何采集器**（前端「解除绑定」提示的就是采集器仍将运行）。

`/api/monitor/enable`、`handleEnable`、`installNode`、`getEnvNodes`、`checkNode*` **一行未改**，
新增代码是独立函数，避免动到生产同源代码。

### 2.2 外部监控平台 openapi 客户端下线

| 文件 | 变化 |
| --- | --- |
| `platform-monitor/client.js` | 删除 `createClient`（外部 openapi 客户端），只保留 `MonitorError` |
| `platform-monitor/service.js` | `overview/onboard/unlink/dashboard/alerts` 全部改为本地实现 |
| `platform-monitor/sync.js` | 从「抄外部清单」改为「按 `env_info` 对账」，幂等 |
| `platform-monitor/store.js` | 删除绑定表读写，只留接入作业回执 |
| `platform-monitor/configuration.js` | 不再建外部客户端；`/test` 只探 Prometheus，`console_url` 改探 Grafana `/api/health` |
| `platform-monitor/index.js` | 注入本平台 enable/disable；清单 SQL 补 `monitor_enabled/node_ips` 与采集状态 |

字段映射（**名称与数量不变**，只换数据来源）：

| 字段 | 现在 |
| --- | --- |
| `monitored` | `monitor_nodes ∪ node_ips ∪ collect_ips` 解析出的节点非空 |
| `bound` / `observed` | `monitor_enabled=1` |
| `remote_status` | `node 3/3 · process 3/3`（有失败时附「N 台异常」） |
| `collectors` | 本地 `monitor_nodes` 中全绿组件 |
| `candidates` | 恒 `[]`（前端「远端集群」下拉自然不渲染） |
| `upstream_available` / `connection_error` | 本机 Prometheus 是否可查 |
| `console_url` / `jump_url` | 监控平台（Grafana）地址与看板跳转 |

### 2.3 其它

- `targets.js`：`getPrometheusResourceUsage()` 里的 `PROMETHEUS_URL` 是删 `datasource` 重构后残留的未定义变量
  （异常被 catch 吞掉，容量接口的 CPU/内存恒为 0）→ 改为 `datasource.url()`。
- `exporters/`：从生产**只读**拷贝 4 个二进制（61MB，sha256 与生产一致、`--version` 可执行），
  这是生产式安装的前提。
- 数据：9 个 ACG 环境已按新流程接入（`monitor_enabled=1`、`monitor_nodes` 记录 19 个节点）；
  `platform_monitor_configuration.console_url` 从旧外部平台 `125:8081` 改为本机 Grafana `http://10.84.48.204:3000`。

## 三、验证（2026-12-05 实测）

| # | 项 | 结果 |
| --- | --- | --- |
| 1 | 单测（node --test） | `platform-monitor.node.cjs` + `platform-monitor-configuration.node.cjs` **8/8 通过** |
| 2 | 单测（jest） | `tests/api/monitor.test.js` 21 + `mysql_monitor.test.js` 25 = **46/46 通过** |
| 3 | ACG 接入实跑 | `acg-10.103.243.105`：3 节点探测全绿、写 6 个 targets、`monitor_nodes` 3/3；**全程 0 条 SSH/安装进程** |
| 4 | 回滚实跑 | 同一环境「解除绑定」：移除 3 个节点 targets（399→393）、`monitor_enabled` 归 0 |
| 5 | 全量接入 | 9 个 ACG 环境：7 个全绿、`acg-10-103-243-119` 1/3、`200.201.11.200` 0/3、`200.201.11.235` 0/1（后三台设备侧不可达，与改造前手工探活一致） |
| 6 | 清单接口 | `GET /api/platform-monitor`：acg 9 条（9 bound / 9 monitored）、hci 56 条（19 bound） |
| 7 | 看板接口 | `host-dashboard/240`：10 个面板、`data_available=true`、CPU 723 点、1 小时窗口 955KB |
| 8 | 跳转 | `jump_url` = `http://10.84.48.204:3000/d/monitor-node-process?var-job=…`，Grafana 返回 200 |
| 9 | 对账幂等 | 连续两次同步：环境 9 / 节点 19，targets 目录 407 个不变 |
| 10 | 生产式接口回归 | `/api/monitor/list`：acg 9、hci 19、scp 12；`dashboard/monitor-summary`：acg 9/9、hci 19/56 |
| 11 | 服务状态 | 重启后 active、首页 200、启动日志「定时任务」三项正常、无 ERROR |
| 12 | 前端零改动 | `frontend/`、`Web_UI/`、`console-assets/` 无 sha256 变化 |

## 四、已知边界

- **告警中心仍然为空**：本机 Prometheus `rule_files: []`、无 alertmanager。这是既有问题（需定阈值），
  与接入方式无关，本次未动。
- **HCI/SCP 未批量重装**：31 台已有 `monitor_nodes`，其余 39 台需要逐台点「接入监控」才会装采集器
  （会真的往目标机装 exporter，未擅自批量执行）。
- **进程采集**：监控中心弹窗只选组件、没有进程名输入，HCI/SCP 接入时只装主机采集器，
  `processExporter` 记为 `skipped`（步骤里已写明）；ACG 的 9257 是设备自带的，正常登记。
- **K8s 组件**：本机没有 kube-state-metrics 与对应安装器（生产同样没有），勾选时跳过并在步骤里说明。
- 设置页文案「OpenAPI 状态」等属于前端展示，按「不动前端」保留原样。

## 五、回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/monitor-refactor-20261205_104105/source.tar.gz   # 恢复 7 个源码文件 + 2 个测试
mysql -h127.0.0.1 -usupport -p'***' dfx_ops_console < /root/backups/monitor-refactor-20261205_104105/monitor_tables.sql
cp -a /root/backups/monitor-refactor-20261205_104105/targets/. /usr/local/prometheus/targets/   # 恢复采集目标
curl -s -X POST http://127.0.0.1:9090/-/reload
systemctl restart ops-platform-v2-test
rm -rf exporters/      # 新增目录，删除即还原
```

只停用某个环境的监控（等价页面「解除绑定」）：

```sql
UPDATE env_info SET monitor_enabled=0, monitor_enabled_at=NULL, monitor_nodes=NULL, series_estimate=NULL
 WHERE env_key='acg-10.103.243.105';
```

全部 9 个 ACG 回滚到「未接入」：`/root/backups/monitor-refactor-20261205_104105/env_info_monitor.tsv` 里有原始值。
