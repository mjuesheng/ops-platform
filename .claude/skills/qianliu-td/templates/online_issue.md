---
template: online_issue
display_name: 网上问题模板
trigger_keywords:
  - 网上问题
  - 客户反馈
  - 客户报障
  - P包
  - 现网
  - 客户现场
  - 生产环境
  - 外部转入
description: 客户反馈/P包/现网问题用。发现方式选"外部转入-网上问题"，发现阶段按当前主线版本时间阶段选。
fields:
  defect_type: "defect_type1"
  discovery_way: 10031
  discoverer_role: 10004
  severity: "severity2"
  is_reappear: "1"
  custom_field_10002: 10931
  # 以下字段产品相关，模板用占位标记，运行时由 Agent 用 AskUserQuestion 让用户提供
  # （网关无字段选项查询接口，Agent 需从已有缺陷 get 取或在 TD Web UI 查后传）
  test_features: <PLACEHOLDER:业务特性，运行时由 Agent 问用户提供>
  func_module: <PLACEHOLDER:功能模块，运行时由 Agent 问用户提供>
---

# 网上问题模板

**适用场景**：客户反馈的问题、P 包发出后的客户问题、现网问题、外部转入问题。

**规范依据**（参考 `references/defect-fields.md` 部分 9 附录）：
- 所有发现网上问题录入到**当前在开发中的主线版本**
- 发现阶段按当前主线版本时间阶段选（集成测试/系统测试/BETA 测试/正式发布）
- 发现方式选"外部转入-网上问题"
- 若该问题还需出 SP 包或 R 版本，bug 作为 SP 包或 R 版本的需求在需求管理中跟踪（不建议复制 bug 到 SP 包或 R 版本）

**Agent 弹窗问这些字段**（模板未预填）：

- `summary` —— 缺陷标题（必填，建议格式：`【网上问题】XXX 环境组网，进行 XXXX 业务操作，产生 XXXX 结果`）
- `product_id` —— 产品 ID（必填，从当前 plan 路径推导）
- `desc` —— 详细描述（必填，含客户环境/复现步骤/客户信息）
- `assigner` —— 指派给（必填，默认当前用户）
- `reporter` —— 提出人（cli.js 实测不传——系统从 token 自动推导，Agent 不需问）
- `discover_stage` —— 发现阶段（必填，按当前主线版本时间阶段选：集成测试/系统测试/BETA 测试/正式发布）
- `case_analysis` —— 用例关联类型（cli.js DEFAULTS 兜底 10002，便捷/完整模式自动填；网关无选项查询接口）
- `custom_field_10768` —— 是否一键故障采集（按产品动态探测，部分产品非必填；网关无选项查询接口）
- `requirementRelated` —— 是否关联需求（cli.js 兜底 notshow，Agent 不需问）

**模板预填字段**（不弹窗问，直接用）：

| 字段 | 预填值 | 说明 |
|------|--------|------|
| defect_type | 功能 | 网上问题默认功能缺陷 |
| discovery_way | 外部转入-网上问题 | 规范要求 |
| discoverer_role | 其他人员 | 默认 |
| severity | P2 | 网上问题默认 P2（客户影响已发生，比内部测试高一级） |
| is_reappear | 是 | 可重现默认 |
| custom_field_10002 | 非漏测 | 漏测类型默认 |

**severity 判定提示**：网上问题需按规范 §5 严重性标准判定。客户数据丢失/业务中断/持续无法恢复 → P1；功能异常/性能不达标/关键特性失败 → P2；UI 错误/日志不符 → P3；体验改善/边缘场景 → P4。模板默认 P2，Agent 弹窗时若会话上下文有 P1 关键词信号（数据丢失/宕机/业务中断），应提示用户提级到 P1。

**优先级**（高→低）：

1. 用户 `--fields-file` 显式传的字段
2. 模板预填字段
3. cli.js DEFAULTS 兜底

**用户改预填字段的方式**：弹窗里不问预填字段，用户看到 `--confirm yes` 预览后若要改，需用 `--fields-file` 传完整 fields 覆盖。
