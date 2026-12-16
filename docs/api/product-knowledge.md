# 产品知识维护接口（P11 / S11）

产品白皮书知识卡（HCI/SCP/SKE）的**独立**版本化管线。与经验草案（`experience-draft.md`）
**语义独立**：独立草案表 `product_knowledge_draft`、独立操作语义（import/update/withdraw/restore）、
独立的三类动作，但**复用通用动作基座**（`ops_ai_action` + `ops_action_receipt` + W01/W02/W03/A09）。

> 前缀 `/api/testclaw/product-knowledge`。

## 零、核心铁律

1. **表与 schema 语义独立**：产品知识不复用 `anomaly_experience_draft` / 经验 v2 schema。
2. **动作互斥**：产品动作 `draft_id`/`anomaly_id` 必为空；经验动作 `product_knowledge_draft_id` 必为空；
   两者**永不并存**。
3. **不凭空造知识**：只登记已存在来源（`source_refs` 含 `source_file_hash`）；K01 拦截 model-supplied 下载 URL。
4. **平台不重渲染、不改字节**：只存技能侧产出的原始内容/文件与哈希；审核绑定内容 + 文件清单 + builder/renderer 身份 + 冻结 bundle。
5. **未审核不得发布**；旧版本批准不能发布新版本（`APPROVAL_STALE`）。
6. **产品审核是有身份的**：simple 经验审核人不得审批产品知识。

## 一、K01 建草案

```
POST /api/testclaw/product-knowledge/drafts
```

**请求**：
```json
{
  "product_id": "hci",
  "operation": "import",
  "version": "v1",
  "source_revision": "r-2026-10",
  "source_scope": "core",
  "source_refs": [
    { "source_id": "src-1", "source_file_hash": "abc123",
      "source_role": "official_whitepaper", "product_id": "hci", "revision": "v1" }
  ],
  "intent": { "expected_base_knowledge_revision": "kb-20261001" }
}
```

**响应**：`202 { success, draft_id, action_id, status: "draft_prepare" }`；
同 `product + source_scope + source_batch_hash` 已存在 → `202 { ..., idempotent: true }`。

**校验错误**：`MISSING_PRODUCT_ID` / `INVALID_PRODUCT_ID` / `INVALID_OPERATION` /
`MISSING_VERSION` / `MISSING_SOURCE_REFS` / `SOURCE_ROLE_NOT_ALLOWED` / `MODEL_URL_NOT_ALLOWED`。

## 二、K02 查询 / 版本化编辑

### 2.1 草案详情
```
GET /api/testclaw/product-knowledge/drafts/:id
```
`200 { success, draft: { ..., allowed_actions } }`；不存在 → `404 DRAFT_NOT_FOUND`。

### 2.2 编辑
```
PATCH /api/testclaw/product-knowledge/drafts/:id
{ "content": {...}, "card_list": [...], "gaps": [...], "expected_draft_version": 1 }
```
`draft_version` +1，**旧批准失效**（清空 approved_* / render_*，`render_status=pending`）。
版本冲突 → `409 DRAFT_VERSION_CONFLICT`；状态不可编辑 → `409 DRAFT_NOT_EDITABLE`。

## 三、K03 审核（人工门禁）

```
POST /api/testclaw/product-knowledge/drafts/:id/review
{ "decision": "approve|reject", "note": "...", "identity_assurance": "...", "approval_record_id": "..." }
```

**门禁**：`requireVerifiedHuman`（未就绪 → `403 REVIEW_AUTH_NOT_READY`）
+ `requireProductKnowledgeReviewer`（非 `product_knowledge_reviewer` → `403 REVIEWER_NOT_AUTHORIZED`）。

**校验**：产品范围（`allowed_product_ids`，越权 → `403 PRODUCT_SCOPE_FORBIDDEN`）、
渲染就绪且 `rendered_version == draft_version`（否则 `409 RENDER_NOT_READY`）、
builder 身份就绪且与草稿一致（否则 `409 BUILDER_IDENTITY_MISMATCH`）。

**批准**：冻结 bundle（`product-kb-bundle.v1`：内容哈希 + 文件清单哈希 + 来源批次 + builder/renderer 身份），
绑定真实审核人 + 产品范围，创建 `publish_product_knowledge` 子动作（`business_key=product_publish:<draft_id>:<draft_version>`）。
响应 `200 { success, status:"approved", approved_version, approved_bundle_hash, publish_action_id }`。

## 四、发布（A08 类比）

```
POST /api/testclaw/product-knowledge/drafts/:id/publish
{ "targets": ["target-1", ...] }   // 省略则取草稿存值 / 配置 publish_targets
```

