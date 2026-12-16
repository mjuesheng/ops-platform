# 知识库（运维经验库）页面 Vue 迁移（2026-12-16）

- 时间：2026-12-16 15:12–16:10
- 范围：`Web_UI/pages/experience-library.js`（965 行 legacy 页面）→ `frontend/src/modules/knowledge-library/`（Vue 3 + TS + naive-ui）；知识库页头/标签/全局桥迁到 `KnowledgeLibraryPage.vue`；产品知识库面板由知识库页驱动。
- 备份：`/root/backups/kb-migration-20261216_151214/`（15 个原文件 + `console-assets/` 2 个文件 + `MANIFEST.sha256`，共 17 项）
- 生产环境：`/root/workspace/ops-platform` 只读、未触碰
- 测试环境服务：最终已重建并重启（`ops-platform-v2-test.service` active，PID 2518493）；`/test/` 已加载新 `console-assets`（`console.js?v=a11863c2f3`、`console.css?v=91da1a16fb`）
- 独立验收：首轮 **FAIL**（High：选中文本浮层按钮真实鼠标点击失效），修复后二轮复验见 `D:\core3\_ops-refactor\_work\kb\acceptance.md`（以该记录为准）
- 交付文档：`D:\core3\_ops-refactor\知识库Vue迁移_20261216.md`

## 新增
- `frontend/src/modules/knowledge-library/knowledgeLibraryModel.ts`：纯逻辑（错误码翻译、stale 同步提示、Markdown 委托/兜底、锚点、AI 提示词、相对路径归一、外链判断、expId 深链解析、文件树分组/折叠、搜索视图、提交视图、统计视图与按人口径、expId 高亮）。
- `frontend/src/modules/knowledge-library/ExperienceLibraryPanel.vue`：经验库面板（文件树、搜索、Markdown 正文、经验统计、提交历史、AI 修改跳转、选中文本浮层），沿用既有 id/类名并改用 NInput/NButton/NCollapse/NCard/NStatistic/NProgress/NDataTable/NSpin/NEmpty 等 naive-ui 组件。
- `frontend/src/modules/knowledge-library/KnowledgeLibraryPage.vue`：知识库页头（知识库 / 返回 / 刷新）、两个标签（运维经验库 / 产品知识库）、两个面板；保留全局桥 `switchKbTab / kbRefresh / destroyProductLibraryPage / elOpenAiSession / elOpenAiSessionForSelection`；监听 `knowledge-library-activate/deactivate`（在 `#page-cache` 时不提前加载，进入页面才加载并读取 `location.hash` 的 `expId`）。
- 测试：`knowledgeLibraryModel.test.ts`（24）、`ExperienceLibraryPanel.test.ts`（26）、`KnowledgeLibraryPage.test.ts`（10），共 60 条。

## 修改
- `frontend/src/modules/product-library/ProductLibraryPanel.vue`：移除自身注册的 window 桥与旧 `switchKbTab/kbRefresh/destroyProductLibraryPage`；`defineExpose({ activate, refresh, reset, closeDetail })`，由 `KnowledgeLibraryPage` 驱动。
- `frontend/src/modules/product-library/ProductLibraryPanel.test.ts`：适配 expose 方法；标签/面板 DOM 与全局桥断言移入 `KnowledgeLibraryPage.test.ts`。
- `frontend/src/components/LegacyWidgets.vue` / `LegacyWidgets.test.ts`：注册/渲染 `dfx-knowledge-library-page` → `KnowledgeLibraryPage`（替换 `dfx-product-library-page`）。
- `frontend/src/legacy.d.ts`：补充全局桥可选类型。
- `Web_UI/app.html`：`#page-experience-library` 改为挂载 `<dfx-knowledge-library-page>`；移除 `pages/experience-library.js` script 引用、静态 `#el-sel-float` 按钮与旧静态 markup；重新盖章 console-assets 版本号。
- `Web_UI/common/nav.js`：`experience-library` 入口改为 `initExperienceLibrary/destroyExperienceLibrary`，派发 `knowledge-library-activate/deactivate` 事件。
- `tests/api/experience_library_ui.test.js`：改为 Vue 迁移后的静态守据（旧脚本退役、app.html/nav 挂载、结构 id/类名、提示词/Markdown/只读、全局桥、浮层点击/锚点改写/单次解码回归锚点）；原纯函数行为测试迁移到 vitest（jest 该文件 21 → 8 个用例，全仓 2941 → 2928；vitest 新增 60 个用例）。
- `tests/api/testclaw_experience_link.test.js`：静态断言改指向新 Vue 文件与 expId 深链实现。
- `tests/api/product_library_ui.test.js`：全局桥位置改到 `KnowledgeLibraryPage.vue` 并收紧为 `win.switchKbTab = switchKbTab` 等精确赋值断言。
- `tests/e2e/product-library.spec.js`：刷新按钮选择器改为 `getByRole('button',{name:'刷新',exact:true})`；其余断言未变。
- `Web_UI/console-assets/console.js|console.css`、`Web_UI/console-assets.manifest.json`：`cd frontend && npm run build` + `check_console_assets.js --write` + `stamp_asset_versions.js --write` 生成。

