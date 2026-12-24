# 2026-12-24 10:20 问题管理设置：取消权限限制、责任田标签改为标签样式

## 时间
2026-12-24 10:20

## 范围（文件）

**后端**
- `Service/dfx_platform/issues.js`：`GET /api/team/settings` 不再按 `settings_admins` 计算 `canEdit`，固定返回 `canEdit: true`；`PUT /api/team/settings` 移除管理员 403 校验，任意登录用户可保存（仍校验仓库/责任田/成员内容，`validateIssueRepoProjects` 保留）

**前端**
- `frontend/src/modules/issues/IssueSettingsModal.vue`：去除 `canEdit` 只读控制与管理员提示；责任田由表格改为两行行式列表——第一行是 一级团队/二级团队/责任人/仓库地址（NSelect 完整展示名称与地址）/删除，第二行「匹配标签」用 NTag 标签展示，支持点击标签编辑（回车保存、Esc 放弃、失焦保存）、× 删除、输入框回车/「添加」新增，重复与超长校验沿用既有规则；仓库页签加宽项目地址列（`minWidth: 340`，`scroll-x: 760`），弹窗宽度 1040px
- `frontend/src/modules/issues/IssueSettingsModal.test.ts`（新增）：5 条单测覆盖页签切换、标签样式与仓库地址完整展示、标签点击编辑与校验、回车添加与删除、无权限标记也可保存
- `frontend/src/api/issues.ts`：文件头注释「PUT 仅管理员」改为「任意登录用户可编辑」

**测试/文档**
- `tests/api/issues.test.js`：GET settings 断言非 `settings_admins` 账号 `canEdit` 仍为 true；原「非管理员 403」用例改为「任意登录用户可保存并回写覆盖配置」
- `tests/e2e/issues-page.spec.js`：设置 mock 改为完整仓库地址与两个标签；用例 1 打开设置后切责任田页签断言标签样式、完整地址并截图 `test-results/issues-settings-responsibility.png`
- `docs/api/issues.md`：`canEdit` 恒为 true、PUT 说明改「任意登录用户均可保存」、删除 403 错误行

**公共资产/产物（任务授权范围内）**
- `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`：前端重建（在远端工作树构建）
- `Web_UI/app.html`：仅更新版本行

## 备份路径
- 远端：`/root/backups/issues-settings-editable-20261224_101500/`（`files/` 改动文件原版 + `MANIFEST.sha256`；`pre_build/` 重建前 `console.js`、`console.css`、`app.html`、`console-assets.manifest.json`）

## 生产变更
无（生产仓库只读，本次仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
- 问题管理设置（人员/仓库/责任田）不再限制管理员权限：任意登录用户均可查看并保存，页面不再出现只读提示，所有输入与按钮可编辑。
- 责任田的标签由逗号文本输入改为标签样式：`NTag` 展示、点击修改、可删除、输入后回车或点「添加」新增，支持在同一行末尾连续添加；标签内容单独放在第二行，仓库地址完整展示在仓库下拉中。

## 验证命令与结果
- 本地 `npx vue-tsc --noEmit` → 0 error
- 本地 `npx vitest run src/modules/issues` → 34 passed（issueModel 26 / IssuePage 3 / IssueSettingsModal 5）
- 本地 `npx jest tests/api/issues.test.js --no-coverage --forceExit` → 15 passed
- 本地 `node -e` 调用 `scripts/check_ui_kit.js` 扫描改动文件 → 0 违规
- 本地 Chrome `npx playwright test tests/e2e/issues-page.spec.js --reporter=line` → 2 passed；截图 `test-results/issues-page-light.png`、`issues-page-dark.png`、`issues-settings-responsibility.png`
- 远端：`node --check Service/dfx_platform/issues.js` → SYNTAX_OK；`npx jest tests/api/issues.test.js --no-coverage --forceExit` → 15 passed；`cd frontend && npx vue-tsc --noEmit` → TSC_OK；`npx vitest run src/modules/issues` → 34 passed；`npm run build` → console.css 287.83 kB / console.js 2,618.86 kB；`node scripts/check_console_assets.js --write`（源码树 180 文件 tree_sha256=e67a5887010669ed…）；`node scripts/stamp_asset_versions.js --write` → `console.css?v=27457b5fe3`、`console.js?v=0eb59ecb7b`；`npm run test:versions` / `npm run test:assets` 通过；`bash docs/api/check_apis.sh` 通过；`bash scripts/check_webui_anchors.sh` 全部通过；`bash scripts/review_hook.sh` 通过（staged 变更）
- 重启 `ops-platform-v2-test.service` → active；本机 `app.html` 200 引用 `console.js?v=0eb59ecb7b`/`console.css?v=27457b5fe3`，两产物 200；公网 `http://cop.sangfor.com/test/app.html` 200；非管理员账号（99999）`GET /api/team/settings` 返回 `canEdit: true`

## 回滚步骤
- 用备份 `files/` 内原文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，删除新增的 `frontend/src/modules/issues/IssueSettingsModal.test.ts`，用 `pre_build/` 恢复 `console-assets` 与 `app.html`，然后 `systemctl restart ops-platform-v2-test.service`；或 `git revert` 本次提交。
