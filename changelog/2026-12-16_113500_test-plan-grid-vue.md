# 测试计划「整体表格」Vue 重构（2026-12-16）

- 时间：2026-12-16 10:30–11:40
- 范围：测试计划页新增「整体表格」页签 + 新的 Vue 模块 + 独立 grid 接口/表；旧 DFX/个人月度/周计划三页签与旧三表零改动
- 备份：`/root/backups/test-plan-grid-20261216_103000/`（含 `Web_UI/pages/test-plan.js`、`Web_UI/app.html`、`LegacyWidgets.vue/.test.ts`、`Service/dfx_platform/index.js`、`Service/api_server/server.js`、`console-assets/console.js|css`、`console-assets.manifest.json` 及 `MANIFEST.sha256`）
- 生产环境：`/root/workspace/ops-platform` 只读、零触碰
- 交付文档：`D:\core3\_ops-refactor\测试计划整体表格重构_20261216.md`
- 独立验收记录：`D:\core3\_ops-refactor\_work\stageB\test-plan-grid-acceptance.md`

## 改动

### 1. 新增 Vue 模块 `frontend/src/modules/test-plan/`
- `planGridModel.ts`：整体表格纯数据模型与操作（合并/拆分、插入/删除行与列、单元格写入、规范化、渲染用单元格列表）。
  - 文档结构 `{ version:1, columns:[{label,width}], rowCount, cells:{"r:c":text}, merges:[{r1,c1,r2,c2}] }`；
  - 合并区域闭区间、互不重叠、面积 >= 2；合并只保留左上角内容；合并前选区自动闭包扩展到与既有合并块不相交；
  - 插删行列时同步迁移 `cells` 与 `merges`：插入在合并上方/左侧整体平移、在内部扩展；删除在合并内部缩小、首行/列删除时锚点内容迁移、塌缩成单格时移除合并；仅剩 1 行/1 列禁止删除；
  - 限制：行 <= 500、列 <= 50、单元格文本 <= 5000、合并 <= 2000；默认 10 列（专项/目标/事项/具体事项/当前阶段/预计完成时间/进度说明/优先级/责任人/备注）、6 行。
- `usePlanGridEditor.ts`：状态机 composable。
  - `shallowRef` 保存不可变文档；撤销/重做历史栈最多 50 步；`dirty` 与上次保存快照比较；
  - 选区（单击/Shift+点击/拖动框选）与 `mergeTarget` 扩展计算；编辑中点击/双击/Shift+点击其它单元格前先 `commitEdit()` 提交当前内容，避免 mousedown 早于 blur 丢字；
  - 加载/保存 `/api/test-plan/grid`；切换年份/刷新时若有未保存修改先 `confirm`；年份记忆 `localStorage: tp-grid-year`（2024~2028）。
- `PlanGridToolbar.vue`：合并/拆分、上方/下方插入行、删除行、左侧/右侧插入列、删除列、撤销/重做、年份选择、保存、未保存/已保存状态、行列数/选区/操作提示。
- `PlanGridTable.vue`：原生 `<table>` 渲染（colgroup 列宽、`rowSpan/colSpan`、跳过被覆盖格）；选区高亮、拖动框选、双击编辑；编辑 textarea 自动增高（`autoGrowEditor`，高度与展示一致，减少行高跳动）；Enter（非组合态、非 Shift）提交、Shift+Enter 换行、Escape 取消、blur 提交；编辑中阻止事件冒泡。
- `TestPlanGridSheet.vue`：壳组件。加载/错误/空态、`test-plan-grid-refresh` 事件刷新、`beforeunload` 未保存提醒、`window.__tpGridDirty` 与旧页签离开确认联动、卸载清理监听与全局标记。

### 2. 旧页面接入
- `Web_UI/app.html`：`#page-test-plan .tp-toolbar-left` 新增 `#tp-tab-grid`（`data-sheet="grid"`，文字「整体表格」）。
- `Web_UI/pages/test-plan.js`：
  - `initTestPlanPage`/`tpSwitchSheet` 支持 `sheet=grid`（hash 直链 `#/test-plan?sheet=grid`），grid 分支直接渲染 `<dfx-test-plan-grid>` 占位，不走旧三表加载；
  - `initTestPlanPage` 的 grid 分支补 `document.addEventListener('click', handleTPOutsideClick)`，避免直链 grid 后切 DFX 下拉不关闭；
  - `tpRefreshCurrentSheet` 在 grid 页签派发 `test-plan-grid-refresh`，不替换组件宿主；
  - `tpSwitchSheet` 离开 grid 且 `window.__tpGridDirty` 为真时 `confirm` 确认。
