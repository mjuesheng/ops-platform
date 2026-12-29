# 产品知识库浏览（只读）

> 数据源：经验仓库（`wiki-ops-experience`）的 `product/` 目录。平台只读
> `active.json` 指向的**当前已发布 release**（`releases/<revision>/cards.jsonl`），
> 不读取 `staging/` 草稿、不读取 `sources/` 原文，也不提供任何写接口。
> 产品知识的草案、审核与发布仍走 [product-knowledge.md](./product-knowledge.md)。
>
> 页面入口：运维巡检页「📚 知识库」→「DFX环境运维知识库」→ 「产品知识库」选项卡。

## 通用约定

- 全部接口要求已登录的人工用户（与经验库一致）。
- 首次访问会 `git fetch + reset` 同步仓库工作副本；同步失败时降级使用本地副本，
  响应带 `stale: true`、`sync_warning`、`sync_error`，界面顶部显示黄色提示。
- 服务端按 `revision + cards_sha256` 缓存已解析的卡片，发布新版本自动失效。
- 只读；不 commit、不 push、不暴露 git 凭证。

## K12 概览

`GET /api/testclaw/product-library/overview`

**响应：**

```json
{
  "success": true,
  "revision": "kb-20261015033035",
  "built_at": "2026-10-15T03:30:35Z",
  "card_count": 251,
  "excluded_card_count": 4,
  "products": [{ "value": "acmp", "count": 18 }, { "value": "scp", "count": 233 }],
  "kinds": [{ "value": "architecture", "count": 29 }],
  "modules": [{
    "value": "hci:vm/ha", "label": "虚拟机 / HA", "level": 2, "parent": "hci:vm",
    "path": ["虚拟机", "HA"], "count": 12, "total_count": 12
  }],
  "head": "…",
  "branch": "release",
  "stale": false
}
```

- `products/kinds` 按 value 升序；`modules` 按中文路径 `label` 排序。
- `modules` 同时包含祖先节点：`count` 为节点自身卡片数，`total_count` 含所有子节点；
  `parent` / `path` 用于下拉缩进与路径展示。v1 平铺卡片没有 `module_path`，
  回退为 `{value: module_id, label: module_id, level: 1, parent: null, count, total_count}`。
- `card_count` 取 release manifest；`excluded_card_count` 为本版本未纳入的卡数。

## K13 知识卡列表（服务端筛选/排序/分页）

`GET /api/testclaw/product-library/cards`

| 参数 | 说明 |
|------|------|
| `page` | 页码，从 1 开始，默认 1 |
| `limit` | 每页条数，默认 50，范围 1–200 |
| `search` | 关键词，空格分词；每个词都要命中标题/模块标题/模块路径/knowledge_id/知识陈述（不区分大小写） |
| `filters` | JSON 对象，`{"product":["scp","acmp"],"module":[...],"kind":[...],"module_mode":"exact"}`；**多选，命中任一即可**，空数组表示不筛 |
| `module` | 模块筛选默认**父节点展开子节点**（`module_path[].id` 命中即可）；传 `module_mode=exact` 退回只匹配 `module_id` 自身 |
| `sort` | `product` / `module` / `title` / `kind` / `approved_at`，默认 `product`；`module` 按模块中文路径排序 |
| `order` | `asc` / `desc`，默认 `asc` |

也兼容直接传 `product`、`module`、`kind`（单值或重复参数），便于脚本调用。

**响应：**

```json
{
  "success": true,
  "revision": "kb-20261015033035",
  "total": 251,
  "page": 1,
  "limit": 50,
  "data": [{
    "knowledge_id": "scp:aCMP概述:8",
    "product_id": "acmp",
    "module_id": "acmp-overview",
    "module_title": "acmp-overview",
    "module_path": [],
    "module_label": "acmp-overview",
    "parent_module_id": null,
    "level": 1,
    "card_role": "atomic",
    "content_status": "filled",
    "legacy_module_id": null,
    "kind": "behavior",
    "title": "副本机制",
    "status": "active",
    "source_role": "primary",
    "normative_basis": false,
    "approved_at": "2026-10-10T…",
    "source_id": "scp-whitepaper",
    "source_count": 2,
    "statement_count": 1,
    "summary": "第一段知识陈述（最多 160 字）"
  }],
  "stale": false
}
```

列表只返回摘要字段，知识陈述全文与来源定位走 K14。`content_status=empty` 表示特性树
空叶子占位卡（页面显示「待补充」），没有知识陈述与来源；`module_path` 为 v2 卡片的
层级路径（`[{id,name,name_cn,level}]`），v1 卡片为空数组并回退到平铺 `module_id`。

## K14 单张知识卡详情

`GET /api/testclaw/product-library/cards/:knowledgeId`

`knowledgeId` 需要 URL 编码（形如 `scp%3AaCMP%E6%A6%82%E8%BF%B0%3A8`）。

**响应：**

```json
{
  "success": true,
  "revision": "kb-20261015033035",
  "card": {
    "schema_version": "product-kb-card.v1",
    "knowledge_id": "…",
    "product_id": "scp",
    "module_id": "…",
    "kind": "behavior",
    "title": "…",
    "status": "active",
    "scope": { "version_selector": { "mode": "all" } },
    "source_refs": [{ "source_id": "scp-whitepaper", "document_version": "…", "locator": "L1-L10" }],
    "source_statements": ["…"],
    "derived_claims": [],
    "knowledge_gaps": [],
    "approved_by": "…",
    "approved_at": "…",
    "review_due_at": "…"
  },
  "stale": false
}
```

未找到返回 `404`：`{ "success": false, "error": "CARD_NOT_FOUND" }`；仓库不可用返回
`503`（`REPO_UNAVAILABLE` / `INVALID_REPO_PATH`）。

## K15 筛选项

`GET /api/testclaw/product-library/filter-options`

返回 `products`、`kinds` 两组 `{value, count}`，以及 `modules` 层级选项
`{value,label,level,parent,path,count,total_count}`（与 K12 的 `modules` 同构）；
页面实际用 K12 的概览数据，接口保留给脚本与后续复用。

## 错误码

| HTTP | error | 说明 |
|------|-------|------|
| 401/403 | — | 未登录或非人工校验用户 |
| 404 | `CARD_NOT_FOUND` | 当前发布版本中不存在该 knowledge_id |
| 503 | `REPO_UNAVAILABLE` | 仓库不可用且无本地副本（`detail` 为脱敏错误） |
| 503 | `INVALID_REPO_PATH` | `active.json` 的 manifest 路径越界 |

## 相关代码

- 后端：`Service/dfx_platform/product_library.js`
- 前端：`frontend/src/modules/product-library/ProductLibraryPanel.vue`（知识库页的第二个选项卡）
- 配置：`config/experience_git.yaml` 的 `product_rel_path`（默认 `product`）
- 发布内容：经验仓库 `product/active.json`、`product/releases/<revision>/`
