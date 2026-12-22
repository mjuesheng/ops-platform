# 2026-12-22 21:00 系统设置页面迁移为 Vue 3 + naive-ui

## 时间
2026-12-22 21:00

## 范围（文件）
- `frontend/src/api/settings.ts`（新增）：设置页接口层（定时任务 / 监控接入 / 凭据 / CRH / AI 配置 / CSC / 工作区 Agent 相关接口与类型）
- `frontend/src/modules/settings/`（新增，30 个文件）：
  - 模型与反馈：`settingsModel.ts`、`settingsFeedback.ts`、`settingsModel.test.ts`
  - 组合式逻辑：`useScheduleSettings.ts`、`useMonitorSettings.ts`、`useCredentials.ts`、`useCredentials.test.ts`、`useCrhSettings.ts`、`useAiConfig.ts`、`useCscExecutor.ts`、`useWorkspaceAgents.ts`、`useWorkspaceAgents.test.ts`
  - 组件：`SettingsPage.vue`、`SettingsPage.test.ts`、`ScheduleTab.vue`、`MonitorTab.vue`、`GitLabTab.vue`、`GitLabTab.test.ts`、`CredentialVerifyCell.vue`、`CredentialReplaceDialog.vue`、`CrhTab.vue`、`AiConfigTab.vue`、`CscPanel.vue`、`OpenClawPanel.vue`、`WorkspaceAgentsSection.vue`、`WorkspaceAgentCard.vue`、`EnvRequirementEditor.vue`、`WorkspaceKnowledgeTable.vue`、`WorkspaceDebugPanel.vue`、`WorkspaceAutoUpdateDialog.vue`
- `frontend/src/components/LegacyWidgets.vue`（注册 `dfx-settings-page`）
- `frontend/src/legacy.d.ts`（补充设置页用到的 legacy 全局函数声明：`formatDateTime`、`currentUser`、OpenClaw/CSC/CRH 存取函数等）
- `Web_UI/app.html`（`#page-settings` 改为 `<dfx-settings-page>`，移除旧 `pages/settings.js` 脚本引用；重新盖章 `nav.js` 与 `console-assets` 版本号）
- `Web_UI/common/nav.js`（`initSettings`/`destroySettings` 改为派发 `settings-activate`/`settings-deactivate` 事件）
- `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`（重新构建产物）
- `Web_UI/pages/settings.js`（删除，旧实现退役）
- `tests/api/scope_tags_guard.test.js`（删除前端源码断言，保留后端 `normalizeTags` 用例；前端覆盖见 `settingsModel.test.ts`）
- `tests/api/credential_http_verify.test.js`（删除 2 个读 `settings.js` 的前端 describe，保留后端部分）
- `tests/api/credential_verify.test.js`（前端源码断言改读 `frontend/src/api/settings.ts`）
- `tests/api/credential_display.test.js`、`tests/api/settings_open_tab.test.js`、`tests/api/settings_login_panel.test.js`、`tests/api/settings_debug_panel.test.js`（删除，旧 vm 测试断言移植为 vitest）
- `changelog/2026-12-22_210000_settings-page-vue.md`

## 备份路径
- 远端：`/root/backups/settings-page-vue-20261222_204500/`（含 `MANIFEST.sha256`，15 个被替换/删除的原文件：`Web_UI/app.html`、`nav.js`、`LegacyWidgets.vue`、`legacy.d.ts`、`console.js`、`console.css`、`console-assets.manifest.json`、`Web_UI/pages/settings.js`、3 个修改的测试与 4 个待删测试）