- `frontend/src/components/LegacyWidgets.vue`：注册第 14 个宿主 `dfx-test-plan-grid` 并挂载 `TestPlanGridSheet`；`LegacyWidgets.test.ts` 同步 14 个宿主断言与 mock。

### 3. 后端
- 新增 `Service/dfx_platform/test_plan_grid.js`：
  - `GET /api/test-plan/grid?year=`：按产品（`req.productCode`）+ 年份 + `sheet_key='overall'` 读取；未保存返回 `grid:null`；已保存 JSON 损坏时返回 `grid:null, corrupt:true` 并记日志，不抛错；
  - `PUT /api/test-plan/grid`：`{ year, grid }` 规范化校验后 `INSERT ... ON DUPLICATE KEY UPDATE` 整份覆盖；返回规范化后的 grid 与 `updated_at/updated_by`；
  - 校验：`year` 严格 2000~2100 整数；`columns` 非空且 <= 50；`rowCount` 1~500 整数；`cells`/`merges` 类型与上限（2000）；丢弃越界/非法键/单格/越界/重叠合并并清理被覆盖单元格内容；结构非法 400 `INVALID_GRID` / `INVALID_YEAR`，DB 异常 500 `GRID_READ_FAILED` / `GRID_WRITE_FAILED`，未初始化 503 `DB_NOT_READY`。
- `Service/dfx_platform/index.js` 导出 `test_plan_grid`；`Service/api_server/server.js` 初始化并挂载 `testPlanGridRouter`。
- 新增迁移 `database/migrations/20261216_000000_add_test_plan_grid.sql`：建表 `test_plan_grid`（`product_code, year, sheet_key, content longtext, created_by, updated_by, create_time/update_time`，唯一键 `(product_code, year, sheet_key)`）。已执行 `node database/migrate.js --env=debug`（测试库）。
- 更新 `docs/api/test-plan.md` 增加「二、整体表格（Grid）」接口章节。

### 4. 测试
- 新增 `frontend/src/modules/test-plan/planGridModel.test.ts`（28 条）：默认文档、写入/越界、合并/拆分与边界（单格/越界/负坐标/部分压住旧合并/闭包/整行整列/非锚点编辑）、插删行列迁移规则（上方/内部/下方/首行/塌缩/整行删除/仅余 1 行 1 列/上限拒绝）、渲染跳过覆盖格与 rowSpan/colSpan、`normalizeGridDoc` 非法/越界/重叠/单格清理、文本 5000 截断、合并 2000 上限、列上限 50。
- 新增 `frontend/src/modules/test-plan/TestPlanGridSheet.test.ts`（18 条）：加载/表头/默认行、编辑提交/保存载荷/保存失败/加载失败、恢复已保存合并数据、选区与合并/拆分按钮状态、插入删除行列、撤销重做、拖拽选区、年份记忆、未保存标记与卸载复位、刷新事件、编辑中点击/双击/Shift+点击其它格不丢字、IME 组合态 Enter 不提交、刷新 confirm 取消/确认。
- 新增 `tests/api/test_plan_grid.test.js`（15 条）：纯函数（默认文档、parseYear 字符串/数字、结构非法、规范化、截断、合并上限）+ mock pool 路由（GET 未保存/已保存/损坏/非法年份/DB 错误；PUT 规范化 upsert/参数/校验 400/DB 错误 500；pool 未初始化 GET/PUT 503）。
- 新增 `tests/e2e/test-plan-grid.spec.js`（2 条，本地真实 Chrome）：完整流程（加载→编辑→编辑中切格不丢字→合并/合并内编辑/拆分→插删行列→合并跨插入行与撤销重做→保存→刷新恢复→未保存切页签 confirm 取消/确认→切回）+ 窄屏横向滚动不撑破 body。
- 更新 `LegacyWidgets.test.ts` 为 14 个宿主。

### 5. 前端产物
- `cd frontend && npm run build` 后执行 `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`；`app.html` 引用版本号更新。
- 注意：`console.js/css` 为全量构建，**包含工作区其它并行会话的源码变更**；当前快照见交付文档与哈希清单。本提交只包含 test-plan 相关源码与构建产物，不包含其它并行会话的源码文件。

