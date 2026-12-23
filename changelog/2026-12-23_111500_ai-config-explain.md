# 2026-12-23 11:15 AI 配置页说明样式统一与文案优化（naive-ui NAlert）

## 时间
2026-12-23 11:15

## 范围（文件）
- `frontend/src/modules/settings/OpenClawPanel.vue`：未配置告警改 `<n-alert type="warning">`（标题「OpenClaw 尚未配置」），「配置说明」说明块改 `<n-alert type="info">`（标题「配置说明」，内为列表与 `<code>` 示例），标题/正文措辞精简为最佳实践口径
- `frontend/src/modules/settings/CscPanel.vue`：SSH 连接提示（执行机基础配置、旧版 SSH 测试连接）、老的 SSH 调用方式说明、快捷操作按钮说明、setup 面板各阶段提示等手写提示框改为 `<n-alert>`（info / warning / error 按语义区分）
- `frontend/src/modules/settings/WorkspaceAgentsSection.vue`：工作区 Agent 总说明、新建工作区说明、环境变量声明说明改为 `<n-alert type="info">`
- `frontend/src/modules/settings/WorkspaceAgentCard.vue`：技能说明、无运行信息、凭据绑定说明、凭据未就绪提示改为 `<n-alert>`（info / warning）
- `frontend/src/modules/settings/WorkspaceDebugPanel.vue`：调试模式说明与自动更新提示改为 `<n-alert>`
- `frontend/src/modules/settings/WorkspaceKnowledgeTable.vue`：凭据引导与知识注入说明改为 `<n-alert>`
- `frontend/src/modules/settings/WorkspaceAutoUpdateDialog.vue`：同步范围、互斥说明、调试态告警改为 `<n-alert>`（info / warning / error）
- `frontend/src/modules/settings/OpenClawPanel.test.ts`（新增，2 个用例）、`WorkspaceAgentsSection.test.ts`（新增，1 个用例）
- `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（远端重新构建并盖章：`console.js?v=bff6d5ce91`、`console.css?v=df338735d5`）
- `changelog/2026-12-23_111500_ai-config-explain.md`

## 备份路径
- 远端：`/root/backups/ai-config-explain-20261223_111500/`（`MANIFEST.sha256` + `files/`：7 个被替换的 settings 模块 .vue 文件 + `Web_UI/app.html` + `console.js` + `console.css` + `console-assets.manifest.json`，共 11 个文件）
- 新增的 `OpenClawPanel.test.ts` / `WorkspaceAgentsSection.test.ts` 远端原不存在，无需备份

## 生产变更
无（仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
1. 设置页「AI 配置」子页（CSC 执行机 / OpenClaw，及内嵌的工作区 Agent 卡片、调试面板、知识库表格、自动更新弹窗）原先的手写提示框（`.oc-warning`、`.settings-config-help`、`.csc-ssh-tip`、`.csc-legacy-intro`、`.csc-quick-help`、`.wa-section-desc`、`.wa-new-note`、`.wa-new-env-hint`、`.wa-skill-note`、`.wa-no-runtime`、`.wa-env-note`、`.wa-knowledge-*`、`.wa-debug-explain`、`.wa-auto-*` 等）统一替换为 naive-ui `NAlert`（`type=info|warning|error`，`show-icon` 按语义开关），不再手工拼提示框样式，颜色/边框/图标/暗色主题由 naive-ui 统一渲染（AppShell 已有 `NConfigProvider` 暗色主题与主题变量）。
2. 同步优化相关说明文案，改为简短、面向操作的口径：OpenClaw 配置说明（服务地址、`gateway.bind`、`hook_token`、默认 Agent、温度建议）、CSC 执行机 SSH 排障步骤、工作区 Agent「公共模板 / 我的执行机」分工、环境变量声明与注入方式、新建工作区权限说明、快捷操作按钮全局/仅自己说明等；保留原有 DOM id / class 锚点（`.oc-warning`、`.csc-ssh-tip` 等类名保留在 `NAlert` 上，便于既有样式与测试兼容），未改动接口路径、字段、交互与保存逻辑。
3. 新增 `OpenClawPanel.test.ts`、`WorkspaceAgentsSection.test.ts` 组件测试，校验 `NAlert` 渲染（`.oc-warning` / `.oc-help` / `.wa-section-desc` / `.wa-new-note` / `.wa-new-env-hint` 均为 `.n-alert`）与关键文案。
4. 样式仅使用既有 CSS 变量（`var(--fs-12, 12px)`、`var(--fw-semibold, 600)` 等），无硬编码颜色/字号，`npm run test:ui-kit` 通过。
5. 远端重建 `console-assets`（`console.js` 2,513.91 kB、`console.css` 274.58 kB，manifest 源码树 167 文件 `tree_sha256=f6748cc34dc7cf87…`）；构建基于远端工作区，产物包含远端未提交的流水线源码改动（该组源文件不纳入本次提交）。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `cd frontend && npx vitest run src/modules/settings` → 8 文件 / 132 用例通过
  - 本机 Chrome 视觉探针 `_probe-ai-explain.cjs`（`http://localhost/#/settings`，暗/亮主题）：CSC 子页、展开旧版 SSH 调用方式、OpenClaw 子页、工作区 Agent 卡片均正常渲染 `.n-alert`（info 蓝 / warning 黄），console 无报错；截图 `D:\core3\_ops-refactor\_work\settings-shots\ai-explain-{dark,light}-{csc,legacy,openclaw}.png`
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`，node v24）：
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `cd frontend && npx vitest run src/modules/settings` → 8 文件 / 132 用例通过
  - `cd frontend && npm run build` → `console.css 274.58 kB`、`console.js 2,513.91 kB`
  - `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 完成（`console.js?v=bff6d5ce91`、`console.css?v=df338735d5`）
  - `npm run test:versions`、`npm run test:assets`、`npm run test:ui-kit`（扫描 15 个新增/改动文件，0 违规）、`bash scripts/check_webui_anchors.sh` 全部通过
  - `systemctl restart ops-platform-v2-test.service` 后验证 `/test/app.html` 200 且引用 `console.js?v=bff6d5ce91`、`console.css?v=df338735d5`

## 回滚步骤
用备份目录 `/root/backups/ai-config-explain-20261223_111500/files/` 内的文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径（恢复 7 个 settings 模块 .vue 文件、`Web_UI/app.html`、`console.js`、`console.css`、`console-assets.manifest.json`），删除新增的 `frontend/src/modules/settings/OpenClawPanel.test.ts` 与 `WorkspaceAgentsSection.test.ts`，执行 `systemctl restart ops-platform-v2-test.service`，确认 `/test/app.html` 引用回滚后的版本号即可（或 `git revert` 本次提交）。
