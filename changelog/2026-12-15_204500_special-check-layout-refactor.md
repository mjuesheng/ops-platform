# 专项检查页面布局重构（Vue 最佳实践 + naive-ui 组件化）

- 时间：2026-12-15 20:19–20:45
- 范围：`frontend/src/modules/special-check/`（页面重构 + 新增详情组件与纯逻辑模型）、`tests/e2e/platform-product-shell.spec.js`
- 备份（重构前版本）：`/root/backups/special-check-layout-20261215_203500/`（SpecialCheckPage.vue/test、platform-product-shell.spec.js + MANIFEST.sha256）
- 生产环境：只读、零改动

## 重构目标

用户要求：基于 Vue 最佳实践重新优化专项检查页面布局。按「使用已有组件库资源、不另造设计」的约定，把页面布局与详情改用 naive-ui 布局/展示组件，同时拆分页面逻辑、保持全部既有行为与可访问性。

## 改动

| # | 改动 | 说明 |
| --- | --- | --- |
| 1 | 新增 `specialCheckModel.ts` | 纯逻辑/类型拆出：列定义（筛选类型、固定列、分页尺寸）、列显隐存取、搜索/文本筛选、多选选项/谓词/排序、属性值格式化、详情 9 项属性、代码块、AI 提示词与链接。组件只保留视图状态与交互 |
| 2 | 新增 `SpecialCheckDetail.vue` | 详情抽屉内容独立组件，全部用 naive-ui：`NFlex` 详情头、`NTag` 序号、`NDescriptions`（bordered/3 列/label 置顶）属性表、`NCard` 代码块（标题 + `#header-extra` 复制按钮）、`NCollapse/NCollapseItem` 收纳原始配置、`NSpin` 加载态、`NAlert` 错误态；props/emits 显式类型 |
| 3 | `SpecialCheckPage.vue` 页面布局 | 页面用 flex 纵向三段：头部（`NFlex` 按钮组）→ 概览行（`NFlex` 左 meta + 右工具栏：搜索/清除筛选/列设置）→ `NCard` 表格面板；表格改用 `flex-height` 自动填满剩余高度（替代 `calc(100dvh - 350px)`），分页固定在卡片底部；meta/toolbar 同行在窄屏可换行 |
| 4 | Vue 最佳实践 | `shallowRef` 保存列表/元信息/详情（只整体替换）、`useTemplateRef` 取表格实例、分页改为 `computed` + `page/pageSize` refs（不再 `reactive` 可变对象）、`watch` 统一重置页码、逻辑函数提纯、DSL 型列配置 `as const satisfies` 类型化 |
| 5 | 顺带修复/加固 | 文本筛选/多选筛选变化后页码回到第 1 页（旧 SmartTable 行为）；列设置「至少保留一列」：全部取消时保持最后一列并 toast 提示，不再出现“存储写了 name 但表格只剩操作列”的不一致 |
| 6 | 测试 | 新增 `specialCheckModel.test.ts`（13 条）、`SpecialCheckDetail.test.ts`（5 条，含 NDescriptions 3 列 9 项结构断言）；`SpecialCheckPage.test.ts` 更新详情结构断言并新增列设置保留一列、activate/deactivate 与卸载清理 `scOpenAiSession` 用例（13 条）；e2e 更新为新的详情组件断言，并新增新版面几何断言（概览行 flex、卡片高度 > 300、表格高度 > 300、分页在卡片内、meta 与工具栏同一行、属性表 3 列） |

## 行为保持

- 列表能力不变：只读加载/同步、meta 文案、列筛选（序号无筛选；名称/描述文本子串；其余多选）、已选筛选清除、排序（首次升序，两态切换不取消）、每页条数「20/50/100/200 条/页」、空结果「共 0 条」、搜索、列设置（localStorage `ops_special_check_columns`）、操作列固定右侧、当前行高亮、窄屏抽屉 `min(720px, 100vw)`
- 详情内容不变：9 项属性及顺序、4 类代码块（仅非空）、原始配置 JSON、复制按钮（含 1.2s「已复制」反馈）、让 AI 修改此项/专项检查（提示词逐字保留）、加载/错误文案（`正在加载检查项…` / `加载失败：…`）
- 桥不变：`window.scOpenAiSession`、`special-check-activate` / `special-check-deactivate` 事件