## 生产变更
无（仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
1. 系统设置页（`Web_UI/pages/settings.js` 5402 行）整体迁移为 Vue 3 + naive-ui：`SettingsPage.vue` 负责 5 个 Tab 编排（定时任务 / GitLab Token / CRH Token / 监控接入 / AI 配置）与路由参数切换；纯逻辑拆到 `settingsModel.ts`；各 Tab 状态与副作用封装为对应 `useXxx.ts`；工作区 Agent（卡片列表、环境变量、知识注入、调试面板、自动更新弹窗）拆为独立组件；接口统一走 `frontend/src/api/settings.ts`。
2. 保留既有 DOM 锚点、class、localStorage 键与文案口径：`#page-settings`、`#settings-schedule-content`、`#settings-gitlab-content`、`#settings-crh-content`、`#settings-ai-content`、`#settings-ai-csc`、`#settings-ai-openclaw`、`#workspace-agents-list`、`#wa-section-toggle`、`#wa-new-name`、`#wa-auto-enabled`、`#wa-auto-interval`、`#wa-auto-save`、`#ai-base-url`、`#ai-hook-token`、`#ai-default-agent`、`#ai-temperature`、`#ai-max-tokens`、`#ai-stream`、`#ai-connection-status`、`#csc-cloud-ip`、`#csc-cloud-password`、`#csc-plugin-dir`、`#csc-legacy-toggle`、`#csc-legacy-body`、`#csc-setup-panel`、`#csc-check-results`、`#csc-connection-status`、`#quick-actions-list` 等；调试面板状态仍存 `wa_debug_ui`；`window.getOpenClawConfig`/`saveOpenClawConfig`/`getCSCConfig`/`saveCSCConfig`/`getCrhToken`/`saveCrhToken`/`clearCrhToken`/`getCrhAuth`/`saveCrhAuth`/`clearCrhAuth`/`getOpenClawQuickActions`/`saveOpenClawQuickActions` 与 `window.showToast`、`window.formatDateTime`、`window.currentUser` 沿用。
3. 工作区 Agent 行为等价迁移：能力状态查询与明细排序/颜色、使用场景标签（场景选择保存与平台产品提示）、技能/插件类型切换、自动更新弹窗与调试模式互斥、调试面板（检查分支 / 拉取 / 恢复正式版 / 刷新状态 / 空闲收起）、SSE 同步进度与失败详情、删除工作区确认、环境变量编辑器与知识注入凭据绑定。UI 控件改用 naive-ui（`NButton`/`NInput`/`NSelect`/`NTag`/`NModal` 等）与既有 CSS 变量，无手写 table 标签与硬编码设计值。
4. 旧 `Web_UI/pages/settings.js` 退役删除；旧 vm Jest 断言移植为 vitest（`settingsModel.test.ts` 覆盖模型与文案口径、`useCredentials.test.ts`、`SettingsPage.test.ts`、`useWorkspaceAgents.test.ts`、`GitLabTab.test.ts`），`tests/api/` 中读旧源码的用例相应精简或改读新 API 文件。
5. 重建 `console-assets`：`console.js` 2,500.76 kB（版本戳 `550697e3b9`）、`console.css` 272.29 kB（版本戳 `375860b34b`），manifest 源码树 166 文件 tree_sha256 `49b38cb0acb5330a…`；本地副本的流水线源码与远端一致，重建产物包含远端未提交的流水线代码（该组改动不纳入本次提交）。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `cd frontend && npx vitest run src/modules/settings` → 5 文件 / 121 用例通过
  - `cd frontend && npm run build` → `console.css 272.29 kB`、`console.js 2,500.76 kB`
  - `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets` 通过
  - e2e（本机 Chrome，`$env:PW_CHROMIUM_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'`，`$env:BASE_URL='.'`，服务 `127.0.0.1:80`）：`npx playwright test tests/e2e/settings-schedule.spec.js` → 6 passed；`tests/e2e/platform-product-shell.spec.js` → 16 passed + 1 既有抖动失败（单独重跑通过）
  - 本地视觉探针 `_probe-settings.cjs`：5 个 Tab 与 AI 子页签截图正常，console 无报错
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`，node v24）：
  - `npx jest tests/api/scope_tags_guard.test.js tests/api/credential_http_verify.test.js tests/api/credential_verify.test.js --no-coverage` → 3 套件 / 87 用例通过
  - `npm run test:ui-kit` → 通过（扫描 38 个新增/改动文件，0 违规）
  - `npm run test:versions`、`npm run test:assets`、`bash scripts/check_webui_anchors.sh` 通过
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误；`npx vitest run src/modules/settings` → 5 文件 / 121 用例通过
  - `npm run test:ratchet` → 基线 0 条、本次 0 条失败
  - 全量 `npx vitest run` → 102 文件 / 1598 用例通过（退出码 1 来自既有 `PersonnelPage.e2e.test.ts` 的 `smart-table.js` 定时器 uncaught error，与本次无关）

## 回滚步骤
用备份目录 `/root/backups/settings-page-vue-20261222_204500/` 内文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径（恢复 `Web_UI/pages/settings.js`、`Web_UI/app.html`、`nav.js`、`console-assets` 旧产物与清单、旧测试文件、`LegacyWidgets.vue`、`legacy.d.ts`，并删除新增的 `frontend/src/modules/settings/` 与 `frontend/src/api/settings.ts`），执行 `systemctl restart ops-platform-v2-test.service`，确认 `/test/app.html` 引用旧产物版本（`console.js?v=fab3e68a00`、`console.css?v=97daa7729a`）即可。