创建 W08 父动作（`publish_product_knowledge`）+ 固定目标 `install_product_kb` 子动作，
并写 `product_publish_target_result`。`product_publish_id` 作为一次发布唯一键（子动作 install 幂等）。

错误：旧版本批准 → `409 APPROVAL_STALE`；状态非 `approved`/`publish_failed` → `409 NOT_PUBLISHABLE`；
无目标 → `409 NO_PUBLISH_TARGETS`。
响应 `202 { success, publish_action_id, product_publish_id, targets, status:"publishing" }`。

## 五、K04 当前产品知识

```
GET /api/testclaw/product-knowledge/:product_id
```
`200 { success, product_id, current: { version, knowledge_revision, product_sub_revision, ... } | null, in_flight: [...], gaps: [] }`。
非法产品 → `400 INVALID_PRODUCT_ID`。

## 六、K05 只读来源检查

```
POST /api/testclaw/product-knowledge/:product_id/source-checks
{ "request_id": "req-1", "source_refs": [...], "source_revision": "...", "source_scope": "..." }
```

**只读**：不修改 active library（`prepare_product_knowledge(mode=source_check)`）。
- 同 `request_id` → 幂等返回既有动作（`200 { action_id, idempotent: true }`）。
- 换 `request_id` 但**无变化**（同批次已登记）→ `200 { result: "no_change", draft_id }`，**不建空草稿**。
- **有变化** → `202 { result:"check_requested", action_id, source_batch_hash }`。

错误：`MISSING_REQUEST_ID` / `MISSING_SOURCE_REFS` / `INVALID_PRODUCT_ID`。

## 七、持久动作接入（复用 W01/W02/W03/A09）

产品动作与经验动作**共用**通用动作端点（见 `experience-draft.md` 第五节）：

| 动作类型 | business_key | 语义 |
|---|---|---|
| `prepare_product_knowledge` | `product_prepare:<draft_id>:<input_hash>` | 构建批次 / source_check 只读检查 |
| `render_product_knowledge` | `product_render:<draft_id>:<version>:<renderer_artifact_hash>` | 渲染产物 |
| `publish_product_knowledge` | `product_publish:<draft_id>:<approved_version>` | 发布（成功回执 `product-kb-publish-result.v1`）|
| `install_product_kb` | `install_product_kb:<product_publish_id>:<target_id>` | 固定目标安装 |

- **W01 claim**：产品动作在 `input` 中额外并入 `approved_bundle_hash` / `approved_bundle_manifest` /
  `approved_file_list_hash` / `version` / `product_id`（`loadClaimAddendum`）。
  **`render_product_knowledge`** 额外并入 `canonical_content`（草稿 `canonical_json`）与
  `card_list`（草稿 `card_list_json`）——渲染是唯一「需要内容但不由本动作 input 携带」的类型，
  故仅该类型下发内容，其余类型不下发（避免无谓放大回执体）。
- **W03 result**：`succeeded` → `applyProductActionSuccess`（按 action_type 落草稿/目标）；
  `failed` → `onActionFailed`（草稿 `failed`/`publish_failed`，目标结果 `failed`）。
- **A09**：`GET /api/testclaw/actions/:action_id` 输出含 `product_knowledge_draft_id`。

> **技能侧状态**：技能 worker（`skills/ops-experience-worker/scripts/experience_worker.py`）已接入
> 四类 product handler（`prepare_/render_/publish_product_knowledge`、`install_product_kb`），
> 契约 `product-kb-change.v1` / `product-kb-publish-result.v1` 已落盘（`reliability_helper/contracts/`），
> 渲染/发布核心在 `common/product_core/`。产品动作可达 `published`。

## 八、状态流转

```
(无) ─K01→ draft_prepare ─prepare 成功→ draft ─render 成功→ draft(render ready)
draft ─K03 approve→ approved ─publish→ publishing ─父+子成功→ published
draft ─K03 reject→ rejected ─K02 编辑→ draft
preparing 失败→ failed；publish 失败→ publish_failed ─重发→ publishing
K05 无变化→ 不建行（no_change）
```

## 九、配置

- `config/roles.yaml`：`roles.product_knowledge_reviewer`（审核人允许列表）、`allowed_product_ids`（产品范围）。
- `config/product_knowledge.yaml`：`product_ids` / `operations` / `source_roles` /
  `allowed_download_hosts` / `builder_*` / `renderer_*` / `publish_targets`。

全部 **fail-closed**：默认空 → 无人可审、无目标可发、builder 身份未就绪 → K03 拒绝。
