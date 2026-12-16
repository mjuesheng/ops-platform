# 前端统一请求层 + 服务端分页能力（2026-12-16 23:15）

- 时间：2026-12-16 23:00–23:40
- 范围：`frontend/src/api/**`（新增）、`frontend/src/composables/useApiRequest.ts`、`frontend/src/composables/useServerPage.ts`（新增）、18 个已迁移 Vue/TS 页面改为调用域 API、`tests/api/frontend_api_layer.test.js`（新增）及 4 个静态 UI 测试同步、`docs/standards/开发规范.md`（2.1/3.2 补充统一请求层约定）
- 生产：未改动（`/root/workspace/ops-platform` 只读）
- 日志：追加 `changelog/2026-12-16_153500_knowledge-library-vue.md` 同日历史记录保持不变；本文件为本轮独立 changelog
- 备份：`/root/backups/api-request-layer-20261216_225840/`（29 个改动前文件含 `console-assets/` 与 `MANIFEST.sha256`）

## 背景

A 阶段地基：此前已迁移的 Vue 页面各自直接 `fetch`，base path/错误文案/超时/凭据各写一套；服务端分页只有旧 SmartTable 的 `_triggerServerLoad` 实现，后续监控/运维/流水线等页面迁移缺少统一能力。本轮先建统一请求层，再把现有 Vue 页面的裸 fetch 全部迁入。

## 新增

### 1. `frontend/src/api/`

- `client.ts`：统一请求核心
  - base path：读 `window.__OPS_BASE__`（远端 `/test`），`apiUrl` 给 `/api/*`、`/reports/*` 自动补前缀且不重复；本地/单测为空时不改 URL；
  - 查询串：`Record`/`URLSearchParams`，跳过 null/undefined，保留调用方 `?` 已有参数；
  - 请求体：普通对象/数组自动 `JSON.stringify` 并补 `Content-Type: application/json`；`FormData`/`Blob`/`URLSearchParams`/string 原样透传；
  - 凭据默认 `same-origin`；外部 `AbortSignal` 透传；`timeoutMs > 0` 时自动建内部控制器 + 定时器（外部中止原样抛 AbortError，超时抛 `ApiError('请求超时，请稍后重试', 0)`，finally 清理定时器与监听）；
  - 解析：默认严格 `response.json()`，`parse: 'json-safe'` 失败回退 `{}`（对齐旧 `.json().catch(() => ({}))`）；
  - 校验：`validate(body, ok, status)` 返回错误文案即抛 `ApiError(message, status, payload)`；不传时按 HTTP 状态判断并依次取 `message/error/msg/detail` 或 `HTTP <status>`。
- 域模块（常量与错误口径均按迁移前逐条保留）：
  - `specialCheck.ts`（`SC_API`；success 判断，message || error || HTTP；列表/同步/详情）；
  - `productLibrary.ts`（`PL_API`；success === false 判断，detail || error || HTTP；overview/cards/card）；
  - `modelLibrary.ts`（`ML_API`；message || HTTP；目录完整性校验「服务返回的模型目录不完整，请刷新重试。」）；
  - `knowledgeLibrary.ts`（`KL_API`；files/search/stats/commits 走 `describeElError`，单文件错误不翻译，ids 只看 success/ids）；
  - `upgrades.ts`（`upgradeApi`：msg || error || 升级请求失败；`acgUpgradeApi`：error || msg || 请求失败（HTTP status）；`uploadUpgradePackage`：FormData POST，msg || error || 上传失败）；
  - `monitoring.ts`（`MONITOR_API`；看板/告警/主机看板/接入清单/接入弹窗，HTTP 状态判错 + 默认文案，请求头保持 `x-platform-product`）；
  - `testPlan.ts`（`PLAN_GRID_API`；success === false 或 HTTP 判错，detail || error || HTTP；json-safe）；
  - `dashboard.ts`（`DASHBOARD_SOURCES` 7 个路径迁入；HTTP/error/success 校验；单请求 10s 超时由 `timeoutMs` 统一处理，页面不再自建定时器）；
  - `personnel.ts`（`PERSONNEL_ENDPOINTS`；失败记 `console.error` 返回 null 的旧语义保留）；
  - `system.ts`（`/api/system-info` 不因非 2xx 抛错；`/api/platform-products` 归属 GET/PUT/POST）。
- `pagination.ts`：服务端分页参数契约（与旧 `thLoadServerPage` 一致）
  - `serverPageParams(state)`：从 `tableState` 取 `page/limit(页长)/search/sortColumn/sortDirection/filters`；
  - `serverPageQuery(params)`：只带非空参数的查询串（`page=..&limit=..&search=..&sortColumn=..&sortDirection=..&filters=<JSON>`）；
  - `serverPageResult(body)`：响应归一为 `{ data, total }`。

