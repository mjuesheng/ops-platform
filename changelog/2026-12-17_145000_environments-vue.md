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
- 远端（10.84.48.204 `/root/workspace/ops-platform-v2`）：`test:versions` 通过、`test:assets` 通过、`check:stage0` 通过（`test:ratchet` jest **138 套件 / 2934 用例全部通过**）、`check_ui_kit` 39 文件 0 违规、`check_webui_anchors.sh --quiet` 0、`docs/api/check_apis.sh` 完成、`test:node` 45/45、`vue-tsc` 0、`vitest` 52 文件/719 通过；`systemctl restart ops-platform-v2-test.service` 后服务 active（端口 18091），`/test/` 页面 200 且含 `<dfx-environments-page>`、新版本 console 资产、无 `pages/environments.js`。
- 提交/推送：`ff4afaf feat(environments): 环境管理页完整迁移为 Vue 模块并接入组件库`（48 files，+19149/−6535），已推送 `origin/master`。
- 独立子 agent 验收（只读远端 + 本地破坏性变异）：确认远端提交/文件/锚点/门禁、sha 核对（12/13 一致，`app.html` 仅第 8 行 `base-path.js?v=` 因本地 `base-path.js` 有意不同而不同）、变异 B（抽屉 `aria-label`）与变异 C（同步结果文案）均被单测捕获；指出测试缺口——状态徽标类映射 `envStatusClass` 无断言（medium）、`unregisterGlobals` 对 3 个桥接无条件清空（low）、`ResourceDetailModal` 降级复制 textarea 未 `finally` 清理（nit）。

## 验收后修复（并入本次 changelog）

- `EnvironmentsPage.test.ts`：补状态徽标样式断言（`.st.idle`/`.st.running`/`.st.error` 对应 空闲/使用中/异常），新增用例「状态列按环境状态渲染对应徽标样式（使用中/空闲/异常）」；变异 `envStatusClass('使用中')` → `idle` 已可被 2 个用例捕获（验证后还原，sha 一致）。
- `EnvironmentsPage.vue`：`registerGlobals/unregisterGlobals` 改为具名包装函数 + 身份判断，避免多实例/重挂时旧实例卸载误清 `refreshEnvironmentsPage/goMonitorProcesses/nicModelLabel/showUpgradeModal`。
- `ResourceDetailModal.vue`：`copyJson` 降级复制把 `select/execCommand/removeChild` 包进 `try/finally`，异常时不会残留隐藏 textarea。

## 回滚

把备份目录中的文件按原路径还原（含删除 `frontend/src/modules/environments/`、`frontend/src/api/environments.ts`，恢复 `Web_UI/pages/environments.js`、`tests/hardware-nic-display.node.cjs`、旧 `Web_UI/app.html`/`console-assets`），重新 `systemctl restart ops-platform-v2-test.service`。


## 交互优化（2026-12-17 16:05，同日并入）

- 环境列左对齐：`EnvironmentsPage.vue` 环境列 `align/titleAlign` 改为 `left` 并加 `env-col-identity` 类，样式 `.env-list-identity` 左对齐；其余列保持居中（注意列表第 2 条）。
- 批量删除重设计：批量条移至工具栏与表格之间（`.env-batch-bar`：左侧「已选 N 个环境」+ 保留说明，右侧「取消选择 / 批量删除」按钮，带 `#env-batch-clear-btn`；选中行 `.env-row-selected` 高亮）；移除旧的空 `<h2 id="env-list-title">` 与 `.env-list-heading` 包裹。
- 确认/提示交互统一为 naive-ui `useDialog().warning` + `useMessage()`：单条删除、批量删除、停用监控、释放/删除资源池改为两段式确认弹窗（`env-confirm-body` 全局样式），不再使用 `window.confirm/alert/showToast`；操作结果统一 `message.success/warning/error/info`。
- 报错/同步提示改为 `NAlert`：`#env-sync-info-result`（success/warning/error + 可关闭）、`#env-load-error`（错误标题 + 重试按钮）、`#env-pool-error`；`openOpsTask` 非 gc 任务改用 `dialog.info`。
- 测试：`EnvironmentsPage.test.ts` 扩至 **26 用例**（新增左对齐、取消确认、取消选择、选中行样式、同步提示关闭、资源池失败重试等），mock `naive-ui` 的 `useMessage/useDialog`；vitest 全量 **52 文件 / 726 通过**。
- 验证：本地 `vue-tsc` 0、e2e 3 spec 13 passed、真实 Chrome 截图（`_work/env-accept2/01–08`，含 390 窄屏）console 无报错；远端 `check_ui_kit` 0 违规、`check:stage0` 通过（jest 2934/2934）、`check_webui_anchors.sh --quiet` 0、`vitest` 52/726、`test:node` 通过。
- 备份：`/root/backups/env-style-20261217_1610/`（`MANIFEST.sha256` 含被替换的 6 个文件）；改动文件：`EnvironmentsPage.vue`、`EnvironmentsPage.test.ts`、`Web_UI/console-assets/console.{js,css}`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（仅 `?v=` 版本号）。

