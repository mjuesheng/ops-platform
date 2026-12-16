# run 生命周期与执行端登记接口（P-D / 7.9 + P09）

本文档记录 run 生命周期、恢复与执行端登记模块：
`Service/dfx_platform/run_lifecycle.js`、`Service/dfx_platform/skill_registry.js`。

对应方案 §7.9、§6.6；覆盖 R01/R02/R03、Q01、A11-A13、W05/W08。

**服务鉴权**：除 Q01 外均为受限服务回调，需请求头 `x-ops-service` 在
`OPS_SERVICE_ALLOWLIST`（缺省 `ops-runner,ops-diagnose`）内，否则 **403 SERVICE_NOT_ALLOWED**。

---

## 零、核心铁律

- run 生命周期**复用** `testclaw_results_new`，**不新增** diagnose 队列/表。
- **R01 是状态接口，不是增量报告**：不写/删除异常条目。
- **heartbeat 不入序号域**：不写 `ops_run_event`、不改 run 终态、不带 `status_seq`。
- **终态后迟到里程碑只审计**，不覆盖投影。
- **报告接受与送达状态分开**：`R01 finished` ≠ 报告已保存 ≠ 环境健康。
- **首版不因 claim 超时自动换 owner/epoch**。

---

## 一、派发（run 身份持久化）

`POST /api/testclaw/tasks` 在**同一事务**内持久：任务 + 环境/target 授权 + 固定
`run_execution_id` + `execution_epoch`。DB 不可用 → **在启动 AI 前返回 503**
（`RUN_PERSIST_UNAVAILABLE`）。

**请求体**新增可选：`target_id`、`deadline`。
**响应**新增：`run_execution_id`（= result_id）、`execution_epoch`。

---

## 二、R01 run-status（report_writer scope）

```
POST /api/testclaw/run-status
```

**请求体**：
| 参数 | 说明 |
|------|------|
| run_execution_id | run 身份（必填） |
| source_task_id / source_run_id | 二选一（必填） |
| execution_epoch | 执行代次（不符 → 409 EPOCH_MISMATCH） |
| target_id | 目标（不符 → 403 TARGET_NOT_AUTHORIZED） |
| event_kind | 里程碑：`accepted`/`stage_started`/`checkpoint`/`interrupted`/`finished`；或 `heartbeat` |
| status_seq | 里程碑序号（从 1 递增；heartbeat 不带） |
| run_state | `queued`/`running`/`checkpointing`/`interrupted`/`completed`/`failed`/`cancelled` |
| stage | 当前阶段 |
| observed_at | 执行端观测时间 |
| output_refs / event_hash | 产物引用 / 正文规范 hash（缺省平台计算） |
| stop_reason / completion_source | 终态原因 / 完成来源 |

**规则**：
- 同序号 + 同正文 hash → **幂等**（返回原接受结果）；
- 同序号 + 异正文 → **409 SEQ_CONFLICT**；
- 旧序号 → 只审计不覆盖投影；
- 终态后迟到里程碑 → `audited_only: true`，不改 `run_state`；
- 旧 `observed_at` 不会把 `last_runtime_contact_at` 刷成"当前活着"；
  仅实际阶段/有效产物变化才更新 `last_progress_at`；
- **heartbeat**：`status_seq` 为空，带新 `heartbeat_request_id` + 当前观测时间 + adapter
  实际 `runtime_state`；只更新 `last_runtime_contact_at`，返回 `{ request_id, accepted_at }`。

事件存**追加式** `ops_run_event`，唯一键 `(run_execution_id, execution_epoch, status_seq)`，
**不与人工反馈混存**。

---

## 三、R02 拉取（poll_host）

```
GET /api/testclaw/execution-targets/:target_id/runs?owner=<owner_ref>
```
仅返回本目标已授权 `queued` + 本 owner 未终态 run。
**响应**：`{ success, target_id, owner, runs: [...] }`

---

## 四、R03 原子接纳

```
POST /api/testclaw/runs/:run_execution_id/claim
```
**请求体**：`{ claim_request_id, owner, expected_epoch?, input_hash? }`

- 同 `claim_request_id` + 同 owner → 返回原输入/代次（幂等）；
- 其他 owner 持未终态 run → **409 RUN_ALREADY_OWNED**；
- 成功：置 `run_owner_ref`、冻结 `run_input_hash`、`run_state='running'`、`recovery_state='owned'`。

---

## 五、Q01 原请求回执查询

```
GET /api/testclaw/request-receipts/:request_id?domain=feedback|experience|product|maintenance
```
`verified human` 只能查自己的原请求（`requested_by` 不符 → 403）。
返回 `result`：`accepted` / `rejected` / `not_found` + 对应 action/draft/version/hash。

- **`not_found` 只表示尚无已提交回执，不证明没有在途事务**；重传仍须同 key 同正文走唯一约束；
- 回执从**具唯一约束的业务行**（`ops_ai_action`）派生，不用非事务缓存推断；
- 不可用 → **503**。

---

## 六、A11 执行目标

- `POST /api/testclaw/skill-targets` — 登记/更新目标（upsert by target_id）。Body：
  `{ target_id, env_name?, cluster_ip?, adapter_kind?, capabilities? }`
- `GET /api/testclaw/skill-targets/:target_id` — 查询；不存在 → 404。

## 七、A12 制品元数据

- `POST /api/testclaw/skill-artifacts` — 登记制品（幂等 by artifact_id；同 id 异 hash →
  409 ARTIFACT_HASH_CONFLICT）。Body：`{ artifact_id, content_hash, skill_name?, version?, kind?, size_bytes?, target_id? }`
- `GET /api/testclaw/skill-artifacts/:artifact_id` — 查询。

## 八、A13 技能登记关系

- `POST /api/testclaw/skill-enrollments` — 登记 技能×目标×制品（upsert）。
- `GET /api/testclaw/skill-enrollments?target_id=&skill_name=` — 查询。

## 九、W05 目标探测

```
POST /api/testclaw/skill-targets/:target_id/probe
```
回报能力与 `recovery_ready`（§7.9.4）：
`{ recovery_ready, supervisor_entry, session_observe, session_stop,
persistent_dir_writable, unique_writer_guard, report_fallback }`。

## 十、W08 委派安装/回退

```
POST /api/testclaw/skill-targets/:target_id/delegate-install
```
Body：`{ artifact_id, operation: "install"|"rollback", business_key? }`。
创建 `skill_install`/`skill_rollback` 持久动作（幂等 by business_key）；首版只登记委派。