## 删除
- `Web_UI/pages/experience-library.js`（965 行旧实现）。

## 验收首轮问题与修复
- **High**：浮层「✎ 让 AI 修改」用真实鼠标点按钮文字失效（`mousedown` 目标是 naive-ui 内部 `span.n-button__content`，原判断只认 `target.id === 'el-sel-float'`，浮层在 `mousedown` 先被隐藏导致 `click` 落空）。修复：`onDocumentMouseDown` 用 `target.closest('#el-sel-float') || floatHostElement().contains(target)`（`floatHostElement()` 从 NButton 组件实例取 `$el`）。单测改为在内部 span 上派发 `mousedown` + 点击；另加真实 Chrome 临时 fixture 用真实鼠标点按钮中心验证弹窗打开（2/2 passed）。
- **Medium（既有）**：正文页内锚点在真实页面点击整页跳走（`platform-product.js` 捕获阶段可能把 `href` 改写成同页绝对地址）。在 `onViewClick` 中兼容：同 origin/pathname 且带 hash 的链接取回 `anchor.hash` 当页内锚点；真实 Chrome 验证点击后仍停留在经验库页面。未改 `Web_UI/common/platform-product.js`。
- Low/Nit 一并修：相对 `.md` 不再二次 `decodeURIComponent`（模型只接收已解码 href）；`#el-head` 未加载时为空不再显示 `" @ "`；无 `recent_windows` 时不渲染「全部」按钮；无作者时不渲染空 NDataTable；分类列头恢复窗口口径 `title` 提示；清理 `/tmp/rput-*.b64`；补 changelog。
- **最终验收 Medium 修复**：提交历史的展开箭头 `.n-data-table-expand-trigger` 点击与行点击叠加导致切换两次相互抵消（点箭头没反应）。`commitRowProps.onClick` 现在跳过 `button, a, .n-data-table-expand-trigger`（箭头自带 toggle 只执行一次）；单测补「点箭头只切换一次」与「点行其他单元格也可切换」（vitest 466→468），`knowledge-library-layout.spec.js` 补真实浏览器点箭头收起/展开断言。
- 测试补强：搜索/文件读取过期响应竞态用例、提交作者邮箱/完整 sha 断言、窗口作者集合区分（李四只在全量存量出现）、resize/空选区隐藏浮层、卸载后事件监听清理与晚到响应不渲染、页面卸载 reset 与产品标签重复点击刷新、静态断言收紧。

