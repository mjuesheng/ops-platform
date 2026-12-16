---
name: qianliu-td
description: 深信服TD缺陷管理系统。支持：按 TD 号/内部 ID 查询缺陷详情、关键词全文搜索、查询个人待处理缺陷、添加评论、更新字段、变更状态、创建缺陷（提单）、动态探测必填字段、模板化批量提单（save-template/delete-template）、历史成功记录推荐、用户 ID 模糊查询。统一通过千流网关认证，支持深圳 TD 和长沙 CSTD 双平台。
version: 3.0.0
---

# 深信服 TD 缺陷管理系统

通过千流网关访问 TD REST API，在对话中直接操作缺陷。

## 能做什么

- **查缺陷**：按 TD key 或内部 ID 查详情
- **搜缺陷**：关键词搜索相关缺陷
- **我的待处理**：列出当前账号名下未结束缺陷
- **提单（创建缺陷）**：交互式弹窗逐字段问用户，收齐后调 `cli.js create-defect` 提交
- **发评论 / 改字段 / 改状态**：流转缺陷

## 支持的平台

| 平台 | 标识 | 地址 | 说明 |
|------|------|------|------|
| 深圳 TD | `td` | https://example.internal | 默认平台 |
| 长沙 CSTD | `cstd` | https://example.internal | SSL 证书自签，自动跳过校验 |

两平台统一通过千流网关认证。配置方法详见 `references/configuration.md`。

## 配置

| 平台                 | 配置文件路径                                    |
|----------------------|------------------------------------------------|
| Linux / macOS        | `~/.qianliu/config.json`                       |
| Windows (CMD)        | `%USERPROFILE%\.qianliu\config.json`           |
| Windows (PowerShell) | `$env:USERPROFILE\.qianliu\config.json`        |

访问 `https://example.internal/admin` 获取网关token进行配置
```json
{
  "qianliu-gateway": {
    "token": "<REDACTED>"
  }
} 
```
通过 `https://example.internal/#/ticket/create?service_id=543` 工单申请权限


## CLI 调用速查表

**所有操作统一通过 `cli.js`，绝不用 `node -e` 或散落脚本直接调用。**

```bash
# ── 查询 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js get <TD-key>
node ~/.claude/skills/qianliu-td/scripts/cli.js get --id <内部ID>
node ~/.claude/skills/qianliu-td/scripts/cli.js search <keyword> [--product-id N --page-size N]
node ~/.claude/skills/qianliu-td/scripts/cli.js my-pending [--page-size N --page-no N]

# ── 创建缺陷（提单）──
# 长描述必须用 --desc-file 或 --desc-stdin
cat > /tmp/desc.md << 'EOF'
【测试环境】xxx
【复现步骤】1. ... 2. ...
【预期结果】xxx
【实际结果】xxx
EOF
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --product-id <N> --summary "缺陷标题" --desc-file /tmp/desc.md \
  --assigner-id <id> --severity severity3 --test-features-id <id> --confirm yes

# 完整 fields 模式（跳过默认值）
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --fields-file /tmp/fields.json --desc-file /tmp/desc.md --confirm yes

# ── 评论 / 更新 / 状态变更（修改类操作必须带 --confirm yes） ──
node ~/.claude/skills/qianliu-td/scripts/cli.js comment <defectId> --content-file /tmp/comment.md
node ~/.claude/skills/qianliu-td/scripts/cli.js update <defectId> --product-id <N> --fields-file /tmp/fields.json --confirm yes
node ~/.claude/skills/qianliu-td/scripts/cli.js change-status <defectId> --status-id N --status-tag-id N --confirm yes

# ── 查枚举值 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js list-workflows [--product-id N]
node ~/.claude/skills/qianliu-td/scripts/cli.js list-products

# ── 查用户 ID（assigner / reporter 字段需 int ID）──
node ~/.claude/skills/qianliu-td/scripts/cli.js lookup-user --product-id N <username>
# 支持中文名/工号/中文+工号模糊匹配，如：
node ~/.claude/skills/qianliu-td/scripts/cli.js lookup-user --product-id 10002 左彬彬    # → id=19065 display_name=左彬彬w22064
node ~/.claude/skills/qianliu-td/scripts/cli.js lookup-user --product-id 10002 w22064    # 同样匹配

# ── 多平台 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js <action> ... --platform cstd
```

