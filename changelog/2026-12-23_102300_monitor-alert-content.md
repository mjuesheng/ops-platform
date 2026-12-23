# 2026-12-23 10:23 监控告警摘要两位小数与进程 CPU 使用率超 100% 修正

## 时间
2026-12-23 10:23

## 范围（文件）
- `Service/api_server/modules/platform-monitor/alert-rules.js`：7 条含 `$value` 的告警 summary 改为 `{{ printf "%.2f" $value }}` 两位小数；`process_cpu_high` 的 `description` / `expr` / `summary` 改为「单个进程 CPU 使用率（占所在主机总 CPU）持续超过阈值」，PromQL 按所在主机总逻辑 CPU 归一（`sum by (instance, groupname, nodename)(rate(namedprocess_namegroup_cpu_seconds_total[5m])) * 100 / on(nodename) group_left count by(nodename)(node_cpu_seconds_total{mode="idle"}) > ${t}`），阈值区间 1~100% 与默认 80 不变
- `tests/platform-monitor-alert-rules.node.cjs`：补 `process_cpu_high` 表达式与 summary 断言、遍历校验所有含 `$value` 的 summary 使用 `printf "%.2f" $value`
- `docs/api/monitor.md`：15.6 节补充两位小数口径、进程 CPU 归一说明、缺 `node_exporter` 主机不产生该告警的说明
- 远端 `/usr/local/prometheus/rules/ops-platform.yml`：按数据库 `platform_monitor_alert_rule` 覆盖状态重新渲染（node_down 仍停用，8 条启用）
- 本地 `D:\core3\_ops-refactor\_work\ops-platform-v2-local\changelog\2026-12-23_102300_monitor-alert-content.md`

## 备份路径
- 远端：`/root/backups/monitor-alert-content-20261223_101744/`（`MANIFEST.sha256` + repo 3 文件 + `ops-platform.yml` + `prometheus.yml`）
- 本地：`D:\core3\_ops-refactor\_work\backup-monitor-alert-content-local-20261223_101728\`（3 个原文件）

## 生产变更
无代码/服务生产变更（只改测试环境 `/root/workspace/ops-platform-v2` 与测试机 Prometheus 规则文件；生产仓库 `/root/workspace/ops-platform` 未改动）。测试机 Prometheus 规则文件已热加载，若生产共用该 Prometheus 则告警文本同步生效，原规则文件已备份可回滚。

## 改动
1. 告警摘要数值精度：所有使用 `{{ $value }}` 的告警（主机 CPU/内存/磁盘/负载/磁盘 IO、进程 CPU/内存）改为 `{{ printf "%.2f" $value }}`，界面展示到小数点后两位。
2. 进程 CPU 使用率超 100% 根因：`namedprocess_namegroup_cpu_seconds_total` 本身是进程各核 CPU 时间速率之和（单核 100% = 1 核），直接乘 100 后在多核主机上可超过 100%（此前观测到 210 条 process_cpu_high 告警远超 100%）。改为按该进程所在主机总逻辑 CPU 数归一：`rate(...) * 100 / on(nodename) count by(nodename)(node_cpu_seconds_total{mode="idle"})`，结果 0~100%；阈值语义同步改为占主机总 CPU 百分比，默认 80 不变；主机面板中的 `proc_cpu` 单核速率未改（不在本次告警内容范围）。
3. 规则文件刷新：启动后的测试服务不自动重写 `ops-platform.yml`，本次用临时脚本读取数据库覆盖状态重新渲染规则文件（保留 node_down enabled=0 等覆盖），`promtool check rules` 通过后覆盖并调用 `POST http://localhost:9090/-/reload`（200）。
4. 缺 `node_exporter` 主机的影响已核实并在文档说明：5 台只有进程采集没有主机采集的主机不再产生 `process_cpu_high` 告警（归一所需主机 CPU 数缺失），其余进程告警不受影响。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `node --check Service/api_server/modules/platform-monitor/alert-rules.js` → 通过
  - `node --test tests/platform-monitor-alert-rules.node.cjs` → 5 passed / 0 failed
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`，node v24）：
  - `node --check Service/api_server/modules/platform-monitor/alert-rules.js` → 通过
  - `/usr/local/nodejs/bin/node --test tests/platform-monitor-alert-rules.node.cjs` → 5 passed / 0 failed
  - 上传后 sha256 与本地一致：alert-rules.js `376282698841357b…`、platform-monitor-alert-rules.node.cjs `d625e565707f7047…`、docs/api/monitor.md `af95a198d535807a…`
  - `/usr/local/bin/promtool check rules /tmp/ops-platform.new.yml` → `SUCCESS: 8 rules found`
  - `systemctl restart ops-platform-v2-test.service` → active；`curl http://cop.sangfor.com/test/app.html` → 200
  - 热加载后查询 `http://localhost:9090/api/v1/alerts`：共 765 条告警，`process_cpu_high` 0 条；无未格式化 `$value` 摘要；无使用率 >100% 的摘要；样例：`主机内存使用率过高：10.84.8.4:9100 当前 92.40%（阈值 90%）`、`5 分钟负载 2.38 核（阈值 2 核）`、`进程内存占用过高：… timeout 当前 21607.83 MB（阈值 2048 MB）`

## 回滚步骤
- 代码/文档：用 `/root/backups/monitor-alert-content-20261223_101744/repo/` 内文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，或 `git revert` 本次提交，执行 `systemctl restart ops-platform-v2-test.service`。
- 规则文件：恢复备份中的 `/root/backups/monitor-alert-content-20261223_101744/ops-platform.yml` 到 `/usr/local/prometheus/rules/ops-platform.yml`，执行 `curl -X POST http://localhost:9090/-/reload`，并检查 `http://localhost:9090/api/v1/rules`。
