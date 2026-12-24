# 问题管理：人员周提交趋势时间范围改为单区间选择器（对齐监控中心样式）

- 时间：2026-12-24 10:55
- 需求：人员周提交趋势的时间范围选择样式参考监控中心的时间范围样式（用户 2026-12-24 指令第 3 条）
- 范围：
  - `frontend/src/modules/issues/issueModel.ts`
  - `frontend/src/modules/issues/issueModel.test.ts`
  - `frontend/src/modules/issues/AuthorWeekTrend.vue`
  - `frontend/src/modules/issues/AuthorWeekTrend.test.ts`（新增）
  - `tests/e2e/issues-page.spec.js`
  - `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（远端重新构建并盖章的产物与版本号行）
- 备份：`/root/backups/issues-trend-range-20261224_110000/`（覆盖前的 `files/` 与 `pre_build/` console 产物、app.html，含 `MANIFEST.sha256`）
- 生产变更：无（生产只读）

## 改动

1. `issueModel.ts` 新增 `trendRangeOfWeeks(weeks, now)`：以本周周一为基准按自然周往前推，返回 `{ start, end }`（`end` 为当天零点）；`defaultTrendRange(now)` 改为复用该函数（口径不变：默认最近 8 个自然周）。
2. `AuthorWeekTrend.vue`：
   - 时间范围由两个单日期选择器改为单个 `NDatePicker type="daterange"`（`size="small"`、`clearable=false`、`actions=['confirm']`、`aria-label="趋势时间范围"`），宽度 300px；快捷档位「最近 4 / 8 / 12 / 26 周」作为日历面板内 `shortcuts` 选项，与监控中心 `MonitoringCenter.vue` 的时间范围样式一致。
   - 区间值以 `[startTs, endTs]` 保存（零点对齐），`range` 计算属性从区间值派生；区间无效或为空时展示空态/提示文案。
   - 删除原 `.issues-trend-range`、`~` 分隔符、区间校验 `NAlert`；保留副标题中的区间文本与自然周数。
3. `issueModel.test.ts` 增加 `trendRangeOfWeeks` 用例；新增 `AuthorWeekTrend.test.ts`（时间范围单选择器、快捷档位口径、区间变更后重新统计自然周数、无提交记录空态）。
4. `tests/e2e/issues-page.spec.js` 增加断言：趋势卡片只有一个 `.issues-trend-date` 日期区间选择器；点开后日历面板出现「最近 4 周 / 最近 8 周」快捷按钮，点击「最近 4 周」后面板关闭且副标题自然周数更新为 4。

## 本地验证

- `cd frontend && npx vue-tsc --noEmit` → 通过（exit 0）
- `cd frontend && npx vitest run src/modules/issues` → 4 个测试文件、38 个用例全部通过（issueModel 27、AuthorWeekTrend 3、IssuePage 3、IssueSettingsModal 5）
- `npm run build`（本地，重建产物用于本地 e2e）→ 成功；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 成功
- `$env:PW_CHROMIUM_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'; npx playwright test tests/e2e/issues-page.spec.js --reporter=line` → **2 passed**
- 真实浏览器截图：`test-results/issues-trend-range-panel.png`（日历面板内快捷档位与「确认」按钮）、`issues-page-light.png`、`issues-page-dark.png`（浅/暗主题趋势卡片）
- `check_ui_kit`（临时 git 仓库扫描问题管理模块与 api，38 个文件）→ 通过，无违规

## 远端验证

- 上传前 sha 比对：4 个待覆盖文件与远端 HEAD 一致（未被他人改动）；上传后 6 个文件 sha 校验通过。
- `export PATH=/usr/local/nodejs/bin:$PATH; cd frontend && npx vue-tsc --noEmit` → 通过。
- `cd frontend && npx vitest run src/modules/issues` → 4 个测试文件、38 个用例全部通过。
- 远端 `npm run build`（远端工作树，包含他人已有前端源码）→ 成功：`console.css` 287.63 kB、`console.js` 2,618.69 kB；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 成功，`console.js?v=1ee523eede`、`console.css?v=e16a3ba380`（`Web_UI/app.html` 仅版本行变化）。
- `npm run test:versions`、`npm run test:assets` → 通过；`bash scripts/check_webui_anchors.sh` → 全部通过；`bash docs/api/check_apis.sh` → 自检完成（本轮无接口改动）。
- 远端无 Chromium，e2e 未在远端运行；本地 Chrome 已验证 `tests/e2e/issues-page.spec.js` 2 passed。

## 回滚

- 代码：`git revert` 本次提交，或在远端 `/root/workspace/ops-platform-v2` 用 `/root/backups/issues-trend-range-20261224_110000/files/` 中的备份文件覆盖还原后重新构建并重启 `ops-platform-v2-test.service`。
- 产物：用备份目录 `pre_build/` 中的 `console.js`、`console.css`、`app.html` 还原。
