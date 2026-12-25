# 2026-12-25 修复中危逻辑审查缺陷（77 项）

## 范围
按 `code-review_result/review-report.json` 的中危逻辑缺陷逐项（77 项）在远端测试环境修复：
- 流水线：配置/详情/巡检/场景流水线/定时任务/批量分类与批量改环境，竞态与过期响应保护、日期范围与刻度修正、单条回滚撤销、支持产品口径等
- 设置：AI 配置默认 Agent、temperature=0、凭据/技能/知识/调度状态竞态、CSC 配置脏标记、定时任务间隔与泄露天数规范化、空同步规则处理
- 环境：抽屉/列表/GcModal/日志服务器/注册资源池/资源关系/升级预检的过期响应与卸载保护、容量比例计算、跳转路由口径
- AI 助手：SSE 解码与序保护、会话发送/切换/删除竞态、运行时资源 vendor 前缀、全局桥接清理
- Issue：模板渲染与环境 SSH 信息竞态、同步弹窗描述预填、Issue 创建弹窗状态
- 监控：泄露排除缓存失败可重试、泄露总数来源、进程保存与模板重新扫描、采集器加载
- 组件与测试计划：SmartTable 容器/渲染失败处理、分页越界归位、计划网格合并与加载失败保护、作业轮询竞态
- 其它：产品库刷新竞态、TestSuite 刷新、升级页开关、服务端 `Service/dfx_platform/ai.js` 默认 Agent 回退
- 测试：新增 17 个测试文件，更新相应既有测试；后端 `tests/api/ai.test.js` 新增默认 Agent 断言

## 验证
- `node node_modules/vue-tsc/bin/vue-tsc.js --noEmit`：退出 0
- 前端全量 `vitest run`：135 文件 / 1892 用例全部通过，退出 0
- 后端 Jest 目标套件（ai/monitor/upgrade/pipeline/sensitive_query_routes/frontend_api_layer）：6 套件 / 102 用例通过，退出 0

## 部署（测试环境）
- 备份共享资源：`/root/backups/medium-logic-20261225_1706/assets/`（app.html + console-assets 共 5 项，含 MANIFEST.sha256）
- `npm run build` 成功（17:08，5548 modules）；`console.css` sha256 `9a2f868024…`、`console.js` sha256 `385292c49a…`
- `node scripts/check_console_assets.js --write` 与 `node scripts/stamp_asset_versions.js --write` 成功，`check_console_assets.js` 校验 ok（源码树 182 文件，tree_sha256 `7ac2bbb8b338c1b6…`）
- `ops-platform-v2-test.service` 17:08:07 重启，active，监听 127.0.0.1:18091，GET `/` → 200

## 并行未提交改动（本批次未纳入提交）
- `Service/api_server/modules/product-codes.js`、`config/products.yaml`、`frontend/src/modules/dashboard/DashboardPage.vue`、`frontend/src/modules/settings/settingsModel.ts`
- `Web_UI/console-assets/*`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html`（本次构建/盖章后的工作区产物；因并行源码改动仍在工作区，留待与并行改动一起提交）
