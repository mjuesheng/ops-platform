# 第 1 步收尾：清理环境管理分组视图死代码 + 修复过时 e2e + 补测试分支（2026-12-16）

- 时间：2026-12-16 14:55–15:25
- 备份：`/root/backups/step1-cleanup-20261216_145959/`（本轮开始前 9 个原文件 + `MANIFEST.sha256`）
- 生产环境：`/root/workspace/ops-platform` 只读、未触碰
- 服务：**未重启**（未改后端前端产物，只改了 legacy 脚本与版本号；浏览器刷新即生效）
- 独立验收：`D:\core3\_ops-refactor\_work\step1\acceptance.md`（**PASS**；critical/high/medium 0）
- 交付文档：`D:\core3\_ops-refactor\第1步收尾_20261216.md`

## 改动

### 1. `Web_UI/pages/environments.js`（删除死代码）
环境管理页早已固定列表视图（`defaultMode: 'list'` 且每次渲染强制 `switchMode('list')`），以下分组视图代码已无入口，删除：
- `envDataView` 与 `resourcePoolDataView` 的 `groupView` 配置块；
- `if (envDataView.getMode() !== 'list') envDataView.switchMode('list');` 及过时注释；
- `switchEnvViewMode`、`renderEnvGroupRow`、`renderGroupHeader`、`renderGroupStatus`、`renderResourcePoolGroupRow`、`openEnvDrawerFromGroup`；
- 顶部关于分组维度筛选的 4 行过时注释。

保留：`extractShortVersion`（列表版本列仍用）、`renderEnvActionMenuItems`（行操作菜单仍用）、`DataView` 抽象及 `Web_UI/common/data-view.js`、`group-view.js`（运维配置页仍使用分组切换）。共享 CSS 中 `.env-group-*`/`.env-pool-group-row` 规则保留（CSS 红线，已无 JS 渲染入口）。

### 2. `Web_UI/app.html`
仅 `pages/environments.js?v=c34cfbec7a` → `b2e3ef6092`（`stamp_asset_versions.js --write` 结果）。

### 3. 测试补充与修复
- `tests/platform-environment-sync.node.cjs`：新增 2 条用例（共 3 条）：
  - 产品归属变化分支：断言改 `platform_product_code` 的 SQL/参数、5 张历史表迁移 UPDATE、`product_updated:1 / history_updated:10 / reclassified` 内容和 `product_version` 未重复写；
  - 失败分支：历史表 UPDATE 抛错时回滚、`failed:1`、`synced:0`、无历史表写入。
- `tests/platform-upgrade.test.cjs`：`https.request` stub 由仅匹配 `192.0.2.1` 改为匹配 `192.0.2.*`（夹具内 ACG 环境 .1/.3 均可探测返回 200，仍在 `t.after` 恢复）。
- `tests/e2e/platform-product-shell.spec.js`：升级总览 fixture 补 `catalog/history/batches/product` 字段，避免非 ACG 分支 `overview.value?.batches.some` 抛错。
- `tests/e2e/data-view.spec.js`：重写为自托管 express fixture（不再依赖 `localhost:80`），断言环境管理 DataView 固定列表视图：`.data-view-list`/`.smart-table-scroll` 可见、`.data-view-group` 隐藏、数据行渲染、无「分组/列表」切换按钮、无 `.dg-dim-bar`。
- `tests/e2e/ops-overview-dataview.spec.js`：重写为自托管 fixture，覆盖运维页默认「运维总览」、切「运维配置」默认列表、列表↔分组切换、分组维度（使用人默认 active、加选版本仍分组）、回到列表。
- `tests/e2e/env-group-filter.spec.js`：删除（纯调试脚本，测试已移除的环境分组筛选 DOM）。
- `docs/api/check_apis.sh`：`check_module_coverage` 第二处 `grep -cE ... || echo 0` 改为 `|| true` + `${cases:-0}`。

## 验证
- `npm run test:node`：**35 tests / 35 pass / 0 fail**（此前 33/33）
- `npx jest --no-coverage`：136 suites / 2941 passed
- `cd frontend && npx vitest run`：30 files / 406 passed
- `npx vue-tsc --noEmit`：0 错误
- 护栏：`stamp_asset_versions --check`、`check_console_assets`、`check_webui_anchors --quiet`、`check_test_baseline` 全过；`bash docs/api/check_apis.sh` exit 0
- 本地真实 Chrome（`ops-platform-v2-local`，`BASE=''`）：
  - `tests/e2e/data-view.spec.js` 1 passed
  - `tests/e2e/ops-overview-dataview.spec.js` 1 passed
  - `tests/e2e/platform-product-shell.spec.js` 11 passed
- 独立验收：**PASS**；破坏性验证 2 处（历史表计数变异、服务表清单删除列）均先失败、恢复 sha 后回绿。
- 未重启服务（PID 仍 1804777）；生产未触碰。

## 回滚
```bash
B=/root/backups/step1-cleanup-20261216_145959
cd /root/workspace/ops-platform-v2
cp -a "$B/Web_UI/pages/environments.js" Web_UI/pages/environments.js
cp -a "$B/Web_UI/app.html" Web_UI/app.html
cp -a "$B/tests/platform-environment-sync.node.cjs" tests/platform-environment-sync.node.cjs
cp -a "$B/tests/platform-upgrade.test.cjs" tests/platform-upgrade.test.cjs
cp -a "$B/tests/e2e/platform-product-shell.spec.js" tests/e2e/platform-product-shell.spec.js
cp -a "$B/tests/e2e/data-view.spec.js" tests/e2e/data-view.spec.js
cp -a "$B/tests/e2e/ops-overview-dataview.spec.js" tests/e2e/ops-overview-dataview.spec.js
cp -a "$B/tests/e2e/env-group-filter.spec.js" tests/e2e/env-group-filter.spec.js
cp -a "$B/docs/api/check_apis.sh" docs/api/check_apis.sh
```
