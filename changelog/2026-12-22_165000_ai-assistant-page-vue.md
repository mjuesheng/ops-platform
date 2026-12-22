# 2026-12-22 16:50 AI 助手页面迁移为 Vue 3 + naive-ui

## 时间
2026-12-22 16:50

## 范围（文件）
- `frontend/src/api/aiAssistant.ts`（新增）
- `frontend/src/api/client.ts`（新增 `apiFetch`，供 SSE 等原始响应场景统一走请求层）
- `frontend/src/api/client.test.ts`（补充 `apiFetch` 用例）
- `frontend/src/modules/ai-assistant/`（新增）：
  - `aiAssistantModel.ts`、`runtimeEnhance.ts`、`useAssistantChat.ts`、`useRuntimeChat.ts`
  - `AiAssistantPage.vue`、`RuntimeMessage.vue`、`RuntimeSessionRow.vue`、`SessionCleanupModal.vue`、`PermissionRecordsModal.vue`
  - `aiAssistantModel.test.ts`、`useRuntimeChat.test.ts`、`RuntimeSessionRow.test.ts`、`AiAssistantPage.test.ts`
- `frontend/src/components/LegacyWidgets.vue`（注册 `dfx-ai-assistant-page`）
- `frontend/src/legacy.d.ts`（补充 `clientIP`、`marked`、`_aichatPending`、`aiProductStorageKey`、`aichatCurrentCid`、`aichatSelectSession` 声明）
- `Web_UI/app.html`（AI 页面容器改为 `<dfx-ai-assistant-page>`，移除旧脚本引用与 `#perm-records-modal` 旧弹窗）
- `Web_UI/common/nav.js`（`initAIAssistant`/`destroyAIAssistant` 改为派发 `ai-assistant-activate`/`ai-assistant-deactivate` 事件）
- `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`（重新构建产物）
- `Web_UI/pages/ai-assistant.js`、`Web_UI/pages/ai-chat.js`（删除，旧实现退役）
- `tests/api/ai_chat_pending.test.js`、`tests/api/ai_chat_sidebar.test.js`（删除，旧 vm 测试已迁移为 `aiAssistantModel.test.ts` / `RuntimeSessionRow.test.ts` 等 vitest 用例）
- `tests/e2e/ai-builtin-assistant.spec.js`（进入页面后先切换到「助手对话」标签再断言 `#ai-agent-select` 选项）
- `changelog/2026-12-22_165000_ai-assistant-page-vue.md`

