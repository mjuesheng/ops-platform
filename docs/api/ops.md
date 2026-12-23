# 运维相关接口

本文档记录 ops 模块（`Service/dfx_platform/ops.js`）的所有 API。

---

## 一、巡检接口

### 1.1 获取巡检历史列表
```
GET /api/ops/inspections
```

**参数（服务端分页）**：
| 参数 | 类型 | 说明 |
|------|------|------|
| page | int | 页码（默认1） |
| limit | int | 每页数量（默认20，最大 500） |
| search | string | 匹配环境IP/类型/状态 |
| filters | JSON | 列筛选：`env_ip/env_type/status/version/maintainer/trigger_type/confirm_status` |
| sortColumn | string | `create_time/env_ip/env_type/status`；其余列不可排序 |
| sortDirection | string | `asc`/`desc` |

`trigger_type` 取 `scheduled`（定时巡检）/`manual`（手工巡检），`confirm_status` 取
`已确认`/`待确认`。版本、维护人先由集群 IP 关联结果解析成 IP 列表再进分页 SQL。

**响应**：`{ data: [{ id, env_ip, env_type, create_time, start_time, end_time, status, total_items, success_items, fail_ulog, total_alert, timeout_ulog, issue_count, trigger_type }], total, page, limit }`

`total` 为筛选后的全量条数。

---

### 1.1.1 获取巡检历史的筛选选项
```
GET /api/ops/inspections/filter-options
```

真分页下列表只有当前页，候选值由本接口全量给出：`env_ip/env_type/status/version/
maintainer/trigger_type/confirmed`，以及 `version_by_ip`/`maintainer_by_ip` 映射。
本路由必须注册在 `/:id` 之前，否则会被详情路由吞掉。

---

### 1.2 获取巡检详情
```
GET /api/ops/inspections/:id
```

**响应**：`{ id, env_ip, env_type, status, fail_ulog, total_alert, timeout_ulog, issue_count, collect_logs: [{ env_ip, collect_date, status, download_link }] }`

**`report` 字段说明**（失败时）：

`report` 是 TEXT 字段，失败时存 JSON 字符串。`status='failed'` 且失败原因为登录/SSH 类时，JSON 内含登录上下文，便于前端详情页展示，便于排查与复测。手动触发的巡检（POST /api/ops/inspection）和定时自动巡检（`runDailyInspectTask`）的失败均会注入下列字段；服务重启恢复路径产生的失败记录不补字段（罕见）。

| 字段 | 类型 | 说明 | 出现条件 |
|------|------|------|----------|
| `login_failed` | boolean | 前台登录失败 | 前台登录失败时为 true |
| `ssh_failed` | boolean | SSH 连接失败 | SSH 连接失败时为 true |
| `login_error` | string | 平台登录接口原始错误信息 | 登录失败时存在 |
| `login_user` | string | 前台登录账号（来自 `config/products.yaml` 的 `front_user`，默认 `admin`/`sysadmin`；自动巡检同样从该配置读取） | `login_failed=true` 时存在 |
| `login_password` | string | 前台登录密码（手动巡检=用户输入；自动巡检=`hardwareDb.getClusterAuthInfo` 返回的 `password`） | `login_failed=true` 时存在 |
| `ssh_user` | string | SSH 后台账号 | `login_failed` 或 `ssh_failed=true` 时存在 |
| `ssh_password` | string | SSH 后台密码（项目惯例：`${password}<REDACTED>`） | `login_failed` 或 `ssh_failed=true` 时存在 |
| `timeout` | boolean | 巡检超时 | 超时时为 true |
| `network_error` | string | 网络错误详情 | 网络错误时存在 |

历史失败记录（2026-08-12 之前发起的巡检）`report` JSON 中无 `login_user` 等字段，前端按字段缺失降级展示，仅显示原失败原因文案。

---

### 1.3 获取巡检项列表
```
GET /api/ops/inspections/:id/items
```

**响应**：`{ data: [{ id, inspection_id, item_code, name, status, result_count, result_summary }] }`

---

### 1.4 获取巡检日志列表
```
GET /api/ops/inspections/:id/logs
```

