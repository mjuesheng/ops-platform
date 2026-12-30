# 隐藏页面首屏挂载残留修复（隐藏详情页 SmartTable 报错 / 设置页 412 控制台错误）

- 时间：2026-12-30 18:42
- 环境：测试环境 `/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test.service`，`http://cop.sangfor.com/test/`）；生产未变更
- 备份：远端 `/root/backups/hidden-mount-fixes-20261230_184500/`（改动前源码、`Web_UI/app.html`、`Web_UI/console-assets`；`PRE_MANIFEST.sha256` + `MANIFEST.sha256`）

## 改动

1. 隐藏详情页 SmartTable 报错节点：`#page-cache` 内未激活的详情页也渲染 `<dfx-smart-table>`，SmartTable 8 秒等不到 `options.columns` 就把「表格配置未就绪：页面没有给 dfx-smart-table 设置 options.columns」写进 DOM。
   - `frontend/src/modules/testclaw-detail/TestclawDetailPage.vue`：新增响应式 `tableMounted`，模板改为 `<dfx-smart-table v-if="tableMounted" ref="tableHost">`；`activate()` 置 true，`deactivate()` / `onBeforeUnmount` 置 false。隐藏与停用时不再挂载 SmartTable，激活后挂载并在取数前就绪。
   - 新增 `frontend/src/modules/testclaw-detail/TestclawDetailPage.test.ts`（1 条）：缓存中未挂载 → 激活后挂载 → 停用后移除。
2. 页面 412 控制台错误：设置页在 `#page-cache` 中隐藏时 `SettingsPage` 不激活，但子组件 `CscPanel` 在 `onMounted` 直接 `agents.load()`，触发 `/api/workspace-agents/1/skills/debug` → 412 `WORKSPACE_NOT_READY`。
   - `frontend/src/modules/settings/CscPanel.vue`：改为监听 `settings-activate` 事件后再加载；与 `SettingsPage` 一致的判断（`#page-settings` 不在 `#page-cache` 时立即加载）；`onBeforeUnmount` 移除监听。
   - `frontend/src/modules/settings/CscPanel.test.ts`：新增「页面缓存中挂载时不加载、收到 settings-activate 后才加载」用例（6 条）。
3. 产物重建：`Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`.build-meta.json`、`app.html` 版本号（本地产物回传，`base-path.js` 未动）。

## 验证命令与结果

- `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit`：通过。
- `node node_modules/vitest/vitest.mjs run src/modules/testclaw-detail/TestclawDetailPage.test.ts src/modules/settings/CscPanel.test.ts`：7 passed。
- `node node_modules/vite/bin/vite.js build --configLoader native`：成功（console.js 3,113.62 kB / gzip 959.73 kB，console.css 405.64 kB）。
- `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`stamp_asset_versions.js --check`、`check_console_assets.js`：通过。
- `node scripts/check_ui_kit.js`：通过。
- `npx（node CLI）playwright test tests/e2e/testclaw-detail-page.spec.js`（本地 Chrome，临时根路径 fixture）：7 passed。
- 测试环境部署后真实浏览器复验（`probe_boot_calls.cjs`）：首屏无 412、无隐藏 `表格配置未就绪` 报错节点。

## 回滚步骤

1. 恢复备份：`cp -a /root/backups/hidden-mount-fixes-20261230_184500/. /root/workspace/ops-platform-v2/`（或 `git revert <本次提交>`）。
2. `systemctl restart ops-platform-v2-test.service`。
