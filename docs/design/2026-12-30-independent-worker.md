# 独立任务 Worker 设计

## 1. 目标和边界

把 API 进程中的定时任务生命周期移到独立 Node.js worker，API 进程只负责 HTTP、WebSocket 和接口请求。第一阶段保持现有任务函数、数据库表和接口路径不变，只改变进程归属。

本阶段不引入新的消息队列，也不把数据库迁移放进 worker。迁移仍由发布步骤单独执行，worker 只验证数据库连接并使用已完成迁移的 schema。

## 2. 进程角色

| 进程 | 配置 | 职责 |
|---|---|---|
| API | `OPS_SCHEDULER_MODE=external` | 提供 HTTP/WebSocket，不启动定时任务和挂起任务恢复 |
| Worker | `OPS_PROCESS_ROLE=worker` | 启动 `scheduler-runtime`、环境健康检查、升级任务恢复与清理、通用任务检查、看门狗、批次回收、日志清理，以及三个独立领域定时器 |
| 测试实例 | `OPS_DISABLE_SCHEDULER=1` | API 和 worker 均不执行后台任务 |

默认不设置 `OPS_SCHEDULER_MODE` 时，API 仍保持原有内嵌调度行为，便于兼容现有启动方式和回滚。

## 3. 第一阶段任务归属

worker 复用以下现有任务入口：

- `Service/api_server/scheduler-runtime.js` 的通用任务检查、巡检看门狗、审核批次回收和日志清理。
- `Service/dfx_platform/permission_auto_approve.js`。
- `Service/dfx_platform/session_cleanup.js`。
- `Service/dfx_platform/workspace_auto_update.js`。
- `Service/export_service/env_health.js` 和 `Service/dfx_platform/upgrade.js` 的恢复、清理任务。
- `Service/dfx_platform/ops.js` 中挂起采集和巡检恢复，以及 `checkScheduledTasks` 触发的采集、巡检、流水线、资源泄露、MySQL 监控、环境探活和问题同步任务。

API 在 external 模式下不再初始化这些定时器。路由模块仍正常初始化，因此接口行为和路径保持兼容。

## 4. 启动和停止

```bash
# 先执行一次独立迁移
npm run migrate -- --env=prod

# API
OPS_AUTO_MIGRATE=0 OPS_SCHEDULER_MODE=external npm start

# Worker
OPS_AUTO_MIGRATE=0 OPS_PROCESS_ROLE=worker npm run worker
```

worker 收到 `SIGTERM` 或 `SIGINT` 时按顺序停止 scheduler、环境健康检查、升级清理、领域定时器和数据库连接池。启动失败会记录错误并以非零状态退出，交由 systemd 重启策略处理。

## 5. 部署和回滚

- API 模板：`deploy/ops-platform.service.example`
- Worker 模板：`deploy/ops-platform-worker.service.example`
- 发布顺序是备份数据库、执行迁移、启动或重启 API、启动或重启 worker、检查 `/health` 和任务日志。
- 回滚时先停止 worker，将 API 的 `OPS_SCHEDULER_MODE` 改回默认内嵌模式，再回滚应用版本。这样可以恢复旧的单进程调度行为。
- 同一环境不能同时运行内嵌调度器和独立 worker，否则会重复执行任务。

## 6. 后续阶段

第一阶段仍然是一个 worker 进程内的多任务调度器，尚未实现数据库租约、队列、死信和多 worker 竞争控制。后续应按任务类型建立可持久化的任务记录、租约、幂等键、重试和恢复测试，再迁移长时间 SSH 操作和流水线同步任务。
