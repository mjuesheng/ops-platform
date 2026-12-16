# 阶段 B' 第 4 块：product-library.js 迁移到 Vue（产品知识库）

- 时间：2026-12-15 17:48–18:15
- 范围：`Web_UI/pages/product-library.js` → `frontend/src/modules/product-library/ProductLibraryPanel.vue` + `productLibraryModel.ts`（Vue 3 + TS + naive-ui）
- 备份：`/root/backups/stageB-product-library-20261215_180000/`（MANIFEST.sha256：app.html、LegacyWidgets.vue/.test.ts、旧 product-library.js）
- 生产环境：只读、零改动

## 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `frontend/src/modules/product-library/ProductLibraryPanel.vue`（新增） | 产品知识库 Vue 面板：页头/同步失败提示/服务端分页列表（NDataTable remote）/搜索（800ms 防抖+回车立即）/列筛选+已选 chip/排序/列设置/分页/详情抽屉；表格与按钮用 naive-ui（NDataTable/NInput/NButton/NPopover/NCheckbox/NSpin/NTag） |
| 2 | `frontend/src/modules/product-library/productLibraryModel.ts`（新增） | 纯逻辑逐条从旧 JS 提取：种类标签、日期格式化、筛选项标签/模块缩进、模块信息、范围文案、详情元信息、查询参数、旧 SmartTable 状态/列可见性持久化格式解析 |
| 3 | `ProductLibraryPanel.test.ts`（23 条）+ `productLibraryModel.test.ts`（10 条） | 标签切换/刷新/错误/同步警告/分页/排序/筛选+chip/搜索/IME/列设置边界/详情抽屉/Esc+关闭按钮焦点归还/kbRefresh 桥/destroy 重初始化/过期列表+overview+详情响应丢弃/共 0 条/刷新失败 toast/模型纯函数 |
| 4 | `frontend/src/components/LegacyWidgets.vue` + `.test.ts` | 注册 `dfx-product-library-page` 并渲染 `ProductLibraryPanel`；补桥接断言（13 个元素） |
| 5 | `Web_UI/app.html` | `#kb-panel-product` 内部改为 `<dfx-product-library-page>`；移除旧抽屉/mask 静态 DOM（改由组件 Teleport 到 body，位置一致）；移除 `pages/product-library.js` script；资源版本号重算（console.js?v=ae71c90983、console.css?v=8029a1ab86） |
| 6 | `Web_UI/pages/product-library.js`（删除） | 414 行旧实现退役 |
| 7 | `tests/api/product_library_ui.test.js`（新增） | 静态守住：组件挂载、旧文件已删、只读接口与旧持久化键、全局桥、抽屉 id/字段结构 |
| 8 | `tests/e2e/product-library.spec.js`（新增） | 本地 Chrome e2e：标签切换、列表、搜索、筛选+chip 移除、排序、列设置、翻页、详情抽屉（Esc/关闭按钮都归还焦点）、页头刷新、抽屉打开时切标签自动关闭 |

## 行为一致性

- 接口：`GET /api/testclaw/product-library/overview`、`/cards`、`/cards/:id`（只读，无写请求）；错误口径与旧实现一致
- 列表：服务端分页 20/50/100/200，页码「第 x–y 条，共 n 条」；产品/模块/种类多选筛选（筛选 chip 可单独移除）、列排序 asc/desc、搜索 800ms 防抖+回车立即提交、列设置（localStorage `product_library_columns` / `_state` 与旧版同样的 v2 格式）
- 详情抽屉：元信息 13 项、适用范围、知识陈述、来源引用、派生结论、知识缺口、原始卡片 JSON；点标题/行空白打开，遮罩/关闭按钮/Esc 关闭，焦点归还触发按钮
- 桥：`switchKbTab('product'/'experience')`、`kbRefresh()`、`destroyProductLibraryPage()`、`plCloseDetail()` 仍挂在 window，`experience-library.js` 与 app.html onclick 调用点不变
'- 旧 `#pl-*` id 与 `pl-*` CSS 类保留；抽屉 DOM 通过 Teleport 仍挂在 body 下（与旧静态位置一致）
- 已知低差异（按“使用 naive-ui 已有组件”的约定保留）：列筛选弹窗采用 naive-ui 原生交互（勾选暂存、点「确认」生效、弹窗内「重置」清除，无单独「全部」勾选）；旧 SmartTable 是勾选即发请求且带「全部」。服务端参数与筛选结果一致。
- 隐藏最后一列时保持该列并 toast「至少保留一列」（与旧 SmartTable 一致）；筛选项标签拼装抽为单一 helper'

