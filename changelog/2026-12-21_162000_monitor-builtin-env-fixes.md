# 2026-12-21 16:20 监控中心内置化与产品适配 + 环境页编辑抽屉/垃圾处理后台挂起

## 时间

2026-12-21 16:20（Asia/Shanghai）

## 范围（文件）

- 需求 1（环境详情点「编辑环境」先收起抽屉再弹出编辑弹窗）：
  - 修改 `frontend/src/modules/environments/EnvironmentsPage.vue`（`openAcgEdit` 先 `closeDrawer()` 再 `nextTick` 打开 `AcgOnboardModal`）
  - 修改 `frontend/src/modules/environments/EnvironmentsPage.test.ts`（新增用例「环境详情点击编辑先收起抽屉，再打开编辑弹窗」）
- 需求 2（HCI「存储垃圾处理」开始扫描后支持后台挂起，操作列显示状态）：
  - 新增 `frontend/src/modules/environments/gcTasks.ts`、`gcTasks.test.ts`（模块级 GC 轮询管理：`gcProgressStates`、`startGcPolling`、`stopGcPolling`、`stopAllGcPolling`、`resumeGcPollingForCurrentProduct`，2s 间隔调用 `fetchGcStatus` 并同步 `envOps` 任务）
  - 修改 `frontend/src/modules/environments/GcModal.vue`（进度阶段按钮改「后台挂起」`#gc-suspend-btn`，关闭仅 `emit('close')` 不停止轮询；打开时优先复用运行中任务进度）
  - 修改 `frontend/src/modules/environments/GcModal.test.ts`（更新挂起/重开/卸载后轮询断言）
  - 修改 `frontend/src/modules/environments/EnvironmentsPage.vue`（操作列渲染 GC 状态按钮 `.env-gc-status-btn`「处理中 done/total」点击重开进度；HCI 列表 `actions` 列 80→130、`scrollX` 1404→1454；`activate` 恢复当前产品 GC 轮询、`deactivate` 停止）
  - 修改 `frontend/src/modules/environments/envOps.ts`（`envOpsSyncGc` 按已完成/失败项数统计 done）
  - 修改 `frontend/src/modules/environments/EnvironmentsPage.test.ts`（列宽断言 + 新增运行中 GC 状态按钮、进入/失活轮询恢复用例）
  - 新增 `tests/e2e/env-drawer-edit-gc.spec.js`（抽屉编辑先收再弹 + GC 后台挂起/操作列状态 2 用例）
- 需求 3（监控中心参考生产内置化，部署阶段同时部署监控与采集组件；支持进程/主机/K8s 集群监控；环境接入部署 agent 到目的主机；所有产品适配内存泄露、MySQL 进程、存储容量、网卡诊断）：
  - 修改 `Service/api_server/modules/monitor.js`：新增 `exporterPortsOfEnv`（按 `platform_product_code` 取产品 exporter 端口，替换 9256/9100 硬编码），`extractGroups` 按 env_info 产品编码分组（ACG 不再归 HCI），`queryProcessStats`/`queryDataAnomalies`/`status`/overview 接口/`leak-list` 全部按产品端口与产品归属；`installNode` 增加 `options.install_node`/`install_process` 组件控制；新增 `loadLatestProcessTemplate`；`enableEnvMonitoring` 改为按组件计划（`planEnable`）安装：HCI/SCP 按模板 essential 进程过滤后 SSH 安装主机+进程采集器，ACG 有 `collect_password` 时 SSH 安装、无口令时只探测设备自带 9100/9257 写 targets；K8s 组件按集群节点部署主机+进程采集器（与生产 Prometheus 方案一致）
  - 新增 `Service/api_server/modules/platform-monitor/component-plan.js`（`normalizeComponents`、`planEnable`，node/process/k8s 组件语义与步骤文案）
  - 修改 `Service/api_server/modules/platform-monitor/service.js`：`start` 中首次接入的 `collect_password` 在 `enable` 前注入 `env`，成功后 `saveCredential`
  - 修改 `Service/api_server/modules/resource_leak.js`：`resolveProcessPortForNode` 按节点所属产品解析进程采集器端口，`getNodeProcessCount` 默认端口按节点产品解析
  - 新增 `scripts/deploy_monitor_stack.sh`（幂等部署本机 node_exporter/process_exporter/Prometheus/Grafana，写与生产一致的 `prometheus.yml` file_sd 配置、process-exporter 配置与 systemd 单元；已有配置默认保留）
  - 修改 `DEPLOY.md`（新增 3.5 部署监控与采集组件）、`docs/api/monitor.md`（onboard/components/K8s/产品端口口径与 15.5 部署步骤）
  - 新增 `tests/monitor-product.node.cjs`（产品端口/分组/组件计划/节点进程端口解析 10 用例）
- 重建 `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`；`Web_UI/app.html` 版本号 `console.js?v=24a84867eb`、`console.css?v=ff3f360a24`（`base-path.js?v=a60e31d94b` 未改）

## 备份路径

`/root/backups/monitor-builtin-20261221_1617/`（含 `MANIFEST.md5`；备份改动前的 `Service/api_server/modules/monitor.js`、`resource_leak.js`、`platform-monitor/service.js`、`DEPLOY.md`、`docs/api/monitor.md`、5 个环境模块前端文件、`Web_UI/app.html`、`console-assets/console.js`、`console.css`、`console-assets.manifest.json`）

## 生产变更

无。仅测试环境 `/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test.service`）。生产 `/root/workspace/ops-platform` 未触碰。

## 改动