## 验收后补强（2026-12-17 16:45，同日并入）

- 补齐独立验收指出的测试缺口：`EnvironmentsPage.test.ts` 新增 2 个用例——「资源池释放资源与删除资源使用确认弹窗（删除为两段式确认）」（覆盖 `unlockPool`/`deletePool`/`runDeletePoolConfirm`/`runDeletePool`：确认弹窗标题/文案/危险按钮、dry-run 调用 `(id, true)`、二次确认后调用 `(id, false)`、成功提示）与「运维动作条非 gc 任务点击打开 dialog.info 详情」（覆盖 `openOpsTask` 非 gc 分支：标题、目标/状态/时间、消息文案、`知道了` 按钮）。`EnvironmentsPage.test.ts` 共 28 用例。
- 文案修正：`environmentsModel.ts` 的 `batchRemoveConfirmText` 产品前缀缺空格（旧实现遗留），改为「确认批量删除选中的 2 个 HCI 环境吗？」，测试断言同步更新。
- 验证：本地 `vue-tsc` 0、`EnvironmentsPage.test.ts` 28 通过、重建后 `console.js` sha `f6d09262b3`；远端 `vitest` 52 文件 / **728 通过**、`check:stage0` 通过（`test:ratchet` jest 2934/2934，`test:ui-kit` 扫描 4 文件 0 违规）、`check_webui_anchors.sh --quiet` 0、`test:node` 45/45、`vue-tsc` 0；`systemctl restart ops-platform-v2-test.service` 后 active（MainPID 1458081），`/test/app.html` 200 且引用 `console.js?v=f6d09262b3`。
- 备份：`/root/backups/env-style-20261217_1648/`（`MANIFEST.sha256` 含被替换的 `environmentsModel.ts`、`EnvironmentsPage.test.ts`、`console-assets/console.js`、`console-assets.manifest.json`、`Web_UI/app.html`）；`console.css` 本次未变化。回滚：按备份路径还原上述文件后重启 `ops-platform-v2-test.service`。
## 主题打磨与暗色适配（2026-12-17 18:20，同日并入）

用户反馈（m05306）：「SSH接入的弹出框，样式重新优化，暗色下输入框看不到边框，也没有对齐。检视下所有的改动，浅色和暗色主体是否都正常」

### 改动