**参数**：`status`, `log_type`, `page`, `limit`

---

### 1.4.1 获取巡检关联的流水线失败用例
```
GET /api/ops/inspections/:id/pipeline-failures
```

**说明**：返回该巡检时间范围内、当前环境的所有流水线失败用例，字段与"测试套-失败分析"对齐。

**响应**：
```json
{
  "data": [{
    "id": 123,
    "pipeline_id": "...",
    "pipeline_name": "TL5-稳定性-...",
    "case_name": "...",
    "real_case_name": "...",
    "failure_reason": "...",
    "failure_count": 5,         // 巡检时间范围内的失败次数
    "total_failure_count": 12,  // case_failure 表累计失败次数
    "last_occurrence": "2026-07-23T...",
    "test_result": "auto_failed",
    "handle_result": "unhandle",
    "failure_type": "待确认",
    "process_status": "待确认",
    "result_desc": "",
    "issue_url": ""
  }],
  "total": 731,
  "inspection": { "id": 741, "env_ip": "198.51.100.51", "env_type": "hci", "start_time": "...", "end_time": "..." }
}
```

---

### 1.5 触发 AI 失败分析
```
POST /api/ops/inspections/:id/analyze-failures
```

**说明**：对巡检时间范围内、当前环境的流水线失败用例按 `normalize_failure_reason` 归并后的 signature 分组，每组调用 CRH 拿用例日志、git 仓库 cache 找修复 commit、本地 LLM（OpenClaw）输出根因，结果写入 `case_failure_ai_analysis` 表。同 (pipeline_id, signature) 已分析过的只更新 `failure_count`，不重跑 LLM（除非 `force=true`）。

**请求体**：
```json
{ "force": false }
```
- `force`（可选，默认 false）：true 时强制重跑已分析过的 signature 组

**响应**：
```json
{
  "total": 9,
  "analyzed": 5,
  "skipped": 3,
  "failed": 1,
  "inspection": { "id": 1764, "env_ip": "198.51.100.32", "start_time": "...", "end_time": "..." }
}
```
- 失败时（如巡检不存在）返回 400：`{ "error": "巡检 9999 不存在" }`

---

### 1.6 获取 AI 失败分析结果
```
GET /api/ops/inspections/:id/ai-analysis
```

**说明**：返回该巡检 ID 关联的 AI 失败分析结果列表，按 `failure_count DESC, analysis_time DESC` 排序。

**响应**：
```json
{
  "data": [{
    "id": 1,
    "pipeline_id": "6a2812c9...",
    "signature": "AttributeError: '...' object has no attribute 'get'",
    "inspection_id": 1764,
    "failure_count": 10,
    "case_name": "test_scp_tenant_vm_system_01",
    "failure_reason": "AttributeError: 'str' object has no attribute 'get'",
    "test_repo": "https://example.internal/vtt/ftd/testclaw-scp.git",
    "test_branch": "master",
    "test_file": "cases/stability/jmeter/test_scp_tenant_vm_system_01.py",
    "test_method": "test_scp_stability_tenant_vm_high",
    "last_step_line": 475,
    "last_step_desc": "步骤 8 分配和回收虚拟机",
    "error_type": "AttributeError",
    "suspected_root_cause": "alloc_data 为空字符串导致 .get 报错",
    "fix_commit": "f389511",
    "fix_commit_message": "[fixed]修复jmeter租户操作虚拟机测试用例",
    "fix_author": "汪仕鑫00000",
    "fix_date": "2026-07-03T10:37:00",
    "fix_status": "fixed",
    "analysis_status": "success",
    "analysis_time": "2026-07-26T15:00:00",
    "error_msg": null
  }],
  "total": 9
}
```

---

### 1.7 开始巡检
```
POST /api/ops/inspection
```

**请求体**：`{ env_ip, env_type, start_date, end_date, user, ssh_user, password, port, items }`

**响应**：`{ success, message, inspection_id, env_ip, env_type, items }`

