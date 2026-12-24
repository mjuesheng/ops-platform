# 2026-12-24 15:45 暗色主题输入框边框不可见修复 + 开发规范补充

## 时间
2026-12-24 15:45

## 范围（文件）
- 规范：`AGENTS.md`（§11.1 新增「暗色主题输入框边框必须可见」；§11.2 重点监视清单新增第 9 行「暗色主题输入框边框」）
- 前端：`frontend/src/modules/issues/IssuePage.vue`（末尾新增全局 `<style>` 块，为问题管理页面与各弹窗内的 naive-ui 输入控件补暗色边框/底色）
- 测试：`tests/e2e/issues-page.spec.js`（新增输入框边框可见断言：设置弹窗、浅色主题、暗色主题）
- 文档：`docs/api/issues.md` 无接口变更，未改
- 产物：`Web_UI/app.html`（版本行 2 处）、`Web_UI/console-assets.manifest.json`、`console-assets/console.js`、`console.css`

## 备份路径
- 远端：`/root/backups/issues-dark-border-20261224_154700/`
  - `files/`：`AGENTS.md`、`frontend/src/modules/issues/IssuePage.vue`、`tests/e2e/issues-page.spec.js`（改动前 HEAD 原版）+ `MANIFEST.sha256`
  - `pre_build/`：`app.html`、`console-assets/console.js`、`console.css`、`console-assets.manifest.json`
- 本地：`D:\core3\_ops-refactor\_work\backups\local-console-assets-20261224_121752\`（上一轮性能优化的产物备份，本轮未单独再备份）

## 生产变更
无。仅修改测试环境 `/root/workspace/ops-platform-v2`，生产 `/root/workspace/ops-platform` 只读未动。

## 根因
naive-ui 暗色主题自带样式把输入控件边框写死为透明：
- `frontend/node_modules/naive-ui/es/input/styles/dark.mjs`：`border: "1px solid #0000"`（hover/focus 才变主色）
- `frontend/node_modules/naive-ui/es/_internal/selection/styles/dark.mjs`：`border: "1px solid #0000"`（`NSelect`/`NDatePicker` 内部的 `NBaseSelection`）

`AppShell.vue` 的 `themeOverrides.common.borderColor` 只对浅色主题生效（暗色主题的 `common.borderColor` 未覆盖且 dark 样式表直接写死透明），结果是暗色下输入框、搜索框、下拉、日期选择器看起来没有边框。修复前探针实测：暗色 `.n-input__border` / `.n-base-selection__border` 的 `borderTopColor` 为 `rgba(0, 0, 0, 0)`，弹窗内亦然；浅色为 `rgb(216, 223, 231)`。

## 改动
### 规范（防止再犯）
- `AGENTS.md` §11.1 新增一条（强制）：使用 naive-ui 输入控件的页面/弹窗必须在容器与弹窗根节点上重置 `--n-border` / `--n-border-hover` / `--n-border-focus` / `--n-border-active` / `--n-border-disabled` 为 `var(--input-border)` 等主题令牌，并在 `:root:not([data-theme='light'])` 下把 `--n-color` / `--n-color-hover` / `--n-color-focus` 设为 `var(--surface-2)`；参考 `SettingsPage.vue`、`EnvironmentsPage.vue`、`IssuePage.vue`。
- `AGENTS.md` §11.2 第 9 行：记录该问题与检查方法（真实浏览器 `getComputedStyle` 核对 `.n-input__border` / `.n-base-selection__border` 的 `borderTopColor` 非透明）。

### 修复（问题管理页面）
`frontend/src/modules/issues/IssuePage.vue` 末尾新增全局 `<style>`（非 scoped，因弹窗节点渲染在 body 下），选择器覆盖 `#page-issues` 与 4 个弹窗根节点（`#issue-settings-modal`、`#issue-create-modal`、`#issue-sync-modal`、`#issue-sync-to-repo-modal`）内的 `:is(.n-input, .n-input-number, .n-base-selection)`：
- `--n-border` / `--n-border-disabled`：`1px solid var(--input-border)`
- `--n-border-hover`：`1px solid var(--input-border-hover)`
- `--n-border-focus` / `--n-border-active`：`1px solid var(--primary)`
- 暗色下（`:root:not([data-theme='light'])`）`--n-color` / `--n-color-hover` / `--n-color-focus`：`var(--surface-2)`

未改共享 CSS（`Web_UI/css/*`）、未改 `AppShell.vue` 主题；其它页面沿用其既有写法。