1. **ACG 接入/编辑弹窗重设计**（`AcgOnboardModal.vue`）：表单从旧的两列扁平布局改为三节分组（连接信息 / XASSOS 平台 / 环境信息），每节「标题 + 网格」结构；网格列数 3 列（≤760px 2 列、≤520px 1 列）；必填星号与标签固定宽度对齐；弹窗宽度 `min(720px, calc(100vw - 32px))`；所有新增样式走 `var(--...)` 令牌。
2. **暗色输入框边框不可见**：naive-ui 暗色主题下 `.n-input` / `.n-base-selection` 的默认边框为透明（`1px solid #0000`），与 `--surface-solid` 同底色时看不到。在 `EnvironmentsPage.vue` 末尾新增非 scoped `<style>` 块，仅在 `#page-environments` 与 `.env-dialog` 作用域内覆盖 naive-ui 变量：
   - `--n-border: 1px solid var(--input-border)`、`--n-border-hover: 1px solid var(--input-border-hover)`、`--n-border-focus/--n-border-active: 1px solid var(--primary)`、`--n-border-disabled: 1px solid var(--input-border)`；亮色/暗色各自从 `--input-border*` 令牌取色，切换主题即时生效；
   - `:root:not([data-theme='light'])` 下把控件底色设为 `var(--surface-2)`，使暗色输入框与弹窗/页面背景有可分辨层次。
3. **抽屉关闭按钮**（`EnvDrawer.vue`）：原 `NButton quaternary circle size="small"` 内图标被压成 4px 宽（暗/浅色下几乎不可见、难以点击）。改为原生 `<button type="button" class="env-drawer-close" aria-label="关闭"><X :size="16" /></button>`，28×28 居中、hover/focus 走令牌样式。
4. **4 组合全量截图检查**（暗/浅 × HCI/ACG，本地真实 Chrome 51 张 + DOM 探针）：列表、行菜单、批量条与确认弹窗、抽屉、存储、硬件配件、机房/设备弹窗、资源池（列表/关联/更新/详情/注册）、GC（选择/进度）、日志服务器、升级弹窗、同步信息结果均正常；ACG 状态列红色徽标与旧实现一致（保留 parity）。
5. **测试**：`EnvDrawer.test.ts` 关闭按钮用例补充断言原生 button + `env-drawer-close` 类 + 内含 svg；`AcgOnboardModal.test.ts` 默认表单用例补充断言三节标题依次为 连接信息 / XASSOS 平台 / 环境信息 且每节含 `.acg-grid`；新增 e2e `tests/e2e/env-acg-modal.spec.js`（ACG 弹窗三节三列对齐与 600/480 宽度自适应、暗/浅色输入框边框可见且颜色随令牌变化、抽屉关闭按钮 28×28 与 16×16 图标并可关闭）。

### 验证（远端 10.84.48.204 `/root/workspace/ops-platform-v2`，2026-12-17 18:18–18:20）

- `frontend/npx vue-tsc --noEmit` exit 0；`frontend/npx vitest run --testTimeout=30000` 52 文件 / **728 通过**。
- `npm run check:stage0`：`test:versions` 一致（36 个资源引用）、`test:assets` ok、`test:ratchet` jest **2934/2934 通过（138 套件）**、`test:ui-kit` 扫描 7 个改动文件 0 违规。
- `bash scripts/check_webui_anchors.sh --quiet` exit 0；`bash docs/api/check_apis.sh` 自检通过；`npm run test:node` 45 pass / 0 fail。
- 本地 e2e（Chrome）：`data-view.spec.js` + `env-import-specific.spec.js` + `platform-product-shell.spec.js` 13 passed。
- 产物：`Web_UI/console-assets/console.js` sha `8c523a4d98`、`console.css` sha `696aa6c709`；`Web_UI/app.html` 引用 `console.js?v=8c523a4d98`、`console.css?v=696aa6c709`、`base-path.js?v=a60e31d94b`。
- 服务：`systemctl restart ops-platform-v2-test.service` → active，MainPID 1681276；`/test/app.html` HTTP 200 且引用上述新版本。
- 备份：`/root/backups/env-theme-20261217_1812/`（`MANIFEST.sha256` 11 行，含被替换的 `AcgOnboardModal.vue`、`EnvironmentsPage.vue`、`EnvDrawer.vue`、`EnvDrawer.test.ts`、`AcgOnboardModal.test.ts`、`Web_UI/app.html`、`console-assets/console.{js,css}`、`console-assets.manifest.json`、`changelog/2026-12-17_145000_environments-vue.md`）。回滚：按备份还原上述文件后执行前端构建并重启服务。

## 按钮反馈效果优化（2026-12-17 19:55，同日并入）

