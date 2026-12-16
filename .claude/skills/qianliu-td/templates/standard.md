---
template: standard
display_name: 标准模板（功能缺陷）
trigger_keywords: []
description: 默认兜底模板，没匹配到其他模板时用。适用于开发自测、内部测试发现的功能缺陷。
fields:
  defect_type: "defect_type1"
  discovery_way: 10007
  discoverer_role: 10002
  severity: "severity3"
  is_reappear: "1"
  custom_field_10002: 10931
  # 以下字段产品相关，模板用占位标记，运行时由 Agent 用 AskUserQuestion 让用户提供
  # （网关无字段选项查询接口，Agent 需从已有缺陷 get 取或在 TD Web UI 查后传）
  test_features: <PLACEHOLDER:业务特性，运行时由 Agent 问用户提供>
  func_module: <PLACEHOLDER:功能模块，运行时由 Agent 问用户提供>
---

# 标准模板（功能缺陷）

**适用场景**：开发自测、内部测试发现的功能缺陷，无明确网上/客户/BETA/性能/安全信号。

**Agent 弹窗问这些字段**（模板未预填）：

- `summary` —— 缺陷标题（从会话上下文推导）
- `product_id` —— 产品 ID（从当前 plan 路径推导）
- `desc` —— 详细描述（复现步骤模板）
- `assigner` —— 指派给（默认当前用户）
- `reporter` —— 提出人（cli.js 实测不传——系统从 token 自动推导，Agent 不需问）
- `case_analysis` —— 用例关联类型（cli.js DEFAULTS 兜底 10002，便捷/完整模式自动填；网关无选项查询接口，需从已有缺陷 get 取）
- `custom_field_10768` —— 是否一键故障采集（按产品动态探测，部分产品非必填；网关无选项查询接口）
- `requirementRelated` —— 是否关联需求（cli.js 兜底 notshow，Agent 不需问）

**模板预填字段**（不弹窗问，直接用，裸值——见 references/defect-fields.md "提交值类型"列）：

| 字段 | 预填值 | 裸值类型 | 说明 |
|------|--------|---------|------|
| defect_type | defect_type1 | string | 缺陷质量属性=功能 |
| discovery_way | 10007 | int | 发现方式=测试执行-非自动化（网关实测 10007，与 cli.js DEFAULTS 对齐） |
| discoverer_role | 10002 | int | 发现人角色=开发（与 cli.js DEFAULTS 对齐） |
| severity | severity3 | string | 严重性默认 P3（拿不准时保守） |
| is_reappear | 1 | string | 可重现默认=是 |
| custom_field_10002 | 10931 | int | 漏测类型=非漏测 |

**优先级**（高→低）：

1. 用户 `--fields-file` 显式传的字段
2. 模板预填字段
3. cli.js DEFAULTS 兜底（与模板预填字段重复时模板优先）

**用户改预填字段的方式**：弹窗里不问预填字段，用户看到 `--confirm yes` 预览后若要改，需用 `--fields-file` 传完整 fields 覆盖。
