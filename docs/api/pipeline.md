# 流水线接口

本文档记录 pipeline 模块（`Service/dfx_platform/pipeline.js`）的所有 API。

---

## 一、流水线列表

### 1.1 获取流水线列表
```
GET /api/pipelines
```

**参数**：`status`, `suite_type`, `version`, `tester`, `pipeline_id`, `page`, `limit`

**响应**：`{ data: [...], total, page, limit }`

---

### 1.2 获取流水线统计
```
GET /api/pipelines/stats
```

**参数**：`version`

**响应**：`{ byStatus: [...], byType: [...], total, versions: [...] }`

---

### 1.3 获取失败统计
```
GET /api/pipelines/failure-stats
```

**响应**：`{ data: { [pipeline_id]: { issue_count } } }`

---

### 1.4 获取流水线详情
```
GET /api/pipelines-detail/:id
```

---

### 1.5 获取环境列表
```
GET /api/environments
```

---

## 二、流水线 CRUD

### 2.1 创建流水线
```
POST /api/pipelines
```

**请求体**：`{ pipeline_id, pipeline_num, name, product, version, suite_type, tester, path, env_version, cpu_type }`

---

### 2.2 获取流水线详情
```
GET /api/pipelines/:id
```

支持通过数据库 id 或 pipeline_id 查询。

---

### 2.2.1 获取流水线在 CRH 的现有定时任务（带 id）
```
GET /api/pipelines/:id/crh-timed-tasks
```

实时从 CRH 拉取该流水线的持久化 `timed_tasks`（含真实 `id` 字段，例如 25xxx）。

**用途**：前端在批量编辑定时任务（测试场景批量提交）前调用本接口，按 `(ENV_VERSION, trigger_time)` 匹配现有任务，把 `id` 透传到新提交的任务上。这样后端 `syncTimedTasksToCrh` 会走 PUT 更新而不是 DELETE+POST 的"全删全加"模式，避免 CRH 报"调用千流CI接口失败，请稍后重试！流水线被禁用或被删除"。

**响应**：
```json
{ "pipeline_id": "68d4a513ec38958cdb9bde23", "timed_tasks": [ { "id": 25671, "trigger_datetime": {...}, "variables": [...] }, ... ] }
```

**错误**：流水线在 CRH 不存在或不可达时返回 404 `{ error, pipeline_id }`。

---

### 2.3 更新流水线（本地 + 同步 CRH）
```
PUT /api/pipelines/:id
```

**请求体**：`{ pipeline_id, name, version, suite_type, tester, path, catalog, env_version, sync_to_crh, ... }`

---

### 2.4 删除流水线
```
DELETE /api/pipelines/:id
```

---

## 三、同步

### 3.1 同步流水线数据
```
POST /api/pipelines/sync
```

从 CRH 拉取流水线数据，保存到本地数据库和 pipeline_config 表。

**响应**：`{ success, versions: [...], summary, details, errors }`

---

### 3.2 同步构建数据
```
POST /api/pipelines/sync-builds
```

**请求体**：`{ pipeline_id }`（可选，不传则按「默认配置」的同步规则批量重拉）

**两种模式**（页面按钮与定时任务语义不同，必须分开）：

| 调用方 | 模式 | 范围 | 已同步 build |
| --- | --- | --- | --- |
| 页面「同步构建」/ 详情页（默认） | `resync`（重拉覆盖） | 按 `sync_rules` 规则匹配 | 不跳过，窗口内全部重拉并覆盖 |
| 定时任务 `runPipelineSync` | `incremental`（增量） | 全部流水线（与生产改造前一致） | 跳过已同步 build，只补新增 |

定时任务保持生产原有行为，倒流到生产时每日 04:00 仍是轻量增量，不会变成全窗口重拉。
重拉模式下当前产品没有配置任何规则时返回 `success:false` 并在 `errors` 里说明。

**覆盖范围**：窗口内（`pipeline_sync.build_history_days`，默认 3 天）的构建**每次都重新拉取**，
靠唯一键 upsert 覆盖本地：

