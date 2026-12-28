# 2026-12-28 SKE 产品独立拆分

- 时间：2026-12-28 11:35（Asia/Shanghai）
- 环境：测试环境 `/root/workspace/ops-platform-v2`（唯一可改环境）；生产 `/root/workspace/ops-platform` 只读未触碰，生产变更：无。
- 备份：`/root/backups/ske-product-split-20261228_111911/`（覆盖上传前 30 个目标文件 + `GIT_HEAD.txt` + `GIT_STATUS.txt` + `MANIFEST.sha256`；本机备份同目录：`D:\core3\_ops-refactor\_work\_remote_check\` 为上传前远端副本）。

## 改动

口径：SKE 从 `HCI&SCP` 拆出为独立产品 `ske`（名称 `SKE`），历史别名 `ske`/`ske_business` 从 `hci` 移到 `ske`；`ACG` 显示名由 `ACG&SKE` 恢复为 `ACG`；`scp`/`hci_sec` 仍归 `hci`；历史库数据不自动回迁（测试库当前无 ske/ske_business 数据）。

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 产品目录 | `Service/api_server/modules/product-codes.js` | 新增 `ske: 'SKE'` 名称与 `ske` 别名组（`ske`、`ske_business`）；`hci` 别名去掉 ske/ske_business；`acg` 名称恢复 `ACG` |
| 公共资产（已授权） | `Web_UI/common/platform-product.js` | `KNOWN_PRODUCTS` 加 `ske`，URL `platform_product=ske` 生效 |
| 公共资产（已授权重建） | `Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`Web_UI/app.html` | `npm run build` + `check_console_assets.js --write` + `stamp_asset_versions.js --write` 重新生成并盖章（`console.css?v=c019ae3a6b`、`console.js?v=aa3a56178a`、`platform-product.js?v=61f79a10d7`） |
| 前端 | `frontend/src/modules/dashboard/DashboardPage.vue` | `ProductCode` 加 `ske`；`PRODUCT_LABELS` ACG 恢复 `ACG`、新增 `SKE`；`readProductCode` 接受 `ske`；图标分支 ACG/非 ACG 分开 |
| 前端 | `frontend/src/modules/environments/EnvDrawer.vue` | ACG 环境字段显示名恢复 `ACG` |
| 前端 | `frontend/src/modules/settings/settingsModel.ts` | `SYNC_PRODUCTS` 加 `ske`；`PRODUCT_LABELS` 新增 `SKE`、ACG 恢复 `ACG`；`normalizeProductCode` scp/hci_sec→hci，ske/ske_business→ske |
| 前端 | `frontend/src/modules/pipeline/pipelineConfigModel.ts` | `PRODUCT_ALIASES` ske/ske_business→ske（不再→hci） |
| 后端 | `Service/api_server/modules/platform-upgrade/batches.js` | 升级执行器白名单加 `ske`（`['hci','scp','acg','ske']`） |
| 后端 | `Service/api_server/modules/platform-upgrade/common.js` | 旧记录产品快照 SQL：`ske`/`ske_business` → `'ske'`（原 → `'scp'`）；`scp`→`'scp'` 保留（测试环境按该口径） |
| 后端 | `Service/api_server/modules/monitor.js` | `loadLatestProcessTemplate` 支持父产品模板回退（`ske` → `scp` 进程模板），并导出供测试 |
| 后端 | `Service/api_server/modules/hardware-product.js` | 注释/T 类型口径同步（平台产品非 hci 直接返回） |
| 后端 | `Service/api_server/modules/platform-monitor/sync.js` | 注释口径（产品列表来自目录） |
| 后端 | `Service/dfx_platform/daily_report.js` | 4 处产品快照 CASE `ske`/`ske_business` → `'ske'`（原 → `'scp'`） |
| 配置 | `config/products.yaml` | ACG 的 `label` 由 `ACG&SKE` 恢复为 `ACG`（SKE 产品段原本已有，未改） |
| 文档 | `AGENTS.md`、`docs/platform-integration.md`、`docs/api/platform-upgrade.md` | 产品口径更新为 4 产品（HCI&SCP / 托管云 / ACG / SKE）与旧记录归一规则 |
| 测试 | `frontend/src/modules/settings/settingsModel.test.ts`、`frontend/src/modules/pipeline/pipelineConfigModel.test.ts`、`tests/platform-products.node.cjs`、`tests/pipeline-product.node.cjs`、`tests/resource-pool-product.node.cjs`、`tests/platform-ai-product.node.cjs`、`tests/monitor-product.node.cjs`、`tests/platform-upgrade.test.cjs`、`tests/api/issues.test.js`、`tests/api/daily-report.test.js` | 断言更新/新增：目录 4 产品、ske 与 ske_business 归 ske、HCI&SCP 只剩 hci/hci_sec/scp、升级白名单/旧记录、父产品进程模板回退、日报 SKE 归谱、问题管理仅 hci 等 |

未纳入提交：`Service/dfx_platform/pipeline.js`、`config/pipeline.yaml`（他人既有未提交改动）、`Web_UI/base-path.js` 本地临时 e2e 改动（已还原为 `/test`，不上传）。