用户反馈：「按钮的反馈效果也要优化」

### 改动

只落在环境管理模块自有文件与产物，不动公共样式（`frontend/src/shell.css`、`Web_UI/css/*` 未改）：

1. **原生按钮统一过渡与按下反馈**（`EnvironmentsPage.vue`、`EnvDrawer.vue`、`EnvDialog.vue`）：
   - 新增局部变量 `--env-press-bg: color-mix(in srgb, var(--t1) 12%, var(--hover))`（定义在 `:root`，因操作菜单 Teleport 到 body）：暗色下按下 ≈ rgb(58,63,72)、浅色下 ≈ rgb(210,215,221)，比悬停（`--hover`）明显一档；旧 `--active` 与暗色 `--hover` 仅差 3 级肉眼不可辨。
   - 页签 `.env-tab-btn`：未选中按下用 `--env-press-bg`；选中页签补 hover（`color-mix(in srgb, var(--accent) 10%, var(--active))`）与按下（20% 混色）——此前选中页签悬停/按下完全无反馈；过渡 `background-color/color 0.15s + transform 0.1s`。
   - 数据源分段控件 `.env-segment button` 同样补未选中按下、选中 hover/按下。
   - 运维条 `.env-ops-chip` 补 hover（边框主题色 + 悬停底色）与按下（`--env-press-bg` + 下沉 1px）；`.env-ops-clear` 补 hover/按下文字色与过渡。
   - 快捷筛选 `.env-quick-select` 补 hover 边框（`--input-border-hover`）与过渡；升级中状态按钮补 hover/按下底色与下沉。
   - 行操作菜单项 `.env-action-item` 补过渡与按下底色（此前 hover 与按下相同）。
   - 所有原生按钮按下统一 `translateY(1px)`（页签、分段、升级中状态按钮、行操作菜单项、运维条 chip 与“清除已完成”、快捷筛选下拉）。
2. **弹窗关闭按钮统一图标化并补反馈**（`EnvDialog.vue`）：关闭按钮由文本 `✕` 改为 lucide `X` 图标（16px，28×28 居中点击区），补 `:active`、`:focus-visible` 与过渡——与 `EnvDrawer` 关闭按钮一致；覆盖全部 8 个 `EnvDialog` 弹窗。
3. **naive-ui 按钮反馈**（仅 `#page-environments`、`.env-dialog`、`#env-detail-drawer` 作用域，不改全局主题）：
   - 统一过渡 `color/background-color/border-color/opacity .2s + transform .08s`；非 disabled 非 loading 按下 `translateY(1px)`。
   - `.n-button--default-type`（default/secondary/quaternary 等默认色系）：`--n-color-hover: color-mix(in srgb, var(--t1) 14%, transparent)`、`--n-color-pressed: color-mix(in srgb, var(--t1) 24%, transparent)`、`--n-color-focus` 同 hover——此前默认/次要/文字按钮悬停只有文字变蓝无底色，quaternary 按下（rgba(255,255,255,0.086)）反而比悬停（0.114）更浅；primary/error 仍走 naive 主题色（悬停/按下色本来已区分）。
   - 菜单/批量删除/取消选择/弹窗取消/抽屉探活与升级等按钮均受益。
4. **测试**：
   - 新增 `frontend/src/modules/environments/EnvDialog.test.ts` 3 用例（关闭按钮为原生图标按钮、点击/cancel 触发关闭、closable=false 不渲染）。
   - 新增 e2e `tests/e2e/env-button-feedback.spec.js` 2 用例：列表页页签/分段/刷新/行菜单/批量删除/取消选择在暗色下的 hover 与按下底色（精确等于 token / color-mix 计算值）及 `translateY(1px)`；ACG 弹窗关闭按钮图标化（28×28、svg 16×16、无文本）与暗/浅色下 hover/按下反馈。
   - 门禁修正：`.env-ops-clear` 圆角由硬编码 `4px` 改为 `var(--radius-xs, 4px)`（`test:ui-kit` 0 违规）。

### 验证（2026-12-17 19:40–19:53）

