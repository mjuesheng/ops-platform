# 2026-11-27 15:40 监控看板「没有数据」修复：接入 ACG 数据源

## 一、现象与定位

用户切到 ACG 产品看监控看板，10 个面板全部空白。排查结论（不是页面代码问题，是数据源缺数据）：

1. 本平台 Prometheus（127.0.0.1:9090）只抓了 HCI/SCP 的 node/process exporter，**没有任何 ACG 目标**；
2. ACG 环境的进程采集器端口是 **9257**（由 ACG 控制台随 node-exporter 一起安装），
   平台代码沿用的是 9256（9254 集群 9255），所以即便有数据也查不到进程面板；
3. 参考平台 125 的 Prometheus 只监听 127.0.0.1，204 无法直连；`/prometheus/` 代理需要鉴权（401）。

## 二、改动

| 项 | 内容 |
| --- | --- |
| Prometheus 目标 | 新增 `/usr/local/prometheus/targets/node_acg_*.json`（19 个节点，9100）与 `process_acg_*.json`（9257），label `env_name=<env_key>`；`POST /-/reload` 生效 |
| 目标生成脚本 | `/tmp/gen_acg_targets.js`（从 `env_info` 的 acg 环境 `node_ips` 生成；可重复执行） |
| `config/monitor.yaml` | 新增 `process_port_by_product: { acg: 9257 }`（不写死代码） |
| `Service/api_server/modules/platform-monitor/service.js` | `processPortOf(nodePort, product)`：先读配置覆盖，再回退 9254→9255 / 9256 |
| `Service/api_server/modules/resource_leak.js` | `envMonitorInfo` 增加 `platform_product_code`，进程端口同样按配置覆盖 |
| `frontend/src/modules/monitoring/MonitoringCenter.vue` | 空态判定改为「拿到清单才判没有环境」；清单读取失败显示错误 + 重试，不再用「当前产品还没有环境」掩盖 401/失败 |
| `Web_UI/app.html` | 版本号 → `console.js?v=20261127-mon3` |

## 三、验证

- Prometheus：410 个 active target，其中 ACG 14 个（10.103.243.100/101/102/103/109 等 up；
  108/120 为设备侧不可达，与 125 一致）。
- 看板：ACG `acg-100`（env 246）cpu/mem/load/disk/net/io/tcp/conntrack 各 1~7 条序列、proc 21 条；
  `acg-105`（env 240）3 节点、proc 20 条；HCI `cluster-10.84.10.76` 仍 10 张图正常。
- 泄露检测（ACG）：`10.103.243.100` → 215 个进程、normal（修复前固定 9256 → no_data）；
  `leak-list` 出现 ACG 记录（15:33:17）。
- 类型检查/构建通过，服务 active，公网 `/test/` 200。

## 四、边界

- MySQL 进程监控在 ACG 下仍为空：`mysql_proc_monitor_target` 只有 HCI/SCP 的 7 个已部署环境，
  ACG 从未部署探针。需要时可从「批量操作 → mysql 进程监控」对 ACG 环境发起部署（会真实 SSH 安装，未擅自执行）。
- ACG 的部分节点（10.103.243.108/120）设备侧不可达，面板只显示在线节点。
- 若日后 ACG 采集改由其它 Prometheus 提供，改 `platform_monitor_configuration.prometheus_url` 即可，不必再改代码。

## 五、回滚

删除新增的 `node_acg_*.json` / `process_acg_*.json` 后 `curl -X POST http://127.0.0.1:9090/-/reload`，
并恢复 `/root/backups/mon-mig-20261127_144711/monitor.yaml.orig` 与上一版 `service.js`/`resource_leak.js`。