- `pipeline_build`：覆盖 `group_id / build_number / status / start_time / end_time / duration / build_url`
- `case_result`：覆盖 `status / case_name / real_case_name / env_info / failure_reason / build_url / start_time / end_time`
- `case_failure`：只覆盖 CRH 侧字段（`real_case_name / failure_reason / env_info / env_infos / build_urls / case_duplicate_id / last_occurrence`），
  **本地人工分类字段（`failure_type / process_status / handle_result / test_result / test_result_detail / result_desc / issue_url`）一律不动**；
  `failure_count` 只在出现新 `build_url` 时 +1，重拉不会虚高

**并发**：按流水线做有界并发，`pipeline_sync.build_sync_concurrency`（默认 4）。
重拉模式实测：单条流水线 40~90 秒；全量 210 条约 **12 分钟**（722 秒），经公网 `/test` 网关不受影响。

**响应**：`{ success, scope, mode, pipelines, builds, cases, failures, errors }`
（`scope` 为 `single` / `N 条规则` / `all` / `empty`；`mode` 为 `resync` / `incremental`；`builds` 只计新增构建）

---

### 3.3 单个流水线同步构建
```
POST /api/pipelines/:pipeline_id/sync-builds
```

不受同步规则限制（详情页对单条流水线显式重拉），行为等同 3.2 的 `resync` 模式。

---

### 3.3.1 手动批量同步选中的测试套
```
POST /api/pipelines/sync-builds-batch
```

失败分析页「立即同步」按钮：只同步用户勾选的测试套（流水线），后台串行执行并立即返回，
进度走 3.3.2 轮询（单条同步 40~60 秒，直接等响应会被网关 60s 超时切断）。
实际同步调用 `syncBuilds(id, product, { incremental: true, skipUnfinished: true })`：
只拉本地完全没有的构建，历史未完成构建的补全交给定时任务。

**请求体**：`{ pipeline_ids: [...] }`，最多 50 个流水线 ID。接口要求已登录平台会话，且请求中的 `x-platform-product` 会校验每个流水线属于当前产品。
**响应**：成功 `{ success: true, started: true, total, job_id }`；
已有手动同步在执行或未勾选时返回 409 `{ success:false, started:false, reason, total, done, error }`
（`reason` 为 `manual_sync_busy` / `empty_selection` / `selection_too_large`）。任务状态写入 `pipeline_sync_job`，服务重启会将未完成任务标记为失败。

---

### 3.3.2 手动批量同步进度
```
GET /api/pipelines/sync-builds-progress?job_id=<任务编号>
```

接口要求已登录平台会话。任务编号仅能由创建任务的操作者在相同产品范围下读取。

**响应**：`{ success: true, data: { job_id, status, running, total, done, current, currentIndex, startedAt, finishedAt, errors, synced } }`
（`errors` 最多 20 条，`synced` 为 `{ pipelines, builds, cases, failures }` 汇总）

---

### 3.3.3 规格执行明细
```
GET /api/pipelines/:pipeline_id/spec-results?build_id=<可选>
```

详情页「最新一次执行」卡片的规格级明细：把该次构建的用例结果按规格名合并，
页面据此按「通过/失败 × 模块」分组展示。

**口径**：

- 不传 `build_id` 时取 `case_result` 里最近一次有结果的构建（`ORDER BY start_time DESC, id DESC`）；
- 规格名取 `real_case_name`（优先）或 `case_name`，从 `(ACG:...)` 环境标记处截断；
  `env_info` 列全库为空，环境只能用例名尾巴里的 `(ACG: <环境>)` 提取；
- 同一规格在多个环境各跑一次时按规格名合并：**任一环境失败即判失败**，环境列表全部保留；
- `category` 按用例名里的业务关键词归类（算力池/敏感词与内容安全/限流与SLO/配额/访问控制与标签/
  用户与权限/提供商与模型/业务组/APIKey/路由容量/告警与通知/品牌定制），取不到落「其它」。

**响应**：
```json
{
  "data": {
    "build": { "build_id": "…", "status": "fail", "build_number": "…", "start_time": null, "end_time": null, "build_url": "" },
    "summary": { "total": 12, "passed": 10, "failed": 2, "skipped": 0 },
    "specs": [
      { "spec_code": "…", "spec_name": "…", "category": "限流与SLO", "result": "failed",
        "envs": ["…"], "env_info": "…", "env_count": 1, "failure_reason": "…",
        "start_time": null, "end_time": null, "duration": 12, "build_url": "" }
    ]
  }
}
```

