# 硬件数据源切换为硬件信息平台 API（2026-12-17 22:05）

- **范围（文件）**：
  - 新增：`Service/export_service/hardware_api.js`、`config/hardware_api.yaml`、`tests/api/hardware_api.test.js`、`tests/api/hardware_db_api.test.js`
  - 修改：`Service/export_service/hardware_db.js`、`Service/export_service/hardware_adapter.js`、`Service/export_service/env_health.js`、`Service/dfx_platform/env.js`、`Service/dfx_platform/pipeline_config.js`、`config/index.js`、`tests/setup.js`、`README.md`、`DEPLOY.md`、`AGENTS.md`
- **备份路径（远端）**：`/root/backups/hardware-api-20261217_215017/`（10 个修改前文件 + `MANIFEST.sha256`；后续超时修复沿用同一变更，原文件为数据库中直连版本）
- **生产变更**：无（仅测试环境 `/root/workspace/ops-platform-v2`；生产只读）
- **层级**：L2（核心数据源重构：硬件信息读取链路整体替换）

## 改动

1. 新增 `Service/export_service/hardware_api.js`：硬件信息平台 REST API 客户端。`POST /api/v1/auth/login`（username/password 表单）获取 Bearer token 并缓存、过期前自动续期、401 重登重试一次；列表 `/api/v1/environments|nodes|servers|users|external-storages` 按 `page/page_size` 分页拉取全量；组件 `/api/v1/servers/{id}/components`；全量数据集与组件结果按 TTL 缓存并合并并发请求，`updateEnvironment` 成功后失效数据缓存。
2. 新增 `config/hardware_api.yaml`（`base_url: http://10.103.93.146:80`、`username: admin`、密码仅存配置文件、`timeout_ms: 30000`、`cache_ttl_ms: 60000`、`page_size: 500`）；`config/index.js` 新增 `loadHardwareApiConfig` / `clearHardwareApiConfigCache` 及同值默认。
3. `Service/export_service/hardware_db.js`：所有导出的硬件查询函数改为基于 `hardware_api.loadDatasets()` 的内存索引，字段名、排序、筛选、分组/状态/产品映射保持旧 MySQL 直连契约；`mapXxx`、`nodeStatus`、`locationText` 等纯函数保持可单测。
4. `hardware_adapter.js`、`env_health.js`、`env.js`、`pipeline_config.js`：接入硬件数据源改造后的数据获取口径；`tests/setup.js` 同步 mock；不再直连 `hardware_db` 库（`config/database.yaml` 的 `hardware_db` 段为历史遗留）。
5. 超时修复：`hardware_api.js` 的 `fetchWithTimeout` 改为在超时保护内完成响应体读取（原实现仅覆盖响应头，慢速响应体可无限挂起）；单请求超时 30s、数据集缓存 60s，避免硬件 API 偶发慢响应导致列表接口长时间挂起。
6. 文档：`AGENTS.md` §3.2、`README.md` 目录树、`DEPLOY.md` 4.2 更新硬件数据源说明与配置示例。
7. 测试：新增 `tests/api/hardware_api.test.js`（登录缓存、分页、401 重试、错误、超时/响应体超时、组件裁剪缓存、PATCH 失效、resetCache、外部存储分页）与 `tests/api/hardware_db_api.test.js`（旧契约映射、单节点反查、组件/机房/适配层辅助接口）。

未改动接口路径与响应结构；前端无需改动。

## 验证

远端（`/root/workspace/ops-platform-v2`，`export PATH=/usr/local/nodejs/bin:$PATH`）：

- `node --check`：`hardware_api.js`、`hardware_db.js`、`env.js` 等修改文件全部通过。
- `npx jest tests/api/hardware_api.test.js tests/api/hardware_db_api.test.js --no-coverage` → 2 套件 23 用例通过。
- 全量 `npx jest --no-coverage --silent` → **140 套件 / 2957 用例通过**。
- `npm run test:node` → 45 通过；`bash docs/api/check_apis.sh` 通过；`npm run test:versions` 0 需更新；`npm run test:assets` 一致。
- `systemctl restart ops-platform-v2-test.service` → active；`GET /api/envs` 连续 3 次 200（约 40–90ms，83 条环境，字段与节点健康/位置/版本/架构正常），`/api/hardware/env/{ip}`、`/api/hardware/imported-summary`、`/api/hardware/floors` 均 200。
- 服务日志无硬件 API 超时错误（修复前出现过 `获取认证信息失败: 硬件 API 请求超时(10000ms)` 与 `/api/envs` 129s/168s 后 500）。

本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：

- `node --check` 三个后端文件通过；`npx jest tests/api/hardware_api.test.js tests/api/hardware_db_api.test.js --no-coverage` → 23 通过。

## 回滚

从 `/root/backups/hardware-api-20261217_215017/` 恢复 10 个修改前文件（`Service/export_service/hardware_db.js`、`hardware_adapter.js`、`config/index.js`、`Service/dfx_platform/env.js`、`Service/export_service/env_health.js`、`Service/dfx_platform/pipeline_config.js`、`tests/setup.js`、`README.md`、`DEPLOY.md`、`AGENTS.md`）到原位置，删除新增的 `Service/export_service/hardware_api.js`、`config/hardware_api.yaml`、`tests/api/hardware_api.test.js`、`tests/api/hardware_db_api.test.js`，执行 `systemctl restart ops-platform-v2-test.service`，验证 `GET /api/envs` 200 即恢复旧硬件数据库直连链路。