## 验证

- 定向：`npx vitest run src/modules/special-check` 3 文件 / 31 条通过（model 13 + detail 5 + page 13）
- 全量 vitest：**27 文件 / 349 条**全绿；全量 jest：**139 套件 / 3036 条**全绿
- `vue-tsc --noEmit` 零错误
- 护栏：版本号一致（当前 `console.js?v=ec086f3a83`、`console.css?v=a4a5373fd9`）、产物指纹一致、Web_UI 锚点全过
- 本地真实 Chrome：`platform-product-shell.spec.js -g "专项检查"` 通过（含筛选/排序/列设置/详情/窄屏抽屉）
- 真实测试环境（10.84.48.204，只读 GET）实测新版面：
  - 页面：`.sc-overview` display:flex，meta 与工具栏同一行（y 差 < 24）；`.sc-list-card` 1164×781（`n-card`），`#sc-table` 1162×759 填满卡片，分页底部 y=930 < 卡片 bottom 979；102 条真实数据 15 行可见 + 滚动，console 零 error
  - 详情：`sc-detail-head` flex；`NDescriptions` 9 个表头 + 9 个内容单元格（table 排版，label 11px、带边框）；代码块为 `NCard`（header flex，「检查命令」等 + 复制按钮），`sc-pre` padding 10px 12px；原始配置在 `NCollapse` 内，点击展开后完整 JSON 可见；行高亮 active td `rgb(37,44,53)` vs 普通 `rgb(25,29,36)`
  - 截图：`_work/stageB/layout-sc-list.png`、`_work/stageB/layout-sc-drawer.png`
'- 独立子 agent 验收：**通过，可交付，不阻断**（记录：`_ops-refactor/_work/stageB/layout-acceptance.md`）。验收覆盖：本地临时浏览器 76 项检查全过（1440/650 布局、列表交互、详情组件、加载/错误态、复制/AI/关闭、提示词与旧版逐字一致）、真实测试环境只读探测 63 项全过（仅 GET、console 零 error）、3 处破坏性验证真红后恢复且哈希一致（表格 flex 样式塌陷、`.sc-pre` 样式、`scFilterItems` 名称筛选）。残余 2 个 Low 已关闭：① 补充 NDescriptions 3 列结构断言（单测 + e2e `descColCount=3`）；② 补充 activate/deactivate 事件与卸载清理 `window.scOpenAiSession` 单测。Info：详情「超时」缺失旧版经 `scMeta` 也是显示 `—`，行为一致。最终关键哈希：SpecialCheckPage.vue `79c5d648…`、SpecialCheckDetail.vue `2ca27c57…`、specialCheckModel.ts `86850bce…`、SpecialCheckPage.test.ts `2025112b…`、SpecialCheckDetail.test.ts `1f2de810…`、e2e spec `210f9209…`、console.js `ec086f3a…` / console.css `a4a5373f…`'

## 回滚

```bash
B=/root/backups/special-check-layout-20261215_203500
cd /root/workspace/ops-platform-v2
cp $B/SpecialCheckPage.vue frontend/src/modules/special-check/SpecialCheckPage.vue
cp $B/SpecialCheckPage.test.ts frontend/src/modules/special-check/SpecialCheckPage.test.ts
cp $B/platform-product-shell.spec.js tests/e2e/platform-product-shell.spec.js
rm -f frontend/src/modules/special-check/SpecialCheckDetail.vue \
      frontend/src/modules/special-check/SpecialCheckDetail.test.ts \
      frontend/src/modules/special-check/specialCheckModel.ts \
      frontend/src/modules/special-check/specialCheckModel.test.ts
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