## 验证命令与结果（本地，2026-12-28）

- 构建：`frontend` 下 `npm run build`（vue-tsc --noEmit && vite build）通过；产物 console.js 2,649.22 kB / console.css 296.46 kB。
- 盖章：`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`；`npm run test:versions`、`npm run test:assets`、`npm run test:ui-kit` 通过；`bash scripts/check_webui_anchors.sh` 全部 OK。
- 接口/文档自检：`bash docs/api/check_apis.sh` 通过（471 个代码接口、555 个文档接口、2692 用例；临时 python3 shim 见 `_ops-refactor/_work/_tmp_bin/python3`，本机仅此任务用）。
- `node --check` 全部改动的 Service/tests JS 通过。
- `node --test tests/*.node.cjs tests/*.test.cjs`：73 tests 全通过。
- `npx jest tests/api/daily-report.test.js tests/api/issues.test.js --no-coverage`：2 suites、31 tests 全通过。
- `frontend` 全量 `npx vitest run`：141 files、1988 tests 全通过。
- `npm run test:ratchet`（全量 jest）：2751/2781 通过；30 条失败均为本机 Windows 副本既有环境问题（符号链接 EPERM、`git init -b` 不支持、model-library 数据缺失等），`tests/baseline/jest-failures.txt` 为空；与本次改动无关，未改基线。
- 定向 e2e（本地 Chrome）：`npx playwright test tests/e2e/platform-product-shell.spec.js tests/e2e/dashboard-page-layout.spec.js tests/e2e/settings-schedule.spec.js tests/e2e/env-product-alert-align.spec.js --reporter=line` → 14 passed；7 failed：6 条 `settings-schedule.spec.js` 为既有 spec 自身 URL 拼错（`//#/settings`，与本改动无关），1 条 `platform-product-shell.spec.js:26` 在并行运行其它测试时超时；单独复跑 `-g "原控制台导航"` 通过（1 passed，58.4s）。
- 全量本地 e2e 未跑完：`smart-table-test-suite.spec.js` 每例 `setTimeout(180000)` 且本地缺 `/tmp/*_sample.json` fixture 预存失败（3 分钟/例），已中止；属本地环境限制，记录在案。
- 独立验收（子 agent `ske-acceptor`）：**通过（PASS）**。复核 30 个文件改动自洽、无阻断缺陷；复跑 `node --test` 73/73、jest 定向 2 suites/31 tests、vitest 141 files/1988 tests、`vue-tsc --noEmit` 0 错误、`test:assets`/`test:ui-kit`/`check_apis.sh` 通过；`test:versions` 当时唯一不匹配项为他人临时修改的 `base-path.js`（已还原为 `/test` 并复跑通过）。
- 破坏性变异验证（独立验收子 agent 执行，已还原）：① `product-codes.js:14` 把 `ske` 别名改为 `['ske']` → 根 node 测试 6 个用例变红（monitor/pipeline/platform-ai/platform-products/resource-pool），还原后 73/73 通过、sha256 一致；② `settingsModel.ts:71` 让 `ske/ske_business` 返回 `'hci'` → `settingsModel.test.ts` 1 个用例变红（`expected 'hci' to be 'ske'`），还原后 73/73 通过、sha256 一致。
- 远端测试机回归（上传 30 文件、sha256 全部与本地一致；`systemctl restart ops-platform-v2-test.service` 后）：
  - 服务 active；`/app.html` 200、`/console-assets/console.js` 200；`/api/platform-products?platform_product=ske` 200，目录返回 `hci(HCI&SCP) / hosted_cloud(托管云) / acg(ACG) / ske(SKE)`。
  - `node --test tests/*.node.cjs tests/*.test.cjs`：73/73 通过。
  - `npx jest tests/api/daily-report.test.js tests/api/issues.test.js --no-coverage`：2 suites、31 tests 通过。
  - `npx jest --no-coverage` 全量：2780/2781 通过，1 条既有失败 `tests/api/model_library_ui.test.js:52`（`expect(MODEL).toContain('/^sample|demo/i')` 与源码 `/^(?:sample|demo)/i` 不一致，本地/远端均既有，不属本次范围，未改）。

## 回滚步骤

1. 测试机还原备份文件：`cp -a /root/backups/ske-product-split-20261228_111911/. /root/workspace/ops-platform-v2/`（保留目录结构，跳过 `GIT_HEAD.txt`/`GIT_STATUS.txt`），或 `git -C /root/workspace/ops-platform-v2 checkout -- <本次改动文件>`（恢复为 HEAD 011aba4；注意会连 12-25 既有的 ACG&SKE 未提交改动一起恢复到 HEAD 版本，按需选择备份还原）。
2. 还原后核对 `cd /root/backups/... && sha256sum -c MANIFEST.sha256`（其中 `GIT_HEAD.txt`/`GIT_STATUS.txt` 仅参考）。
3. `systemctl restart ops-platform-v2-test.service`，确认 `journalctl -u ops-platform-v2-test` 无报错。
4. 本机回滚：`cd D:\core3\_ops-refactor\_work\ops-platform-v2-local && git checkout -- <本次改动文件>`（或按提交 revert 新提交）。
