# 阶段 B' 第 3 块：model-library.js 迁移到 Vue（模型库）

- 时间：2026-12-15 17:10–17:25
- 范围：`Web_UI/pages/model-library.js` → `frontend/src/modules/model-library/ModelLibraryPage.vue` + `modelLibraryModel.ts`（Vue 3 + TS + naive-ui）
- 备份：`/root/backups/stageB-model-library-20261215_171119/`
- 生产环境：只读、零改动

## 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `frontend/src/modules/model-library/ModelLibraryPage.vue`（新增） | 模型库 Vue 页：目录/搜索/模型筛选/分组折叠/类型详情/接口字段表/使用场景占位；按钮输入用 naive-ui（NButton/NInput/NSpin） |
| 2 | `frontend/src/modules/model-library/modelLibraryModel.ts`（新增） | 纯逻辑（搜索命中、分组、能力行拆分、字段 meta、默认首类型选择），从旧 JS 逐条提取 |
| 3 | `ModelLibraryPage.test.ts`（11 条）+ `modelLibraryModel.test.ts`（8 条） | 组件/逻辑测试：加载/错误/字段表/搜索/筛选/折叠/页签/刷新/激活/过期请求 |
| 4 | `frontend/src/components/LegacyWidgets.vue` + `.test.ts` | 注册 `dfx-model-library-page` 并渲染 `ModelLibraryPage`；补桥接断言 |
| 5 | `Web_UI/app.html` | `#page-model-library` 内部改为 `<dfx-model-library-page>`；移除 `pages/model-library.js` script；资源版本号重算 |
| 6 | `Web_UI/common/nav.js` | 新增 `initModelLibrary`，进入时派发 `model-library-activate`；pageModules 指向新函数 |
| 7 | `Web_UI/pages/model-library.js`（删除） | 387 行旧实现退役 |
| 8 | `tests/api/model_library_ui.test.js` | 从“读旧 JS 文件”改为静态检查 Vue 组件 + 模型 TS（保留原口径断言） |
| 9 | `tests/e2e/platform-product-shell.spec.js` | 新增模型库 e2e 用例（目录/搜索/筛选/字段表/场景页签） |

## 行为一致性

- 接口：`GET /api/testclaw/model-library`、`GET /api/testclaw/model-library/spec?id=`；错误文案、数据不完整文案、自动选首个非 sample/demo 类型保持一致
- 目录：模型索引（含“全部模型”）、模型/分组折叠状态、搜索按模型名/类型名/search_terms 命中、搜索时忽略模型筛选
- 详情：标题/元信息（模型/分组/产品）、docstring/脚本 Handler/能力行、入参出参字段表（必填/默认值/title/单位范围示例）、无接口/无字段提示
- 使用场景：占位说明与旧实现一致
- 交互：模型索引切换/取消并打开首类型、搜索、刷新重载、返回按钮走 `goBackToPreviousPage`
- 旧 `#ml-*` 元素 id、`ml-*` CSS 类保留；未新增设计样式

## 验证

- 定向：`npx vitest run src/modules/model-library src/components/LegacyWidgets.test.ts` 27/27（ModelLibraryPage 12、modelLibraryModel 8、LegacyWidgets 7）
- 全量 vitest：23 文件 / 291 用例全绿，exit 0
- 全量 jest：138 套件 / 3032 用例全绿
- `vue-tsc --noEmit` 零错误
- 护栏：版本号一致、产物指纹一致、Web_UI 锚点全过
- 本地 Playwright（本机 Chrome）：模型库新 e2e 用例通过；看板 + 专项检查 + 模型库 3 条一起跑 3/3 通过（17.4s）
- 真实测试环境：加载 `console-assets/console.js?v=013b42f28b`，旧 model-library.js 不再加载；页面框架/页签正常；因临时身份 403 显示“模型库加载失败：HTTP 403”（与旧实现一致），console 零 error；截图 `_work/stageB/model-library-after.png`
- 独立子 agent 验收：通过（无阻断项）。按验收意见已修复 3 个次要偏差：搜索框恢复旧 `#ml-search-input`/`filter-input ml-search` 样式（34px/边框/13px，实测与旧版一致）、页头 margin/padding/border 与旧版一致、零 spec 模型搜索显示“没有匹配的类型。”且不渲染空分组头（新增单测）。复核：`ModelLibraryPage.vue` 与模型 TS 哈希一致、本地 Playwright 模型库用例通过、护栏全过
- 生产环境零改动

## 回滚

```bash
B=/root/backups/stageB-model-library-20261215_171119
cd /root/workspace/ops-platform-v2
cp -a $B/model-library.js Web_UI/pages/model-library.js
cp -a $B/app.html Web_UI/app.html
cp -a $B/nav.js Web_UI/common/nav.js
cp -a $B/LegacyWidgets.vue frontend/src/components/LegacyWidgets.vue
cp -a $B/LegacyWidgets.test.ts frontend/src/components/LegacyWidgets.test.ts
cp -a $B/model_library_ui.test.js tests/api/model_library_ui.test.js
cp -a $B/console.js Web_UI/console-assets/console.js
cp -a $B/console.css Web_UI/console-assets/console.css
cp -a $B/console-assets.manifest.json Web_UI/console-assets.manifest.json
rm -rf frontend/src/modules/model-library
```
