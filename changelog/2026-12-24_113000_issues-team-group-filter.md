# 2026-12-24 11:30 问题管理团队列表：创建人分组支持人员过滤、仓库分组支持仓库过滤

## 时间

2026-12-24 11:30

## 范围（文件）

前端源码：

- `frontend/src/modules/issues/issueModel.ts`：新增 `rowGroupName`、`collectGroupOptions`、`filterRowsByGroup`，`groupIssueRows` 改用 `rowGroupName` 统一分组口径。
- `frontend/src/modules/issues/TeamIssuesView.vue`：分组工具栏新增分组筛选下拉（按创建人分组时显示人员过滤，按仓库分组时显示仓库过滤），切换分组方式时自动清空筛选；过滤生效时展示「筛选后 N / 总数」与清除筛选空态。
- `frontend/src/modules/issues/issueModel.test.ts`：新增 3 个用例覆盖分组名、分组可选值排序、按分组筛选。

测试：

- `tests/e2e/issues-page.spec.js`：团队列表补充人员过滤、仓库过滤与切换分组自动清空的断言及截图。

构建产物（重新构建生成）：

- `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（仅版本号行变化）。

## 备份路径

- 本地构建产物备份：`D:\core3\_ops-refactor\_work\backups\console-assets-before-issues-group-filter-20261224`
- 远端被覆盖文件备份：`/root/backups/issues-team-group-filter-20261224_113000/`（`files/` 原始文件 + `pre_build/` 构建前产物与 `app.html` + `MANIFEST.sha256`）

## 生产变更

无（仅测试环境 `/root/workspace/ops-platform-v2`；生产 `/root/workspace/ops-platform` 未改动）。

## 改动

- 需求：团队列表中「创建人分组支持人员过滤；仓库分组支持仓库过滤」。
- 模型层（`issueModel.ts`）：
  - `rowGroupName(row, groupBy)`：创建人取 `authorName`（空回落「未知」），仓库取 `repoName`（空回落「未知仓库」），不分组取「全部」。
  - `collectGroupOptions(rows, groupBy)`：按分组口径去重收集可选值，数量降序、名称升序（与分组列表顺序一致）；不分组返回空数组。
  - `filterRowsByGroup(rows, groupBy, name)`：按分组名筛选行，不分组或名称为空时返回全部。
  - `groupIssueRows` 内部改用 `rowGroupName`，行为不变。
- 视图层（`TeamIssuesView.vue`）：
  - 在分组方式下拉后新增分组筛选下拉（`.issues-group-filter-select`）：按创建人分组时可选「全部人员」+ 各创建人；按仓库分组时可选「全部仓库」+ 各仓库；不分组时不显示。
  - 切换分组方式时筛选自动重置为「全部」；数据刷新后若已选分组不存在也自动重置。
  - 过滤生效时计数显示「筛选后 X / Y 条 · N 个分组」，并展示「没有符合筛选条件的分组」空态与「清除筛选」按钮。
- 测试：
  - `issueModel.test.ts` 增 `rowGroupName`、`collectGroupOptions`、`filterRowsByGroup` 用例。
  - e2e `issues-page.spec.js`：团队列表默认按创建人分组 3 个分组 → 人员过滤选择「张三」→ 1 个分组 / 「筛选后 2 / 4 条」→ 切到按仓库分组（筛选清空为「全部仓库」、2 个分组）→ 仓库过滤选择「SCP-issue」→ 1 个分组 / 「筛选后 1 / 4 条」；截图 `test-results/issues-team-author-filter.png`、`test-results/issues-team-repo-filter.png`。
- 无接口、无后端改动、无文档接口变更。

## 验证命令与结果

本地（Windows 本机）：

- `cd frontend && npx vue-tsc --noEmit` → 通过（0 错误）。
- `cd frontend && npx vitest run src/modules/issues` → 5 个测试文件、45 个用例全部通过。
- `cd frontend && npm run build` → 成功（`console.css` 285.52 kB、`console.js` 2,604.33 kB）。
- `$env:PW_CHROMIUM_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'; npx playwright test tests/e2e/issues-page.spec.js --reporter=line` → 2 passed（16.2s）；截图 `test-results/issues-team-author-filter.png`、`test-results/issues-team-repo-filter.png` 人工核对通过。

远端验证（`/root/workspace/ops-platform-v2`，Node 24）：

- 上传前核对：远端 HEAD 为 `4c306fe`，4 个目标文件 `git status` 干净（与 HEAD 一致，未被他人改动），sha256 与本地改动前一致；上传后 5 个文件 sha256 与本地逐一一致。
- `cd frontend && npx vue-tsc --noEmit` → 通过（0 错误）。
- `cd frontend && npx vitest run src/modules/issues` → 5 个测试文件、45 个用例全部通过。
- `cd frontend && npm run build` → 成功（`console.css` 289.81 kB、`console.js` 2,620.31 kB）。
- `node scripts/check_console_assets.js --write` → 源码树 181 文件 `tree_sha256=e1fea9d2…`，产物 `console.css efb584ac10…`、`console.js 7d7bf2bc9f…`。
- `node scripts/stamp_asset_versions.js --write` → `Web_UI/app.html` 改 2 处版本号：`console.css?v=aa1947555e → efb584ac10`、`console.js?v=2c47ca9ff6 → 7d7bf2bc9f`（其余行未动）。
- `npm run test:versions` → 全部通过；`npm run test:assets` → 通过；`bash scripts/check_webui_anchors.sh` → 全部通过；`bash docs/api/check_apis.sh` → 自检完成（退出码 0）。
- `npm run test:ui-kit` → 退出码 1，但全部违规仅来自他人未跟踪文件 `frontend/src/modules/pipeline/AnalysisSuiteConfigModal.vue`（既有问题，非本次改动）；本次改动文件（`TeamIssuesView.vue`、`issueModel.ts`）无 UI kit 违规。
- e2e 未在远端运行（测试机无 Chromium，本地已用真实 Chrome 验证）。
- 服务重启 `systemctl restart ops-platform-v2-test.service` → active；`http://127.0.0.1:18091/app.html` 与 `http://cop.sangfor.com/test/app.html` 200，引用 `console.js?v=7d7bf2bc9f`、`console.css?v=efb584ac10`。

## 回滚步骤

- 代码：`git revert --no-edit <本次提交>`（或按新提交覆盖），重新 `cd frontend && npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`，重启 `ops-platform-v2-test.service`。
- 仅产物回滚：从 `/root/backups/issues-team-group-filter-20261224_113000/pre_build/` 拷回 `Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`Web_UI/app.html`，重启 `ops-platform-v2-test.service`。
