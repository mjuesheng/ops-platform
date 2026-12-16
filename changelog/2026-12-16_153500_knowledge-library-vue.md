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

## UI 细节优化（12-16 18:00）
- **标题与下方间距**：`KnowledgeLibraryPage.vue` 的 `.knowledge-library-page > .header` 补回 `margin: 0 0 var(--section-gap, 16px)`（页面标题被包进组件根元素后，全局 `.business-page > .page-container > .header` 规则不再命中，原先标题与选项卡间距为 0）；实测 1440 宽下标题底部到 tabs 20px（断言 12–24px）。
- **产品知识库表格内容居中**：`ProductLibraryPanel.vue` 六列（产品/模块/标题/种类/来源/批准时间）统一 `align: 'center'`（表头跟随居中）；标题按钮 `.kb-text-action` 是 `display:block; width:auto`，仅改 `text-align:center` 只作用于按钮内容盒、按钮盒子仍贴左（首轮验收发出 High 后修正）；最终用 `.product-library-panel :deep(.pl-title .kb-card-title) { display:inline-block; max-width:100%; text-align:left; vertical-align:bottom; }` 让按钮盒由 td 居中、文字内部左对齐以保留长标题省略号，并以几何断言（按钮盒中心 vs td 内容中心 ≤1px）回归。
- **搜索框聚焦效果与输入框一致**：知识库两个搜索框（运维经验库 `#el-search-input`、产品知识库 `.pl-search-wrap input`）补齐与 `ModelLibraryPage.vue` 相同的 NInput CSS 变量（34px 高、13px 字、12px 内边距、6px 圆角、`surface-3` 背景、边框 `var(--input-border)`、聚焦边框 `var(--c)` + `0 0 0 3px rgba(0,212,255,0.15)` 柔光、光标 `var(--c)`），并用 `:deep(input:focus-visible) { outline: none !important; }` 去掉旧 `#page-experience-library input:focus-visible` 叠出的内层方框；e2e 改为 `expect.poll` 等过渡结束。注：模型库 `#ml-search-input` 既有内层 outline（`#page-model-library :focus-visible`，本轮未改）仍保留，不纳入本次修改范围。
- **注意列表**：新增 `docs/standards/注意列表.md`（副本 `D:\core3\_ops-refactor\注意列表.md`），记录本次 3 类问题以及此前迁移中反复出现的交互/链接/旧样式遗留问题与验收检查项，后续重点监视；按首轮验收 Low 修正了第 1 条（不称「与其他页面一致」，以全局 `--section-gap` 规则为准）和第 3 条（标明模型库自身仍带内层 outline）。
- **测试**：`ProductLibraryPanel.test.ts` 增加表格列内容居中（th/td inline `text-align: center`）1 条；`tests/e2e/knowledge-library-layout.spec.js` 增加标题-选项卡间距（12–24px）与搜索框聚焦样式断言；`tests/e2e/product-library.spec.js` 增加表头/单元格居中、标题按钮盒几何居中（偏移 ≤1px）与产品搜索框聚焦样式断言；`tests/api/experience_library_ui.test.js`、`tests/api/product_library_ui.test.js` 增加对应静态锚点。
- **验证**：`vue-tsc --noEmit` 0；`npx jest --no-coverage` **136 套件 / 2929 通过**；`npx vitest run` **33 文件 / 469 通过**；`npm run test:node` **35/35**；四项护栏与 `bash docs/api/check_apis.sh` exit 0；本地真实 Chrome 6 个 e2e spec **17 passed**（建议 `--workers=1` 串行运行，并行运行偶发 platform-product-shell 首条 30s 超时，单独/串行通过）；临时 fixture 实测标题间距 20px、搜索框聚焦 `borderColor rgb(112,180,239)` / `boxShadow rgba(0, 212, 255, 0.15) 0px 0px 0px 3px` / 内层 outline 无、表格 th/td 居中，截图存 `D:\core3\_ops-refactor\_work\kb\polish\`。
- **服务**：重建 console-assets（`console.js?v=5cc6c121b4`、`console.css?v=ece6948643`）并重启测试环境服务（PID 2652493）；最终验证 vitest 33/469、jest 136/2929、node 35/35、vue-tsc 0、四项护栏与 check_apis exit 0；本地真实 Chrome 6 个 e2e spec 串行 17 passed，标题按钮盒中心相对 td 内容中心偏移 -0.5px（长标题截断正常，截图 `_work\kb\polish\polish-product-centered.png`）。
## 阅读区高度优化（12-16 18:40）
- **问题**：经验库「经验文件」与右侧「经验正文」沿用全局 `pages.css` 的 `height: clamp(420px, 59vh, 740px)`（1440×900 下 531px，1920×1080 下 637px），而页面实际可用高度更大（面板区高度约 693/873px），底部留白、正文阅读区高度受限。
- **修复**（`ExperienceLibraryPanel.vue` scoped 样式覆盖，不改共享 `Web_UI/css/pages.css`）：`.experience-library-panel` 改定高 flex 列布局 `height:100%`；`.kb-reading` 改 `flex:1 0 0`、`min-height: max(clamp(420px, 59vh, 740px), calc(100vh - 314px))`、`grid-template-rows: minmax(0, 1fr)`；`.kb-file-panel/.kb-document` 改 `height:auto; min-height:0`；`@media (max-width:760px)` 恢复原有 250px/510px 固定高度与 `grid-template-rows: auto auto`。说明：显式 `min-height` 同时覆盖 flex 项默认的 `min-height:auto`（防止长正文/长文件树把面板撑高，正文只在 `#el-view` 内滚动）并作为展开折叠区时的下限；`flex-basis:0` 让高度由可用空间分配。长正文（60 节）实测只在 `#el-view` 内滚动（scrollHeight 4791 / clientHeight 491），阅读区保持 588px 不变。
- **效果（本地真实 Chrome 实测）**：1440×900 阅读区 531→588px（+57px）；1366×768 453→457px；1920×1080 637→768px（+131px）；800×900 531→610px；650×800 窄屏保持 250/510 不变；默认折叠态下 `#kb-panel-experience` 无滚动条；展开「经验统计」后阅读区保持 586px（不再被压矮到 531px），改为面板内部滚动。
- **测试**：`tests/e2e/knowledge-library-layout.spec.js` 固定 1440×900 视口，新增阅读区高度断言（`>= 视口高度 - 320`、左右面板等高 ±1px、底部紧邻折叠面板 ≤16px、默认无滚动）、打开长正文后只在正文容器内滚动且面板高度不变（±2px）、展开统计后高度保持 ±4px 且面板可滚动；`tests/api/experience_library_ui.test.js` 增加对应静态锚点。
- **注意列表**：新增第 7 条「阅读区/面板高度」及验收检查项。
- **测试补充**：窄屏 650×800 断言恢复 250/510 高度；大屏 1920×1080 断言阅读区 ≥ 视口高度-320 且左右等高；静态锚点补窄屏高度。
- **验证**：`vue-tsc` 0；vitest 33/469；jest 136/2929；node 35/35；四项护栏与 check_apis exit 0；本地真实 Chrome 6 个 e2e spec 串行 17 passed（补大屏/窄屏断言后复跑）；独立验收 **PASS**（无阻塞项，Low/Nit 已按建议修正：归因措辞、窄屏/大屏断言、回填验收结果；记录见 `D:\\core3\\_ops-refactor\\_work\\kb\\acceptance-reading.md`）。
## 页面标题/间距统一（12-16 19:20）
- **环境升级页缺标题**（所有产品）：ACG 分支只渲染 `AcgUpgradePage`（其内部无 `<h1>`），而标题原本只在非 ACG 分支里。改为：`UpgradePage.vue` 在 `AcgUpgradePage` 之前统一渲染 `<header class="header upgrade-head">`（`<h1 id="upgrade-title">环境升级</h1>` + 副标题 `当前产品 · {PRODUCT}` + 刷新按钮），两个产品共用同一页头；`AcgUpgradePage` 新增 `refresh()` 并 `defineExpose({ refresh })`，`UpgradePage.refresh()` 对 ACG 转交子组件刷新（不再对 ACG 调 `/overview`）。页面 padding 统一为 `.main > .page-container` 的 `21px 26px`（≤820px 为 `14px`），`AcgUpgradePage` 不再叠加 padding；标题 h1 用全局 24px/600。
- **模型库标题与下方内容间距**：`ModelLibraryPage.vue` scoped `.model-library-page > .header` 由 `margin:0` 改为 `margin: 0 0 24px`（全局 `.business-page > .page-container > .header` 选择器在组件内层不命中），实测标题底到选项卡顶由 0 → 24px。
- **知识库标题与下方内容间距**：`KnowledgeLibraryPage.vue` scoped `.knowledge-library-page > .header` 由 `margin: 0 0 var(--section-gap,16px)`（1440 下 20px）改为 `margin: 0 0 24px`，与模型库/看板/环境升级统一 24px；`ExperienceLibraryPanel.vue` 阅读区 `min-height` 公式随之下调 4px 补偿（`calc(100vh - 318px)`），1440×900 阅读区 588→584px 仍高于旧 531px。
- **ACG 子页签间距**：验收发现 `AcgUpgradePage.vue` 的 `.acg-tabs` 带 `margin-top:12px`，与页头 `margin-bottom:24px` 叠加成 36px；改为 `margin: 0 0 18px`，ACG 标题到选项卡也统一 24px，并在 e2e 加间距断言（23–28px）。
- **测试补强**：`platform-product-shell.spec.js` 的 ACG 页头刷新改为真实点击并断言批次接口请求次数增加（拦截 `defineExpose({ refresh })` 丢失）；间距断言收紧为 23–28px（旧值 20px 不再通过）。
- **模型库删除汇总副标题**：移除 `#ml-sub`「N 个模型 · N 个类型 · N 个接口」及其 `subText` 逻辑，页头只保留标题；`#ml-count`（类型目录里的「N 个类型」）保留不动。
- **注意列表**：第 1 条（标题间距）更新为统一 24px 口径（23–28px 检查范围）；新增第 8 条「页面标题与页头统一」（所有产品分支都要有标题、统一页头结构与页面 padding）与验收项第 8 条。
- **测试**：`UpgradePage.test.ts` 新增 ACG 分支标题/刷新按钮/刷新转交测试（8 条）；`ModelLibraryPage.test.ts` 改为断言 `#ml-sub` 不存在、页头无「个模型」、刷新会重新请求目录；`platform-product-shell.spec.js` 的 ACG 环境升级断言改为标题+副标题+刷新按钮可见（不再写「无旧版标题」），模型库断言 `#ml-sub` 为 0 且标题-选项卡间距 23–28px，HCI 环境升级页也断言标题+副标题；`knowledge-library-layout.spec.js` 标题间距断言改为 23–28px；`tests/api/experience_library_ui.test.js` 静态锚点同步（24px、`calc(100vh - 318px)`）。
- **独立验收**：子 agent `headers-acceptance` **PASS**（两轮；无阻塞项；Medium：ACG 标题到选项卡 36px 已修复为 24px；Low：ACG 刷新转交缺测试、间距范围过宽已补强，第二轮均复验关闭）；记录 `_work\kb\acceptance-headers.md`。
- **验证**：`vue-tsc` 0；vitest 33/470；jest 136/2929；node 35/35；四项护栏与 check_apis exit 0；本地真实 Chrome 6 个 e2e spec 串行 17 passed；页面标题实测（1440×900）：模型库/知识库/环境升级 h1 24px/600、标题到下一块 24px、页面内边距 21px 26px（升级页与其他页面一致）；截图 `_work\kb\headers\`。
- **服务**：重建 console-assets（`console.js?v=88229033af`、`console.css?v=0eb9bae6ba`）并重启测试环境（PID 2886215）。

## 专项检查表格内容居中（12-16 21:50）
- **需求**：专项检查列表与产品知识库统一，表格内容全部居中。
- **改动**：`specialCheckModel.ts` 的列定义 `name`（名称）、`description`（描述）由 `align: 'left'` 改为 `'center'`（序号/环境类型/测试类型/工具依赖/执行范围/操作原本即居中）；`tableColumns` 的 `align` / `titleAlign` 跟随列定义，标签容器 `.sc-tags` 已 `justify-content:center`，描述 `.sc-clamp` 居中换行并保留两行省略；不修改共享 CSS。
- **测试**：`specialCheckModel.test.ts` 改为断言 8 列全部居中（无 `left`）；`SpecialCheckPage.test.ts` 改为断言所有表头/单元格 `text-align:center`；`tests/e2e/platform-product-shell.spec.js` 更新专项检查列断言（表头/单元格全居中）并新增几何断言：名称/描述文本中心相对单元格内容中心偏移 ≤1px；新增 `tests/api/special_check_ui.test.js` 静态锚点（列定义全居中、无 `left`）。
- **注意列表**：第 2 条「表格内容居中」补充专项检查示例。
- **验证**：`vue-tsc` 0；vitest 33/470；jest 137/2931（新增 `special_check_ui.test.js`）；node 35/35；四项护栏与 check_apis exit 0；本地真实 Chrome 6 个 e2e spec 串行 17 passed；本地实测表头/单元格全部 `text-align:center`，名称/描述文本中心相对单元格内容中心偏移 -0.5px（长名称/长描述在列内居中换行、两行省略正常），截图 `_work\kb\sc\sc-table-centered.png`。
- **验收修正**：独立验收 Low 要求几何断言覆盖描述块级容器，e2e `textOffset` 改为遍历文本节点逐行量中心（强制左对齐时会测得 -21.5px 等大偏移）；`SpecialCheckColumnAlign` 类型收窄为 `'center'`；changelog 格式（空行/换行）修正；第二轮验收后对 textOffset 增加裁剪容器过滤（忽略被 line-clamp 隐藏的行），e2e fixture 首行描述改为两行长文本并断言 .sc-clamp 确实裁剪，断言长描述居中。
- **服务**：重建 console-assets（console.js?v=ed4d0e2998、console.css?v=0eb9bae6ba）并重启测试环境（PID 3201572）。
