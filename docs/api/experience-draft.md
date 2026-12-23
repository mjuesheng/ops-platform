# 经验草案与持久动作接口（P-C）

本文档记录经验草案与持久动作模块（`Service/dfx_platform/experience_draft.js`、
`Service/dfx_platform/identity_guard.js`、`Service/dfx_platform/report_ingest.js`）的 API。

对应方案 §6/§7/§10.2；覆盖 S02（稳定关联接收）、S03-S06（草案/动作/审核/发布）、P05（鉴权门禁）。

---

## 零、核心铁律

- **机器更新与人工结论分离**：本模块**不**改 `developer_outcome`/`root_cause_status`。
- **未审核草案不得被匹配器读取**：草案不进 release，A05 只对已登录审核人开放。
- **旧版本批准不能发布新版本**：`approved_version` 与 `draft_version` 绑定。
- **幂等**：生成依赖 `business_key=generate_experience:{anomaly_id}:{source_hash}`；
  渲染依赖 `business_key=render_experience:{draft_id}:{draft_version}`。
- **固定原字节**：平台不二次渲染，仅存技能产出 Markdown 字节 + 展示预览，hash 必须自洽。

---

## 一、报告接收（S02 稳定关联）

### 1.1 JSON 格式上报运维结果（v2 协议）
```
POST /api/reports/json
```

**请求体**：
| 参数 | 类型 | 说明 |
|------|------|------|
| name | string | 环境名称（必填） |
| content | string | 报告 JSON 字符串（必填） |
| description / source | string | 附加说明（拼入 init_prompt） |
| task_id | string | 关联巡检任务（命中则更新，否则新建 result） |
| report_protocol_version | string | `v2` 走稳定关联接收；缺省 `legacy` 走原路径 |
| report_revision | int | 源报告修订号（同协议内递增） |
| check_completeness | string | `complete` / `partial`（partial 不退当前条目） |
| knowledge_revision | string | 当次知识版本 |

**v2 关键规则（§6.5）**：
- 规范异常键：`uuid:<uuid>` 或 `legacy:<既有 id>`；v2 缺/重/非法 UUID → **422** 且定位条目索引；
- 协议/源修订先于内容去重：低版本 **409 REPORT_REVISION_STALE**，
  同版本不同 hash → **409 REPORT_REVISION_CONFLICT**，同版本同 hash 幂等，
  高版本接受；legacy→v2 建基线；v2→legacy 降级 **409 PROTOCOL_DOWNGRADE**；
- 同业务 `report_hash` 幂等：不增加 `machine_revision`、不重复派发；但会按本次内容
  补跑一遍草稿投影（草稿规则演进后原样重推可补投缺失草稿，未处理草稿刷新、已处理不覆盖）；
- 只 upsert 机器字段 + 追加机器快照；**不**触碰人工字段/事件/批准；
- 完整报告中消失的规范条目 `is_current=0`（保留反馈/草案/旧引用/全部证据）；
- partial 报告只 upsert 已给条目，**不**执行缺项退当前。
- 报告里每条异常的 `issue_draft` / `experience_draft` 原样落为问题项的 proposed 产物，
  **不按 disposition 过滤**：`non_product_issue` 带的 issue 草稿作为备选保留，
  `undetermined` 带的 issue 草稿照落（是否符合定性由技能侧校验）。
- 重推报告时同一异常同一类草稿（同 `receipt_id=diagnosis:<result_id>:<uuid>:<kind>`）；
  `result_id` 保证同一 uuid 出现在不同天/不同报告里时各落各的草稿：
  旧产物还是 `proposed`（人未处理）→ 用新内容刷新；已 `submitted` / `published` /
  `discarded` / `failed`（已处理已审批）→ 不覆盖旧内容。

---

## 二、反馈事件（A01/A02）

### 2.1 追加反馈事件
```
POST /api/testclaw/anomalies/:id/feedback-events
```
追加意见、暂缓、外部引用或人工代录结论。默认**不改** `developer_outcome`。

