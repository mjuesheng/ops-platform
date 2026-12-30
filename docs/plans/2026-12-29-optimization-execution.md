# 架构优化计划执行记录

> 执行范围：按用户授权执行全部计划，跳过第六部分安全专项。
> 执行基线：`main@61d5770`。
> 当前工作区：`ops-platform`。
> 后续未完成项：见 [2026-12-30 未完成优化项清单](./2026-12-30-optimization-pending.md)。

## 已完成

| 计划 | 结果 | 主要证据 |
|---|---|---|
| 第一阶段流水线功能修复 | 已完成，已在 `61d5770` 推送 | `Service/dfx_platform/pipeline.js`、`database/migrations/20261229_223500_pipeline_sync_job.sql` |
| API 模块初始化边界 | 已完成首批拆分 | `Service/api_server/module-registry.js`、`Service/api_server/route-registry.js` |
| 定时任务生命周期 | 已完成运行器抽取和重入保护 | `Service/api_server/scheduler-runtime.js` |
| 硬件字段模型统一 | 已完成首批字段归一 | `Service/export_service/hardware-domain.js`、`hardware_adapter.js` |
| 前端旧宿主优化 | 已完成页面组件异步加载 | `frontend/src/components/LegacyWidgets.vue` |
| 请求体配置化 | 已完成普通接口和报告接口分级限制 | `config/request_limits.yaml`、`Service/api_server/server.js` |
| 资源构建校验 | 已完成构建元数据指纹机制 | `frontend/vite.config.mjs`、`scripts/check_console_assets.js` |
| OpenAPI 核心契约 | 已完成健康检查和流水线核心接口 | `docs/api/openapi.json`、`scripts/check_openapi_contract.js` |
| 失效 npm 脚本治理 | 已完成删除失效 `scheduler` 和 `inspect-scheduler` 引用 | `package.json`、`scripts/check_package_scripts.js` |
| 部署文档和 systemd 模板 | 已完成 | `deploy/ops-platform.service.example`、`DEPLOY.md` |

## 阻塞后跳过

| 计划 | 阻塞原因 | 后续条件 |
|---|---|---|
| 执行数据库迁移 | 当前环境缺少 `mysql2/promise`，没有真实数据库连接 | 安装依赖并提供测试数据库后执行 `npm run migrate -- --env=debug` |
| 重建前端产物 | 当前环境缺少 `vite`、`vue-tsc` 和前端依赖 | 完整依赖可用后执行 `cd frontend && npm run build`，再运行资源清单校验 |
| 真实 CRH、内部认证和执行机验证 | 当前会话没有这些外部系统 | 接入测试环境后执行接口和页面验收 |
| 独立 Worker 和队列部署 | 需要确定队列组件、任务表迁移、部署单元和故障恢复策略 | 先完成任务状态模型和多实例验收，再迁移生产任务 |
| SSH 执行完全移出 API 进程 | 依赖 Worker 方案和真实 SSH 回归环境 | Worker 方案确定后实施 |
| Vue 兼容桥完全删除 | 需要浏览器回归和全页面路由验收 | 完成懒加载验证后继续收口 `LegacyWidgets` 和 `nav.js` |

## 明确未执行

第六部分安全专项全部跳过，包括敏感配置迁移、CORS、Cookie、CSRF、密码返回移除、
权限审计和内联事件注入修复。

## 验证结果

- `node --check` 覆盖本轮新增和修改的 JavaScript 文件，已通过。
- `node --test tests/hardware-domain.node.cjs tests/route-registry.node.cjs tests/scheduler-runtime.node.cjs`，7 个测试通过。
- `node scripts/check_package_scripts.js`，通过。
- `node scripts/check_openapi_contract.js`，通过。
- `bash docs/api/check_apis.sh`，通过，代码接口 472 个，测试用例 2687 个。
- `npm run test:assets` 仍等待完整前端依赖和产物重建。
- `npm run test:ratchet`、完整 Jest、Vitest、vue-tsc 和 Playwright 仍等待依赖安装。

## 回滚

改动前备份和校验清单位于 `/private/tmp/ops-platform-plan-execution-20261229_231601/`。
代码回滚使用后续提交恢复文件和配置，不直接重写历史提交。数据库迁移执行前需要先确认
`pipeline_sync_job` 没有运行中的任务。
