# API 完整调用示例

## JS API

```javascript
const path = require('path');
const os   = require('os');
const { createApi } = require(path.join(os.homedir(), '.claude/skills/qianliu-td/scripts/td_api'));

const api = createApi('td');  // 或 'cstd' 长沙平台

// ── 查询 ──────────────────────────────────────────────

// 按 TD key 查缺陷（格式化展示）
const display = api.formatDefectDisplay(await api.getByKey('<TD-key>'));

// 按内部 ID 查缺陷
const defect = api.formatDefect(await api.getById(<defectId>));

// 搜缺陷
const results = await api.search('登录失败', { productId: <N>, pageSize: 10 });
// 返回: { rows: [...], total: N }

// 我的待处理缺陷
const pending = await api.listMyPending({ pageSize: 20 });
// 返回: { rows: [...], total: N }

// ── 创建缺陷（提单） ────────────────────────────────────

// 便捷模式：核心字段 + 静态默认值补齐
// desc 字段必须 HTML 格式：<br/> 软换行 + &nbsp; 缩进，不能用 <p>段落\n</p>（TD 前端不渲染 <p> 内 \n）
const newDefect = await api.createDefect({
  summary: '缺陷标题',
  desc: '【测试环境】<br/>- xxx<br/><br/>【复现步骤】<br/>1. ...<br/>2. ...<br/><br/>【预期结果】<br/>- xxx<br/><br/>【实际结果】<br/>- xxx',
  assigner: { id: <userId> },
  reporter: { id: <userId> },  // 未传时 cli.js 自动填当前用户
  severity: { id: 'severity3', name: 'P3' },
  defect_type: { id: 'defect_type1', name: '功能' },  // 缺陷质量属性
  // 其余必填字段（is_reappear / 漏测类型 / 发现方式 / 缺陷质量属性 /
  // 发现人角色）由 cli.js DEFAULTS 补齐
  // 网关无查询接口字段（case_analysis / custom_field_10768 / requirementRelated）
  // 需调用方从已有缺陷 get 取或在 TD 网页查后显式传
}, <productId>);

// 完整模式：调用方提供所有 17 个必填字段
const newDefect2 = await api.createDefect({
  summary: '缺陷标题',
  desc: '【测试环境】<br/>- xxx<br/><br/>【复现步骤】<br/>1. ...<br/>2. ...<br/><br/>【预期结果】<br/>- xxx<br/><br/>【实际结果】<br/>- xxx',
  is_reappear: { id: '1', name: '是' },
  custom_field_10002: { name: '非漏测' },
  discovery_way: { id: <discoveryWayId>, content: '测试执行-自动化' },
  discoverer_role: { id: <discovererRoleId>, key: 'other', name: '其他人员' },
  defect_type: { id: 'defect_type1', name: '功能' },  // 缺陷质量属性
  assigner: { id: <userId> },
  reporter: { id: <userId> },
  severity: { id: 'severity3', name: 'P3' },
  case_analysis: { content: '无用例', id: <查询产品获取> },
  custom_field_10768: { id: <查询产品获取>, name: '否', value: '否' },
  requirementRelated: { id: <查询产品获取>, name: '否' },
  workflow: { id: <查询产品标准流程> },
}, <productId>);

// ── 评论 / 更新 / 状态变更 ─────────────────────────────

// 发评论
await api.addComment(<defectId>, '已确认，正在修复中');

// 改字段（product_id 必填，TD 网关要求 body 含 product_id；用 listProducts() 查产品 ID）
await api.updateDefect(<defectId>, { summary: '修复后的标题' }, <productId>);

// 改状态（statusId 和 statusTagId 从 changeStatus 接口查询获得）
await api.changeStatus(<defectId>, <statusId>, <statusTagId>);

// ── 查枚举值 ──────────────────────────────────────────

// 查工作流列表
const workflows = await api.listWorkflows(<productId>);
// 返回: [{ id, name, product: { id, name } }, ...]

// 查产品列表
const products = await api.listProducts();
// 返回: [{ id, key, name }, ...]
```

## CLI 工具