### 2. `composables/useApiRequest.ts` 与 `composables/useServerPage.ts`

- `useApiRequest`：统一 `loading`/`error`、请求序号防竞态（后发起者生效，旧响应/失败丢弃）、`cancel()` 主动中止、`onScopeDispose` 组件卸载自动中止；`onSuccess/onError` 回调。
- `useServerPage(state, loader)`：按 `serverPageParams` 调 loader，成功写回 `setDataServerRows(state, rows, total)`，失败保留旧数据只写 `error`，loading/竞态/取消/卸载复用 `useApiRequest`。
- 现有已迁页面的自定义 loading/竞态写法保持不动（行为等价原则），新页面及后续迁移统一使用上述 composable。

### 3. 页面迁移（移除全部裸 `fetch`）

`app/layout/AppShell.vue`、`app/OwnershipDialog.vue`、`modules/dashboard/DashboardPage.vue`、`modules/knowledge-library/ExperienceLibraryPanel.vue`、`modules/model-library/ModelLibraryPage.vue`、`modules/monitoring/{InventoryPanel,MonitoringCenter,OnboardingDialog}.vue`、`modules/personnel/PersonnelPage.vue`、`modules/product-library/ProductLibraryPanel.vue`、`modules/special-check/SpecialCheckPage.vue`、`modules/test-plan/usePlanGridEditor.ts`、`modules/upgrades/{AcgUpgradePage,UpgradePage}.vue`。
接口常量 `KL_API/ML_API/PL_API/SC_API/PLAN_GRID_API` 移入 `frontend/src/api/*`；`legacy.d.ts` 增加 `__OPS_BASE__`；移除页面内 `window.API_BASE` 拼接。

### 4. 规范与测试

- `docs/standards/开发规范.md`：2.1 增加 `api/` 分层；3.2 升级为强制：页面/组件/Model 统一通过 `frontend/src/api/<domain>.ts` 访问接口，仅 `api/client.ts` 可调用底层 `fetch`，服务端分页统一用 `useServerPage` + `api/pagination.ts`。
- 新增 `frontend/src/api/client.test.ts`（17 条）、`domains.test.ts`（19 条）、`pagination.test.ts`（7 条）、`composables/useApiRequest.test.ts`（8 条）、`composables/useServerPage.test.ts`（5 条）。
- 新增 `tests/api/frontend_api_layer.test.js`（3 条静态护栏：裸 fetch 仅允许在 `api/client.ts`；请求层能力不可移除；域模块/分页 composable 齐全）。
- 现有组件测试更新：`MonitoringCenter.test.ts` 告警请求断言补充 `credentials: 'same-origin'`（初始化对象由统一请求层固定）；4 个静态测试把接口常量/URL 断言指向新的 API 模块（`model_library_ui`、`product_library_ui`、`experience_library_ui`、`testclaw_experience_link`），断言强度不变或增强。
- 行为说明：`fetch` 调用新增显式 `credentials: 'same-origin'`（浏览器默认值即 same-origin，网络行为不变）；`DashboardPage` 的超时从共享 10s 定时器改为每请求 `timeoutMs: 10000`（超时后仍全部失败并显示失败模块列表）；`ApiError` 继承 `Error` 且带 `status`（替代旧 `Object.assign(new Error, { status })`）。

## 验证

- `npx vue-tsc --noEmit`：0 错误
- `npx vitest run`：**38 文件 / 526 通过**（原 33/470 + 新增 5 文件 56 条）
- `npx jest --no-coverage`：**138 套件 / 2934 通过**（原 137/2931 + 新增 1 文件 3 条）
- `npm run test:node`：**35/35**
- `node scripts/stamp_asset_versions.js --check`、`node scripts/check_console_assets.js`、`bash scripts/check_webui_anchors.sh --quiet`、`node scripts/check_test_baseline.js`：全部通过
- `bash docs/api/check_apis.sh`：exit 0（覆盖充足）
- 本地真实 Chrome（`PW_CHROMIUM_PATH` 本机 Chrome，`--workers=1`）：标准 6 个 spec **17 passed**（knowledge-library-layout、product-library、platform-product-shell、data-view、ops-overview-dataview、test-plan-grid）；另 `platform-monitor-*`、`app.spec.js`、`monitor.spec.js` 为既有过时用例（与本轮改动无关：设置页载荷多了 sync 字段、旧 `登录监控中心` 按钮/旧 `已绑定` 文案在现有模板中不存在），修复不在本轮范围。
- 构建产物：`console.js?v=7e5167c0d1`（1,651,376 字节）、`console.css?v=3a75370565`（49,999 字节）；测试环境服务重启后 active，PID 3487103；`/test/` 200；`test_plan_grid` acg/2026/overall 字符 5374 未变。

## 回滚