## 备份路径
- 远端：`/root/backups/ai-assistant-20261222_165000/`（含 MANIFEST.sha256，备份被替换/删除的原文件）
- 本地构建前备份：`D:\core3\_ops-refactor\_work\backup-ai-local-20261222_164823\`（本地副本中较旧的流水线文件，已对齐远端最新版本）

## 生产变更
无（仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
1. AI 助手页（`ai-assistant.js` 861 行 + `ai-chat.js` 3008 行）整体迁移为 Vue 3 + naive-ui：`AiAssistantPage.vue` 负责双标签（CSC-Codex 运行时会话 / 助手对话）、两组工具栏、两个 pane、`SessionCleanupModal`/`PermissionRecordsModal` 弹窗与激活/停用事件；纯逻辑拆到 `aiAssistantModel.ts`；状态与副作用封装为 `useAssistantChat.ts`、`useRuntimeChat.ts`；消息与侧栏会话行拆为 `RuntimeMessage.vue`、`RuntimeSessionRow.vue`；接口统一走 `frontend/src/api/aiAssistant.ts`。
2. 保留既有 DOM 锚点/class/文案与全局桥接：`#ai-agent-select`（原生 select+option，供 e2e 断言）、`#ai-chat-input`、`#ai-send-btn`、`#aichat-workspace`、`#aichat-runtime-status`、`#aichat-stream-status`、`#aichat-codex-banner`、`#aichat-session-search`、`#aichat-batch-toggle`、`#aichat-batch-bar`、`#aichat-batch-all`、`#aichat-batch-count`、`#aichat-session-list`、`#rt-resizer`、`#aichat-messages`、`#aichat-input`、`#aichat-send-btn` 等；`window.formatMessageContent`、`window.aiProductStorageKey`（模块加载即挂，供知识库与运维页继续使用）、`window.aichatCurrentCid`、`window.aichatSelectSession`（页面挂载注册、卸载清理）；pending 跳转（`src=el/sc`、`thread`、`prompt`、`anomaly`）与清除 pending 参数的 hash 处理保持原行为。
3. `check_ui_kit` 规则下改用 `NButton`/`NModal`/`NDataTable` 与自有类名（不再写 `btn-*`/`modal` 前缀 class 与手写 table 标签；Markdown 渲染输出通过 `el()` 辅助构造，不改变输出 HTML）。
4. 旧 `ai-assistant.js`/`ai-chat.js` 退役删除；旧 vm Jest 测试删除并把断言移植到 vitest（模型 51 个导出、会话分组/搜索/批量/拖拽/标题悬停/pending 跳转等）；e2e `ai-builtin-assistant.spec.js` 增补切换到助手标签的步骤（默认标签为运行时，旧脚本同样如此）。
5. 重建 `console-assets`；本轮构建时本地副本中的流水线源码已对齐远端当前版本（远端有一组未提交的 `PipelineDetailPage.vue`/`api/pipeline.ts`/`pipeline.js`/`pipeline.yaml` 改动，重建产物包含该最新流水线代码，但该组源码改动不纳入本次提交）。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`，隔离构建副本 `_work/_build-ai` 含远端最新流水线源码）：
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `cd frontend && npx vitest run src/modules/ai-assistant` → 4 文件 / 81 用例通过
  - `cd frontend && npx vitest run --testTimeout=30000` → 1413 用例通过（4 个测试文件因隔离副本缺 `Web_UI/pages` 报 ENOENT，属环境差异；本地副本全量通过）
  - `cd frontend && npm run build` → console.css 236.78 kB、console.js 2,342.45 kB
  - `node scripts/check_console_assets.js --write` → 源码树 140 文件，tree_sha256 `4144e80b8ae80f8d…`，console.css `00677c5ea2…`，console.js `2d10434de2…`
  - `node scripts/stamp_asset_versions.js --write` → app.html 更新 2 处版本号
  - `node scripts/check_console_assets.js`、`npm run test:versions`、`npm run test:assets` 均通过
  - e2e（本机 Chrome，`$env:PW_CHROMIUM_PATH` 指向 `C:\Program Files\Google\Chrome\Application\chrome.exe`）：
    - `npx playwright test tests/e2e/ai-builtin-assistant.spec.js tests/e2e/experience-library-ai-thread.spec.js --reporter=line` → 8 passed
    - `npx playwright test tests/e2e/platform-product-shell.spec.js -g "AI助手|侧边栏|菜单" --reporter=line` → 1 passed
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`）：
  - `npm run test:versions`、`npm run test:assets`、`npm run test:ui-kit`（扫描 23 个文件无违规）、`bash scripts/check_webui_anchors.sh` 全部通过
  - `npm run test:ratchet` → 0 失败，jest 2897/2897 通过（138 套件）
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误；`npx vitest run src/modules/ai-assistant` → 4 文件 / 81 用例通过；全量 vitest 97 文件 / 1475 用例通过（另有 2 条 unhandled error 来自既有 `src/modules/personnel/PersonnelPage.e2e.test.ts` 内 `Web_UI/common/smart-table.js` 的定时器，与本次无关）
  - 重启 `ops-platform-v2-test.service` 后 `/app.html` 引用 `console.js?v=fab3e68a00`、`console.css?v=97daa7729a`，页面返回 200

## 回滚步骤
用备份目录 `/root/backups/ai-assistant-20261222_165000/` 内文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径（恢复 `Web_UI/pages/ai-assistant.js`、`ai-chat.js`、旧 `Web_UI/app.html`、`nav.js`、`LegacyWidgets.vue`、`legacy.d.ts`、旧 `console-assets` 产物与清单、旧测试文件，并删除新增的 `frontend/src/modules/ai-assistant/`、`frontend/src/api/aiAssistant.ts`），执行 `systemctl restart ops-platform-v2-test.service`，确认 `/test/app.html` 引用旧产物版本即可。