```bash
# ── 查询 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js get <TD-key>
node ~/.claude/skills/qianliu-td/scripts/cli.js get --id <内部ID>
node ~/.claude/skills/qianliu-td/scripts/cli.js search <keyword> [--product-id N --page-size N]
node ~/.claude/skills/qianliu-td/scripts/cli.js my-pending [--page-size N --page-no N]

# ── 创建缺陷（提单）──
# 长描述必须用 --desc-file 或 --desc-stdin，绝不在命令行直接传
cat > /tmp/desc.md << 'EOF'
【测试环境】xxx
【复现步骤】1. ... 2. ...
【预期结果】xxx
【实际结果】xxx
EOF

# 便捷模式：核心字段 flag，其余用静态默认值
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --product-id <N> --summary "缺陷标题" --desc-file /tmp/desc.md \
  --assigner-id <userId> --reporter-id <userId> --severity P3

# 完整模式：--fields-file 一次性传全部 11 字段（跳过默认值）
node ~/.claude/skills/qianliu-td/scripts/cli.js create-defect \
  --fields-file /tmp/fields.json --desc-file /tmp/desc.md

# ── 评论 / 更新 / 状态变更 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js comment <defectId> --content-file /tmp/comment.md
echo "$COMMENT" | node ~/.claude/skills/qianliu-td/scripts/cli.js comment <defectId> --content-stdin

node ~/.claude/skills/qianliu-td/scripts/cli.js update <defectId> --product-id <N> --fields-file /tmp/fields.json
node ~/.claude/skills/qianliu-td/scripts/cli.js change-status <defectId> --status-id N --status-tag-id N

# ── 查枚举值 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js list-workflows [--product-id N]
node ~/.claude/skills/qianliu-td/scripts/cli.js list-products

# ── 多平台 ──
node ~/.claude/skills/qianliu-td/scripts/cli.js <action> ... --platform cstd
```

## 字段定义参考

详见 `references/defect-fields.md`——含 17 字段定义表、P1-P4 严重性判定表、缺陷类型判定表、发现方式判定表、14 状态流程、修复备注规范、回归&重现规范、DI 值计算公式等完整知识沉淀。

## 配置说明

详见 `references/configuration.md`——网关 token 配置、平台标识说明。

## 网关接口放通状态（2026-07-03 实测）

测试条件：token 持有者见 `~/.qianliu/config.json`（当前为 TestDemo 产品"开发人员"角色，role_key=developer）。
测试缺陷：2026070300155（内部 ID 1149029，TestDemo 产品）。
网关 base：`https://example.internal/td/api/v1`。

### ✅ 放通（HTTP 200，业务成功）

| 接口 | 方法 | 说明 | cli.js action |
|------|------|------|---------------|
| `/sessions/current` | GET | 取当前用户信息 | `my-pending` 内部用 |
| `/defect/by_key/{key}` | GET | 按 TD-key 查缺陷 | `get <TD-key>` |
| `/defect/by_id/{id}` | GET | 按内部 ID 查缺陷 | `get --id <内部ID>` |
| `/defect/es/es_search_by_fields` | POST | 按关键字/产品搜索缺陷 | `search` |
| `/defect/{id}/comment` | POST | 添加评论 | `comment` |
| `/workflow?product_id={N}` | GET | 查工作流列表 | `list-workflows` |
| `/product` | GET | 查产品列表 | `list-products` |

### ✅ 放通（写操作，2026-07-23 实测修复）

| 接口 | 方法 | 说明 | 影响的 cli.js action | 网关响应 |
|------|------|------|----------------------|----------|
| `/defect` | POST | 创建缺陷（提单） | `create-defect` | body 字段值 int/string 裸值 + HTTP 头含 `PRODUCT-ID` + `TD-AREA` → success。dict 包裹或漏头 → 403 "无权限"（误导性错误信息，实际是格式问题） |
| `/defect` | PUT | 修改缺陷字段（severity/priority/summary/desc 等） | `update` | 同上：body 裸值 + `PRODUCT-ID` + `TD-AREA` 头 → success（2026-07-23 实测修复 td_api.js 漏传 TD-AREA 头的 bug 后可用） |
| `/defect/{id}/change_status` | POST | 缺陷状态变更（如 new→open→fixed→closed） | `change-status` | body 裸值 + `TD-AREA` 头（POST 不要求 PRODUCT-ID）→ success（2026-07-23 实测修复） |

### curl 重现命令