### 测试
- `tests/e2e/issues-page.spec.js` 新增 `inputBorderAlpha(page, selector)` 辅助（解析 `borderTopColor` 的 alpha），断言：
  - 设置弹窗内 `.n-input__border` 边框可见
  - 浅色主题下 `#page-issues .issues-filter-input .n-input__border` 与 `.n-base-selection__border` 边框可见
  - 暗色主题下同样两处边框可见
  - 主题切换截图前等待 250ms（避免过渡中截图）

## 验证命令与结果
### 本地
- 修复前后探针（`tests/e2e/_probe-border.spec.js`，临时文件已删除）：
  - 修复前暗色：`borderTopColor: rgba(0, 0, 0, 0)`（输入框、下拉、弹窗一致）
  - 修复后暗色：`rgb(79, 91, 107)`（= `--input-border` `#4f5b6b`），下拉同；弹窗 `rgb(79, 91, 107)`
  - 修复后浅色：`rgb(203, 212, 222)`（= 浅色 `--input-border` `#cbd4de`），下拉同
  - 注意：e2e fixture 加载的是构建产物 `Web_UI/console-assets/console.js`，改 `.vue` 后必须先 `npm run build` 再跑探针
- `cd frontend && npm run build`：成功（console.css 287.08 kB、console.js 2,606.37 kB）
- `node scripts/check_console_assets.js --write`：源码树 180 文件 tree_sha256=224bfb6722dcc018…；console.css 5b60857652c4cf9f…；console.js 0ca510ea92178e30…
- `node scripts/stamp_asset_versions.js --write`：改 `Web_UI/app.html` 2 处（console.js?v=6f8f156c3d→0ca510ea92、console.css?v=c5878b7b29→5b60857652）
- `npm run test:versions`、`npm run test:assets`：通过
- `check_ui_kit` 仅扫描本轮追加的 `<style>` 块（本地副本无 `.git`，用 `scanEntry` + `addedLines`）：0 违规
- `npx playwright test tests/e2e/issues-page.spec.js --reporter=line`：2 passed（17.0s）；截图 `issues-page-dark.png`、`issues-page-light.png` 已人工核对，暗色下「全部状态」「全部标签」下拉与「搜索标题 / 作者」输入框均有可见边框

### 远端
- 上传后 sha256 本地=远端：`AGENTS.md`（6952efb0…）、`IssuePage.vue`（af0b5493…）、`issues-page.spec.js`（29c161ba…）
- `cd frontend && npx vue-tsc --noEmit`：exit 0
- `cd frontend && npx vitest run src/modules/issues src/api/issues.test.ts`：9 文件 / 79 tests passed
- `cd frontend && npm run build`：成功（console.css 291.36 kB、console.js 2,622.34 kB）
- `node scripts/check_console_assets.js --write`：源码树 181 文件 tree_sha256=67edb2d1babfa6be…；console.css db153cabe7fb9c8a…；console.js 12f87a220a5060a0…
- `node scripts/stamp_asset_versions.js --write`：app.html 改 2 处（console.js?v=892c1d1429→12f87a220a、console.css?v=d0f2738948→db153cabe7）；`npm run test:versions`、`npm run test:assets` 通过
- `bash scripts/check_webui_anchors.sh`：全部通过
- `npm run test:ui-kit`：本轮 issues 文件 0 条违规（其余既有违规来自他人未提交的 `AnalysisSuiteConfigModal.vue`）

## 回滚步骤
1. `cd /root/workspace/ops-platform-v2`，用 `/root/backups/issues-dark-border-20261224_154700/files/` 覆盖对应 3 个源码文件，并自 `pre_build/` 恢复 `Web_UI/app.html`、`Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`。
2. 或回滚提交：`git revert <本次提交>` 后再 `cd frontend && npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`。
3. `systemctl restart ops-platform-v2-test.service`，确认 `http://cop.sangfor.com/test/app.html` 200 且 `npm run test:versions` 通过。

## 提交注意
- 远端工作树中他人未提交文件（`Service/api_server/server.js`、`Service/dfx_platform/index.js`、`Service/dfx_platform/pipeline.js`、`config/pipeline.yaml`、`frontend/src/api/pipeline.ts`、`frontend/src/modules/pipeline/*`、`Service/dfx_platform/analysis_suite.js`、`_p_q.js`、`_p_q_prod.js`、`database/migrations/20261223_110000_analysis_suite.sql`、`frontend/src/modules/pipeline/AnalysisSuiteConfigModal.vue`）严禁覆盖、不纳入提交。
