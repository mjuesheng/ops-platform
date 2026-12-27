# 2026-12-27 清理失效的已知标注更新接口

## 范围
- 依据审查报告 D004 与用户确认“没用了就删除”，环境为测试环境 `/root/workspace/ops-platform-v2`（10.84.48.204，分支 master）。
- 基线 HEAD：`5f321c9b5f923b617fb695cc9d1812c82c30de61`（`fix(ops-console): 修复低危审查缺陷与 D004 部分清理`）。
- 删除零调用链：`frontend/src/api/monitor.ts` 的 `updateLeakKnownAnnotation`；`frontend/src/api/monitor.test.ts` 对应导入与 PUT 断言（测试名改为“已知标注增删查：POST body 含 td_id，DELETE query”）；`Service/api_server/modules/monitor.js` 的 `PUT /api/monitor/leak-known-annotations` 路由；`Service/api_server/modules/resource_leak.js` 的 `updateKnownAnnotation` 及其导出；`Web_UI/common/api.js` 同名方法。保留 GET/POST/DELETE 已知标注接口。
- 备份：`/root/backups/leak-known-cleanup-20261227_1037/`（5 个原件、MANIFEST.sha256、构建前 app.html/manifest/console.js/console.css 备份）。

## 验证
- 前端 `node node_modules/vitest/vitest.mjs run src/api/monitor.test.ts`：18 通过；`vue-tsc --noEmit` 退出码 0。
- 后端 `node node_modules/jest/bin/jest.js tests/api/monitor.test.js tests/api/sensitive_query_routes.test.js --no-coverage`：2 套件 29 通过。
- `bash docs/api/check_apis.sh`：通过（472 接口、2691 用例）。
- 前端 `npm run build`：退出码 0；console.css/console.js 哈希与构建前一致（console.css `290dbba254145019…`，console.js `f921cf3a8baeb761…`，删除的函数未被 Rollup 打包）。
- `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 更新 manifest 与 `Web_UI/app.html`（`common/api.js?v=da0d470fcc`）；`npm run test:versions`、`npm run test:assets` 通过。
- 服务重启：`systemctl restart ops-platform-v2-test.service` 后 active；127.0.0.1:18091 `GET /` 返回 200；`PUT /api/monitor/leak-known-annotations` 不再是有效路由（404）。

## 提交边界说明
- 并行未提交文件（product-codes.js、Service/dfx_platform/pipeline.js、config/products.yaml、config/pipeline.yaml、DashboardPage.vue、settingsModel.ts、Web_UI/app.html、console-assets.manifest.json、console.css、console.js）保持未触碰、未纳入本次提交；其中 app.html/manifest 因本次静态资源版本号与源码树更新仍为工作区未提交状态。
- 未 push：测试机仍无 GitLab 凭据（无 credential helper/.git-credentials/.netrc，HTTPS 无法读取用户名，`/root/.ssh` 中密钥被 GitLab 拒绝 `Permission denied (publickey,password)`）。
