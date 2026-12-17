# 环境管理页完整迁移为 Vue 模块（2026-12-17 14:45）

- 时间：2026-12-17 12:40–14:45
- 范围：新增 `frontend/src/api/environments.ts`、`frontend/src/modules/environments/**`（页面、tab、抽屉、弹窗、模型、单测）；修改 `Web_UI/app.html`（环境页块换成 `<dfx-environments-page>`、移除 `pages/environments.js` 引用与 ACG 弹窗标记、移除页内旧抽屉/汇总/批量条标记、更新 console 资产版本号）、`frontend/src/components/LegacyWidgets.vue`（注册 `dfx-environments-page`）、`frontend/src/legacy.d.ts`（环境页 window 桥接声明）、`Web_UI/pages/detail-actions.js`（挂出 `window.detailAllData`）、`Web_UI/console-assets/console.{js,css}` 与 `Web_UI/console-assets.manifest.json`（重建产物）；删除 `Web_UI/pages/environments.js`、`tests/hardware-nic-display.node.cjs`；更新 `tests/api/detail_actions.test.js`、`tests/e2e/{data-view,env-import-specific,platform-product-shell}.spec.js`
- 生产：未改动（`/root/workspace/ops-platform` 只读）
- 未改：`Web_UI/css/pages.css`（sha256 与远端一致，未改）、`Web_UI/common/nav.js`（复用 `initEnvironmentsPage/destroyEnvironmentsPage` 全局守卫，无需改动）
- 备份：`/root/backups/env-vue-20261217_144153/`（`MANIFEST.sha256` 含所有被替换/删除文件）

## 背景

环境管理页（`Web_UI/pages/environments.js`，5520 行、174 个顶层函数）是旧页面中最后一处手写 HTML 拼接的页面：DataView + SmartTable + 字符串拼接实现 4 个 tab、抽屉、资源池/ACG/升级/GC/日志服务器等弹窗，样式与交互不符合 `docs/standards/开发规范.md`（3.1 禁止拼 HTML、4.x 组件库优先，9.7 check_ui_kit 门禁）与 `注意列表.md`（表格居中、间距、页头统一）。按重构方案 v4 E' 阶段，本次将整页迁为 Vue 模块 + naive-ui 组件。

## 迁移内容

- 接口层：`frontend/src/api/environments.ts` 覆盖环境列表、监控容量、资源池（local-matched/list/update/register/unlock/delete/relations/collect/search-hci）、硬件/机房（floors/topology/server/imported-summary）、ACG（create/patch/probe）、存储列表、GC、日志服务器（batch-ops + `/api/envs/log-server`）、旧升级接口（`/api/upgrade/*` 含 XHR 上传）等全部调用，错误文案与校验顺序与旧实现一致。
- 页面：`frontend/src/modules/environments/EnvironmentsPage.vue`（页头/汇总条/数据源切换/快捷筛选/搜索/列设置/NDataTable 列表与资源池/批量条/运维动作条/抽屉/各弹窗挂载）+ `environmentsModel.ts`、`hardwareModel.ts`、`envOps.ts`、`opsTasks.ts`、`types.ts`；子组件 `EnvDrawer.vue`、`AcgOnboardModal.vue`、`StorageTab.vue`、`HardwareTab.vue`、`RoomTab.vue`、`UpgradeModal.vue`、`GcModal.vue`、`LogServerModal.vue`、`ResourceDetailModal.vue`、`UpdateResourcePoolModal.vue`、`RegisterResourcePoolModal.vue`、`ResourceRelationsModal.vue`、`EnvDialog.vue`。
- 全局桥接（保留外部依赖）：`window.initEnvironmentsPage/destroyEnvironmentsPage`（nav.js 守卫）、`window.loadEnvData`（ops.js 导入/同步后刷新）、`window.showUpgradeModal`（升级页「原单环境升级」）、`window.goMonitorProcesses`、`window.nicModelLabel`；导入/采集配置弹窗仍由 ops.js 提供（`window.openImportModal/openCollectModal`）。
- 删除旧实现：`Web_UI/pages/environments.js`（`Web_UI/app.html` 已移除引用，`scripts/check_webui_anchors.sh` 锚点 `#page-environments` 保留）；删除直接 vm 读取旧 JS 的 `tests/hardware-nic-display.node.cjs`，等效行为由 vitest（hardwareModel/HardwareTab/RoomTab）覆盖。
- 测试：新增 vitest（`EnvironmentsPage`、`EnvDrawer`、`AcgOnboardModal`、`StorageTab`、`HardwareTab`、`RoomTab`、`UpgradeModal`、`GcModal`、`LogServerModal`、`ResourceDetailModal`、`UpdateResourcePoolModal`、`RegisterResourcePoolModal`、`ResourceRelationsModal`、`hardwareModel`）；`tests/api/detail_actions.test.js` 补 `window.detailAllData` 断言；e2e `data-view`、`env-import-specific`、`platform-product-shell` 按新 DOM 更新断言（保留行为断言：固定列表视图、导入/同步、机房设备弹窗、行内升级跳转、抽屉节点过滤与焦点归还、envIp 深链）。

## 验证

- 本地：`vue-tsc` 0；`vitest` **52 文件 / 719 通过**；`npm run test:node` **45/45**；`jest tests/api/detail_actions.test.js` **21/21**；e2e `data-view`+`env-import-specific`+`platform-product-shell` **13 passed**，其余标准 5 spec **7 passed**；`npm run test:versions`、`test:assets`、`check_webui_anchors.sh` 通过；本地真实 Chrome 截图（1440×900 与 390×844，列表/菜单/抽屉/资源池/存储/硬件配件/机房/设备弹窗/ACG/ACG 弹窗）console 无报错。
- 远端：见部署后验证记录（check_ui_kit、check:stage0、anchors、check_apis、服务重启与页面验证）。

## 回滚

把备份目录中的文件按原路径还原（含删除 `frontend/src/modules/environments/`、`frontend/src/api/environments.ts`，恢复 `Web_UI/pages/environments.js`、`tests/hardware-nic-display.node.cjs`、旧 `Web_UI/app.html`/`console-assets`），重新 `systemctl restart ops-platform-v2-test.service`。

