# 专项检查页面修复 + 模型库搜索框溢出修复

- 时间：2026-12-15 19:12–19:35
- 范围：`frontend/src/modules/special-check/SpecialCheckPage.vue`、`frontend/src/modules/model-library/ModelLibraryPage.vue` 及对应测试、e2e
- 备份：`/root/backups/fix-special-check-model-library-20261215_192500/`（修改前的 Vue/测试/e2e 原文 + MANIFEST.sha256）
- 生产环境：只读、零改动

## 用户报告

1. 专项检查页面问题比较多，需要检视修复；
2. 模型库的搜索框内部文字超出了。

## 定位与修复

### 专项检查

| # | 问题 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 序号列出现筛选图标，用户明确要求不需要过滤 | 迁移时把旧 SmartTable 的 `filterable: true` 全部照搬成 naive 多选筛选 | `COLUMN_DEFS` 增加 `filterKind`：序号列 `none`（只保留排序），不渲染筛选图标 |
| 2 | 检查项详情排版错乱（元信息竖排、标题/按钮/代码块全无样式、`适用属性` 等挤在一起） | 旧样式选择器全部挂在 `#sc-detail-modal` 下，迁移为 naive `NDrawer` 后抽屉 Teleport 到 body，不再匹配 | 在 `SpecialCheckPage.vue` scoped 样式中按旧 `#sc-detail-modal` 规则逐条还原详情内部排版（详情头 flex、标题 20px、ID 徽标、适用属性三列网格、section/复制按钮、pre 代码块、原始配置、空态），不改共享 CSS |
| 3 | 排序首次点击变成倒序，第三次点击变成取消排序 | naive-ui 默认按下列序 `descend → ascend → 取消`，旧 SmartTable 是首次升序、之后升序/降序两态切换 | 受控 `sortOrder` + `update:sorter`，首次点击升序、再点切降序、第三次仍升序（与旧一致） |
| 4 | 名称/描述列筛选变成 102 个选项的复选框列表 | 迁移时所有列都用 naive 多选筛选；旧实现 name/description/id 是文本子串筛选 | 名称/描述列改用 naive `NInput` 自定义 `renderFilterMenu` 做子串筛选（`filterOptionValues` 控制漏斗高亮）；环境类型/测试类型/工具依赖/执行范围仍为 naive 多选筛选 |
| 5 | 空结果分页显示「第 1–0 条，共 0 条」；每页条数显示「20 / 页」 | naive pagination 的 `prefix` 未处理 0 条；`pageSizes` 传数字用默认标签 | 0 条时显示「共 0 条」；`pageSizes` 传对象标签「20/50/100/200 条/页」（与旧 SmartTable 一致） |
| 6 | 「清除筛选」按钮一直显示 | 迁移时无条件渲染；旧 SmartTable 只在有筛选/搜索/排序/翻页时显示 | 增加 `hasActiveFilters`，无激活条件时隐藏 |
| 7 | 打开详情后对应行没有高亮 | 旧 CSS 高亮 `tr` 背景，naive 的 `td` 自带背景把 `tr` 底色盖住 | scoped 规则覆盖 `.n-data-table-tr.sc-row-active > td` 背景为 `var(--hover-bg-2)` |
| 8 | 操作列在窄屏横向滚动时被滚走 | 旧 SmartTable `pinnedRightColumns: ['ops']`，迁移时未固定 | 操作列 `fixed: 'right'` |
| 9 | 窄屏（650px）下详情抽屉宽 720px 超出视口 | `NDrawer :width="720"` 写死；旧样式 `width:min(720px,100vw)` | 改为 `:width="'min(720px, 100vw)'"`，650px 视口下抽屉 650px 且 x=0 |

### 模型库搜索框

- 现象：搜索框占位文字/文字贴左边框并显拥挤，内部文字看起来溢出。
- 根因：旧页面是原生 `<input class="filter-input ml-search">`；迁移时把这些 class 和旧样式（`height:34px; padding:8px 12px; border:1px solid; font-size:13px`）套在 naive `NInput` 的内层 `<input>` 上，而 naive 用包装层与 `.n-input__placeholder` 自己排版（placeholder 绝对定位、内边距来自包装层），结果内层 input 被撑成 34px + 12px 内边距 + 边框，但 placeholder 仍按 0 内边距贴着边框。
- 修复：去掉 `size="small"` 与内层 `filter-input ml-search` class/inner-input 样式，改为在 naive 包装层用 CSS 变量还原旧观感：`--n-height:34px`、`--n-font-size:13px`、`--n-padding-left/right:12px`、`--n-border / hover / focus`、`--n-border-radius:6px`、`--n-color: var(--surface-3)`（hover `--surface-2`）、placeholder 色、聚焦外圈；placeholder/文字/内边距由 naive 自己排版。保留 `id="ml-search-input"` 与 `aria-label`。

## 测试

