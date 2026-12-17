# 同步 5de0a4f 到 master 的端口/缓存逻辑（hardware_api / hardware_db）

- 日期：2026-12-17（基于 master `41e9247` 之后的工作树，未提交，未重启服务）
- 背景：硬件信息平台 API 在两处各有一版实现：
  - `master`（`41e9247`，已在 22:04 重启后运行）：`config/hardware_api.yaml`、`config/index.js` 解析；内存数据集索引（`loadAll` 全量拉取）；单请求 `timeout_ms: 30000`；无分页并发、无独立 nodes 缓存；`/api/envs`、`/api/hardware/floors` 在 22:45–22:46 出现 `硬件 API 请求超时(30000ms): /api/v1/nodes` → 500/60s。
  - `feat/hardware-api`（`5de0a4f`）：`config/database.yaml` 的 `hardware_api` 段 + 环境变量覆盖；`PAGE_SIZE`（servers 100，其余 500）；首页后剩余页 3 并发；`CACHE_TTL` 分资源（environment 10s、environments 30s、nodes 120s、servers/users/storages 60s、components 300s）；`timeoutMs 60000 / retries 2`；`rawNodeRows` 走环境详情 + 按需 server。
- 本次改动（只改 master 工作树的 `Service/export_service/hardware_api.js`，保留 `config/hardware_api.yaml` / `config/index.js` 配置方式）：
  1. `fetchAll` 首页后剩余分页按 3 并发拉取（单页失败抛错，交给上层重试/报错）。
  2. `request` 增加网络错误/5xx/超时重试 2 次（间隔 500ms；401 仍走重登一次）。
  3. 新增 `listNodesCached`（TTL 120s，并发合并），`hardware_db.loadAll` 改为并行拉取 environments/nodes/users/servers/external_storages，nodes 走该缓存；`listEnvironments` 缓存提前启动；组件缓存未命中时并发拉取。
  4. 列表请求的 `page_size` 覆盖：servers=100、components=500（其余按配置 500）。
- 未改：`config/hardware_api.yaml` 的 `timeout_ms: 30000` 保持不动；`config/database.yaml` 的旧 `hardware_db` 段保留。
- 验证建议：`node --check Service/export_service/hardware_api.js Service/export_service/hardware_db.js`；`npx jest tests/api/hardware_api.test.js tests/api/hardware_db_api.test.js --no-coverage`；`bash docs/api/check_apis.sh`；需要生效时再 `systemctl restart ops-platform-v2-test.service` 并观察 `/api/envs`、`/api/hardware/floors`。

## 回滚

```
git -C /root/workspace/ops-platform-v2 checkout -- Service/export_service/hardware_api.js Service/export_service/hardware_db.js
```