```bash
B=/root/backups/api-request-layer-20261216_225840
cd /root/workspace/ops-platform-v2
# 1) 备份目录平铺存放改动前文件（不含 console-assets/），逐个覆盖回仓库
( cd "$B" && find . -type f ! -name MANIFEST.sha256 ! -path './console-assets/*' -print0 \
  | xargs -0 -I{} cp -a "{}" "/root/workspace/ops-platform-v2/{}" )
cp -a "$B/console-assets/." Web_UI/console-assets/
# 2) 删除本轮新增文件（未跟踪，不受 git checkout 影响）
rm -rf frontend/src/api frontend/src/composables/useApiRequest.ts frontend/src/composables/useApiRequest.test.ts \
  frontend/src/composables/useServerPage.ts frontend/src/composables/useServerPage.test.ts tests/api/frontend_api_layer.test.js
# 3) 用 git 核对工作区干净（改动前 HEAD 为 f0a5c3f）
git status --porcelain --untracked-files=all
systemctl restart ops-platform-v2-test.service
```

回滚后预期：`git status` 干净、`git log -1` 为改动前提交（`f0a5c3f` 或本轮提交前 HEAD）、`/test/` 返回 200 且引用 `console.js?v=ed4d0e2998`、`console.css?v=0eb9bae6ba`（备份中的 1,649,276 / 49,999 字节旧产物）。

## 验收后修正（2026-12-17 00:00）

独立验收两轮结论均为 PASS，针对提出的问题做如下修正（无阻塞项，均不改变对外行为口径）：

- **M1（ACG 升级非 JSON 响应兜底）**：`api/upgrades.ts` 的 `acgUpgradeApi` 补 `parse: 'json-safe'`（对齐旧 `response.json().catch(() => ({}))`）；网关 502/504 HTML 等非 JSON 响应仍提示中文「请求失败（HTTP <status>）」，不再把英文 SyntaxError 展示给用户。`domains.test.ts` 增加非 JSON 响应断言。
- **M2（规范与服务端分页现状矛盾）**：`docs/standards/开发规范.md` 3.2 改为「新页面与后续迁移页面的服务端分页统一用 `useServerPage` + `api/pagination.ts`（既有产品知识库列表暂保持 `plBuildCardsQuery` 分页契约，后续迁移时切换）」；未改产品知识库现有分页契约。
- **分层（low）**：`describeElError` 从 `modules/knowledge-library/knowledgeLibraryModel` 移入 `api/knowledgeLibrary.ts`（API 层不再运行时反向依赖模块 Model，仅保留 `import type`）；对应 4 条断言移到 `domains.test.ts`，模型测试不再重复。
- **分页兜底（nit）**：`api/pagination.ts` 的 `serverPageQuery` 缺省 `limit` 由 50 改为 20，与旧 `thLoadServerPage` 的 `TESTCLAW_PAGE_SIZE=20` 一致；测试同步。
- **超时错误改写范围（nit）**：`api/client.ts` 仅在 `timedOut` 且错误名为 `AbortError` 时转换为 `ApiError('请求超时，请稍后重试', 0)`；validate/JSON 解析等其他错误不再被误报为超时。
- **其他清理**：移除未使用的 `DashboardSourceKey` 导出；`getOwnershipAssignments` 显式 `method: 'GET'`（对齐旧 init）；`DashboardPage.test.ts` 删除失效的 `window.API_BASE = ''`；`legacy.d.ts` 移除已无读取的 `API_BASE` 声明；静态护栏扫描扩展到 `.ts/.tsx/.vue/.js/.jsx` 且排除 `.test/.spec`；为 11 个被改动的既有 `.vue` 补文件头注释（职责/数据来源/约定，规范 7.1）。
- **未采纳/保留（见验收记录）**：`dashboard` 非 2xx 非 JSON 时内部错误类型为解析异常（页面只显示失败模块名，用户可见行为一致）；`ownership` 弹窗全仓无挂载入口（既有）；本地 Windows `router.test.ts` 首次动态 import 超过 5s（远端 1.5s 通过）；既有过时 e2e 未修（与本轮无关）。
- **修正后验证**：远端 `vue-tsc` 0、`vitest` 38/526、`jest` 138/2934、`test:node` 35/35、四护栏与 `check_apis` exit 0；本地真实 Chrome 标准 6 spec 串行 17 passed（`test-results/e2e-standard6-final.log`）；产物 `console.js?v=7e5167c0d1`、`console.css?v=3a75370565`，服务 PID 3487103。\n- **独立验收**：`api-acceptance` 两轮 **PASS**、`full-regression-audit` 两轮 **PASS**；无 critical/high/medium/low 未关闭（保留项：dashboard 非 2xx 非 JSON 内部错误类型、type-only 环、既有过时 e2e、ownership 无 UI 入口，均记录在验收报告）；记录 `acceptance-api.md`、`acceptance-full-regression.md`。