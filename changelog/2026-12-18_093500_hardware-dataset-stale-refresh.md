# 硬件数据集缓存改为 stale-while-revalidate（过期先返回旧缓存，后台刷新）

- 日期：2026-12-18 09:35
- 范围（仅本次改动）：
  - `Service/export_service/hardware_api.js`（`loadDatasets` 缓存策略 + 抽出 `fetchDatasets`）
  - `tests/api/hardware_api.test.js`（新增 2 个缓存过期后台刷新用例）
  - 基线：master `93aaba2`（含另一轮已提交的并发分页、请求重试、nodes 独立缓存 `loadNodesCached` 与节点陈旧回退）
- 备份路径：`/root/backups/hardware-stale-refresh-20261218_093700/`（覆盖前 2 个文件 + MANIFEST.sha256）
- 生产变更：无（仅测试环境 `/root/workspace/ops-platform-v2`）
- 改动：
  1. `loadDatasets()` 在缓存过期后不再阻塞等待重拉，而是立即返回旧缓存（已 resolve 的 promise），同时启动一次后台刷新（并发请求去重）；刷新成功后替换缓存，刷新失败 `log.warn` 并保留旧缓存，下一次请求再试。
  2. 无缓存时仍等待首次加载；`cache_ttl_ms <= 0` 时不缓存（保持原行为）；`resetCache()` / `updateEnvironment()` 失效后不会让在途刷新写回过期数据。
  3. 保留既有 `loadNodesCached()`（nodes 列表 120s 独立缓存 + 陈旧回退）与数据集 `cache_ttl_ms` 60s 外层缓存。
- 验证：
  - 本地 `node --check Service/export_service/hardware_api.js` 通过
  - 本地 `npx jest tests/api/hardware_api.test.js tests/api/hardware_db_api.test.js --no-coverage`：2 套件 / 25 用例全部通过（新增「过期后先返回旧数据并在后台刷新」「后台刷新失败保留旧缓存并在下次请求重试」）
  - 远端 `export PATH=/usr/local/nodejs/bin:$PATH && npx jest tests/api/hardware_api.test.js tests/api/hardware_db_api.test.js --no-coverage`；`bash docs/api/check_apis.sh`；`systemctl restart ops-platform-v2-test.service` 后检查服务 active，`/api/envs` 在 TTL 过期后立即返回且后台刷新完成后下次请求拿到新数据
- 回滚：
  ```bash
  cd /root/workspace/ops-platform-v2
  git checkout -- Service/export_service/hardware_api.js tests/api/hardware_api.test.js
  # 或从备份恢复
  cp /root/backups/hardware-stale-refresh-20261218_093700/Service/export_service/hardware_api.js Service/export_service/hardware_api.js
  cp /root/backups/hardware-stale-refresh-20261218_093700/tests/api/hardware_api.test.js tests/api/hardware_api.test.js
  systemctl restart ops-platform-v2-test.service
  ```
