# 2026-11-27 15:15 监控中心监控看板 1:1 迁移 + 诊断工具数据源打通

## 一、需求与结论

1. 参考 125:8191 的「监控中心」展示页，把监控看板 1:1 迁到本平台 `#/monitor → 监控看板`：
   环境过滤、时间窗（15 分钟 / 1 小时 / 6 小时 / 24 小时 / 7 天 / 15 天 + 日历确认）、
   刷新、跳转链接（在监控平台打开）与仪表盘。
2. 打通「诊断工具」的泄露检测与 MySQL 进程监控：实现严格沿用生产代码，
   只调整数据源与取字段（env_info 的节点/端口/凭据），覆盖 SCP（9254/9255）与 ACG。

## 二、改动范围

| 文件 | 变化 |
| --- | --- |
| `Service/api_server/modules/platform-monitor/index.js` | env 查询新增 `monitor_port/monitor_nodes/node_ips`，统一解析节点（JSON 数组/对象/逗号串）；`connections()` 透出 settings |
| `Service/api_server/modules/platform-monitor/metrics.js` | 数据源改为按节点 `instance=~"ip:port"` 选择器（节点 9100/9254、进程 9256/9255）；响应新增 `data_available` |
| `Service/api_server/modules/platform-monitor/service.js` | 看板按 env 节点查询；新增 `jump_url`（监控平台看板地址，找不到则回首页）；`overview` 返回 `console_url` 与每环境 `monitored/nodes`；`matches/alerts` 改用 `env.nodes` |
| `Service/api_server/modules/platform-monitor/client.js` | 新增 `listDashboards()`（OpenAPI dashboards 列表，供跳转链接匹配） |
| `Service/api_server/modules/platform-monitor/configuration.js` | `connections()` 返回 `settings` |
| `Service/api_server/modules/resource_leak.js` | 节点来源：硬件库为空时回退 env_info（含 JSON 数组 node_ips）；进程端口取 env_info（9254→9255，默认 9256）；`getAllPrometheusProcesses` 覆盖 9255/9256 |
| `Service/dfx_platform/mysql_monitor.js` | `getEnvAuth/getEnvNodeIps`：硬件库无记录时回退 env_info（collect_password / ssh_user / ssh_port / node_ips / monitor_nodes） |
| `Web_UI/pages/monitor.js` | 泄露检测「手动检测」下拉：无历史记录时用已接入监控的环境填充，不再卡「加载中…」 |
| `frontend/src/modules/monitoring/MonitoringCenter.vue` | 监控看板按 125 版式重写（两段工具栏、6 档时间窗、跳转链接、空态/降级/无数据提示、面板网格、采样窗口脚注）；RangeChart 改静态引入 |
| `frontend/src/modules/monitoring/types.ts` | 增 `monitored/nodes/console_url/data_available/jump_url` |
| `frontend/vite.config.mjs` | `base: '/console-assets/'` → `'./'`（子路径部署下 chunk/CSS 相对解析） |
| `Web_UI/app.html` | console 资源版本号 → `?v=20261127-mon2` |
| `Web_UI/console-assets/**` | 前端重建产物（console.js 1.38MB / gzip 423KB） |

## 三、为什么要动构建配置（关键）

- 旧 `console.js` 用 `defineAsyncComponent` 懒加载 `RangeChart`，chunk URL 基于 `base=/console-assets/`，
  在 `/test` 下解析成根路径 → 404，图表从不渲染（此前无监控数据，未暴露）。
- 把 base 改成相对路径后 chunk 能加载，但 chunk 会再次执行入口模块（console.js 无 `?v=` 的同一 URL 被当作另一个模块），
  Vue 应用二次 `mount('#app')`，把当前 legacy 页容器（含监控看板）清空 → 页面空白。
- 最终方案：RangeChart 静态引入（随主包），不再产生副作用 chunk；base 保留 `./`。
  代价：console.js 由 862KB → 1380KB（gzip +174KB），所有控制台页面首屏增大。

## 四、验证

- `npm run typecheck` 通过；`npm run build` 通过；全部改动文件 `node --check` 通过。
- API：
  - `GET /test/api/platform-monitor`（acg）：环境带 `nodes`（如 10.103.243.105 → 3 节点）、`monitored=true`、`console_url=http://10.103.243.125:8081`。
  - `GET /test/api/platform-monitor/host-dashboard/117?start&end`（hci，节点 10.84.6.2）：`data_available=true`，10 面板、265 序列。
  - `GET .../host-dashboard/127`（scp，9254 集群）：`data_available=true`，66 序列。
  - `GET .../host-dashboard/240`（acg）：面板空 + 跳转 `http://10.103.243.125:8081/grafana/d/u-58fb4a9b6a`。
  - 泄露检测：`GET /api/monitor/resource-leak-check?clusterIp=10.84.55.188&days=1` → 172 进程、normal（修复前 9256 固定端口 → no_data）；`10.84.55.160` → 184 进程、1 个泄露环境（run_type=1）。
- UI（Playwright + 截图）：监控看板 HCI 环境出 10 张图、图例/阈值正常；时间窗 6 档齐全；
  「在监控平台打开」跳转正确；ACG 环境显示「该环境在所选时间范围内没有任何主机指标」+ 对应 Grafana 看板链接；
  告警中心正常；诊断工具泄露检测 109 条历史/13 个泄露环境、MySQL 7 个目标正常。
- 回归：dashboard / environments / ops / test-suite / test-plan / personnel / ai-assistant / special-check /
  model-library / experience-library / settings / upgrades / monitor-processes / monitor 逐页挂载正常。

## 五、并发改动对齐

14:47 的死代码清理（`2026-11-27_1447_deadcode-cleanup-batch1.md`）曾改
`Service/api_server/modules/monitor.js`（hwQuery）与 `Web_UI/pages/monitor.js`（3 个 leak 变量）；
本次上传基线早于该批，已在本轮补删这 4 处，与死代码批次保持一致（node --check 通过）。

## 六、回滚

```bash
cd /root
tar -xzf /root/backups/mon-mig-20261127_144711/files.tar.gz -C /root/workspace/ops-platform-v2
cp /root/backups/mon-mig-20261127_144711/vite.config.mjs.orig /root/workspace/ops-platform-v2/frontend/vite.config.mjs
systemctl restart ops-platform-v2-test
```

备份同时含改动前 `console-assets/`、`monitor.js`、`platform-monitor/`、`resource_leak.js`、`mysql_monitor.js`、`config/*.yaml`。

## 七、边界与遗留

- 测试环境本机 Prometheus 无 ACG 采集目标，ACG 看板只能显示空态 + 跳转监控平台；需接 ACG 采集或改数据源才有数据。
- MySQL 进程监控的「部署探针」仍按环境逐个 SSH 安装（本次只补齐 ACG 的凭据/节点来源，未替用户批量部署）。
- 本次验证新增了一条手动泄露检测结果（scp 10.84.55.160，2026-11-27 15:05:37），属于功能预期数据。
- 临时验证账号（125 查看账号、204 平台会话）已在本轮清理。