## 影响范围
- 页面：测试计划页新增第 4 个页签；旧 DFX / 个人月度 / 周计划三个页签的 HTML 容器、数据接口、表格结构不变。
- 接口：新增 `GET/PUT /api/test-plan/grid`；旧 `/api/test-plan/*` 接口行为不变。
- 数据库：新增表 `test_plan_grid`；旧 `test_plan_row/cell/card` 不动。
- 共享构建产物：`console.js/css`、`app.html` 全量重建（需重启测试服务生效）。

## 验证
- 定向 `npx vitest run src/modules/test-plan`：46 passed（28 + 18）
- 全量 `npx vitest run`：29 文件 / 400 passed（含并行会话新增的 model-library +3、product-library 等测试；全部通过）
- 全量 `npx jest --no-coverage`：140 套件 / 3051 passed
- `npx vue-tsc --noEmit`：0 错误
- `node scripts/stamp_asset_versions.js --check`、`node scripts/check_console_assets.js`、`bash scripts/check_webui_anchors.sh --quiet`：全过
- `node database/migrate.js --env=debug --status`：20261216 迁移已执行；`test_plan_grid` 当前 0 行
- 本地真实 Chrome e2e：`test-plan-grid.spec.js` 2 passed；`platform-product-shell.spec.js` 6 passed / 5 条既有陈旧断言失败（`全部产品` vs `HCI`、font-weight 500 vs 400、`环境IP` 重复 label、颜色 rgb、行内升级文案，与本次改动无关，未修改这些断言）
- 真实测试环境：两个 ACG 升级任务完成后重启 `ops-platform-v2-test.service`；本机 Chrome 直连 `http://10.84.48.204/test/#/test-plan?sheet=grid` 全流程通过（编辑/点击切格不丢字/双击切格/合并/拆分/插删行列/保存/刷新恢复/年份记忆/未保存 confirm/窄屏/consoleErrors=[]），验证数据已清理（`test_plan_grid` 0 行）；证据见交付文档与 `_work/stageB/tp-grid-live/`
- 独立验收子 agent：第一轮发现 HOLE-1（High：编辑中点击其它单元格丢字）→ 修复后第二轮复验结论见 `test-plan-grid-acceptance.md`

## 已知限制
- 旧 DFX/个人/周计划三页签未重写为 Vue，保持旧 JS 实现与旧三表；
- 整体表格保存为整份覆盖（无并发乐观锁）；
- 未保存保护覆盖：切整体表格页签、切年份、刷新、关闭/刷新标签页会确认；通过左侧 SPA 导航直接离开测试计划页面不拦截（与旧页面行为一致）；
- 单行编辑时 textarea 初始高度约 52px、提交后回到 39px，有轻微行高变化（不影响点击/双击切格，不影响数据）；
- `docs/api/check_apis.sh` 硬编码目录名 `dfx-ops-console`，在 `ops-platform-v2` 不可用（既有问题，未改）。

## 回滚
```bash
B=/root/backups/test-plan-grid-20261216_103000
cd /root/workspace/ops-platform-v2
# 恢复旧文件
cp $B/Web_UI/pages/test-plan.js Web_UI/pages/test-plan.js
cp $B/Web_UI/app.html Web_UI/app.html
cp $B/frontend/src/components/LegacyWidgets.vue frontend/src/components/LegacyWidgets.vue
cp $B/frontend/src/components/LegacyWidgets.test.ts frontend/src/components/LegacyWidgets.test.ts
cp $B/Service/dfx_platform/index.js Service/dfx_platform/index.js
cp $B/Service/api_server/server.js Service/api_server/server.js
cp $B/Web_UI/console-assets/console.js Web_UI/console-assets/console.js
cp $B/Web_UI/console-assets/console.css Web_UI/console-assets/console.css
cp $B/Web_UI/console-assets.manifest.json Web_UI/console-assets.manifest.json
# 删除新增模块/接口/测试（可选保留表）
rm -rf frontend/src/modules/test-plan
rm -f Service/dfx_platform/test_plan_grid.js tests/api/test_plan_grid.test.js tests/e2e/test-plan-grid.spec.js
# 如需清表：DROP TABLE test_plan_grid;
systemctl restart ops-platform-v2-test.service
```
> 注意：回滚 console 产物会同时回退其它并行会话的构建内容，多会话并行时请先确认。
