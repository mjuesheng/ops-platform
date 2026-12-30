# 独立任务 Worker 第一阶段

- 时间：2026-12-30 10:22:45
- 范围：API 调度器进程归属、独立 worker 入口、systemd 模板、部署说明和 worker 角色单测
- 改动前备份：`/private/tmp/ops-platform-worker-20261230_101846/`
- 生产变更：未执行生产写入、服务重启或部署。默认 API 启动行为保持不变，只有设置 `OPS_SCHEDULER_MODE=external` 才由独立 worker 接管任务。

## 改动内容

1. 新增 `Service/worker/worker.js`，复用现有领域任务和 `scheduler-runtime`，负责独立进程启动、停止信号和数据库连接释放。
2. 新增 `Service/worker/process-role.js`，统一 API、worker 和测试实例的调度归属判定。
3. API 在 external 模式下跳过定时器和挂起任务恢复，worker 负责通用调度、看门狗、批次回收、日志清理和三个领域定时器。
4. 新增 `deploy/ops-platform-worker.service.example`，并更新 API systemd 模板、`DEPLOY.md`、`package.json` 和独立 worker 设计文档。
5. 新增 worker 角色边界测试，覆盖默认内嵌、external、worker 和全局禁用四种配置。

## 验证

- `node --check Service/worker/process-role.js Service/worker/worker.js Service/api_server/server.js Service/api_server/module-registry.js Service/dfx_platform/ops.js`。
- `node --test tests/worker-role.node.cjs tests/scheduler-runtime.node.cjs`。
- `node scripts/check_package_scripts.js`。
- `bash scripts/review_hook.sh`。
- 真实 MySQL、CRH、内部认证、执行机和 systemd 启停未在本地执行，保留为后续环境验收项。

## 回滚

- 应用回滚使用后续提交恢复本次文件，不重写 Git 历史。
- 将 API 的 `OPS_SCHEDULER_MODE` 移除或改回默认，并停止独立 worker，即可恢复 API 内嵌调度。
- 若 worker 已启动，先发送 `SIGTERM`，确认任务停止日志后再回滚应用版本。

## 审查修复

- 将环境健康检查和升级任务恢复、清理纳入 scheduler owner，API external 模式不再启动这些后台任务。
- 为环境健康检查和升级模块增加停止接口，worker 退出时释放定时器。
- `OPS_AUTO_MIGRATE=0` 现在只检查数据库连接，不执行 `schema.sql`，避免独立迁移与 API 启动并发写表。
- API external 模式仍注入环境健康模块依赖，保留监控手动操作可用，但不启动健康检查定时器。

## 追加验证

- `node --check` 覆盖本次修改的 JavaScript 文件。
- `node --test tests/worker-role.node.cjs tests/scheduler-runtime.node.cjs`。
- 真实数据库和升级任务未在本地环境执行，保留为测试环境验收项。