长文本传入（避免 shell 转义）：
- `--desc-file <path>` / `--desc-stdin` —— 缺陷描述
- `--content-file <path>` / `--content-stdin` —— 评论内容
- `--fields-file <path>` / `--fields-stdin` —— 完整 fields JSON

## 提单流程

TD 是问题闭环跟踪系统，提单是流程起点：
```
客户/测试发现问题 → 提单（信息不完整）→ 排查 → 修复 → 验证 → 关闭
```

提单阶段信息不完整，Agent 用 AskUserQuestion 弹窗逐字段问用户，每题带从上下文推导的默认值。

### 默认值来源

1. **当前会话上下文**（用户口述的问题现象/复现步骤/环境）→ summary 和 desc
2. **当前 plan / 任务上下文**（plan 路径含产品标识）→ product_id 和 function_module
3. **当前用户**（sessions/current）→ assigner 默认（reporter 实测不能传，系统从 token 自动推导）
4. **静态常见值 + 网关查询**（severity=P3 / defect_type=功能 / workflow=标准流程）

> product_id 默认优先从已访问产品清单（`~/.qianliu/accessed-products.json`，跨项目共享）取，主人跑 `cli.js list-accessed-products` 看清单选 ID，不用每次输完整 ID。清单由 skill 在用 product-id 的 action 后自动维护，存用户配置目录跟 token 一起，跨项目共享。

### 动态探测必填字段（绝不写死字段清单）

不同产品的必填字段不同（TestDemo 7 个 / CP 7 个但有差异），写死清单会漏掉产品独有字段（如 CP 的 `custom_field_10768`）或填错非必填字段。流程强制**按产品动态探测**：

**步骤 1：探测必填字段**

```bash
cli.js list-required-fields --productId <N> --withOptions --preScanLinkage --linkageCtx '{"<父字段>":<id>}'
```

返回该产品的必填字段清单 + 每个字段的选项（联动字段拉不到选项时记 `options_error` 不阻塞，后续按"联动字段空选项跳过"规则处理）。**Agent 绝不预先假定字段清单**——必填项由 `/product/{id}/defect_create_screen` 动态返回。

`--preScanLinkage` 预扫联动：对父字段每个选项探子字段，子空则剔父选项（避免展示提不了单的选项）。**实测联动链**（2026-07-23 验证）：选了 `td_v2_version` 后 `version`（团队）会变空，传 `td_version_v2_id=<版本id>` 才能拉到对应团队的选项；部分版本下无团队 → 提不了单。`--linkageCtx` 传已选定的父字段值（如 `{"ipd_project_id":102405}`），缩小父字段选项范围避免预扫 N 次 API 触发 429。父选项超 10 个不预扫（标 `options_skipped_linkage` 让 Agent 缩小范围再扫）。

**缓存机制**：探测结果缓存到 `~/.qianliu/cache/td/products/<N>/required-fields.json`（TTL 1 天）。第二次跑同产品**直接读缓存**，返回带 `cached:true` 标记，不打网关避免 429。`--refresh` flag 强制重拉 + 清空黑名单。联动查询（带 `--linkageCtx`）不命中缓存，仍打网关拉所有必填字段选项（用 ctx 过滤联动子字段，非联动字段忽略无关 ctx）。缓存写入时剥除预扫副作用字段（`options_skipped_linkage` / `options_removed_by_linkage` / `options_linkage_child`）——这些只在当场响应里有意义，不污染下次查询。

**联动黑名单**：预扫验证过的"不可达父选项"（子选项为空 → 提不了单）持久化到 `~/.qianliu/cache/td/products/<N>/linkage-blacklist.json`，永久缓存。下次 `list-required-fields` 读缓存时按黑名单剔父选项（响应里标 `options_filtered_by_blacklist`），不再打网关探测避免重复 N 次 API 触发 429。`--refresh` 清空黑名单重新探测。探测失败（429 退避 / 网关抖动）不写黑名单——只信"探到子空"才算不可达，避免误剔。

**步骤 2：AI 推断默认值 + 弹窗确认**

对每个必填字段，Agent 按以下顺序推断默认值：