**请求体**：`{ event_type, payload, judgment_subject?, judgment_source?, source_ref?, operator? }`

`event_type` 枚举：`explain` / `defer` / `link_issue` / `link_td` /
`confirm_ops_assessment` / `record_developer_outcome` / `record_root_cause` / `revise_outcome`。

**响应**：`{ success: true, event_id, feedback_version }`

### 2.2 查询反馈事件
```
GET /api/testclaw/anomalies/:id/feedback-events
```
**响应**：`{ success: true, events: [...] }`

---

## 三、草案（A03–A06b）

### 3.1 生成草案
```
POST /api/testclaw/anomalies/:id/experience-drafts
```
创建 `generate_experience` 持久动作 + `generating` 草案。幂等（按 `business_key`）。

**响应**：`202 { success, action_id, draft_id, status: "generating" }`；
已存在同 key → `202 { ..., idempotent: true }`。

返回 202 **之后**，平台侧以 fire-and-forget 方式触发 AI 草案生成（见 §3.6），
不阻塞响应。worker 领取任务时从 `claim.input.draft_content` 读到 AI 产物。

### 3.6 AI 草案生成（平台侧异步）

平台用「发起人（`requested_by`）的运行时 AI」把 anomaly 转成合法
`experience-draft.v2`，产物写入 `ops_ai_action.result_json`，claim 时并入
`claim.input.draft_content` 交 worker（worker 零改动）。

- **触发时机**：A03 提交事务并返回 202 后；A10 retry 复位动作后亦会重新触发。
- **通道**：`shenma.getValidToken(pool, employeeId)` 取运行时 token + `daemon_id` →
  `ai_session.proxyToDevice` 经设备 cloud proxy 建会话/发 prompt/轮询消息。
- **提示词**：`config/prompts/experience_draft_v2.md`（system）+ anomaly 字段拼装的 user
  prompt（`Config.ai_max_context_chars` 截断，凭据键名剔除）。
- **校验**：`draft_v2_validate.validateDraftV2`（`experience-draft.v2` 白名单校验，
  与技能侧 `common/experience_core/validate.py` 对齐）。
- **成功**：`ops_ai_action.result_json = { draft_content, verification_required, warnings, session_id }`，
  动作仍为 `queued`，等 worker 领取。
- **失败**：动作置 `failed` + `error_code`/`error_message`，草案置 `failed`
  （`WHERE status='generating'`，可见、不静默）。
- **幂等**：A03 命中 `business_key` 直接返回既有动作，**不重跑 AI**；重跑须经 A10 retry。

**错误码**：

| error_code | 含义 | action/draft |
|---|---|---|
| `AI_RUNTIME_UNBOUND` | 发起人无运行时绑定 / token 刷新失败 / 动作缺发起人 | failed |
| `AI_ANOMALY_NOT_FOUND` | 异常行不存在 | failed |
| `AI_SESSION_CREATE_FAILED` | 建会话失败 / 设备离线 | failed |
| `AI_PROMPT_REJECTED` | 发送 prompt 被拒 | failed |
| `AI_TIMEOUT` | 轮询超时未获合法草案 | failed |
| `AI_JSON_PARSE_FAILED` | 模型回复中提取不到 JSON | failed |
| `AI_DRAFT_INVALID` | 提取到 JSON 但越出 v2 契约 | failed |
| `AI_REQUEST_FAILED` | 生成过程未预期异常 | failed |

> 前置条件：调用方须在**预置工作区**上完成初始化（`POST /api/ai/csc/init` 或设置页
> 对该工作区点「初始化」），使 `ops_workspace_agent_runtime` 中存在该 `employee_id`
> 对预置模板的绑定行（`init_status='ok'`，含 token 与 `daemon_id`）。

### 3.2 列出草案
```
GET /api/testclaw/anomalies/:id/experience-drafts
```
**响应**：`{ success: true, drafts: [{ id, status, draft_version, experience_id, render_status, ... }] }`

