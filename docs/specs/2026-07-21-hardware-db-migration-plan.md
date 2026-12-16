# 换库后数据迁移方案

## 场景

用户计划：
1. 完成本次 `hardware_db.js` 收编 + 换库到新 `fastapi_db`
2. 部分环境 IP 变更了（同一个环境，但 IP 不同）
3. 旧 IP 的所有数据（env_info、testclaw_results_new、resource_leak_result、upgrade_record）都不管
4. 从新库按新 IP 重新导入 env_info

## 评估结论：前端不会乱码

### 业务表都是快照式存储

| 表 | 关键字段 | 是否依赖 env_info |
|----|---------|------------------|
| `testclaw_results_new` | env_name 348/348 非空，product_version 306/348 非空 | 不依赖（已写入记录） |
| `upgrade_record` | 自带 product/product_version/platform_url/username/password | 不依赖 |
| `resource_leak_result` | 纯 IP + 时间 + JSON 结果 | 不依赖 |

env_info 删旧 IP、插入新 IP 后，旧 IP 的历史记录在前端依然能正常展示。

### env_info 不删旧 IP 的方案：完全可行，不乱码

经代码分析，`/api/envs` 等所有 env_info 相关接口**已有完整的 fallback 链**（见 `env.js:245-295`）。如果旧 IP 在新 hardware_db 查不到 cluster 信息，所有字段都有兜底值：

| 字段 | 取值表达式 | 旧 IP 在新库不存在时显示 |
|------|----------|----------------------|
| `product` | `cluster.product \|\| 'HCI'` | `'HCI'`（默认） |
| `user_info` | `cluster.user_info \|\| ''` | `''`（空白） |
| `group_info` | `cluster.group_info \|\| ''` | `''`（空白） |
| `node_count` | `nodes.length` | `0` |
| `node_health` | `${normalNodes}/${totalNodes}` | `'-'` |
| `version` | `env.product_version \|\| '-'` | env_info 旧值或 `'-'` |
| `arch` | `await hardwareDb.getClusterArch(...)` | `null` 或 `'-'` |
| `status` | `statusMap[cluster.cluster_status] \|\| '-'` | `'-'` |

**不删旧 IP 的好处**：
1. 保留旧 IP 的环境配置（监控端口、采集 IP、testclaw cron 等用户辛苦配置的）
2. 避免误删还在用的环境
3. 历史数据完整保留

**不删旧 IP 的视觉影响**：环境列表会显示旧 IP 行，但节点数=0、状态=-、维护人空白 —— 视觉上能识别为"已失效"环境，不会乱码。

### 推荐方案：用户手动删 env_info 旧 IP，历史表保留

用户场景明确：
- **环境列表 env_info**：用户手动通过 UI 删除按钮删旧 IP（配置随删除消失）
- **运维历史**（testclaw_results_new / resource_leak_result / upgrade_record）：保留不删

经代码分析，这是**安全的**：

1. **现有删除接口** `DELETE /api/environments/:cluster_ip`（env.js:171）和 `POST /api/environments/batch-remove`（env.js:184）都只删 env_info 表，**不级联删历史表** —— 符合用户期望

2. **历史表列表查询都不 JOIN env_info**：
   - `testclaw_results_new` 列表（testclaw.js:672-680）：用 `INNER JOIN` 自己的 `MAX(create_time)` 子查询聚合，不依赖 env_info
   - `upgrade_record` 查询（upgrade.js:87/119）：纯 `SELECT ... FROM upgrade_record`，不 JOIN env_info
   - `resource_leak_result` 列表（resource_leak.js:301-303）：用 `INNER JOIN` 自己的 `MAX(run_at)` 子查询，不 JOIN env_info

3. **删除 env_info 后，旧 IP 的历史记录依然能在各列表页正常展示** —— 因为这些表都是自包含快照（自带 env_name、product_version 等）

### SQL 迁移脚本（推荐执行顺序）

```sql
-- 1. 关闭所有旧监控，避免 prometheus 残留 target（手动删环境时 monitor_enabled 随 DELETE 一起消失，但保险起见先全清）
UPDATE env_info SET monitor_enabled = 0, monitor_enabled_at = NULL;

-- 2. 插入新 IP（INSERT IGNORE 避免与现有 IP 冲突）
INSERT IGNORE INTO env_info (cluster_ip) 
SELECT DISTINCT cluster_ip FROM environment
WHERE cluster_ip IS NOT NULL AND cluster_ip != '';
```

**手动删除旧 IP**：通过 dfx-ops-console 前端 UI 的"环境管理"页面批量勾选 + "删除"按钮，或调用 `POST /api/environments/batch-remove` 接口。这会删除 env_info 配置（包括监控开关、采集配置、testclaw cron 等），但保留 testclaw_results_new 等历史表。

### 不需要执行的事

- ~~`DELETE FROM env_info WHERE cluster_ip NOT IN (...)`~~：用户希望手动控制删除哪些 IP
- ~~清理 testclaw_results_new / resource_leak_result / upgrade_record~~：用户明确"旧数据可以不管"

### 旧业务表的处理

**不删除**（用户明确说"旧数据可以不管"），让旧 IP 的历史记录自然保留。

**但有 1 个潜在问题**：如果新库有 IP 恰好和旧库某条已删 env_info 的 IP 相同，前端可能显示新 env_info 的配置但 testclaw_results_new 里却是旧环境的数据。这种"IP 复用"场景需要用户确认：

- 新库的 IP 全是新的，与旧库 IP 无重复 → 直接 INSERT IGNORE 安全
- 如果有 IP 复用 → 要先 `DELETE FROM testclaw_results_new WHERE cluster_ip IN (<复用的 IP>)` 清掉旧数据

## 不需要处理的事项

- `env_info.maintainer` 字段：表里有但全代码无人写入，历史遗留，不影响
- `testclaw_results_new` 中 42 条无 product_version 的记录：旧数据本身就缺，前端已有 fallback 显示"未知版本"
- 升级记录 upgrade_record：完全自包含，env_info 变更对它无影响

## 验证步骤（换库后）

1. 服务启动后看日志：`journalctl -u dfx-ops-console.service --since "5 min ago" | grep -i error` 应无 hardware_db 连接错误
2. 调用 `GET /api/env/list` 应返回新 IP 列表
3. 调用 `GET /api/testclaw/results?page=1&limit=10` 应正常返回历史记录（含旧 IP），不报错
4. 调用 `GET /api/daily-report/today-data` 应返回新 IP 的环境数据
5. 调用 `GET /api/monitor/list` 应返回新 IP（monitor_enabled=0，需手动启用）

## 风险与回滚

- **风险**：env_info SQL 执行错误可能导致监控/采集配置丢失
- **缓解**：执行前 `mysqldump dfx_ops_console env_info > env_info_backup.sql`
- **回滚**：`mysql -usupport -p dfx_ops_console < env_info_backup.sql`