1. **会话上下文推断**（优先）——summary/desc/severity/defect_type/discovery_way 等用会话关键词 + `references/defect-fields.md` 判定表推断
2. **历史成功记录推荐**——`cli.js list-success-records --productId <N> --recommend` 返回每字段最近一次成功提单的值 + 上次使用日期 + 关联缺陷 key。**比凭印象标 "(Recommended)" 透明**——能告诉用户"上次 2026-07-23 用 td_version_v2_id=8084 提过 TD2026072300155"，用户能基于历史决定是否沿用。**不用 "(Recommended)" 标记测试记忆值**——历史记录有真实日期 + 缺陷 key 可追溯
3. **当前用户 / plan 上下文**——assigner 用当前用户，product_id / function_module 从 plan 路径推断
4. **跨产品公共默认值**（仅 6 个跨产品实测都必填且值通用时记 DEFAULTS，**不硬编码产品独有字段**）：
   - `is_reappear='1'`（可重现=是）/ `custom_field_10002=10931`（漏测类型=非漏测）/ `defect_type='defect_type1'`（缺陷质量属性=功能）/ `severity='severity3'`（严重性=P3）/ `discovery_way=10007`（发现方式=测试执行-非自动化，网关 2026-07-23 实测：10007=测试执行-非自动化，10032=外部转入-中台发布上车前）/ `discoverer_role=10002`（发现人角色=开发）/ `case_analysis=10002`（用例关联类型=无用例）
   - `requirementRelated='notshow'`（不关联需求）/ `caseRelated='notshow'`（不关联用例）/ `icare_defect_id=''` / `icare_defect_no=''`
   - **实测对比 TestDemo + CP 跨产品都必填的 6 个**：discovery_way / discoverer_role / defect_type / case_analysis / ipd_project / td_v2_version——可选记 DEFAULTS，但**值仍由 Agent 推断或弹窗确认**，不裸填
5. **产品独有必填字段**（如 TestDemo 的 `test_features` / CP 的 `custom_field_10768`）——**绝不写死**，必须弹窗问用户

推断后用 `AskUserQuestion` 弹窗（每轮最多 4 题，历史推荐值标 "上次成功: <value> (<date>, TD<key>)"），让用户确认或改值。

**步骤 3：联动字段父字段选中后重查选项**

联动字段（如 `td_v2_version` 依赖 `ipd_project_id`，`version` 依赖 `td_version_v2_id`）在父字段选中后，Agent 用 `getFieldOptions(productId, fieldKey, linkageCtx)` 重查选项。若选项为空，**记录"该父值下此字段无可用选项"并跳过，不弹窗问用户**——主人原话："选了之后后续必填是空的，说明这个选项就是没用的，记录下来，不需要我去选"。`--preScanLinkage` 在初次 `list-required-fields` 时已剔除部分无效父选项，剩余联动校验在选定父值后即时做。**这是探测阶段（list-required-fields）行为，探测不阻塞——见步骤 4 校验阶段对必填字段选项空的处理不同**。

**步骤 4：提交前必填校验（防漏）**

`cli.js create-defect` 在 `requireConfirm` 前自动调 `validateRequiredFields`：
- 重新调 `getCreateScreen` 拿必填字段清单（**二次探测，防用户漏填**）
- 缺字段时**报错不提交**，错误信息含字段名 + 中文标签 + 类型 + 前 5 个选项 + AskUserQuestion 提示，Agent 拿错误信息直接弹窗问用户补齐
- 联动字段拉不到选项（options.length === 0）时**硬阻断 throw**——主人原话："团队没有选项，页面是提不了单的"+"但是你会绕过，所以不行"。拉不到选项视同不可提单，避免误提单（含网络错误拉不到选项也当硬阻断处理）
- `getCreateScreen` 失败时不阻塞（网络波动 / 接口故障时让网关自校验）

**步骤 5：默认不提交，用户明确确认后才提交**

`create-defect` 默认 `--confirm no`（dry-run 输出 payload 不提交），用户明确说"提交" / "确认" / "yes" 后才 `--confirm yes` 真提交。主人原话："ai 探测出来之后，自动根据当前的问题，帮我判断应该是什么，然后让我确认，再提交，默认不提交"。

### severity 自动判定保守原则

按规范 §5，匹配顺序 P1→P2→P3→P4，**就高不就低**。但用户调整严重性级别需提权（规范明确：从高往下调整需主 TSE 或测试主管权限），所以提单时填的级别后续不易降——**Agent 推断要保守**，拿不准就弹窗问，不要自作主张填 P1。

### 提单后验证

`cli.js create-defect` 返回 defect_id/key 后，立即调 `cli.js get <key>` 读回验证字段落地。