### 3.3 草案详情
```
GET /api/testclaw/experience-drafts/:draft_id
```
**响应**：`{ success: true, draft: { ..., content, content_hash, render_status, rendered_version,
markdown_preview, markdown_hash, approved_version, publish_stage, knowledge_revision,
allowed_actions: [...] } }`

`allowed_actions` 由状态机决定：
- `draft` / `failed` → `['edit','review']`
- `approved` / `publish_failed` → `['publish']`
- `rejected` → `['edit']`

### 3.4 版本化编辑
```
PATCH /api/testclaw/experience-drafts/:draft_id
```
**请求体**：`{ content, expected_draft_version? }`

版本冲突 → **409 DRAFT_VERSION_CONFLICT**。编辑后 `draft_version+1`，
**旧批准失效**（approved_*/rendered_*/markdown_* 清空，`render_status='pending'`）。

### 3.5 请求渲染
```
POST /api/testclaw/experience-drafts/:draft_id/render
```
创建 `render_experience` 持久动作（技能侧产出确定性 Markdown 字节）。幂等（按
`business_key=render_experience:{draft_id}:{draft_version}`）。

- 内容缺失 → **409 DRAFT_CONTENT_MISSING**；
- 已就绪同版本 → `200 { idempotent: true }`，不重复渲染；
- 新建 → `202 { success, action_id, draft_version, status: "rendering" }`，
  并置 `render_status='running'`。

---

## 四、审核与发布（A07/A08）

### 4.1 审核批准（人工门禁）
```
POST /api/testclaw/experience-drafts/:draft_id/review
```
**门禁**：`requireVerifiedHuman` —— 未登录 → **401 UNAUTHENTICATED**；
生产身份校验未就绪（`OPS_REVIEW_AUTH_READY!=='1'`）→ **403 REVIEW_AUTH_NOT_READY**（不让 AI 代批）。

**请求体**：`{ decision: "approve"|"reject", note?, identity_assurance?, approval_record_id? }`

- 渲染未就绪（`render_status!=='ready'` 或 `rendered_version!==draft_version`）→
  **409 RENDER_NOT_READY**；
- 批准：冻结版本/渲染器标识/计划 hash，**构造并封存 `approved-bundle.v2`**
  （写入 `approved_bundle_bytes`/`approved_bundle_hash`；`approval_origin`：有
  `approval_record_id` → `cop`，否则 `local`；首版无 target → `required_targets`/`target_expectations`
  留空），创建 `publish_experience` 动作（`input.approved_bundle_hash` 自述封存 hash），
  `status='approved'`，返回 `{ approved_version, approved_bundle_hash, publish_action_id }`；
- 驳回：`status='rejected'`。

### 4.2 发布
```
POST /api/testclaw/experience-drafts/:draft_id/publish
```
**门禁**：`requireVerifiedHuman`（同上）。

- 无批准或批准版本过期 → **409 APPROVAL_STALE**；
- 状态非 `approved`/`publish_failed` → **409 NOT_PUBLISHABLE**；
- 复用既有 `publish_action_id` 或新建（失败恢复幂等重试）；
- 置 `status='publishing'`，返回 `202 { publish_action_id, status: "publishing" }`。

---

## 五、持久动作（W01–W03 / A09 / A10）

### 5.1 领取（W01）
```
POST /api/testclaw/actions/:action_id/claim
```
**请求体**：`{ claim_request_id, worker_id, mode? , expected_attempt_no?, execution_session_id? }`

- 缺 `claim_request_id`/`worker_id` → **400 MISSING_CLAIM_FIELDS**；非法 mode → **400 INVALID_MODE**；
- 客户端把平台已存的 `reconcile` 改回 `execute` → **409 MODE_MISMATCH**；
- 同 `claim_request_id`+owner → 返回同租约（幂等）；
- 他人持租未过期 → **409 ACTION_ALREADY_CLAIMED**；
- 成功：`attempt_no+1`，签发 `lease_token`（服务端只存其 hash），租约 10 分钟。

**响应**：`{ success, action_id, attempt_no, lease_token, lease_expires_at, input_hash, input, mode }`