1. 环境管理：`EnvDrawer` 的「编辑环境」触发 `edit` → `EnvironmentsPage.openAcgEdit` 先 `closeDrawer()`（抽屉开始收起），再 `nextTick` 打开 `AcgOnboardModal`（编辑模式），避免抽屉与编辑弹窗叠加。
2. 存储垃圾处理：GC 轮询从 `GcModal` 组件内移到模块级 `gcTasks.ts`（`gcProgressStates` + poller Map）。弹窗「后台挂起」只关闭弹窗，轮询继续并在 `envOpsTasks`/localStorage 持续记录进度；环境列表操作列在行内显示 `.env-gc-status-btn`「处理中 done/total」（带加载图标、aria-label/title），点击通过 `openOpsTask` 重开 `GcModal` 并恢复进度阶段；进入环境管理页自动恢复当前产品运行中的 GC 轮询，离开页面停止。`envOpsSyncGc` 的 done 改为按 items 中已完成/失败项数统计、失败项按 `error`/`step` 判定。
3. 监控中心内置化：
   - 后端产品适配：所有监控诊断总览（进程/节点/存储/网卡）与 `status`、`queryDataAnomalies`、`leak-list`、`node-process-count` 按产品 `exporter_ports`（HCI 9100/9256、SCP 9254/9255、ACG 9100/9257）取端口，不再硬编码 9256/9100；`extractGroups` 与泄露检测产品归属按 `platform_product_code`，ACG 不再被归入 HCI。
   - 环境接入部署 agent：`enableEnvMonitoring` 按勾选的 `node`/`process`/`k8s` 组件执行（`planEnable`）。HCI/SCP 通过 SSH 安装 node_exporter 与 process_exporter，进程列表取产品最新进程模板 essential 清单并经 `listRunningProcesses` 过滤；ACG 若登记了 `collect_password` 则 SSH 安装主机与进程采集器，否则只探测设备自带 9100/9257 并写 targets；K8s 组件在集群节点部署主机+进程采集器（不引入 kube-state-metrics，与生产 Prometheus 采集口径一致）。`service.js` 首次接入的口令先注入 `env` 再 `enable`，成功后保存。
   - 部署阶段：新增 `scripts/deploy_monitor_stack.sh`，安装并启动 node_exporter（`/usr/local/bin/node_exporter`）、process-exporter（`/usr/local/bin/process-exporter`）、Prometheus、Grafana（存在二进制时），生成与生产一致的 `prometheus.yml`（node/process file_sd）与 process-exporter 配置，systemd 单元沿用部署约定名称（`node_exporter.service`、`process-exporter.service`、`prometheus.service`、`grafana-server.service`），幂等可重复执行；`DEPLOY.md` 3.5 与 `docs/api/monitor.md` 15.5 记录部署步骤。
4. 前端资源重建：`cd frontend && npm run build` 后 `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`，产物版本号与源码树指纹一致。

## 验证命令与结果

- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `cd frontend && npx vue-tsc --noEmit`：0 错误
  - `cd frontend && npx vitest run src/modules/environments --testTimeout=30000`：16 文件 / 222 用例通过
  - `npm run test:node`：55/55 通过；`node --test tests/monitor-product.node.cjs`：10/10 通过
  - `npx jest tests/api/monitor.test.js tests/api/mysql_monitor.test.js`：2 套件 / 46 用例通过
  - `node --check` 修改后 JS 全部通过；`npm run test:versions`、`npm run test:assets` 通过
  - e2e：`npx playwright test tests/e2e/env-drawer-edit-gc.spec.js --reporter=line`：2 passed
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`）：
  - `bash -n scripts/deploy_monitor_stack.sh`：通过；`OPS_MONITOR_START=0 bash scripts/deploy_monitor_stack.sh`：本机二进制一致、已有配置全部保留、未发现 `config/monitor.json` 跳过 Grafana 仪表板同步（幂等）
  - `node --check` 4 个后端 JS 通过；`node --test tests/monitor-product.node.cjs`：10 passed
  - `npm run test:node`：55 passed；`npx jest tests/api/monitor.test.js tests/api/mysql_monitor.test.js --runInBand`：46 passed
  - `npm run test:versions`：版本号全部与文件内容一致；`npm run test:assets`：`[ok] 前端产物与源码树一致`；`bash scripts/check_webui_anchors.sh`：全部通过
  - `cd frontend && npx vue-tsc --noEmit`：0 错误；`npx vitest run src/modules/environments --testTimeout=30000`：16 文件 / 222 用例通过
  - `npm run check:stage0`：通过（versions/assets/ratchet jest 2959/2959 通过、ui-kit 扫描 9 个改动文件无违规）

## 回滚步骤

1. 恢复备份目录 `/root/backups/monitor-builtin-20261221_1617/files/` 中的文件到远端仓库对应路径（`Service/api_server/modules/monitor.js`、`resource_leak.js`、`platform-monitor/service.js`、`DEPLOY.md`、`docs/api/monitor.md`、`frontend/src/modules/environments/` 下 5 个文件、`Web_UI/app.html`、`Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`），并删除本次新增的 `frontend/src/modules/environments/gcTasks.ts`、`gcTasks.test.ts`、`scripts/deploy_monitor_stack.sh`、`Service/api_server/modules/platform-monitor/component-plan.js`、`tests/monitor-product.node.cjs`、`tests/e2e/env-drawer-edit-gc.spec.js` 与本 changelog。
2. `cd /root/workspace/ops-platform-v2 && node scripts/stamp_asset_versions.js --write && npm run test:versions && npm run test:assets && bash scripts/check_webui_anchors.sh`。
3. `systemctl restart ops-platform-v2-test.service`，确认 `/app.html` 引用恢复后的 `console.js?v=`/`console.css?v=` 版本号。