- 本地：`vue-tsc` 0；`vitest` 全量 **53 文件 / 731 通过**；e2e `env-button-feedback`(2) 与 `data-view`+`env-acg-modal`+`env-import-specific`+`platform-product-shell`(16) 共 **18 passed**；真实 Chrome 截图 22 张（`_work/btn-feedback/shots/`，暗/浅 hover 与按下对比，像素取样确认按下与悬停单通道最大差 暗色 21、浅色 19，欧氏距离 ≈ 30）。
- 远端（10.84.48.204 `/root/workspace/ops-platform-v2`）：`check:stage0` 通过（`test:versions` 一致、`test:assets` ok、`test:ratchet` jest 2934/2934、`test:ui-kit` 扫描 6 个改动文件 0 违规）、`check_webui_anchors.sh --quiet` 0、`vue-tsc` 0、`vitest` **53 文件 / 731 通过**；`systemctl restart ops-platform-v2-test.service` → active（MainPID 1878437）；`/test/` HTTP 200，引用 `console.js?v=fda4b26fd0`、`console.css?v=7e21291a2e`、`base-path.js?v=a60e31d94b`，含 `<dfx-environments-page>`，无 `pages/environments.js`。
- 备份：`/root/backups/btn-feedback-20261217_1945/`（`MANIFEST.sha256` 7 行，含被替换的 `EnvironmentsPage.vue`、`EnvDrawer.vue`、`EnvDialog.vue`、`Web_UI/app.html`、`console-assets/console.{js,css}`、`console-assets.manifest.json`）。回滚：按备份还原上述文件（并删除新增的 `EnvDialog.test.ts`、`tests/e2e/env-button-feedback.spec.js`）后 `systemctl restart ops-platform-v2-test.service`。

### 验收后修复（2026-12-17 20:05，同日并入）

独立验收子 agent 复核判定「有条件通过」，修复其指出的遗留项：

- 补齐原生控件按下反馈（验收 M1）：`.env-quick-select` 新增 `:active`（边框主题色 + `translateY(1px)`）与 `transform` 过渡；`.env-ops-clear:active`、`.env-action-item:active` 补 `translateY(1px)` 与 `transform` 过渡；此前只有页签/分段/升级中按钮/运维条 chip 有下沉。
- e2e 断言补强（验收 M1）：`tests/e2e/env-button-feedback.spec.js` 新增运维条 chip（悬停边框主题色 + 悬停底色、按下 `--env-press-bg` + 下沉）、“清除已完成”（悬停/按下文字色 + 下沉）、快捷筛选下拉（悬停边框高亮、CDP 强制 `:active` 读按下边框主题色 + 下沉，避免弹出系统下拉菜单）、行菜单项与“取消选择”按钮的按下下沉断言；`openHciPage` 通过 `addInitScript` 预置本地运维任务（`env_ops_tasks_v1`）以渲染运维条。踩坑：强制伪类后需等 250ms 过渡再读样式（否则读到起始值）。
- 文案修正（验收 L2/L3）：验证段的像素差改为“单通道最大差 暗色 21、浅色 19（欧氏距离 ≈ 30）”；改动段“所有原生按钮按下统一 `translateY(1px)`”补充列出页签、分段、升级中状态按钮、行操作菜单项、运维条 chip 与“清除已完成”、快捷筛选下拉。
- 备份补漏（验收 N1）：修正前一轮备份目录 `/root/backups/btn-feedback-20261217_1945/` 漏记被修改的 `changelog/2026-12-17_145000_environments-vue.md` 原版（15133 字节），补入并刷新该目录 `MANIFEST.sha256`。
- 本地复验：`vue-tsc` 0；`vitest` 全量 **53 文件 / 731 通过**；e2e `data-view`+`env-acg-modal`+`env-button-feedback`+`env-import-specific`+`platform-product-shell` **18 passed**；`check_console_assets.js` ok、`stamp_asset_versions.js --check` 一致。
- 远端复验（2026-12-17 20:13–20:15，10.84.48.204 `/root/workspace/ops-platform-v2`）：`test:versions` 一致、`test:assets` ok、`check_ui_kit.js` 扫描 3 个新增/改动文件 0 违规（提交前运行）、`check_webui_anchors.sh --quiet` exit 0、`vue-tsc` 0、`vitest` 53 文件 / 731 通过；`systemctl restart ops-platform-v2-test.service` → active（MainPID 1942515）；`/test/` HTTP 200，引用 `console.js?v=5d0404ba1e`、`console.css?v=6df5a39cb8`、`base-path.js?v=a60e31d94b`，含 `<dfx-environments-page>`，无 `pages/environments.js`。
- 备份：`/root/backups/btn-feedback-20261217_2015/`（`MANIFEST.sha256` 7 行：`EnvironmentsPage.vue`、`env-button-feedback.spec.js`、`console.{js,css}`、`console-assets.manifest.json`、`Web_UI/app.html`、`changelog/2026-12-17_145000_environments-vue.md`）；并已将原版 changelog（15133 字节）补入 `/root/backups/btn-feedback-20261217_1945/` 并刷新其 `MANIFEST.sha256`（8 行）。回滚：按备份还原对应文件后 `systemctl restart ops-platform-v2-test.service`。