## 验证

- 定向：`npx vitest run src/modules/product-library src/components/LegacyWidgets.test.ts` 40/40（ProductLibraryPanel 23 + productLibraryModel 10 + LegacyWidgets 7）
- 全量 vitest：25 文件 / 324 用例全绿，exit 0
- 全量 jest：139 套件 / 3036 用例全绿
- `vue-tsc --noEmit` 零错误
- 护栏：版本号一致（39 引用 / 0 更新）、产物指纹一致、Web_UI 锚点全过
- 本地 Playwright（本机 Chrome）：`knowledge-library-layout.spec.js`（原有知识库用例）+ 新增 `product-library.spec.js` 一起 2/2 通过；本地副本定向 vitest 40/40
- 真实测试环境：加载 `console-assets/console.js?v=ae71c90983`、`console.css?v=8029a1ab86`，旧 `product-library.js` 不再请求；标签切换/页头刷新/切回经验库正常；因临时身份，overview 403 显示“产品知识库加载失败：当前是内网免登录白名单的临时身份，不能代表真实操作人。请从 IDTrust 正式登录后再操作。”（与旧实现一致），console 零 error
- 独立子 agent 验收：
  - 第 1 轮：功能/回归/破坏性验证/真实浏览器/测试环境探测全部通过，但结论「不通过（阻断）」——测试完整性：1 处名不副实断言（切标签前未打开抽屉即断言关闭）+ 8 类异常/边界/回归点缺自动化测试。
  - 已修复：打开抽屉后再切标签（单测 + e2e）、新增 9 条组件测试（destroy 重初始化、共 0 条、刷新失败 toast、列表/overview/详情过期响应、IME、至少保留一列 toast、关闭按钮+焦点归还）、e2e 补关闭按钮与标签切换关闭抽屉、补 L2 toast、合并筛选项标签 helper、同步本地 e2e 副本测试文件。
  - 第 2 轮复验：**通过（不阻断）**。原恒真断言已修复（破坏性案例 D：删掉切标签关闭抽屉后测试变红 1 failed/22 passed）；新增测试均为有效断言（案例 E：删详情过期守卫后“快速切卡”变红）；L2 toast、N1 标签 helper 合并、N2 本地副本同步均消除；L1（naive-ui 原生筛选弹窗）作为已记录低差异保留。
  - L3（低，新增，已关闭）：`destroyProductLibraryPage()` 用例对 `initialized=false` 不敏感——已补强：destroy 后令 overview 失败，断言只请求 `/overview`、`#pl-table` 内联错误「产品知识库加载失败：重新初始化失败」、无 toast、旧行清空（若误走 refresh 会 toast 并保留旧行）；随后恢复 overview 成功并断言重新请求 overview+cards 且渲染 2 行。敏感性：临时删除 `initialized.value = false;` 时该用例变红（1 failed / 22 passed），恢复后 `ProductLibraryPanel.vue` sha256 一致（`33d173f6…1bff87`）。
  - 第 3 轮快速确认：L3 关闭，最终结论维持通过（`ProductLibraryPanel.test.ts` 最终 sha256 `be8c92a5…e9956`；vue 未变 `33d173f6…1bff87`；e2e spec `5dc7386e…0dbc236`）。
## 回滚

```bash
B=/root/backups/stageB-product-library-20261215_180000
cd /root/workspace/ops-platform-v2
cp -a $B/pages/product-library.js Web_UI/pages/product-library.js
cp -a $B/app.html Web_UI/app.html
cp -a $B/frontend/LegacyWidgets.vue frontend/src/components/LegacyWidgets.vue
cp -a $B/frontend/LegacyWidgets.test.ts frontend/src/components/LegacyWidgets.test.ts
rm -rf frontend/src/modules/product-library tests/api/product_library_ui.test.js tests/e2e/product-library.spec.js
# console-assets 保持当前构建（仍含已迁移页面），重算页面引用的版本号：
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
