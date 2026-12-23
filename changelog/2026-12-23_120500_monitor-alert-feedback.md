# 2026-12-23 12:05 告警模块移除历史确认列并统一反馈样式为 naive-ui

## 时间
2026-12-23 12:05

## 范围（文件）
- `frontend/src/modules/monitoring/MonitoringCenter.vue`：历史告警表格移除「确认」列（`historyColumns` 删除 `acked` 列，仍保留 acked/acked_by/acked_at 接口字段）；告警确认成功/失败反馈由 `window.showToast` 改为 naive-ui `useMessage`；实时/历史告警加载错误提示改用 `NAlert`（`alert-feedback`）
- `frontend/src/modules/monitoring/AlertRulesPanel.vue`：规则页说明/只读/加载/错误/保存反馈改用 `NAlert`（`alert-rules-tip`、`alert-rules-readonly`、`alert-rules-error`、`alert-rules-feedback`）
- `frontend/src/modules/monitoring/MonitoringCenter.test.ts`：补 `NAlert` stub 与 `useMessage` mock，更新错误提示与确认反馈断言、历史表头不含「确认」断言
- `frontend/src/modules/monitoring/AlertRulesPanel.test.ts`：补 `NAlert` stub 与 `useMessage` stub，新增各反馈 `data-type` 断言
- `tests/e2e/monitor-alert-rules.spec.js`：确认反馈改断言 `.n-message` 文案「告警已确认」；历史告警断言表头不含「确认」且无 `.alert-history-ack-tag`
- `docs/api/monitor.md`：15.8 页面描述更新（历史表不再展示确认状态列，接口字段保留），更新时间改为 2026-12-23
- `Web_UI/app.html`、`Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`：远端构建产物与版本号盖章
- 本地 `D:\core3\_ops-refactor\_work\ops-platform-v2-local\changelog\2026-12-23_120500_monitor-alert-feedback.md`

## 备份路径
- 远端：`/root/backups/monitor-alert-feedback-20261223_120000/`（`files/` 含 6 个被替换原文件 + `MANIFEST.sha256`）

## 生产变更
无（只改测试环境 `/root/workspace/ops-platform-v2`；生产仓库 `/root/workspace/ops-platform` 未改动）。

## 改动
1. 历史告警表格去掉「确认」列：历史记录本就只读展示，确认状态列冗余；`GET /api/monitor/alerts/history` 响应字段 `acked`/`acked_by`/`acked_at` 保持不变（契约兼容）。
2. 告警确认成功/失败提示改用 naive-ui `message`（跟随 AppShell 暗色主题，统一右上角提示样式），替换旧 `window.showToast`。
3. 实时/历史告警加载错误反馈改用 `NAlert`（type=error，show-icon，带重试按钮），替换旧 `.monitor-error` 块。
4. 告警规则面板：说明（info）、只读提示（warning）、加载失败（error）与保存/重载结果（success/warning）反馈统一为 `NAlert`，正文字号、配色、间距走 naive-ui 主题与令牌。
5. 同步更新单测、e2e 断言与 `docs/api/monitor.md` 页面说明；远端重新构建产物并盖章（`console.js?v=119ba1830c`、`console.css?v=315205c257`）。

## 验证命令与结果
- 本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `npx vitest run src/modules/monitoring` → 18 文件 / 201 用例通过
  - `npm run build` 成功；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 完成
  - `tests/e2e/monitor-alert-rules.spec.js`（本机 Chrome，`PW_CHROMIUM_PATH`）→ 2 passed (14.4s)；截图 `_work/monitor-alert-rules/{live,history}-{dark,light}.png` 已更新，历史表无「确认」列、确认提示为 naive-ui `.n-message`
- 远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`，node v24）：
  - 上传后 6 个源码/测试/文档 sha256 与本地一致，全部 LF
  - `node --check tests/e2e/monitor-alert-rules.spec.js` → 通过
  - `cd frontend && npx vue-tsc --noEmit` → 0 错误
  - `npx vitest run src/modules/monitoring` → 18 文件 / 201 用例通过
  - `npm run build` 成功（console.css 274.44 kB、console.js 2,514.07 kB）
  - `node scripts/check_console_assets.js --write` 与 `node scripts/stamp_asset_versions.js --write` 完成；产物版本 `console.js?v=119ba1830c`、`console.css?v=315205c257`
  - `npm run test:versions` 通过（0 需更新）；`npm run test:assets` 通过；`npm run test:ui-kit` 通过（扫描 10 个新增/改动文件 0 违规）；`bash scripts/check_webui_anchors.sh` 全部通过
  - `bash docs/api/check_apis.sh` 通过
  - `systemctl restart ops-platform-v2-test.service` → active；`curl http://cop.sangfor.com/test/app.html` → 200 且引用新版本产物

## 回滚步骤
- 代码/文档：用 `/root/backups/monitor-alert-feedback-20261223_120000/files/` 内对应文件覆盖回 `/root/workspace/ops-platform-v2/`，或 `git revert` 本次提交；然后执行 `cd frontend && npm run build`（或恢复备份的 `console-assets`）并 `systemctl restart ops-platform-v2-test.service`。