**SCP 巡检内部行为**：
- 拉取 SCP 版本信息前会先调 `scp.ensureSshConnected` 探测 22345 端口，未开则通过前台 API `/admin/system/remote-maintenance` 主动开端口、等 3 秒、重试 SSH；仍失败则降级为 `hardware_db` 登记版本并标注"（SSH未连接，登记版本）"，避免 issue 模板里出现"获取失败: SSH连接超时"原文。
- SCP 操作日志 issue 模板的 4.2 操作日志改为 Markdown 表格，原有字段中文列名，新增字段（`trace_id`/`user_ip`/`object_id`/`root_logid`/`oplog_task_id`）以英文原字段名列出。

---

### 1.8 获取巡检统计
```
GET /api/ops/stats
```

**响应**：`{ total, todayCount, totalFailures, totalAlerts }`

---

### 1.9 获取环境列表
```
GET /api/ops/environments
```

**响应**：`{ data: [{ env_id, env_key, env_type, cluster_ip, version, status, arch, user_info, group_info, product, node_password, ssh_user, ssh_port, product_type }] }`

**字段说明**：
- `env_key`：抽象环境键，`cluster-{ip}`（集群）或 `single-{env_id}`（单节点）；历史行 `env_key` 为空时
  按 `env_type`/`id`/`cluster_ip` 按同规则兜底后再批量补 product/maintainer/group/arch/display_name/manage_ip
- `env_type`：`CLUSTER` / `SINGLE`
- `cluster_ip`：集群环境有值，单节点为 `null`
- 单节点环境跳过 `node_password` / `ssh_user` / `ssh_port` / `product_type`（无集群认证信息）

---

### 1.10 获取巡检项类型列表
```
GET /api/ops/item-types
```

**响应**：`{ data: [{ id, code, name, icon, category, is_default }] }`

### 1.11 确认巡检记录
```
POST /api/ops/inspections/:id/confirm
```

**路径参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| id | int | 巡检记录 ID（`inspection_result.id`） |

**请求体**：
| 字段 | 类型 | 说明 |
|------|------|------|
| username | string | 确认人用户名（必填） |

**说明**：把指定巡检记录置为已确认：`confirmed=1`、`confirmed_by=<username>`、`confirmed_time=NOW()`。记录不存在返回 404，缺少 username 返回 400。

**响应**：`{ success: true, message: "确认成功" }`

---

## 二、巡检日志操作

### 2.1 获取巡检日志详情
```
GET /api/ops/logs/:log_id
```

**响应**：`{ id, inspection_id, env_ip, log_type, status, ... }`

---

### 2.2 获取巡检日志默认仓库
```
GET /api/ops/logs/:log_id/default-repo
```

---

### 2.3 获取 GitLab 配置
```
GET /api/ops/gitlab/config
```

---

### 2.4 创建日志 Issue
```
POST /api/ops/logs/:log_id/issue
```

**请求体**：`{ baseUrl, project, token }`

---

### 2.5 更新巡检日志
```
PUT /api/ops/logs/:log_id
```

**请求体**：`{ status, ... }`

---

## 三、采集接口

### 3.1 获取采集环境配置
```
GET /api/collect/env-config
```

**响应**：`{ data: [{ env_id, env_key, env_type, cluster_ip, env_ip, product, version, ssh_user, ssh_port, remarks, collect_enabled, inspect_enabled, notify_enabled }] }`

**字段说明**：
- `env_key` / `env_type`：抽象环境键和类型（同 /api/ops/environments）
- `env_ip`：兼容字段，集群为 cluster_ip，单节点为 env_key
- 单节点环境 `ssh_user` / `ssh_port` 为空（无集群认证）

---

### 3.2 保存采集环境配置
```
POST /api/collect/env-config
```

**请求体**：`{ configs: [{ env_key?, env_ip?, collect_enabled?, inspect_enabled?, notify_enabled?, testclaw_stability_enabled?, ... }] }`

**字段说明**：
- `env_key`（推荐）或 `env_ip`（兼容旧 cluster_ip）：定位要更新的环境，二选一
- 其余字段按需传入，未传字段不更新

---

### 3.3 获取采集配置
```
GET /api/collect/config
```

---

