# 问题管理：最近提交展开内容支持 Markdown 展示

- 时间：2026-12-24 11:10
- 需求：最近提交的展开内容支持 md 格式展示（用户 2026-12-24 指令第 4 条）
- 范围：
  - `frontend/src/modules/issues/IssueTable.vue`
  - `frontend/src/modules/issues/issueMarkdown.ts`（新增）
  - `frontend/src/modules/issues/issueMarkdown.test.ts`（新增）
  - `tests/e2e/issues-page.spec.js`
  - `Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（远端重新构建并盖章的产物与版本号行）
- 备份：`/root/backups/issues-recent-markdown-20261224_111500/`（覆盖前的 `files/` 与 `pre_build/` console 产物、app.html，含 `MANIFEST.sha256`）
- 生产变更：无（生产只读）

## 改动

1. 新增 `issueMarkdown.ts`：`renderIssueMarkdown(text)` 封装 AI 运行时会话的轻量 Markdown 渲染器（`runtimeMarkdown`，先 HTML 转义再替换，避免 XSS），空文本返回空串由调用方展示占位文案。
2. `IssueTable.vue` 展开行（`renderExpand`）：描述有内容时用 `innerHTML` 渲染 Markdown HTML（`issues-row-detail-text is-md`），无描述时保留「（无描述）」纯文本；最近提交、团队列表、仓库视图共用此表格，展开内容一致。
3. 展开区新增 Markdown 排版样式（`is-md`）：段落/列表/标题/链接/行内代码/代码块/表格/引用/分隔线，颜色与字号使用既有 CSS 变量（`--text`、`--muted`、`--border`、`--panel`、`--hover`、`--accent`、`--radius`、`--fs-12/13`、`--fw-semibold`）。
4. 测试：新增 `issueMarkdown.test.ts`（空值、标题/粗体/列表/链接、代码块/表格、HTML 转义防 XSS）；`tests/e2e/issues-page.spec.js` 的 mock issue 增加 Markdown 描述，断言展开最近提交后标题 h3、粗体、列表、链接、表格均按 Markdown 渲染。

## 本地验证

- `cd frontend && npx vue-tsc --noEmit` → 通过（exit 0）
- `cd frontend && npx vitest run src/modules/issues` → 5 个测试文件、42 个用例全部通过（issueMarkdown 4、issueModel 27、AuthorWeekTrend 3、IssuePage 3、IssueSettingsModal 5）
- `npm run build`（本地，重建产物用于本地 e2e）→ 成功；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 成功
- `$env:PW_CHROMIUM_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'; npx playwright test tests/e2e/issues-page.spec.js --reporter=line` → **2 passed**
- 真实浏览器截图：`test-results/issues-recent-markdown.png`（最近提交展开后标题/粗体/列表/链接/表格按 Markdown 渲染）
- `check_ui_kit`（临时 git 仓库扫描问题管理模块与 api）→ 通过，无违规

## 远端验证

- 上传前 sha 比对：2 个待覆盖文件与远端 HEAD 一致（未被他人改动），2 个新增文件此前不存在；上传后 5 个文件 sha 校验通过。
- `export PATH=/usr/local/nodejs/bin:$PATH; cd frontend && npx vue-tsc --noEmit` → 通过。
- `cd frontend && npx vitest run src/modules/issues` → 5 个测试文件、42 个用例全部通过。
- 远端 `npm run build`（远端工作树，包含他人已有前端源码）→ 成功：`console.css` 289.75 kB、`console.js` 2,618.87 kB；`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 成功，`console.js?v=2c47ca9ff6`、`console.css?v=aa1947555e`（`Web_UI/app.html` 仅版本行变化）。
- `npm run test:versions`、`npm run test:assets` → 通过；`bash scripts/check_webui_anchors.sh` → 全部通过；`bash docs/api/check_apis.sh` → 自检完成（本轮无接口改动）。
- 远端无 Chromium，e2e 未在远端运行；本地 Chrome 已验证 `tests/e2e/issues-page.spec.js` 2 passed。

## 回滚

- 代码：`git revert` 本次提交，或在远端 `/root/workspace/ops-platform-v2` 用 `/root/backups/issues-recent-markdown-20261224_111500/files/` 中的备份文件覆盖还原后重新构建并重启 `ops-platform-v2-test.service`。
- 产物：用备份目录 `pre_build/` 中的 `console.js`、`console.css`、`app.html` 还原。