### 以已有 TD 为模板提单（批量同版本/同产品场景）

**何时建议用户用**：会话上下文出现以下意图时主动推荐此工作流——

- "以 TDxxxx 为模板再提一个"
- "参照那个 TD 提一个类似的"
- "同版本同产品批量提单"
- "刚才那个 TD 的字段都一样，只改 X"

**两步工作流**：

**第 1 步：从已有 TD 抽模板（一次性）**

```bash
node ~/.claude/skills/qianliu-td/scripts/cli.js save-template <TD-key> \
  --name <模板名，仅小写字母/数字/下划线，字母开头> \
  --display-name "<显示名>" \
  --trigger "<关键词1,关键词2>" \
  --description "<适用场景描述>"
# 同名保护：已存在时报错，追加 --force 覆盖
```

行为：
- 调 `getByKey` 拉缺陷 fields，按 `TEMPLATE_FIELD_WHITELIST` 白名单剥离单次性字段（key/id/summary/desc/status/reporter/created_at 等不进模板）
- 落到 `~/.claude/skills/qianliu-td/templates/<name>.md`，frontmatter 含 `source_td` 字段可追溯蓝本
- 生成的 MD 文件结构与 `qianliu_0730.md` 完全对齐，`loadTemplate` 自动识别

**第 2 步：用模板批量提单，按需覆盖指定字段**

```bash
# 只覆盖 summary + desc（其他字段全用模板预填）
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --template <name> --product-id <N> \
  --summary "缺陷标题" --desc-file /tmp/desc.html \
  --confirm yes

# 覆盖指派人/功能模块等指定字段（fields-file 优先级最高，覆盖模板预填值）
cat > /tmp/override.json << 'EOF'
{ "assigner": <新user_id>, "func_module": <新模块id> }
EOF
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --template <name> --product-id <N> \
  --summary "缺陷标题" --desc-file /tmp/desc.html \
  --fields-file /tmp/override.json \
  --confirm yes
```

**示例**（参照本会话 TD2026072800098 → qianliu_0730 → 提 TD2026072800311 改 assigner=黄铖）：

```bash
# 1. 抽模板（一次性）
node ~/.claude/skills/qianliu-td/scripts/cli.js save-template 2026072800098 \
  --name qianliu_0730_v2 \
  --display-name "千流0730版本缺陷模板v2" \
  --trigger "千流0730,千流平台0730" \
  --description "千流数智化平台 0730 版本批量提单模板"

# 2. 用模板提单，覆盖指派人
echo '{"assigner": 18888}' > /tmp/override.json
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --template qianliu_0730_v2 --product-id 10002 \
  --summary "千流IPD项目概览，进入260730b预发布版本验证阶段..." \
  --desc-file /tmp/desc.html \
  --fields-file /tmp/override.json \
  --confirm yes
```

**字段优先级**（高→低）：
1. `--fields-file` 显式传的字段（覆盖一切）
2. cli.js 便捷模式 flag（`--severity` / `--assigner-id` 等）
3. 模板预填字段（`save-template` 抽出的 N 个字段）
4. cli.js DEFAULTS 兜底

**管理模板**：

```bash
# 列所有模板
node ~/.claude/skills/qianliu-td/scripts/cli.js list-templates

# 删用户自建模板（内置 standard/online_issue/qianliu_0730 受保护）
node ~/.claude/skills/qianliu-td/scripts/cli.js delete-template <name> --confirm yes
```

## API 调用