### 3.4 保存采集配置
```
POST /api/collect/config
```

---

### 3.5 获取采集日志
```
GET /api/collect/logs
```

---

### 3.6 获取所有采集记录
```
GET /api/collect/all-logs
```

**参数**：`env_ip`（模糊匹配）, `limit`（默认100）

**响应**：`{ data: [{ id, env_ip, collect_log_date_range, special_collect_ids, core_files, download_link, status, process, create_time }] }`

---

### 3.7 触发采集
```
POST /api/collect/trigger
```

**请求体**：`{ env_ip, start_date, end_date }`

---

### 3.8 触发全部采集
```
POST /api/collect/trigger-all
```

---

### 3.9 查询采集状态
```
GET /api/collect/status/:task_id
```

---

### 3.10 获取环境信息
```
GET /api/collect/env-info
```

---

## 四、调度配置

### 4.1 获取调度配置
```
GET /api/schedule/config
```

**响应**（按任务名平铺；各任务字段见 4.2）：
```json
{
  "data": {
    "collect": { "enabled": true, "cron": "0 2 * * *", "description": "" },
    "inspect": { "enabled": true, "cron": "0 3 * * *", "description": "" },
    "pipeline_sync": { "enabled": true, "cron": "0 4 * * *", "description": "", "sync_rules": [] },
    "resource_leak": { "enabled": true, "cron": "0 2 * * *", "days": 7, "description": "" },
    "env_probe": { "enabled": true, "cron": "0 */1 * * *", "description": "" },
    "issue_sync": { "enabled": true, "cron": "0 5 * * *", "description": "每天同步 GitLab 问题到平台（问题管理-同步）" }
  }
}
```

---

### 4.2 保存调度配置
```
POST /api/schedule/config
```

**请求体**（`issue_sync` 缺省保存为默认配置；`env_probe` 仅在显式提交时保存）：
```json
{
  "collect": { "enabled": true, "cron": "0 2 * * *", "description": "" },
  "inspect": { "enabled": true, "cron": "0 3 * * *", "description": "" },
  "pipeline_sync": { "enabled": true, "cron": "0 4 * * *", "description": "", "sync_rules": [] },
  "resource_leak": { "enabled": true, "cron": "0 2 * * *", "days": 7, "description": "" },
  "env_probe": { "enabled": true, "cron": "0 */1 * * *", "description": "" },
  "issue_sync": { "enabled": true, "cron": "0 5 * * *", "description": "" }
}
```

**响应**：
```json
{ "success": true, "message": "定时任务配置已保存，将在下次检查周期生效", "data": {} }
```

**错误**：
- `500 { "error": "保存配置失败" }` / `{ "error": "..." }`

`issue_sync` 任务执行 `POST /api/team/issues/sync`（见 `issues.md` §1.2），配置保存在 `config/issue_sync.yaml`。

---

## 五、升级接口

### 5.1 获取升级记录列表
```
GET /api/upgrade/records
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 集群IP（可选） |

**响应**：`{ code: 0, records: [{ id, cluster_ip, upgrade_file, timeout_minutes, username, password, platform_url, status, product, product_version, error_msg, log_content, start_time, end_time }] }`

---

### 5.2 获取环境升级信息
```
GET /api/upgrade/env-info
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 集群IP（必填） |

**响应**：`{ code: 0, cluster: { product, product_version, node_count, user_info }, node_count }`

---

