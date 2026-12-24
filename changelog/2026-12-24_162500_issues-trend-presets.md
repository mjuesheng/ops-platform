# 人员周提交趋势固定范围改为最近 1 周 / 2 周 / 1 个月 / 3 个月

- 时间：2026-12-24 16:17
- 范围：
  - `frontend/src/modules/issues/issueModel.ts`
  - `frontend/src/modules/issues/issueModel.test.ts`
  - `frontend/src/modules/issues/AuthorWeekTrend.vue`
  - `frontend/src/modules/issues/AuthorWeekTrend.test.ts`
  - `tests/e2e/issues-page.spec.js`
  - `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`
  - `changelog/2026-12-24_162500_issues-trend-presets.md`
- 备份路径：`/root/backups/issues-trend-presets-20261224_162500/`（`files/` 改动文件原版、`pre_build/` 构建前 app.html 与 console-assets 产物、`MANIFEST.sha256`）
- 生产变更：无（仅测试环境 `/root/workspace/ops-platform-v2` 与测试服务 `ops-platform-v2-test.service`）
- 改动：
  - `issueModel.ts` 新增 `trendRangeOfMonths(months, now)`：按自然月往前推（目标月无同一天取该月最后一天），起点对齐到所在自然周的周一（`mondayOf`），终点为今天零点；`defaultTrendRange(now)` 改为返回最近 1 个月（原先最近 8 个自然周）。
  - `AuthorWeekTrend.vue` 固定档位 `TREND_PRESETS` 由「最近 4/8/12/26 周」改为「最近 1 周、最近 2 周、最近 1 个月、最近 3 个月」；快捷档位按 `weeks` / `months` 调用 `trendRangeOfWeeks` / `trendRangeOfMonths`；默认档位为「最近 1 个月」；时间范围选择器结构（单区间 `NDatePicker`、面板内 shortcuts、confirm）不变。
  - `issueModel.test.ts` 更新 `defaultTrendRange` 期望为最近 1 个月，并新增 `trendRangeOfMonths` 正常/跨月/月末夹取用例；`AuthorWeekTrend.test.ts` 更新快捷键档位与默认范围断言。
  - `tests/e2e/issues-page.spec.js` 断言面板内 4 个新快捷按钮，点击「最近 2 周」后副标题显示「2 个自然周」。
- 验证命令与结果：
  - 本地 `cd frontend && npx vue-tsc --noEmit`：通过；`npx vitest run src/modules/issues`：8 files / 61 tests passed。
  - 本地 `npm run build` 成功（console.css 287.51 kB、console.js 2,607.97 kB）；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets` 通过；`check_ui_kit.js` 扫描 5 文件 0 违规。
  - 本地 `npx playwright test tests/e2e/issues-page.spec.js --reporter=line`：2 passed；截图 `test-results/issues-trend-range-panel.png` 人工核对：面板快捷按钮为「最近 1 周 / 最近 2 周 / 最近 1 个月 / 最近 3 个月」，副标题显示「2026-11-23 ~ 2026-12-24（5 个自然周）」。
  - 远端：`npx vue-tsc --noEmit`、`npx vitest run src/modules/issues`、`npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets`、`bash scripts/check_webui_anchors.sh`、`bash scripts/review_hook.sh` 通过；`systemctl restart ops-platform-v2-test.service` active，`/test/app.html` 200 且引用新 console 版本。
- 回滚步骤：
  1. `systemctl stop ops-platform-v2-test.service`
  2. `cp -a /root/backups/issues-trend-presets-20261224_162500/files/frontend/src/modules/issues/*.ts /root/workspace/ops-platform-v2/frontend/src/modules/issues/`（覆盖 AuthorWeekTrend.vue / AuthorWeekTrend.test.ts / issueModel.ts / issueModel.test.ts），同法恢复 `files/tests/e2e/issues-page.spec.js`
  3. `cp -a /root/backups/issues-trend-presets-20261224_162500/pre_build/console.js pre_build/console.css` 到 `Web_UI/console-assets/`，恢复 `pre_build/app.html`、`pre_build/console-assets.manifest.json`
  4. `systemctl start ops-platform-v2-test.service`，确认 `/test/app.html` 200
  5. 以新提交覆盖回滚（禁止 `git undo commit`）
