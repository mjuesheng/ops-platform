# 2026-12-25 中危安全/内存缺陷修复（代码审查报告第二批）

## 范围
`review-report.md` 中 14 项中危安全/内存问题（安全 7 项 + 内存 7 项）：
D024 SmartTable 宿主桥接清理、D218 useCscExecutor 析构后启动定时器、D225 useWorkspaceAgents 析构后写回、D043 useAssistantChat SSE reader 超时/收尾释放、D090 Issue 同步弹窗 Token 密码框、D127 PersonnelPage 卸载清理 window 桥接、D070 注册资源池密码框、D082 升级预检取消定时器与卸载中止、D110 LeakPanel 移除 window 临时 payload 存储、D055/D056 AcgOnboard 前端密码默认值移除与 type=password、D078 编辑资源池密码框、D073 ResourceDetailModal JSON 脱敏、D102 CustomEnvDialog SSH 密码移出 sessionStorage。

## 代码改动
- `frontend/src/components/SmartTable.vue`：卸载时清 `host.dfxRefresh`（仅当仍是本实例 rebuild）。
- `frontend/src/modules/settings/useCscExecutor.ts`：`startSetupInstall` await 后检查 disposed。
- `frontend/src/modules/settings/useWorkspaceAgents.ts`：load/loadCredentials/loadKnowledge 错误分支与 debug 异步返回后检查 disposed。
- `frontend/src/modules/ai-assistant/useAssistantChat.ts`：SSE 空闲超时同时 cancel reader；读完/失败 finally cancel + releaseLock。
- `frontend/src/modules/issues/IssueSyncToRepoModal.vue`：Token 输入 type=password + autocomplete=new-password。
- `frontend/src/modules/personnel/PersonnelPage.vue`：onBeforeUnmount 清理自己写入的 window 桥接函数。
- `frontend/src/modules/environments/RegisterResourcePoolModal.vue` / `UpdateResourcePoolModal.vue`：password / ssh_password 字段使用密码框。
- `frontend/src/modules/environments/UpgradeModal.vue`：预检取消集合、卸载时 abort + 清定时器并结束挂起 Promise；启动请求返回后 disposed 检查。
- `frontend/src/modules/monitoring/LeakPanel.vue` + `frontend/src/legacy.d.ts`：删除 window 临时 payload 存储与相关函数。
- `frontend/src/modules/environments/AcgOnboardModal.vue`：前端密码默认值清空、改提示词、三个密码框加 type=password/autocomplete=new-password。
- `frontend/src/modules/environments/ResourceDetailModal.vue`：新增资源 JSON 脱敏（password/ssh_password/token/secret 等递归替换 ***），复制同源。
- `frontend/src/modules/monitoring/CustomEnvDialog.vue` / `MonitorProcessesPage.vue` + 新增 `customEnvTransfer.ts`：SSH 密码不再写入 sessionStorage，改为内存暂存、导航后合并使用并在保存/取消/卸载时清理。

## 测试
新增/更新 14 个测试文件，覆盖上述 14 项的异常/边界分支（单测 195 项通过）；前端全量 `vitest run` 118 个文件 / 1731 项通过；`vue-tsc --noEmit` 通过。

## 验证与部署
- 远端测试环境 `/root/workspace/ops-platform-v2`，改动前备份 `/root/backups/medium-secmem-20261225_152440/files/`（14 个源文件 + MANIFEST.sha256）。
- 工作区并行改动（`Service/api_server/modules/product-codes.js`、`frontend/src/modules/dashboard/DashboardPage.vue`、`frontend/src/modules/settings/settingsModel.ts` 的 ACG → ACG&SKE 文案）未触碰、未纳入本次提交。
- 共享工作区中 15:43 已有一次前端构建并 15:44 重启 `ops-platform-v2-test`；已在 `Web_UI/console-assets/console.js` 检出本次修复标记（请输入前端密码 / 预检已取消 / 已脱敏显示），说明测试环境已运行本次修复。该构建的 `Web_UI/console-assets.manifest.json` 与 `Web_UI/app.html` 版本戳仍为 14:38 旧值，未由本次提交改动，需与并行改动一起完成重新盖章。