无构建时返回 `{ data: { build: null, summary: {total:0,passed:0,failed:0,skipped:0}, specs: [] } }`；
异常返回 500 `{ error }`。

---

### 3.4 读取同步配置
```
GET /api/pipeline-sync/config
```

流水线页「默认配置」弹窗的数据源，与「系统设置 → 定时任务」共用 `config/pipeline.yaml` 的 `pipeline_sync` 段。

**响应**：
```json
{
  "enabled": false,
  "cron": "00 04 * * *",
  "rules": [{ "product": "HCI", "version": "6.12.0", "paths": ["官方/21-稳定性"] }],
  "products": [{ "code": "hci", "name": "HCI" }],
  "versions_by_product": { "HCI": ["6.12.0"] }
}
```

- `versions_by_product` 是 `pipeline_info` 里已同步过的版本，CRH 产品目录不可用时给页面兜底；
- `products` 固定为 `hci/scp/acg`（CRH 口径名称为 `HCI/SCP/ACG`）。

---

### 3.5 保存同步配置
```
PUT /api/pipeline-sync/config
```

**请求体**：`{ enabled, cron, rules: [{ product, version, paths }] }`（页面提交完整规则清单，整体替换）

**校验**（不通过返回 400，且不写文件）：`cron` 必须是 5 段式；`product` 必须是已知产品（`HCI/SCP/ACG`，兼容 `hci/scp/acg` 等别名）；`version` 非空；每条规则至少 1 个路径，最多 50 个；同一 `product+version` 不能重复；规则总数最多 200。

**副作用**：只改 `pipeline_sync` 的 `enabled/cron/sync_rules`，其余字段（`description`、`build_history_days`、`build_sync_concurrency` 等）原样保留；`syncPipelines` 每次执行都现读配置，保存后立即生效，无需重启。

---

### 3.6 路径前缀候选
```
GET /api/pipeline-sync/path-options?product=HCI&version=6.12.0
```

**响应**：`{ paths: [...], tree_paths: [...] }`

- `paths`：该产品+版本下 CRH 真实流水线的 `path` 去重（与同步时的前缀过滤同口径，选了就能拉到数据）；
- `tree_paths`：CRH 目录树里存在但当前没有流水线的路径，仅供了解结构/预配置，排除了 `paths` 已有的值；
- CRH 不可用时返回 502，页面回落到已保存的路径。

---

## 四、失败用例

### 4.1 获取失败用例列表
```
GET /api/pipelines/:pipeline_id/failures
```

**参数**：`limit`（默认50）

**响应**：`{ data: [...] }`

---

### 4.2 聚合失败用例
```
GET /api/pipelines/:pipeline_id/failures/aggregated
```

**响应**：`{ data: [{ case_name, failure_reason, count, env_infos }] }`

---

### 4.3 聚合用例统计
```
GET /api/pipelines/:pipeline_id/cases/aggregated
```

**响应**：`{ data: [{ real_case_name, total_runs, pass_count, fail_count, last_failure_reason, failure_details }] }`

---

### 4.4 环境统计
```
GET /api/pipelines/:pipeline_id/env-stats
```

**响应**：`{ data: { totalBuilds, envStats } }`

---

### 4.5 单个流水线失败统计
```
GET /api/pipelines/:pipeline_id/failure-stats
```

**响应**：`{ total_failures, pending_count, classified_count }`

---

## 五、失败用例操作

### 5.1 更新失败用例
```
PUT /api/failures/:id
```

**请求体**：`{ failure_type, process_status, issue_url }`

支持自动创建：传入 `id=new` 且提供 `pipeline_id, case_name, failure_reason` 则创建新记录。

---

### 5.2 提交失败原因 Issue
```
POST /api/failures/:id/issue
```

**请求体**：`{ baseUrl, project, token }`

---

## 六、跨流水线失败分析

### 6.1 获取所有失败用例
```
GET /api/failures/all
```

**参数**：`page`, `limit`, `pipeline_id`, `version`, `suite_type`, `case_name`, `failure_reason`, `failure_type`, `process_status`, `sort`

**响应**：`{ data: [...], total, page, limit }`

---

### 6.2 获取筛选选项
```
GET /api/failures/filter-options
```

**响应**：`{ data: { pipelines, versions, suite_types, failure_types, process_statuses } }`

---

### 6.3 获取失败详情（构建列表）
```
GET /api/failures/:id/builds
```