> 产品知识动作（`prepare/render/publish_product_knowledge`、`install_product_kb`）在 `input`
> 中额外并入 `approved_bundle_hash` / `approved_bundle_manifest` / `approved_file_list_hash` /
> `version` / `product_id`（见 `product-knowledge.md` 第七节）。经验动作不受影响。
>
> **经验发布动作**（`publish_experience`）在响应顶层额外回传冻结批准 bundle：
> `approved_bundle_base64`（`approved-bundle.v2` 规范原字节的 base64）、
> `approval_bundle_hash`（该原字节的 SHA-256）、`approved_content_hash`（批准时的
> `approved_hash`）。三者同源于 K03 批准时写入草案的 `approved_bundle_bytes`/`approved_bundle_hash`；
> 未封存（bytes 为空）则三字段均不下发。发布只认这包不可变原件，**不临时读取最新草案**
> （方案 §7.4）。其他经验动作（`generate`/`render`）及产品/安装动作**不含**这三字段。

### 5.2 心跳（W02）
```
POST /api/testclaw/actions/:action_id/heartbeat
```
**请求体**：`{ attempt_no, input_hash? }`。attempt 不符 → **409 ATTEMPT_MISMATCH**。

### 5.3 结果回调（W03）
```
POST /api/testclaw/actions/:action_id/result
```
**请求体**：`{ attempt_no, input_hash, status: "succeeded"|"failed"|"uncertain", result, error? }`

- attempt 不符 → **409 ATTEMPT_MISMATCH**；input hash 不符 → **409 INPUT_HASH_MISMATCH**；
- 保存回执（原精确 ACK）到 `ops_action_receipt`；
- `succeeded` → 按 `action_type` 落库：
  - `render_experience`：存字节+预览；声明的 `markdown_hash` 与字节不符 →
    **409 RENDER_HASH_MISMATCH**（不写入错误 hash）；
  - `generate_experience`：写草案内容，`status='draft'`，`draft_version=1`；
  - `publish_experience`：`status='published'`，记 `publish_stage`/`knowledge_revision`/`artifact_id`；
- `uncertain` → `status='reconciling'`（结果不明，绝不静默记 ok）。
- **产品动作**（`prepare/render/publish_product_knowledge`、`install_product_kb`）由
  `product_knowledge.applyProductActionSuccess` / `onActionFailed` 落产品草稿与目标结果，
  与经验分支完全隔离（见 `product-knowledge.md` 第七节）。

### 5.4 查询动作（A09）
```
GET /api/testclaw/actions/:action_id
```
**响应**：`{ success, action_id, action_type, status, attempt_no, business_key, draft_id,
product_knowledge_draft_id, target_id, error_code, result, created_at, finished_at }`。

### 5.5 重试（A10）
```
POST /api/testclaw/actions/:action_id/retry
```
失败动作重新入队（`status='queued'`，清租约）。

---

## 六、鉴权门禁（P05）

`identity_guard.js` 提供：

- `requireVerifiedHuman`：人工审核/批准须已验证身份；未就绪 → **403 REVIEW_AUTH_NOT_READY**。
- `requireOpsService`：受限服务回调；`x-ops-service` 不在 allowlist → **403 SERVICE_NOT_ALLOWED**。
- `consumeNonce`：nonce 单次消费（幂等重放 → `NONCE_REPLAY`）。
- `OPS_SERVICE_ALLOWLIST`：由环境变量 `OPS_SERVICE_ALLOWLIST`（逗号分隔）配置，缺省
  `ops-runner,ops-diagnose`。

---

## 七、状态流转

```
generating ──(平台侧 AI 生成 → result_json)──> [queued，待 worker 领取]
generating ──(W03 generate)──> draft ──(A06b render)──> [render ready]
   draft ──(A07 approve)──> approved ──(A08 publish)──> publishing ──(W03)──> published
   draft ──(A07 reject)──> rejected ──(A06 edit)──> draft
   publish 失败 ──> publish_failed ──(A08 重试)──> publishing
   generating ──(AI 失败)──> failed ──(A10 retry 重触发 AI)──> generating
```
