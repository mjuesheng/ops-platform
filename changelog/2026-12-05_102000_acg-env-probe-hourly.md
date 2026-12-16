# ACG 环境探活改为每小时定时任务

- 时间：2026-12-05 10:20
- 范围：只动测试服务 `ops-platform-v2-test`；生产 `ops-platform-old-18080` 未触碰，生产库只做过只读查询
- 备份：`/root/backups/env-probe-20261205_094438/original.tar.gz`（6 个被改文件的原版）
- 新增文件：`config/probe.yaml`

## 一、需求

测试环境 ACG 产品下要有一个定时任务，每 1 小时把 ACG 环境探活一次。

## 二、实现

### 2.1 定时任务 `env_probe`

- 新增 `config/probe.yaml`：`enabled: true`、`cron: 0 */1 * * *`（每小时整点）。
- `config/index.js` 增加 `loadProbeConfig()` / `clearProbeConfigCache()`，并把探活配置并入
  `getScheduleConfig()` / `saveScheduleConfig()`（与采集、巡检、流水线同步、资源泄露同一套）；
  文件缺失时默认 `enabled: false`，不会凭空开始探活。
- `ops.js` 的 `checkScheduledTasks()` 把 `probe.yaml` 并进通用任务表，`executeTaskByName()`
  新增 `case 'env_probe'` → `runAcgEnvProbeTask()`。
- `runAcgEnvProbeTask()`：取 `env_info` 中 `platform_product_code='acg'` 且 `cluster_ip` 非空的
  环境，逐个调用**现有** ACG 探活函数 `env.probeAcgEnvironment()`，即与「环境管理 → 探活」按钮、
  `POST /api/environments/acg/probe` 完全同一条链路（SSH 连通性、`uname -m`、`/var/xaasos/version`、
  `kubectl get nodes`），回写 `probe_status/probe_at/probe_error/arch/product_version/node_ips/node_count`。
- 单个环境异常只打 warn、不中断整轮；整轮结束打「共 N 个，在线 x，离线 y」。串行执行，
  9 个环境实测约 65 秒，远小于 1 小时，不会叠跑。

### 2.2 设置页卡片

- 「系统设置 → 定时任务」新增「环境探活（ACG）」卡片：开关 + 每天/每周/每隔 N 小时三种执行方式，
  与其它四张卡同一套交互；保存写 `config/probe.yaml`，`saveScheduleConfig` 同步刷新内存缓存，
  **保存即生效，无需重启**。
- `GET /api/schedule/config` 返回 `env_probe`；`POST` **只在页面显式提交 `env_probe` 时才保存**，
  避免旧版 `settings.js` 缓存（不带该字段）点保存把已有关闭状态改回默认。
- `app.html` 只改一行：`pages/settings.js?v=20261201sync2 → v=20261205probe1`。

## 三、涉及文件

| 文件 | 改动 |
| --- | --- |
| `config/probe.yaml` | 新增，`env_probe` 配置 |
| `config/index.js` | `PROBE_CONFIG_FILE`、`loadProbeConfig`、`getDefaultProbeConfig`、`clearProbeConfigCache`、`getScheduleConfig`/`saveScheduleConfig` 并入、导出 |
| `Service/dfx_platform/ops.js` | `checkScheduledTasks` 合并探活配置、`executeTaskByName` 新增分支、`runAcgEnvProbeTask()`、`/api/schedule/config` GET/POST |
| `Service/dfx_platform/env.js` | 导出 `probeAcgEnvironment`（供定时任务复用，函数本体未改） |
| `Web_UI/pages/settings.js` | `TASK_NAME_MAP`、两处 `TASK_KEYS` 加 `env_probe` |
| `Web_UI/app.html` | 仅 `settings.js` 版本号一行 |
| `tests/api/ops.test.js` | config mock 补 `loadProbeConfig`；GET 断言含 `env_probe`；新增 POST `env_probe` 用例 |

## 四、验证（2026-12-05）

1. 远程 `node --check`：`config/index.js`、`ops.js`、`env.js`、`settings.js` 全部通过。
2. `GET /api/schedule/config` 返回
   `env_probe: {"enabled":true,"cron":"0 */1 * * *","description":"每小时探活 ACG 环境"}`。
3. **调度实跑**（最关键的一条）：10:00:23 调度器打「开始执行任务: env_probe」，
   9 个 ACG 环境顺序探活，10:01:28 打「定时探活完成：共 9 个，在线 7 个，离线 2 个」；
   离线的是 `200.201.11.200`、`200.201.11.235`（SSH 25s 超时，与改造前手工批量探活结果一致）。
   库里 9 条 `probe_at` 均已更新为 10:00–10:01。
4. 单元测试：`tests/api/ops.test.js -t schedule` **4 passed**（含新增的 env_probe 用例）；
   整文件 40 个用例 **5 failed / 35 passed**，与改动前基线（原文件 39 个用例 5 failed / 34 passed）
   逐条一致，失败集中在维护人解析与 CSC-Codex 下发旧用例，与本次无关。
5. 前端：`/pages/settings.js?v=20261205probe1` 已返回新版内容；用桩 DOM 跑
   `renderScheduleConfigUI()`，确认渲染出「环境探活（ACG）」卡片、开关默认勾选、
   Cron 显示 `0 */1 * * *`、描述正常。门户页面需 IDTrust 扫码登录，未在浏览器里点开核对。
6. 重启后 `systemctl is-active` = active、`/` 返回 200，启动日志「通用定时任务检查已启动」且无 ERROR。

## 五、回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/env-probe-20261205_094438/original.tar.gz   # 6 个被改文件
rm -f config/probe.yaml                                            # 新增文件要单独删
systemctl restart ops-platform-v2-test
```

只停任务不删代码：把 `config/probe.yaml` 的 `enabled` 改成 `false`，在设置页点保存（立即生效），
或重启服务。