## 环境列超长文字截断修复（2026-12-17 20:40，同日并入）

用户反馈：环境列表中环境列的文字超出了列宽，覆盖到了产品列。

### 原因

Vue 迁移后环境列主标题 `.env-list-name` 为 `white-space: nowrap` 且无 `overflow: hidden`/省略号；旧页面靠 `component-alignment.css` 的 `#env-tab-list .env-list-name` 省略号规则兜底，新表格结构不再命中该选择器。同时 `.env-list-main` 未设置 `flex` 收缩与裁剪，长环境名称直接溢出到产品列。

### 改动

1. `EnvironmentsPage.vue`（仅环境模块 scoped 样式）：
   - `.env-list-identity` 增加 `width: 100%; max-width: 100%; overflow: hidden`；
   - `.env-list-main` 增加 `flex: 1 1 0; max-width: 100%; overflow: hidden`；
   - `.env-list-name` / `.env-list-address` 增加 `max-width: 100%; overflow: hidden; text-overflow: ellipsis`（保持 `white-space: nowrap`）。
2. `EnvironmentsPage.vue` `identityCell`：地址副标题补 `title` 属性，与主标题一致，截断后悬停可看完整文本。
3. 测试：
   - `EnvironmentsPage.test.ts` 新增 1 个用例「环境列主副标题保留完整名称并带悬停 title 提示」（模块单测增至 15 文件 / 206 通过）；
   - 新增 e2e `tests/e2e/env-identity-overflow.spec.js`：构造超长环境名称，暗/浅两套主题断言名称 `overflow: hidden`、`text-overflow: ellipsis`、`white-space: nowrap`、`scrollWidth > clientWidth`、`title` 为完整名称、名称/地址右边界不越过环境列单元格且不覆盖产品列、产品列中心命中元素属于产品列、`td.env-col-cluster_ip` 无横向滚动溢出；并保存暗/浅截图到 `_work/env-identity/dark.png`、`light.png`。

### 验证

