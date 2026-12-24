# 环境运维：生产配置与数据镜像同步到测试平台

- 时间：2026-12-24 15:25（Asia/Shanghai）
- 范围（仅数据/配置同步，无代码改动）：
  - 测试环境配置（覆盖）：`config/collect.yaml`、`config/alert.yaml`、`config/monitor.yaml`、`config/inspect.yaml`
  - 测试库 `dfx_ops_console` 镜像 15 张环境运维相关表：`env_info`（按 env_key 合并 upsert）、`env_imported_node`、`env_collect_log`、`inspection_item_types`、`inspection_items`、`inspection_result`、`inspection_log`、`testclaw_results_new`、`testclaw_anomalies`、`testclaw_anomaly_machine_snapshot`、`ops_anomaly_item`、`ops_anomaly_review`、`ops_anomaly_artifact`、`ops_anomaly_action`、`ops_anomaly_correction`
- 备份路径：`/root/backups/envops-mirror-20261224_142632/`
  - `config/`：同步前测试配置 4 份
  - `db/dfx_ops_console_envops.sql.gz`：同步前 15 张表 dump（161M）
  - `sql/`：首版镜像脚本与输出
  - `MANIFEST.sha256`
- 生产变更：无（生产库 `ops_platform` 与生产仓库只读，仅 SELECT / mysqldump）
- 改动：
  1. 同步生产环境运维配置 4 份；测试独有的 `products.yaml`（ACG 产品配置）与 `ai.yaml`（测试 `plugin_dir`）不覆盖。
  2. 测试库 `dfx_ops_console` 15 张表镜像生产 `ops_platform`；同步期间停止 `ops-platform-v2-test.service`，完成后启动。
  3. `env_info` 按 `env_key` 合并（不写 id）：共享 69 个环境覆盖生产字段、生产独有 57 个新增、测试独有 13 个 ACG 环境保留；`platform_product_code` 为空的补 `hci`。
  4. 其余 14 张表：`env_collect_log`、`inspection_item_types`、`inspection_items`、`inspection_result`、`inspection_log`、`testclaw_results_new` 用 TRUNCATE + INSERT SELECT；`testclaw_anomaly_machine_snapshot`、`ops_anomaly_item`、`ops_anomaly_review`、`ops_anomaly_artifact`、`ops_anomaly_action`、`ops_anomaly_correction` 用 `mysqldump --single-transaction --quick --complete-insert --skip-triggers` 管道导入；`testclaw_anomalies`（生产多出 `source_envs`/`product`/`merged_count` 三列）经临时库 `dfx_mirror_stage` 按公共 33 列导入。
  5. `ops_credential` 未镜像（避免覆盖测试 GitLab token 与推送脚本凭据，不属环境运维页面数据）。
  6. 副作用（用户确认接受）：测试平台 env_info 定时开关与生产一致（当前 inspect_enabled 30 / collect_enabled 50 / monitor_enabled 47 / testclaw_reliability_enabled 1），启动后按生产 cron 对生产环境自动巡检/采集；告警配置同步后可能向生产钉钉群发通知。
  - 中间过程：首版 INSERT...SELECT 直接读生产表导致生产 `testclaw_results_new` 上产生行锁、执行停滞，已 KILL 查询并改走 mysqldump 一致性快照读取（生产未写入）。
- 验证（2026-12-24 15:25）：
  - 配置 sha256 与生产一致：collect 062af4579597、alert 9d31853b032c、monitor 3f2be2e24cc5、inspect fb324cb990e1；products/ai 保持测试原值。
  - 行数（生产在同步期间仍写入，微小差异为正常）：env_info prod=126 test=140（hci 127 / acg 13）；env_imported_node 47/47；env_collect_log 8362/8384；inspection_item_types 9/9；inspection_items 36941/36996；inspection_result 8715/8726；inspection_log 177566/177583；testclaw_results_new 5470/5470；testclaw_anomalies 142879/142879；testclaw_anomaly_machine_snapshot 81251/81251；ops_anomaly_item 80714/80714；ops_anomaly_review 32680/32680；ops_anomaly_artifact 36329/36329；ops_anomaly_action 3121/3118；ops_anomaly_correction 0/0。
  - 服务 `ops-platform-v2-test.service` active；`http://127.0.0.1:18091/app.html` 200、`http://cop.sangfor.com/test/app.html` 200。
  - 接口（cookie `idtrust_user_test_sso`，HCI&SCP）：`/api/platform-products` 200、`/api/collect/env-config` 200、`/api/testclaw/env-crons` 200、`/api/ops/overview-stats` 200、`/api/envs` 200。
- 回滚：
  1. `systemctl stop ops-platform-v2-test.service`
  2. 恢复配置：`cp -a /root/backups/envops-mirror-20261224_142632/config/* /root/workspace/ops-platform-v2/config/`
  3. 恢复数据库：`TRUNCATE` 15 张表后 `gunzip -c /root/backups/envops-mirror-20261224_142632/db/dfx_ops_console_envops.sql.gz | mysql -h127.0.0.1 -usupport -pAdmin@123 dfx_ops_console`（`env_info` 需同时清除本次新增的生产独有 57 行）
  4. `systemctl start ops-platform-v2-test.service`