```javascript
const path = require('path');
const os   = require('os');
const { createApi } = require(path.join(os.homedir(), '.claude/skills/qianliu-td/scripts/td_api'));
const api = createApi('td');

// 查缺陷，自动输出 6 段格式化展示
const display = api.formatDefectDisplay(await api.getByKey('2026070300022'));

// 搜缺陷
const results = await api.search('登录失败', { productId: <N>, pageSize: 10 });

// 我的待处理
const pending = await api.listMyPending({ pageSize: 20 });

// 发评论
await api.addComment(1148896, '已确认，正在修复中');

// 改字段（product_id 必填，TD 网关要求 body 含 product_id；可用 cli.js list-products 查产品 ID）
await api.updateDefect(1148896, { summary: '新标题' }, <productId>);

// 改状态（statusId 和 statusTagId 从 changeStatus 接口查询获得）
await api.changeStatus(<defectId>, <statusId>, <statusTagId>);

// 创建缺陷（提单）—— 完整 fields 模式
// fields 字段值用 int/string 裸值（option_key 直传），不能用 dict {id,name} 包裹
await api.createDefect({
  summary: '缺陷标题',
  desc: '【测试环境】<br/>- xxx<br/><br/>【复现步骤】<br/>1. ...<br/>2. ...<br/><br/>【预期结果】<br/>- xxx',  // HTML 格式：行内换行用 <br/>，不能用 \n 或 <p>段落\n</p>（TD 前端不渲染）
  is_reappear: '1',                  // string 裸值
  severity: 'severity3',              // string 裸值
  defect_type: 'defect_type1',        // string 裸值
  discovery_way: 10007,               // int 裸值，网关 2026-07-23 实测：10007=测试执行-非自动化，10032=外部转入-中台发布上车前
  discoverer_role: 10002,            // int 裸值
  custom_field_10002: 10931,          // int 裸值
  case_analysis: 10002,              // int 裸值（无用例）
  requirementRelated: 'notshow',     // string 裸值（不关联需求）
  caseRelated: 'notshow',            // string 裸值（不关联用例）
  // ... 详见 references/defect-fields.md
}, <productId>);

// 查枚举值
const workflows = await api.listWorkflows(<productId>);
const products   = await api.listProducts();
```

完整 API 调用示例详见 `references/api-reference.md`。

## Gotchas

- **绝不用 `node -e` 调 td_api.js** — shell + JS 双重转义必崩，必须走 `cli.js`
- **长文本必须 `--xxx-file` 或 `--xxx-stdin`** — desc/comment/fields 长文本禁止命令行直接传
- **写入后必须读回验证** — `create-defect` 后立即 `cli.js get <key>` 确认字段落地
- **不得硬编码 5-6 位工号** — skillnew 红线，工号用占位符 `<id>` 或 `0`
- **cli.js 是统一入口** — 散落脚本已删，旧调用方需迁移
- **工作流实测必填** — 规范"不填走默认"说法不准，cli.js 按 product_id 调 listWorkflows 自动查"标准流程"填入；Agent 推导：会话出客户问题/网上问题/P包/beta/灰度关键词时切"网上问题流程"
- **case_analysis 实测可用裸值 10002（无用例）** — 10000=BVT，10001=全量；requirementRelated 用 'notshow'（不关联需求），caseRelated 用 'notshow'（不关联用例）。`custom_field_10768` 在 TestDemo 非必填、在 CP 必填——**绝不写死非必填**，按产品动态探测（`cli.js list-required-fields --productId N`）
- **状态字段不填，系统默认 new** — 流程自动变迁，不需手填
- **defect_type 实测语义是"缺陷质量属性"** — HTML label 和已有缺陷 raw fields 都证实，8 选项：功能/可靠性/性能/安全性/易用性/可运维性/兼容性/其他
- **defect_category 才是规范说的"缺陷类型"** — 实测字段名 defect_category，非必填
- **quality_attribute 字段不存在** — 实测已有缺陷 fields 里无此 key，原 plan 凭空造，已删除
- **reporter 实测不能传** — 传 reporter 触发 403，系统从 token 推导。用户 fields-file 含 reporter 也剥掉
- **priority 实测可为 null** — 已从 DEFAULTS 删除
- **custom_field_10371 实测非必填** — 已有缺陷 fields 里不存在此字段，已从 DEFAULTS 删除（ ponytail: 与 custom_field_10768 同样非必填，不写死默认值）
- **1 缺陷 1 问题** — 规范 §4 第 7 条，禁止 1 个缺陷跟踪多个问题
- **标题客户化语言场景化** — 规范 §4 第 8 条，`XXX 环境组网，进行了 XXXX 业务操作/触发了 XXX 故障，产生了 XXXX 结果`，30 字以内

## 网关接口放通状态（2026-07-23 实测修正）

当前 token 在 `https://example.internal/td` 网关上的接口放通情况。

### ✅ 放通（200）