### 5.3 获取认证信息
```
GET /api/upgrade/auth-info
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 集群IP（必填） |

**响应**：`{ code: 0, platformUrl, username, password, sshUser, sshPort, productType }`

---

### 5.4 启动升级
```
POST /api/upgrade/start
```

**请求体**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 集群IP（必填） |
| upgrade_file | string | 升级包路径（必填） |
| timeout_minutes | int | 超时分钟（可选，默认180） |
| username | string | 用户名（可选） |
| password | string | 密码（可选） |
| platform_url | string | 平台URL（可选） |

**响应**：`{ code: 0, record_id, msg }`

---

### 5.5 暂停升级
```
POST /api/upgrade/pause
```

**请求体**：`{ recordId }`

---

### 5.6 查询升级状态
```
GET /api/upgrade/status/:id
```

**响应**：`{ code: 0, data: { id, cluster_ip, status, log_content, ... } }`

---

### 5.7 上传升级包
```
POST /api/upgrade/upload
```

**请求体**：`multipart/form-data`，字段名 `file`

**响应**：`{ code: 0, path, filename, originalName, size, sizeMB }`

---

### 5.8 下载升级包
```
POST /api/upgrade/download
```

**请求体**：`{ url }`

**响应**：`{ code: 0, task_id }`

---

### 5.9 查询下载进度
```
GET /api/upgrade/download/progress
```

**参数**：`task_id`

**响应**：`{ code: 0, data: { status, progress, downloaded_mb, total_mb, file_path, error } }`

---

### 5.10 设置中断
```
POST /api/upgrade/interrupt
```

**请求体**：`{ record_id, step, reason, options }`

---

### 5.11 响应中断
```
POST /api/upgrade/interrupt/respond
```

**请求体**：`{ record_id, action }`（action: retry/skip/cancel）

---

### 5.12 获取中断响应
```
GET /api/upgrade/interrupt/response/:id
```

**响应**：`{ code: 0, action, timestamp }`

---

### 5.13 AI 巡检提示词模板

提示词模板用 `{{占位符}}` 表达变量，下发前渲染成实际值，避免把密码明文塞进预览框。

**占位符口径是统一的一套**：`env_info.custom_prompt` 会被两处渲染——手动下发
（浏览器里 `renderOpsAiPromptTemplate`）和定时任务/预览（服务端
`renderEnvPlaceholders`）。两边支持的占位符集合与字段语义一致，同一份模板
在两种场景渲染结果相同。

| 占位符 | 含义 |
|---|---|
| `{{index}}` | 环境序号（单环境为 1；定时任务多环境依次 1/2/3…） |
| `{{env_ip}}` | 环境 IP |
| `{{product_type}}` | 产品类型（HCI/EDS…） |
| `{{type_label}}` | 检查类型简称（如「稳定性 + 可靠性」） |
| `{{test_type}}` | 检查类型全称（如「稳定性检查 + 可靠性检查」） |
| `{{user}}` | 前台账户 |
| `{{password}}` | 前台密码 |
| `{{ssh_user}}` | 后台（SSH）账户 |
| `{{full_password}}` | 后台密码（已补 `<REDACTED>` 后缀；密码为空时为空串） |
| `{{time_range}}` | 巡检时间范围 |
| `{{test_suite}}` | 测试套类型 |

> **公共模板与自定义模板用同一套占位符**（上表全部）。多环境时整份模板
> 按环境重复展开，用 `{{index}}` 区分是第几套——因为定时任务按维护人
> 分组下发，一个维护人名下可能有多套环境，会合并成一条 prompt。
> 自定义模板另支持 `{{> common_template}}`，用于在内联公共模板的基础上追加内容。

```
GET  /api/ops/inspection-prompt/template       # 读公共模板
PUT  /api/ops/inspection-prompt/template       # 存公共模板  { template }
GET  /api/ops/inspection-prompt/env?cluster_ip= # 读环境自定义模板
PUT  /api/ops/inspection-prompt/env             # 存环境自定义模板 { cluster_ip, custom_prompt }
POST /api/ops/inspection-prompt/preview         # 预览渲染结果 { cluster_ip, custom_prompt? }
```

`custom_prompt` 为空字符串表示该环境改用公共模板。

**预览的类型来源**：`test_types` 已从请求体移除。预览按环境已启用的
CSC-Codex 开关推导类型，调用的就是调度器那一个函数——
`deriveCscCodexTypes(row, false)`（`respectCron=false`：预览随时点开都要有结果，
不因为"现在不是巡检时刻"而显示空）。一个类型都没开时返回
`warning`，前端如实提示"该环境未启用任何巡检类型，定时任务不会下发"。

请求体若仍带 `test_types`，按显式值渲染（兼容旧调用），但前端已不再传。

---

更新时间：2026-11-10