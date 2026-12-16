# 专项检查：序号去 #、列宽对齐调整、精简表头筛选与排序

- 时间：2026-12-16 09:45–10:10
- 范围：`frontend/src/modules/special-check/`（页面/详情/模型与测试）、`tests/e2e/platform-product-shell.spec.js`
- 备份（修改前版本，取自 git HEAD `bf6769e`）：`/root/backups/special-check-columns-20261216_095500/`（含 MANIFEST.sha256）
- 生产环境：只读、零改动

## 用户反馈

1. 序号列为什么带 `#`；
2. 列宽不合理，需要重新调整；
3. 该居中的居中；
4. 去掉部分表头筛选：名称、描述；
5. 去掉部分升降序：执行范围；
6. 检查项详情最上面的序号样式也有问题。

## 改动

| # | 项 | 说明 |
| --- | --- | --- |
| 1 | 序号显示 | 列表序号列去掉 `#` 前缀，直接显示检查项序号（如 `1`、`SC-01`）。`#` 来自旧版 SmartTable 渲染字符串 `#${row.id}`，迁移时被保留 |
| 2 | 列宽（`specialCheckModel.ts` 的 `SC_COLUMN_DEFS`） | 所有列明确宽度：序号 72 / 名称 210 / 描述 310 / 环境类型 100 / 测试类型 160 / 工具依赖 110 / 执行范围 112 / 操作 84（合计 1158），描述最宽、名称次之，序号与操作最窄 |
| 3 | 表格最小宽度 | 新增 `scTableScrollX(visibleKeys)`：最小宽度 = 可见列宽之和（操作列始终保留），替代固定 `scroll-x=1000`；宽屏铺满容器、窄屏才横向滚动（操作列仍固定右侧），隐藏列后最小宽度同步变小 |
| 4 | 对齐 | 新增列定义 `align` 字段并透传到 naive `NDataTable` 的 `align`/`titleAlign`：序号、环境类型、测试类型、工具依赖、执行范围、操作居中；名称、描述左对齐。标签链路（`.sc-tags` flex 容器）额外 `justify-content:center` 才能真正居中；操作列「详情」按钮随单元格居中 |
| 5 | 去掉名称/描述表头筛选 | `name`/`description` 的 `filterKind` 改为 `none`，不再渲染表头筛选图标与文本筛选弹窗；删除页面里的 `nameFilter`/`descriptionFilter`、`renderTextFilter` 与 `.sc-text-filter` 样式；`scFilterItems` 只保留顶部搜索关键词（仍匹配名称/描述/序号/范围/标签） |
| 6 | 去掉执行范围排序 | `scope` 的 `sortable` 改为 `false`，表头不再有升降序图标；当前排序能力仅保留序号、名称两列（均首次升序、之后升序/降序切换） |
| 7 | 详情序号样式 | 详情最上面的序号由 `NTag`（默认会显示成一个小灰块）改为 naive `NText` 纯文本「序号 1」，沿用旧的弱化色 + 等宽小字（12px，`--t2`），去掉块状背景和内边距，视觉上与标题/描述层级协调 |
| 8 | 测试 | `specialCheckModel.test.ts`（13 条）：列定义断言改为仅 id/name 可排序、仅 envs/types/deps/scope 多选筛选、name/description/id/ops 无筛选；`scFilterItems` 改为关键词单参数并覆盖名称/描述搜索（13 条）；`SpecialCheckPage.test.ts`（13 条）：新增表头图标断言（名称/描述无筛选、执行范围无排序、其余四种多选筛选）、顶部搜索仍匹配名称/描述、详情序号为「序号 SC-01」且无 `.n-tag`；`SpecialCheckDetail.test.ts`（5 条）：详情序号断言改为「序号 SC-01」并确认使用 `NText` 而非 `NTag`；e2e 同步断言并移除旧名称文本筛选流程，列宽/对齐/无 `#` 断言保留 |

## 验证

- 定向：`npx vitest run src/modules/special-check` 3 文件 / **31 条**通过（model 13 + detail 5 + page 13）
- 全量 vitest：**27 文件 / 349 条**全绿；全量 jest：**139 套件 / 3036 条**全绿
- `vue-tsc --noEmit` 零错误；护栏版本号（`console.js?v=b2ce3364ef`、`console.css?v=5969ff19be`）、产物指纹、Web_UI 锚点全部通过
- 本地真实 Chrome：`platform-product-shell.spec.js -g "专项检查"` 通过
- 真实测试环境（10.84.48.204，只读 GET）实测：
  - 详情最上面序号显示为「序号 1」纯文本（弱化色、等宽小字、无灰块），与标题/描述排版正常
  - 表头图标：序号 sort=true/filter=false；名称 sort=true/filter=false；描述 sort=false/filter=false；环境类型/测试类型/工具依赖/执行范围 sort=false/filter=true；操作 sort=false/filter=false（符合本轮要求）
  - 列宽实测 72/211/311/100/161/110/112/84，表宽 1162 与容器一致；对齐与标签居中正常；首行序号显示 `1`，详情徽标显示 `1`；console 零 error
- 截图：`_ops-refactor/_work/ui-audit/86_sc_columns_fixed.png`、`87_sc_no_filter_sort.png`、`86_sc_detail_badge.png`
- 独立子 agent 验收：**通过（不阻断）**，记录 `_ops-refactor/_work/stageB/fix-columns-acceptance.md`。3 轮要求全部确认：序号去 #、列宽/对齐/scTableScrollX、去名称/描述表头筛选与执行范围排序、详情序号改 NText「序号 n」；远端全量 vitest 27/349、jest 139/3036、vue-tsc 0、护栏全过；本地 Chrome e2e 通过 + 30/30 几何/交互探测；真实环境只读探测 37/37；破坏性验证 D1–D5 均真红并恢复，最终哈希与验收前一致；共享 CSS 未改、生产未触碰。残余仅 3 个 nit（测试条件断言、e2e 一个未断言的中间变量、e2e 宽度为区间断言，均有单测/探测补强）。

## 回滚

```bash
B=/root/backups/special-check-columns-20261216_095500
cd /root/workspace/ops-platform-v2
for f in \
  frontend/src/modules/special-check/SpecialCheckPage.vue \
  frontend/src/modules/special-check/SpecialCheckDetail.vue \
  frontend/src/modules/special-check/specialCheckModel.ts \
  frontend/src/modules/special-check/SpecialCheckPage.test.ts \
  frontend/src/modules/special-check/SpecialCheckDetail.test.ts \
  frontend/src/modules/special-check/specialCheckModel.test.ts \
  tests/e2e/platform-product-shell.spec.js; do
  cp -a "$B/$f" "$f"
done
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
```
