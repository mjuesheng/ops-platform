# 上游合并验证与页面 chunk 回归修复

## 时间

2026-12-30 10:22 (Asia/Shanghai)

## 范围

- 合并上游 `origin/main` 至本地 `main`（自 `28dfba8` fast-forward 至 `23f57e1`，包含 `d2de026`、`61d5770`、`a657629`、`c3233a2`、`23f57e1` 五个提交）。
- 本次提交改动：
  - `frontend/vite.config.mjs`（`inlineDynamicImports: true`）
  - `frontend/src/components/LegacyWidgets.test.ts`
  - `tests/api/pipeline.test.js`
  - `tests/assembly_routes.test.js`
  - `tests/pipeline-product.node.cjs`
  - `tests/asset_hash_normalization.test.cjs`
  - `Web_UI/app.html`
  - `Web_UI/console-assets/console.js`
  - `Web_UI/console-assets/console.css`
  - `Web_UI/console-assets/.build-meta.json`
  - `Web_UI/console-assets.manifest.json`
  - `changelog/2026-12-30_102200_upstream-merge-and-chunk-fix.md`

## 备份

- 本地拉取前备份：`D:\core3\_ops-refactor\_work\backups\pipeline-pull-20261230_0920\`（`app.html`、`console-assets/`、`console-assets.manifest.json`）。
- 本地重建前备份：`D:\core3\_ops-refactor\_work\backups\c3233a2-chunkfix-20261230_1004\`（`console-assets/`、`console-assets.manifest.json`、`app.html`、`frontend/vite.config.mjs`、`LegacyWidgets.test.ts`、`pipeline.test.js`、`assembly_routes.test.js`、`pipeline-product.node.cjs`、`Web_UI/base-path.js`，附 `MANIFEST.sha256`）。
- 远端部署前备份：`/root/backups/upstream-c3233a2-20261230_1025/`（部署时生成 `MANIFEST.sha256`）。

## 改动

- 合并上游代码并逐个验证；修复三处上游测试与当前产品口径、模块拆分不一致：
  1. `tests/api/pipeline.test.js` 中 mock 路由 `/api/pipelines/:id` 定义在 `/api/pipelines/sync-builds-progress` 之前，导致后台同步进度接口被抢先匹配；调整注册顺序。
  2. `tests/pipeline-product.node.cjs` 按 HCI 与 SCP 已合并为同一产品的口径，改为断言 `alpha(HCI)` 与 `beta(SCP)` 可同批同步，跨产品限制改用独立的 `acg-p`（ACG）验证。
  3. `tests/assembly_routes.test.js` 的静态路由装配检查改为同时读取 `Service/api_server/server.js`、`module-registry.js`、`route-registry.js`，适配上游路由注册拆分。
- 修复上游 `a657629` 引入的页面 chunk 回归：`LegacyWidgets.vue` 将业务页面改为 `defineAsyncComponent(() => import(...))` 后，Vite 拆出 `Web_UI/console-assets/assets/*.js` 及 `console2.css`…`console21.css`；异步 chunk 内 `import "../console.js"` 不带 `?v=`，浏览器将其视作第二份入口模块再次执行 `main.ts`，第二次 `app.mount('#app')` 清空页面并触发 `nav.js`「找不到页面 monitor」错误。通过 `frontend/vite.config.mjs` 增加 `inlineDynamicImports: true` 恢复单包产物（仅 `console.js`、`console.css`、`.build-meta.json`），与既有 2026-11-27 异步 chunk 事故结论一致。
- 适配异步组件单测：`LegacyWidgets.test.ts` 为页面 mock 增加 `__esModule: true` 并在断言前 `flushPromises()`；新增 `tests/asset_hash_normalization.test.cjs` 中「控制台产物保持单包」回归断言。

## 验证

- `cd frontend && node D:\nvm\v24.13.0\node_modules\npm\bin\npm-cli.js run build`：`vue-tsc --noEmit` 与 `vite build` 成功；5698 modules，`console.css` 405.56 kB，`console.js` 3,113.21 kB。
- `node scripts/check_console_assets.js --write`：源码树 245 文件，`tree_sha256=ac6fe53ecc7fcb97…`，产物 3 个（`.build-meta.json`、`console.css`、`console.js`）。
- `node scripts/stamp_asset_versions.js --write`：`console.js?v=70f4784ad4`、`console.css?v=54096163c6`；`--check` 0 处需更新，通过。
- `node scripts/check_console_assets.js`：[ok] 前端产物与源码树一致。
- `node scripts/check_ui_kit.js`：通过，扫描 3 个新增/改动文件无违规。
- `bash scripts/check_webui_anchors.sh`：全部通过。
- `node scripts/check_openapi_contract.js`：通过（4 个路径）；`node scripts/check_package_scripts.js`：通过；`bash docs/api/check_apis.sh`：通过。
- `node --test tests/*.node.cjs tests/*.test.cjs`：82/82 通过；`node --test tests/asset_hash_normalization.test.cjs`：3/3 通过。
- `cd frontend && node node_modules/vitest/vitest.mjs run`：176 个测试文件、2726 个用例全部通过。
- `node scripts/check_test_baseline.js`：Jest 2776/2776 通过、138 个套件、0 失败（基线 0）。
- Playwright `tests/e2e/platform-product-shell.spec.js`（临时将本地 `Web_UI/base-path.js` 置 `BASE=''`，跑完已恢复并核对原始 `sha256=a60e31d94b8e…`）：11/11 通过（2.0m），覆盖监控中心、运维看板、模型库、环境等页面。
- 本机 `npm` 自带依赖损坏（`npm@11.19.0` minipass 报错），前端构建改用 `D:\nvm\v24.13.0\node_modules\npm\bin\npm-cli.js run build`；`npx jest` 改用 `node scripts/check_test_baseline.js`，不涉及仓库文件。

### 远端测试环境验证（2026-12-30 10:24–10:28 CST）

- 测试主机 `10.84.48.204` 部署前备份：`/root/backups/upstream-c3233a2-20261230_1025/`（`tracked-28dfba8.tar.gz`、`rollback-info.txt`、`MANIFEST.sha256`）。
- 快进上游至 `23f57e1`，合并本次提交（rebase 后提交 SHA `ecf19ee`），推送 GitHub `main` 成功（`23f57e1..ecf19ee`）。
- 执行 `node database/migrate.js --env=debug`：执行 `20261229_223500_pipeline_sync_job.sql`，1 个新迁移、172 个已跳过；`--status` 无待执行。
- `systemctl restart ops-platform-v2-test.service` → active，进程 PID `1803698`；`http://cop.sangfor.com/test/app.html`、`console.js`、`console.css` 均 200，页面引用版本 `console.js?v=70f4784ad4`、`console.css?v=54096163c6`。
- 远端护栏：`node scripts/check_console_assets.js` 通过、`node scripts/stamp_asset_versions.js --check` 通过、`bash scripts/check_webui_anchors.sh` 全部通过。
- 远端回归：`node --test tests/*.node.cjs tests/*.test.cjs` 83/83 通过（Linux 平台条件用例较 Windows 多 1 个）、`node scripts/check_test_baseline.js` 2776/2776（138 套件，0 失败）、`vitest run` 176 文件 2726 用例通过；`check_openapi_contract.js`、`check_package_scripts.js`、`check_ui_kit.js`、`bash docs/api/check_apis.sh` 全部通过。

## 生产变更

无。本次仅本地修改与测试环境部署，生产 `/root/workspace/ops-platform` 未操作。

## 回滚

- 本地：`git revert <本次提交>`，或以 `D:\core3\_ops-refactor\_work\backups\c3233a2-chunkfix-20261230_1004\` 恢复 `Web_UI/console-assets/`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`、`frontend/vite.config.mjs`、`LegacyWidgets.test.ts` 与三个测试文件；`Web_UI/base-path.js` 必须保持仓库原值 `BASE='/test'`。
- 远端：以 `/root/backups/upstream-c3233a2-20261230_1025/` 恢复部署文件并 `git reset --hard` 到合并前提交（部署前为 `28dfba8`，上游快进后为 `23f57e1`），重启 `ops-platform-v2-test.service`，核对 `/test/app.html` 200 及版本号；数据库迁移 `20261229_223500_pipeline_sync_job.sql` 如已执行，按迁移记录单独回滚。