| 接口 | 方法 | 说明 |
|------|------|------|
| `/sessions/current` | GET | 取当前用户信息 |
| `/defect/by_key/{key}` | GET | 按 TD-key 查缺陷 |
| `/defect/by_id/{id}` | GET | 按内部 ID 查缺陷 |
| `/defect/es/es_search_by_fields` | POST | 搜缺陷 |
| `/defect/{id}/comment` | POST | 添加评论 |
| `/workflow` | GET | 查工作流 |
| `/product` | GET | 查产品列表 |
| `/product/{id}/defect_create_screen` | GET | 查字段元数据 |
| `/field_option/create_defect_view` | POST | 查字段选项（select + linkage） |
| `/product/{id}/user?username=X` | GET | 查用户 id（网关路径自动加 `/api/v1` 前缀，cli.js 调 `lookup-user` action） |
| `/defect` | POST | 创建缺陷（body 字段值必须 int/string 裸值，不能 dict 包裹） |
| `/defect` | PUT | 修改缺陷（HTTP 头必须含 `PRODUCT-ID` + `TD-AREA`，body 字段值裸值，desc 字段需 HTML 格式 `<br/>` 软换行 + `&nbsp;` 缩进才能在 TD 网页前端正常渲染换行，详见下文"desc 字段必须是 HTML 格式"约束） |
| `/defect/{id}/change_status` | POST | 状态变更（HTTP 头必须含 `TD-AREA`，body 字段值裸值） |

### 关键约束

**字段值必须用 int/string 裸值（option_key 直传），不能用 dict `{id, name}` 包裹**——dict 包裹会触发误导性 403 "无权限"，实际是后端解析 dict 失败抛的"非法值"异常，错误信息"无权限"具有误导性。

**HTTP 头必须含 `PRODUCT-ID` 和 `TD-AREA`**——`createDefect` / `updateDefect` / `changeStatus` 三个写操作都强制加这两个头，缺失会触发 403 "无权限"（实际是缺头鉴权失败，错误信息同样误导）。Agent 不需手动加（td_api.js 已强制），但排障 403 时需查这两条成因：① body 字段值是否裸值 ② HTTP 头是否齐备。

**`desc` 字段必须是 HTML 格式**——TD 网页前端按 HTML 渲染，纯文本 `\n` 换行会被合并成空格（挤一行）。正确格式：
- **行内换行用 `<br/>`**（不能用 `\n`，HTML 规范 `<p>` 标签内 `\n` 会被合并成空格）
- **段落间分隔**：用两个 `<br/>`（空一行）
- **缩进**：用 `&nbsp;&nbsp;`（不能用空格，HTML 连续空格会被合并）
- **代码**：用 `<code>...</code>` 包裹
- **不要用 `<p>段落</p>` + 内部 `\n`**——实测 2026-07-23 TD 网页前端对 `<p>` 标签内 `\n` 不渲染换行，整段挤一行
- `create-defect` / `update` 时 desc 建议预先按此 HTML 化（cli.js 当前不自动转换，需调用方提供 HTML 字符串）

实测对比（同 token 同账号同产品）：
- dict 包裹 body → 403 "无权限"
- int/string 裸值 body + 完整头 → success: true

### 修改类操作确认机制（cli.js 强制）

为防止误改/反复改，cli.js 的 `update` / `change-status` / `create-defect` 三个 action **必须显式带 `--confirm yes` flag 才执行**，不带则报错退出。

**当前实测状态**：
- `create-defect` ✅ 已可用（body 字段值改裸值 + 加完整头后实测成功）
- `update` ✅ 已可用（2026-07-23 实测：td_api.js updateDefect 补加 `PRODUCT-ID` + `TD-AREA` 头后，走千流网关 token 直接成功，不用 cookie）
- `change-status` ✅ 已可用（2026-07-23 实测：td_api.js changeStatus 补加 `TD-AREA` 头后通过）

### 2026-07-23 update 接口 403 根因复盘

之前 SKILL.md 记录 "update 仍 403，待验证"，实测根因是 **td_api.js `updateDefect` 漏传 `TD-AREA` HTTP 头**（同 `createDefect` 已加），不是网关策略问题。千流网关 PUT /defect 一直放通，是 skill 自己的 bug。补头后 `update` 直接走 token 成功，**不需要 cookie**。`changeStatus` 同因同修。

详见上文"网关接口放通状态"段。

## 参考

- 字段定义与判定表：`references/defect-fields.md`（提炼自深信服缺陷管理规范 V2.0）
- API 完整调用示例：`references/api-reference.md`
- 配置说明（Token 申请等）：`references/configuration.md`
- 完整 fields 样板：`assets/defect-template.json`