- 本地：`vue-tsc` 0；`vitest run src/modules/environments` 15 文件 / 206 通过；新增 e2e 1 passed；已重建 console 资产（`console.css ed2b3b6f00…`、`console.js c930a5393c…`、源码树 `tree_sha256=7b8e0e83b61d6b3d…`）并盖章 `app.html`（`console.js?v=c930a5393c`、`console.css?v=ed2b3b6f00`）；截图目视确认暗/浅两套下环境列显示省略号、产品列不受影响。
- 远端（2026-12-17 20:41–20:44，10.84.48.204 `/root/workspace/ops-platform-v2`）：`test:versions` 一致、`test:assets` ok、`check_ui_kit.js` 扫描 4 个新增/改动文件 0 违规（提交前运行）、`check_webui_anchors.sh --quiet` exit 0、`vue-tsc` 0、`vitest` **53 文件 / 732 通过**；`systemctl restart ops-platform-v2-test.service` → active（MainPID 2013458）；`/test/` HTTP 200，引用 `console.js?v=c930a5393c`、`console.css?v=ed2b3b6f00`、`base-path.js?v=a60e31d94b`，含 `<dfx-environments-page>`，无 `pages/environments.js`。
- 备份：`/root/backups/env-identity-20261217_2040/`（`MANIFEST.sha256` 7 行：`EnvironmentsPage.vue`、`EnvironmentsPage.test.ts`、`console.{js,css}`、`console-assets.manifest.json`、`Web_UI/app.html`、`changelog/2026-12-17_145000_environments-vue.md`；新增文件 `tests/e2e/env-identity-overflow.spec.js` 无需备份）。回滚：按备份还原上述文件并删除新增 e2e 后 `systemctl restart ops-platform-v2-test.service`。

## 产品列告警感叹号对齐修复（2026-12-17 20:50，同日并入）

用户反馈：环境列表「产品」列出现感叹号（HCI 节点离线/存储告警）时，文字和其他行没有对齐。

### 原因

`productCell` 有告警时在「产品名称后方」追加 `.env-list-alert`（14px 图标），无告警的行只有名称；整组在列内居中，导致出现感叹号的行名称左移约 9px。另外旧全局样式 `Web_UI/css/pages.css` 中 `.env-list-alert` 带有 `margin-inline-start: 6px`，叠加后偏移量不一致（有图标行比无图标行宽 6px，中心左移 3px）。

### 改动

1. `EnvironmentsPage.vue` `productCell`：产品名称后方的告警槽位改为**常驻**——无论是否出现告警都固定渲染一个 14px 槽位（有告警时 `.env-list-alert` 内含 `AlertTriangle` 图标，无告警时 `.env-list-alert-slot` 空占位），保证每行「名称 + 4px 间距 + 14px 槽位」的总宽度一致。
2. 样式（仅环境模块 scoped 样式）：`.env-list-alert` 固定 `width/height: 14px; flex: none; margin-inline-start: 0`（覆盖旧全局的 6px 左边距）；新增 `.env-list-alert-slot { display:inline-flex; flex:none; width:14px; height:14px }`。
3. 测试：
   - `EnvironmentsPage.test.ts` 新增 1 个用例「产品列告警槽位常驻：有/无感叹号的行名称后方占位一致」（校验两行子元素均为 `[标签, 槽位]`，有告警行 `.env-list-alert` 含 `svg` 与 `title`，无告警行 `.env-list-alert-slot` 且无 `.env-list-alert`）。
   - 新增 e2e `tests/e2e/env-product-alert-align.spec.js`：构造 2 行 HCI（一行带 `alerts.offlineNodes`）+ 1 行 ACG，暗/浅两套主题断言两行 HCI 产品名称的左/右边界与中心坐标一致、列中心一致、告警图标与空槽位宽度均为 14px，并保存截图 `_work/env-product-alert/dark.png`、`light.png`。

### 验证

- 本地：`vue-tsc` 0；`vitest run src/modules/environments` 15 文件 / 207 通过；受影响 e2e（新增 `env-product-alert-align` + `env-identity-overflow`、`env-acg-modal`、`env-button-feedback`、`data-view`、`env-import-specific`、`platform-product-shell`，`--workers=1`）**20 passed**；重建产物 `console.css 0e0623a9c3…`、`console.js 0357668450…`（源码树 `tree_sha256=b04c46d49b5f1fd4…`）并盖章 `app.html`（`console.js?v=0357668450`、`console.css?v=0e0623a9c3`）；截图目视确认暗/浅两套下三行产品名称左边界一致。
- 远端（2026-12-17 20:55–20:58，10.84.48.204 `/root/workspace/ops-platform-v2`）：`test:versions` 一致、`test:assets` ok、`check_ui_kit.js` 扫描 4 个新增/改动文件 0 违规、`check_webui_anchors.sh --quiet` exit 0、`vue-tsc` 0、`vitest run src/modules/environments` 15 文件 / 207 通过；`app.html` 的 `console.js/console.css` 版本已更新为 `0357668450`/`0e0623a9c3`，`base-path.js?v=a60e31d94b` 保持不变。
- 备份：`/root/backups/env-product-alert-20261217_2058/`（`MANIFEST.sha256` 7 行：`EnvironmentsPage.vue`、`EnvironmentsPage.test.ts`、`Web_UI/console-assets/console.{js,css}`、`console-assets.manifest.json`、`Web_UI/app.html`、`changelog/2026-12-17_145000_environments-vue.md`；新增 `tests/e2e/env-product-alert-align.spec.js` 无需备份）。回滚：按备份还原上述文件并删除新增 e2e 后 `systemctl restart ops-platform-v2-test.service`。