**响应**：`{ data: [{ env_info, failure_reason, create_time, build_url, issue_url }] }`

---

## 七、用例环境聚合

### 7.1 获取用例执行环境聚合数据
```
GET /api/cases/environments
```

**参数**：`env_ip`, `page`, `limit`

**响应**：`{ data: [...], total, env_options: [...] }`

---

## 八、配置

### 8.1 获取配置
```
GET /api/config/:key
```

---

### 8.2 保存配置
```
PUT /api/config/:key
```

**请求体**：`{ value }`

---

### 8.3 获取 GitLab 配置
```
GET /api/gitlab/config
```

---

## 九、Issue 模板

### 9.1 获取流水线失败 Issue 模板
```
GET /api/pipelines/failures/:failure_id/issue-template
```

**响应**：`{ pipeline_name, case_name, failure_reason, problem_count, problem_times, env_info, collect_log_links, td_template }`

---

## 十、批量操作

### 10.1 批量编辑流水线
```
POST /api/pipelines/batch-edit
```

**请求体**：
```json
{
  "pipeline_ids": [1, 2, 3],
  "action": "add_env | remove_env | remove_all_env | update_ecloud | update_epoch | update_catalog | update_timed_tasks | delete_env_timed_tasks | update_active | update_concurrency | update_overtime_auto_disable | update_executor_label",
  "values": "10.x.x.x 或分支名/目录名 / enable|disable / 正整数 / { node_label } / { env }",
  "timed_tasks": []
}
```

**说明**：按 `pipeline_info.id` 列表逐条更新 `pipeline_config` 表，逐条返回成功/失败结果。批量编辑采用有界并发处理（默认并发 5，可经 `pipeline.yaml` 的 `batch_edit_concurrency` 调整），每条流水线的 CRH 编辑锁相互独立，可安全并行，多条流水线大幅提速。`action` 取值含义：

| action | values 含义 | 说明 |
|--------|-------------|------|
| `add_env` | IP 数组 | 在 `env_version` 中追加新 IP（去重） |
| `remove_env` | IP 数组 | 从 `env_version` 中移除指定 IP |
| `remove_all_env` | — | 清空 `env_version` |
| `update_ecloud` | string | 更新 `ecloud_branch` |
| `update_epoch` | string | 更新 `epoch_branch` |
| `update_catalog` | string | 更新 `catalog` 用例目录 |
| `update_timed_tasks` | — | 用 body 中 `timed_tasks` 字段更新（列不存在时跳过） |
| `delete_env_timed_tasks` | `{ env: "10.x.x.x" }` | 从每条流水线 CRH 当前 `timed_tasks` 里删除指定环境对应的任务（按 `tag` 或 `variables.ENV_VERSION` 匹配），其余保留。走 timed_task DELETE API + `/pipeline/save`，**需要在 header 传 `x-crh-token` + `x-crh-auth`** |
| `update_active` | `enable` \| `disable` | 启用/禁用流水线，走 CRH `/pipelines/active\|inactive` |
| `update_concurrency` | 正整数 | 修改并发数，走 CRH `pipeline/save` |
| `update_overtime_auto_disable` | `enable` \| `disable` | 修改"超时自动禁用"开关，走 CRH `pipeline/save` |
| `update_executor_label` | `{ node_label }` | 修改每条流水线里**所有**含执行机字段的执行步骤的 `node_label`（不按任务名匹配），走 CRH `PUT /tlx/pipeline/{id}/task?type=official`，**需要在 header 传 `x-crh-token` + `x-crh-auth`** |

### 10.1.1 查询 CRH 可用执行机列表
```
GET /api/pipelines/executors?label=稳定性
```

**Header**：`x-crh-token` + `x-crh-auth`（用户 CRH 令牌）

**说明**：转发 CRH `/kong/ci_man/v1/api/cicd/node/select?paginate=false&label_name={label}`，返回该 label 下的执行机分组列表（每组包含 `label` 执行机标签名 + `node[]` 节点列表）。前端用 `label` 字段做执行机下拉。

**响应**：`{ "success": true, "data": [{ "label": "稳定性-CI执行机", "node": [{ "name", "occupancy_status", "operating_system" }], "total": N }] }`

**响应**：`{ "success": [{ "id": 1, "pipeline_id": "..." }], "failed": [{ "id": 2, "error": "..." }] }`