放通接口（示例：comment）：
```bash
TOKEN=$(jq -r '.["qianliu-gateway"].token' ~/.qianliu/config.json)
curl -sk -X POST \
  -H "token: $TOKEN" -H "Content-Type: application/json;charset=UTF-8" \
  -d '{"value":"<p>测试评论</p>","local":null}' \
  "https://example.internal/td/api/v1/defect/1149029/comment?token=$TOKEN"
# 返回：{"data":{"content":"...","creator":{...},"defect_id":1149029,"id":6477031,"valid":true},...}
```

放通接口（示例：update，2026-07-23 实测可用）：
```bash
TOKEN=$(jq -r '.["qianliu-gateway"].token' ~/.qianliu/config.json)
curl -sk -X PUT \
  -H "token: $TOKEN" -H "Content-Type: application/json;charset=UTF-8" \
  -H "PRODUCT-ID: 10000" -H "TD-AREA: null" \
  -d '{"defect_id":"1149029","product_id":10000,"fields":{"summary":"新标题"}}' \
  "https://example.internal/td/api/v1/defect?token=$TOKEN"
# 返回：{"data":{...,"summary":"新标题",...},"success":true}
```

放通接口（示例：change_status，2026-07-23 实测可用）：
```bash
TOKEN=$(jq -r '.["qianliu-gateway"].token' ~/.qianliu/config.json)
curl -sk -X POST \
  -H "token: $TOKEN" -H "Content-Type: application/json;charset=UTF-8" \
  -H "TD-AREA: null" \
  -d '{"status_id":1,"fields":{}}' \
  "https://example.internal/td/api/v1/defect/1149029/change_status?token=$TOKEN"
# 返回：{"data":{...},"success":true}
```

### 403 排障清单（写操作返回 "无权限" 时）

写操作（create-defect / update / change-status）返回 403 "无权限" 时，错误信息具有误导性——实际可能是格式问题而非权限问题。按以下顺序排查：

1. **HTTP 头**：`createDefect` / `updateDefect` 必须含 `PRODUCT-ID` + `TD-AREA`；`changeStatus` 必须含 `TD-AREA`。缺失触发 403（td_api.js 已强制加，调用方不需手动加）
2. **body 字段值**：必须 int/string 裸值，不能 dict `{id, name}` 包裹。dict 包裹触发 403（后端解析 dict 失败抛"非法值"，错误信息"无权限"误导）
3. **必填字段缺失**：返回 400 而非 403，错误信息含字段名 + 中文标签，按提示补齐
4. **角色权限**：以上 3 条都排查过仍 403，再查 `GET /sessions/current` 的 `product_roles`，确认当前 token 在该产品的角色有相应权限项

### desc 字段 HTML 格式约束

TD 网页前端按 HTML 渲染 desc 字段，纯文本 `\n` 或 `<p>段落\n</p>` 不渲染换行（HTML 规范 `<p>` 标签内 `\n` 被合并成空格，整段挤一行）。正确格式：行内换行 `<br/>`，段落间两个 `<br/>`，缩进 `&nbsp;&nbsp;`，代码 `<code>...</code>`。详见 SKILL.md "desc 字段必须是 HTML 格式" 约束段。

### 修改类操作确认机制

`update` / `change-status` / `create-defect` 三个 action 是写操作，**必须显式带 `--confirm yes` flag 才执行**，不带则报错退出。这是防止误改/反复改的技术兜底。

```bash
# 正确用法
node cli.js update <TD-key> --fields-file /tmp/fields.json --confirm yes
node cli.js change-status <TD-key> --status-id 1 --confirm yes
node cli.js create-defect --product-id 10000 --summary "..." --desc-file /tmp/desc.md --confirm yes

# 不带 --confirm yes 的报错
node cli.js update <TD-key> --fields-file /tmp/fields.json
# Error: update 是写操作，必须带 --confirm yes 才执行（防止误改/反复改）
```

Agent 调用前应通过 AskUserQuestion 让用户确认要改的内容（字段值、状态等），用户确认后再带 `--confirm yes` 调用 cli.js。

### 绕过方法（仅当排障清单 4 步都走完仍 403 时）

`update` / `change-status` 调用排障清单 4 步走完仍 403 时，引导用户登录 https://example.internal Web UI 手动改字段/状态。`comment` 仍可正常发评论。