## 机房位置设备详情关闭按钮图标化（2026-12-17 21:10，同日并入）

- 问题：机房位置点击设备打开的「设备详情」弹窗，关闭按钮是文字按钮「关闭」且缺少按钮样式，与项目弹窗统一的图标关闭按钮（lucide `X`，28×28，`aria-label="关闭"`，见 `EnvDialog.vue`/`EnvDrawer.vue`）不一致。
- 改动（范围仅环境管理模块）：
  1. `frontend/src/modules/environments/RoomTab.vue`：设备详情弹窗头部移除 `<form method="dialog">`，关闭按钮改为 `<button type="button" class="room-dialog-close" aria-label="关闭" @click="closeDialog"><X :size="16" aria-hidden="true" /></button>`；scoped 新增 `.room-dialog-close` 主题令牌样式（28×28 居中、透明背景、`var(--t2)` 图标色，hover/active/focus-visible 反馈与 `EnvDialog.vue` 一致）。
  2. `frontend/src/modules/environments/RoomTab.test.ts`：两处关闭按钮断言由「文本含关闭」改为「`aria-label="关闭"` + 内含 `svg` + 无文本」。
  3. 新增 e2e `tests/e2e/env-room-close.spec.js`：机房位置打开设备详情，校验关闭按钮 28×28、图标 16×16、`aria-label="关闭"`、`type="button"`、空文本、默认透明/hover 变化、点击可关闭弹窗；保存暗/浅截图 `_work/env-room-close/{dark,light}.png`。
- 验证：
  - 本地：`vue-tsc` 0；`vitest run src/modules/environments/RoomTab.test.ts` 14 通过；`npm run build` 重建产物 `console.css 3418e9722e…`、`console.js 92f5fe693f7b…`（源码树 `tree_sha256=940b5c6c44d2b46b…`）并盖章 `app.html`（`console.js?v=92f5fe693f7b`、`console.css?v=3418e9722e`）；受影响 e2e（新增 `env-room-close` + `platform-product-shell`，`--workers=1`）**12 passed**；截图目视确认暗/浅下图标关闭按钮与其它弹窗一致。
  - 远端（2026-12-17 21:07–21:09，10.84.48.204 `/root/workspace/ops-platform-v2`）：`test:versions` 一致、`test:assets` ok、`test:ui-kit` 扫描 4 个改动文件 0 违规、`check_webui_anchors.sh --quiet` exit 0、`vue-tsc` 0、`vitest run src/modules/environments` 15 文件 / 207 通过；`app.html` 版本更新为 `console.js?v=92f5fe693f7b`、`console.css?v=3418e9722e`（`base-path.js?v=a60e31d94b` 不变）。
- 备份：`/root/backups/env-room-close-20261217_2112/`（`MANIFEST.sha256` 7 行：`changelog/2026-12-17_145000_environments-vue.md`、`RoomTab.vue`、`RoomTab.test.ts`、`Web_UI/app.html`、`console-assets/console.{js,css}`、`console-assets.manifest.json`；新增 `tests/e2e/env-room-close.spec.js` 无需备份）。回滚：按备份还原上述文件并删除新增 e2e 后 `systemctl restart ops-platform-v2-test.service`。