### 10.2 批量移动流水线
```
POST /api/pipelines/batch-move
```

**请求体**：
```json
{
  "pipeline_ids": [1, 2],
  "target": { "product": "HCI", "version": "7.0.0", "path": "/xxx", "node_id": "特性树节点id" },
  "tester": "可选"
}
```

**说明**：对每条流水线调用 CRH 的 `/kong/ci_man/v1/tlx/pipeline/clone` 接口（`copy=false`，即移动），成功后同步更新本地 `pipeline_info` 和 `pipeline_config` 的 `product/version/path`。`target` 中的 `node_id` 来自 `/api/crh/pipeline-tree`。

**响应**：`{ "success": [{ "id": 1, "pipeline_id": "..." }], "failed": [{ "id": 2, "error": "CRH msg..." }] }`

---

## 十一、CRH 资源

### 11.1 获取 CRH 流水线树
```
GET /api/crh/pipeline-tree?product=HCI&version=7.0.0
```

**参数**：`product`（必填）、`version`（必填）——查询 CRH `/kong/ci_man/v1/tlx/tree?get_all=true` 接口。

**响应**：`{ "code": 0, "data": [...] }` —— 透传 CRH 树形结构，用于批量移动时选择目标节点。

### 11.2 获取 CRH 产品目录树
```
GET /api/crh/product-tree
```

**说明**：调用 CRH `/kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true` 接口，简化返回产品和版本结构。

**响应**：
```json
{
  "code": 0,
  "data": [{ "name": "HCI", "id": "...", "versions": ["7.0.0", "6.12.0"] }]
}
```

### 11.3 验证 CRH 令牌有效性
```
POST /api/crh/validate-token
Content-Type: application/json

{ "ipd_token": "xxx", "authorization": "xxx" }
```

**请求体参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| ipd_token | string | CRH `ipd_token` 头（必填） |
| authorization | string | CRH `Authorization` 头（必填） |

**说明**：用用户传入的两个令牌调用 CRH 产品目录接口验证有效性，不需要本地配置 token。令牌只从 POST 请求体读取，不接受 URL query（避免进入访问日志与浏览器历史）。

**响应**：`{ "code": 0, "data": { "valid": true, "message": "Token 有效" } }` 或 `{ "code": -1, "data": { "valid": false, "message": "..." } }`

---

## 十二、失败原因聚合与批量标注

### 12.1 获取失败 CRH 选项
```
GET /api/failures/crh-options
```

**说明**：返回批量标注页面用的下拉选项常量，无需参数。

**响应**：
```json
{
  "test_result_options": [...],
  "handle_result_options": [...],
  "fail_reason_options": [...],
  "blocked_reason_options": [...]
}
```

### 12.2 按失败原因聚合查询
```
GET /api/failures/grouped-by-reason?keyword=&pipeline_id=&min_count=1&limit=100
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| keyword | string | 关键词模糊匹配 `failure_reason`（可选） |
| pipeline_id | string | 限定某条流水线（可选） |
| min_count | int | 最小失败次数过滤，默认 1 |
| limit | int | 返回条数，默认 100，最大 500 |

**说明**：仅统计 `test_result='auto_failed'` 的记录，按 `failure_reason` 分组返回失败次数、涉及流水线数、未处理数。

**响应**：`{ "data": [{ "failure_reason": "...", "fail_count": 12, "pipeline_count": 3, "unhandled_count": 5 }], "total": 1 }`

### 12.3 按失败原因批量标注
```
POST /api/failures/batch-mark
```

**请求体**：
```json
{
  "failure_reason": "必填",
  "test_result": "必填",
  "test_result_detail": { "failed_reason": "..." },
  "handle_result": "unhandle | ...",
  "result_desc": "处理说明",
  "pipeline_id": "可选",
  "updater": "可选"
}
```

**说明**：把匹配 `failure_reason`（+可选 `pipeline_id`）的所有 `case_failure` 记录批量更新 `test_result`/`test_result_detail`/`handle_result`/`result_desc`/`failure_type`/`process_status`；同步异步批量同步到 CRH（按 `case_duplicate_id` 聚合，fallback 用 `case_id`）。

**响应**：`{ "success": true, "updated": 12, "ids": [1, 2, 3] }`

---

更新时间：2026-07-21
