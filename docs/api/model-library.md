# 模型库 API（只读）

模型库直接展示 `test-models` 的 **spec 定义**：7 个模型、typed 类型、接口以及
Input / Output 字段。数据来自 test-models 生成器从
`test_models/models/**/spec` 运行时抽取的 `_generated.json`，平台不解析源码、
不渲染 `docs/模型接口文档` 下的 Markdown，也不提供编辑或 AI 修改接口。

`_scenarios_meta.scenes`（`00-scenarios` 的业务编排：setup/run/verify/recover）
不是「使用场景说明」，模型库不展示它；「使用场景」页签只保留占位。

## 数据来源

按以下顺序查找（目录必须包含 `_generated.json`）：

1. 环境变量 `MODEL_LIBRARY_DIR`
2. `/config/workspace_ops/test-models/docs/模型接口文档`（debug 工作区）
3. `/root/workspace/test-models/docs/模型接口文档`（生产克隆目录）

生产环境首次部署时克隆模型仓库：

```bash
git clone user10@example.com:vtt/ftd/test-models.git /root/workspace/test-models
# 后续更新
git -C /root/workspace/test-models pull --ff-only
```

`_generated.json` 由 test-models 仓库随 spec 变更一起生成并提交；平台只读消费。

## 模型名称

与 test-models README 的模型总览一致：

| name | 中文名 |
|---|---|
| deploy | 部署模型 |
| config | 配置模型 |
| ops | 业务模型 |
| business | 负载模型 |
| fault | 故障模型 |
| check | 检查模型 |
| network | 组网模型 |

## GET /api/testclaw/model-library

返回目录统计与模型 / spec 列表（不含字段明细，详情按需读取）。需要 IDTrust
正式身份（`requireVerifiedHuman`）。

```json
{
  "success": true,
  "data": {
    "summary": {
      "models": 7,
      "specs": 240,
      "interfaces": 21,
      "categories": 57,
      "products": 5
    },
    "models": [{
      "key": "config",
      "name": "config",
      "title": "配置模型",
      "module": "test_models.models.config",
      "description": "配置模型：带快照的单点配置变更。",
      "interface_defs": [{
        "name": "create", "params": ["model"], "return_type": "ConfigResult",
        "docstring": "创建配置并保存 before 快照"
      }],
      "spec_count": 36,
      "interface_count": 3,
      "category_count": 20,
      "categories": ["cluster", "vm", "storage"],
      "products": ["hci", "scp"],
      "specs": [{
        "id": "config/EditClusterName",
        "model": "config",
        "name": "EditClusterName",
        "category": "cluster",
        "layer": "",
        "group": "cluster",
        "products": ["hci"],
        "interface_names": ["create", "query", "rollback"],
        "summary": "修改集群名称",
        "search_terms": ["config", "配置模型", "EditClusterName", "cluster", "hci", "cluster_id"]
      }]
    }],
    "usage_scenarios": {
      "status": "planned",
      "note": "使用场景说明整理中，后续补充。"
    },
    "source": {
      "dir": "/config/workspace_ops/test-models/docs/模型接口文档",
      "generated_at": "2026-11-20T10:00:00.000Z"
    }
  }
}
```

统计口径：

- `summary.specs`：`typed_subclasses / typed_configs / typed_ops / typed_business /
  typed_faults / typed_inspects / typed_monitors` 的条目数之和；页面把它显示为
  「类型」（typed 子类），不展示字段总数；
- `summary.interfaces`：各模型 `interfaces`（模型级接口语义定义）条数之和；
- `summary.categories`：类型分组去重数量，优先 `category`，fault 用 `layer`
  （`L1_hardware` … `L7`），都没有时为 `未分类`；
- `summary.products`：所有类型的 `products` 去重数量；
- `specs[].group`：树分组键（`category || layer || '未分类'`）；
- `specs[].search_terms`：模型名 / 类型名 / category / layer / 产品 / 字段名，
  页面搜索使用它做本地的模型、类型与字段过滤。

`models` 保持 `_generated.json` 中的顺序（deploy → config → ops → business →
fault → check → network），7 个模型分开展示；`00-scenarios` 不当作模型。

## GET /api/testclaw/model-library/spec?id=config/EditClusterName

读取单个 spec 的完整定义：

```json
{
  "success": true,
  "data": {
    "id": "config/EditClusterName",
    "model": "config",
    "model_title": "配置模型",
    "name": "EditClusterName",
    "category": "cluster",
    "layer": "",
    "group": "cluster",
    "products": ["hci"],
    "docstring": "修改集群名称",
    "capability": "能力: ...\n影响: ...\n回滚: ...\n# TODO: 待审核",
    "script": "",
    "handler": "",
    "interfaces": [{
      "name": "create",
      "input": {
        "name": "CreateInput",
        "docstring": "",
        "fields": [{
          "name": "cluster_id",
          "type": "str",
          "description": "集群 ID",
          "unit": "",
          "range": "",
          "required": true,
          "default": null,
          "example": "cluster-01"
        }]
      },
      "output": { "name": "CreateOutput", "docstring": "", "fields": [] }
    }],
    "model_interfaces": [{
      "name": "create", "params": ["model"], "return_type": "ConfigResult",
      "docstring": "创建配置并保存 before 快照"
    }]
  }
}
```

- `id` 格式为 `<model>/<spec name>`，同模型内 spec 名唯一；
- `capability` 原样返回，页面按「能力 / 影响 / 回滚 / 适用场景 / 底层模型 /
  已知遗留 / TODO」拆行展示；
- fault 类型额外带 `layer`、`script`、`handler`；
- 无效 id 返回 400，模型或类型不存在返回 404，数据目录缺失返回 503。

## 页面

左侧栏「模型库」入口：

- 顶部：一行模型目录，7 个模型各自显示「类型数」，当前模型用青色下划线标记；
  页头汇总模型 / 接口 / 类型总数；
- 左侧：模型 → 分组（category 或 fault layer）→ 类型的目录树，支持按模型名、
  类型名、category、产品、字段名、docstring / capability 搜索；
- 右侧：类型详情——docstring、能力/影响/回滚、各接口的 Input / Output 字段表
  （字段 / 类型 / 必填 / 默认值 / 说明，含单位、范围、示例）；只读，无 AI 修改入口；
- 视觉上按「技术手册」处理：中性分隔线、单一青色选中态，不使用统计卡片、
  渐变标签或彩色分类 chip；
- 「使用场景」页签当前只有「说明整理中」占位，不读取 `00-scenarios`。