- `SpecialCheckPage.test.ts`：6 条 → 10 条。修改搜索/清除筛选、详情用例；新增：表头筛选类型（序号无筛选、名称为文本筛选）、描述列文本子串筛选、排序三态断言、空结果「共 0 条」与「20 条/页」；详情用例补充详情排版结构类名与当前行高亮断言。
- `tests/e2e/platform-product-shell.spec.js`（本地 Chrome）：
  - 专项检查用例更新并加强：初始不显示「清除筛选」；分页 2 页后显示；每页条数文案「50 条/页」且不含「/ 页」；序号列无筛选图标；排序升→降→升；名称文本筛选子串；清除筛选恢复；空结果「共 0 条」；列设置；详情排版 computed（`sc-detail-head` flex、`sc-meta-grid` grid 三列、`sc-pre` padding 10px 12px、标题 20px）与当前行 td 背景高亮；650px 窄屏抽屉宽度 ≤650 且 x≥0。
  - 模型库用例新增：搜索框包装层高 34、内层 input 不超出包装层、placeholder 四边至少留 8px、内层字号 13px。

## 验证结果

- `vue-tsc --noEmit` 零错误
- 全量 vitest：25 文件 / **329 用例**全绿（SpecialCheckPage 11、ModelLibraryPage 12 等）
- 全量 jest：139 套件 / 3036 用例全绿
- 护栏：版本号一致（当前 console.js?v=4ab11ef112、console.css?v=638a8ff898）、产物指纹一致、Web_UI 锚点全过
- 本地真实 Chrome + Playwright：`platform-product-shell.spec.js -g "专项检查|模型库"` **2 passed**
- 真实测试环境（10.84.48.204，只读 GET）实测：
  - 专项检查：排序三击首行 `#1 → #102 → #1`；名称筛选弹窗变为「筛选 名称…」文本输入；空结果分页「共 0 条」；每页条数「20 条/页」；打开详情后 `sc-detail-head` display:flex、`sc-meta-grid` display:grid（3 列 213px）、`sc-pre` padding 10px 12px、标题 20px、`dt` 12px；`tr.sc-row-active > td` 背景 rgb(37,44,53) 与普通行不同；650px 视口抽屉 rect x=0 w=650；console error/pageerror 0
  - 模型库：搜索包装层高 34px、placeholder 13px/内边距 12px、内层 input 高 34px 无边框且 padding 0；缩放截图 `_work/stageB/fix-model-library-search.png` 显示占位文字已离开边框
- 截图证据：`_work/stageB/fix-special-check-list.png`、`fix-special-check-drawer.png`、`fix-model-library-search.png`
- 生产环境零改动
'- 独立子 agent 验收：
  - 第 1 轮：7 条修复点中 6 条通过；**不通过（中危，阻断）**：⑤ 多选列筛选被清除后，数据已恢复但「清除筛选」按钮仍显示（naive-ui `tableRef.clearFilters()` 不触发 `update:filters`，组件 `filterState` 残留旧值）；⑦ 模型库搜索框 hover 背景未变为 `--surface-2`（naive 用 `--n-color-hover` 而非 `--n-color`）；另有 Low 测试缺口（多选筛选+清除、排序不重置页码、操作列 fixed、模型库 input 无边框/padding 与 hover/focus、100/200 条选项、`#ml-search-input` id）。
  - 已修复：`clearFilters()` 中同步 `filterState.value = {}`；模型库补 `--n-color-hover: var(--surface-2)` 并去掉无效的 `:hover` 覆盖；新增单测「多选列筛选生效后显示清除筛选，清除后恢复并隐藏按钮」；e2e 增加多选筛选+清除后按钮消失、排序不重置页码、操作列 sticky、100/200 条选项、模型库 input id/0 padding/0 border、hover/focus 背景（动态取 `--surface-2/--surface-3`）。
  - 第 1 轮修复后实测（真实测试环境只读）：环境类型选 `acg` → 19 行、清除筛选按钮显示；点清除 → 恢复 20 行且按钮消失；模型库 base `rgb(25,29,36)`=--surface-3、hover `rgb(29,34,42)`=--surface-2、focus 回 --surface-3。
'  - 第 2 轮复验：**通过（可交付）**。问题 ⑤（多选筛选清除后按钮残留）已关闭：本地真实 Chrome 环境类型选 SCP → 51 条 + 按钮显示，清除 → 102 条 + 按钮消失，重复操作一致；真实测试环境选 acg → 19 行，清除 → 20 行/共 102 条 + 按钮消失，二次操作一致。问题 ⑦（模型库 hover 背景）已关闭：默认/聚焦 `rgb(25,29,36)`（--surface-3）、hover `rgb(29,34,42)`（--surface-2），hover/focus 边框主色、focus 3px 外圈，input id/padding/border/13px/placeholder 12px 不变。破坏性验证 D4（删 `filterState.value = {}`）单测 1 failed/10 passed；D5（删 `--n-color-hover`）e2e hover 断言变红；恢复后哈希一致。7 条修复点复验全部通过，未发现新缺陷。验收记录：`_ops-refactor/_work/stageB/fix-acceptance.md`''

## 回滚

```bash
B=/root/backups/fix-special-check-model-library-20261215_192500
cd /root/workspace/ops-platform-v2
cp $B/SpecialCheckPage.vue frontend/src/modules/special-check/SpecialCheckPage.vue
cp $B/SpecialCheckPage.test.ts frontend/src/modules/special-check/SpecialCheckPage.test.ts
cp $B/ModelLibraryPage.vue frontend/src/modules/model-library/ModelLibraryPage.vue
cp $B/platform-product-shell.spec.js tests/e2e/platform-product-shell.spec.js
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