## 行为说明
- 与旧实现一致：文件树分组/折叠（`el:tree:collapsed`）、搜索 300ms 防抖与清空、Markdown 复用 `formatMessageContent(…, {allowRelativeLinks:true})` + 兜底转义、标题锚点/页内锚点/仓库 `.md` 相对链接/外链新标签、expId 深链（`/ids` 索引 → 搜索兜底 → 高亮 `.el-exp-highlight` + 滚动）、统计四区块/活跃度窗口/合计/口径 note、提交历史最近 20 条与展开详情、AI 修改提示词与 `src=el`、只读无写请求。
- 两处有意改进：页头刷新同时重载文件树 + 统计 + 提交历史（旧实现经验标签下只重载文件树）；正文链接带协议（http/https/…）不再被误当仓库内 `.md` 相对文件。
- 未改 `Web_UI/css/*`；旧 KB 专用 CSS 规则保留（共享 CSS 红线），JS 已无入口。

## 验证（最终修复后）
- 远端：`vue-tsc --noEmit` 0；`npx vitest run` **33 files / 468 tests passed**；`npx jest --no-coverage` **136 suites / 2928 passed**；`npm run test:node` **35/35**；`stamp_asset_versions --check`、`check_console_assets`、`check_webui_anchors --quiet`、`check_test_baseline` 全过；`bash docs/api/check_apis.sh` exit 0（测试用例 2845、覆盖充足）。
- 本地真实 Chrome（本地副本，`BASE=''`）：`knowledge-library-layout.spec.js` 1（含展开箭头断言）、`product-library.spec.js` 1、`platform-product-shell.spec.js` 11、`data-view.spec.js` 1、`ops-overview-dataview.spec.js` 1、`test-plan-grid.spec.js` 2，共 **17 passed**。
- 服务：已重启（PID 2518493，17:31 左右）；`/test/` 200、HTML 含 `dfx-knowledge-library-page` 且不含 `pages/experience-library.js`；`console.js?v=a11863c2f3` 200 大小 1649046；`test_plan_grid` 的 `acg/2026/overall` 行保持（content 5374 字符）。
- 已知观察：`tests/e2e/experience-library-ai-thread.spec.js` 依赖 `localhost:80` 真实服务（非本轮范围）；整文件跑时第一条用例在 ai-assistant 的 `src`/预填输入时序上失败（用旧 build 对照同样失败，属既有竞态）；经验库页 `window.elOpenAiSession` 可用且 6/7 通过。

## 回滚
```bash
B=/root/backups/kb-migration-20261216_151214
cd /root/workspace/ops-platform-v2
cp -a "$B/Web_UI/app.html" Web_UI/app.html
cp -a "$B/Web_UI/pages/experience-library.js" Web_UI/pages/experience-library.js
cp -a "$B/Web_UI/common/nav.js" Web_UI/common/nav.js
cp -a "$B/console-assets/." Web_UI/console-assets/
node scripts/check_console_assets.js --write   # 旧产物恢复后重新生成 manifest（备份未含旧 manifest）
cp -a "$B/frontend/src/components/LegacyWidgets.vue" frontend/src/components/LegacyWidgets.vue
cp -a "$B/frontend/src/components/LegacyWidgets.test.ts" frontend/src/components/LegacyWidgets.test.ts
cp -a "$B/frontend/src/modules/product-library/ProductLibraryPanel.vue" frontend/src/modules/product-library/ProductLibraryPanel.vue
cp -a "$B/frontend/src/modules/product-library/ProductLibraryPanel.test.ts" frontend/src/modules/product-library/ProductLibraryPanel.test.ts
cp -a "$B/frontend/src/legacy.d.ts" frontend/src/legacy.d.ts
cp -a "$B/tests/api/experience_library_ui.test.js" tests/api/experience_library_ui.test.js
cp -a "$B/tests/api/testclaw_experience_link.test.js" tests/api/testclaw_experience_link.test.js
cp -a "$B/tests/api/product_library_ui.test.js" tests/api/product_library_ui.test.js
cp -a "$B/tests/e2e/product-library.spec.js" tests/e2e/product-library.spec.js
rm -rf frontend/src/modules/knowledge-library
# 重新盖章 console-assets 版本号并重启测试环境服务
node scripts/stamp_asset_versions.js --write
systemctl restart ops-platform-v2-test.service
```
