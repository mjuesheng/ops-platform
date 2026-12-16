# TD 缺陷模板

按需求类型路由到对应模板，模板预填部分字段，Agent 只问模板里没填的字段。

## 模板清单

| 模板名 (`--template` 值) | 显示名 | 触发关键词 | 适用场景 |
|------------------------|--------|-----------|---------|
| `standard` | 标准模板（功能缺陷） | (无，默认兜底) | 开发自测、内部测试发现的功能缺陷 |
| `online_issue` | 网上问题模板 | 网上问题/客户反馈/P包/现网/客户现场/生产环境/外部转入 | 客户反馈、P包发出后客户问题、现网问题 |
| `qianliu_0730` | 千流数智化平台0730版本缺陷模板 | 千流数智化平台/千流0730/0730版本/千流平台0730 | 千流数智化平台（2026年）项目 0730 版本下批量提单，19 字段全部预填，只问 summary 和 desc |

## Agent 选模板的逻辑

1. 扫会话上下文关键词，按各模板 `trigger_keywords` 匹配
2. 命中唯一模板 → 直接用
3. 命中多个模板 → AskUserQuestion 让用户选
4. 无命中 → 用 `standard` 兜底

## 模板文件结构

每个模板是独立 MD 文件，含 frontmatter（预填字段）+ 用户填写区说明：

```markdown
---
template: <name>
display_name: <显示名>
trigger_keywords: [...]
description: <适用场景>
fields:        # 模板预填字段（不弹窗问，直接用）
  defect_type: { id: "...", name: "..." }
  discovery_way: { id: ..., content: "..." }
  ...
---

# <模板显示名>

**适用场景**：...

**Agent 弹窗问这些字段**（模板未预填）：
- summary / product_id / desc / assigner / reporter / ...

**模板预填字段**（不弹窗问，直接用）：
| 字段 | 预填值 | 说明 |
| ...
```

## 字段优先级（高→低）

1. 用户 `--fields-file` 显式传的字段（最高优先级，覆盖一切）
2. cli.js 便捷模式 flag（`--severity`、`--defect-type` 等）
3. **模板预填字段**
4. cli.js DEFAULTS 兜底（与模板预填字段重复时模板优先）

## 用法

```bash
# 列出可用模板
node ~/.claude/skills/qianliu-td/scripts/cli.js list-templates

# 用网上问题模板提单
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --template online_issue \
  --product-id 10000 --summary "..." --desc-file /tmp/desc.md \
  --assigner-id <id> --reporter-id <id> \
  --confirm yes

# 不指定模板时默认用 standard
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --product-id 10000 --summary "..." --desc-file /tmp/desc.md \
  --confirm yes
```

## 用户改预填字段的方式

模板预填字段不弹窗问，用户在 `--confirm yes` 预览后若要改，需用 `--fields-file` 传完整 fields 覆盖（`--fields-file` 优先级最高）。

## 自动从已有 TD 抽模板

`save-template` action 从已有 TD 抽字段生成模板 MD 文件——适合"同版本同产品下批量提单"场景（如千流 0730 版本下连续提多个千流平台缺陷）。

```bash
# 抽模板（一次性）
node ~/.claude/skills/qianliu-td/scripts/cli.js save-template <TD-key> \
  --name <模板名> \
  --display-name "<显示名>" \
  --trigger "<关键词1,关键词2>" \
  --description "<适用场景>"
# 同名保护：已存在时报错，追加 --force 覆盖

# 用模板批量提单（覆盖指定字段）
echo '{"assigner": <新id>}' > /tmp/override.json
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --template <name> --product-id <N> \
  --summary "..." --desc-file /tmp/desc.html \
  --fields-file /tmp/override.json \
  --confirm yes

# 列所有模板
node ~/.claude/skills/qianliu-td/scripts/cli.js list-templates

# 删用户自建模板（内置 standard/online_issue/qianliu_0730 受保护）
node ~/.claude/skills/qianliu-td/scripts/cli.js delete-template <name> --confirm yes
```

**抽模板字段保留策略**：用 `TEMPLATE_FIELD_WHITELIST` 白名单（见 cli.js），只保留 TD 系统认的可复用字段（product/defect_type/severity/discovery_way/discoverer_role/custom_field_*/is_reappear/case_analysis/ipd_project/td_v2_version/version/discover_stage/func_module/project_discovery_stage/workflow/assigner/requirementRelated/caseRelated/icare_defect_id/icare_defect_no），单次性字段（key/id/summary/desc/status/reporter/created_at 等）一律剥离。生成的 MD frontmatter 含 `source_td` 字段可追溯蓝本。

详细工作流和示例见 `SKILL.md` "以已有 TD 为模板提单"小节。

