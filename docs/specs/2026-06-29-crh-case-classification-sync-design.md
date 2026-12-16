# 失败分析 CRH 双向同步设计

## 1. 目标

将平台失败分析的分类功能与 CRH 平台对齐，实现：

1. **编辑对齐** — 平台分类编辑的选项和 CRH 前端完全一致（测试结果 + 失败原因含完整子选项 + 阻塞原因含完整子选项 + 处理结果 + 备注）
2. **平台→CRH 同步** — 平台编辑保存时，同步调用 CRH PUT 接口更新 CRH 侧数据
3. **CRH→平台同步** — 同步构建时，从 CRH `GET /task/{caseId}/test_result` 读取 `test_result_detail`/`handle_result`/`result_desc`，回填到平台数据库
4. **独立模块** — CRH 同步/标记逻辑独立成单独文件，支持 skill 调用

## 2. 数据模型变更

### 2.1 `case_failure` 表新增字段

| 新增字段 | 类型 | 默认值 | 说明 |
|----------|------|--------|------|
| `test_result` | varchar(32) | `'auto_failed'` | 测试结果枚举 |
| `test_result_detail` | text | NULL | JSON — 失败原因详情/阻塞原因详情（与 CRH 结构一致） |
| `handle_result` | varchar(64) | `'unhandle'` | 处理结果枚举 |
| `result_desc` | varchar(2048) | NULL | 备注 |
| `case_duplicate_id` | varchar(128) | NULL | CRH 用例副本 ID（用于 PUT 接口路径参数） |

### 2.2 枚举值定义（存英文 name，和 CRH 一致）

**test_result（自动用例）：**
`auto_successed` / `auto_failed` / `unexecuted` / `running` / `block` / `debug_successed`

**handle_result：**
`handling` / `waiting_bug_to_fixed` / `waiting_resource` / `waiting_others_to_fixed` / `rerun_for_local` / `rerun_for_ci` / `unmodified_and_local_rerun_passed` / `unmodified_and_ci_rerun_passed` / `modified_and_local_rerun_passed` / `modified_and_ci_rerun_passed` / `manual_passed` / `delete_case` / `waiting_modify` / `unhandle`

**failed_reason（一级，test_result=auto_failed 时）：**
`product_bug` / `product_changes` / `lack_env` / `infrastructure` / `test_design` / `env_malfunction` / `automation_issues`

**blocked_reason（一级，test_result=block 时）：**
`product_bug` / `lack_env` / `infrastructure` / `lack_tool` / `undelivered` / `test_design` / `auto_incomplete` / `other`

### 2.3 `test_result_detail` JSON 结构

与 CRH 完全一致：

```json
{
  "failed_reason": "automation_issues",
  "failed_reason_detail": {
    "product_bug": [],
    "lack_env": [],
    "infrastructure": [],
    "product_changes": [],
    "automation_issues": ["lack_exception"],
    "case_errors": [],
    "hardware_errors": [],
    "other": []
  },
  "blocked_reason": "",
  "blocked_reason_detail": ""
}
```

`failed_reason_detail` 结构随 `failed_reason` 动态变化（见 CRH 前端分析 7.1 节），`blocked_reason_detail` 随 `blocked_reason` 变化（见 7.2 节）。平台存完整 JSON，前端按需解析展示。

### 2.4 兼容性

- 保留 `failure_type` 和 `process_status` 旧字段，前端展示时兼容映射：
  - `failure_type` → 从 `test_result_detail.failed_reason` 映射（如 `automation_issues` → `自动化问题`）
  - `process_status` → 从 `handle_result` 映射
- 旧数据（`test_result` 为空）视为 `auto_failed`，`handle_result` 为空视为 `unhandle`

## 3. 后端改动

### 3.1 新增 `Service/export_service/crh/case_sync.js`（独立模块）

CRH 用例标记同步的独立模块，后续 skill 直接引用。放在 `Service/export_service/crh/` 下与其他 export_service 子模块（`hci/`、`qianliu/`）组织方式一致。

**核心函数：**

#### `updateCrhCaseResult(caseDuplicateId, data)`
调用 `PUT /kong/build_man/v1/task/{caseDuplicateId}/test_result` 更新 CRH 用例标记。

参数 `data`：
```js
{
  case_id,           // 用例 ID（CRH case_duplicate_id，同路径参数）
  resource_id,        // 任务 ID（build 对应的 resource）
  test_result,        // 测试结果枚举
  test_result_detail, // 失败原因详情 JSON
  handle_result,      // 处理结果枚举
  result_desc,        // 备注
  updater             // 修改人
}
```

自动补全 `img_descs: [], attach_descs: []`，使用 `crhRequest` 发送 PUT 请求。

#### `fetchCrhCaseResult(caseDuplicateId)`
调用 `GET /kong/build_man/v1/task/{caseDuplicateId}/test_result` 获取 CRH 用例当前标记状态。返回 `test_result`、`test_result_detail`、`handle_result`、`result_desc`。

#### `syncCaseResultFromCrh(caseFailureRow)`
从 CRH 拉取最新标记结果，回填到 `case_failure` 表。用于同步构建流程。

### 3.2 修改 `PUT /api/failures/:id`

在现有更新 `failure_type`/`process_status` 的基础上，增加更新 `test_result`/`test_result_detail`/`handle_result`/`result_desc`。保存成功后，如果该行有 `case_duplicate_id`，异步调用 `updateCrhCaseResult()` 同步到 CRH（不阻塞主响应，失败时 log.warn）。

### 3.3 修改 `syncBuilds` 回填 CRH 标记

在现有 `syncBuilds` 中每个用例调用 `GET /task/{caseId}/test_result` 时，额外读取 `test_result_detail`、`handle_result`、`result_desc`，写入 `case_failure` 表。

需要保存 `case_duplicate_id`（即 `caseId`），因为后续平台→CRH 同步需要此 ID 作为 PUT 路径参数。

### 3.4 新增 `GET /api/failures/crh-options`

返回 CRH 对齐的枚举选项常量（前端编辑表单使用），包括 test_result 选项、failed_reason 选项及子选项、blocked_reason 选项及子选项、handle_result 选项。定义为静态常量，不查数据库。

## 4. 前端改动

### 4.1 分类编辑模态框重构

替换现有 `#classify-modal`（两个 select），改为动态表单：

```
┌─────────────────────────────────────────────────┐
│ 测试结果: ○自动化失败  ○阻塞  ○调试成功          │
│                                                   │
│ [当 test_result=auto_failed 时]                   │
│ 失败原因: [automation_issues ▼]                   │
│   ☑ UI等待问题                                    │
│   ☑ 异常处理缺失                                  │
│   ☐ 业务超时                                      │
│   ☐ 其他 [输入框]                                 │
│                                                   │
│ 处理结果: [handling ▼]                            │
│                                                   │
│ [当 test_result=block 时]                         │
│ 阻塞原因: [infrastructure ▼]                       │
│   ☐ 自动化框架                                    │
│   ...                                             │
│                                                   │
│ 备注: [                              ]            │
│                                                   │
│ [保存]  [取消]                                    │
└─────────────────────────────────────────────────┘
```

**联动规则（和 CRH 前端一致）：**
- `test_result=auto_failed` → 展示失败原因 + 处理结果
- `test_result=block` → 展示阻塞原因
- 失败原因选择后展开对应子选项面板
- 阻塞原因选择后展开对应子选项面板
- 失败原因/阻塞原因子选项中如果有"其他"，勾选后出现文本输入框
- `product_bug` 子选项是 BugID 输入（TagInput 风格）

### 4.2 保存逻辑

保存时构建 CRH 格式的 `test_result_detail` JSON 对象，调用 `PUT /api/failures/:id` 提交所有字段（`test_result` + `test_result_detail` + `handle_result` + `result_desc` + 兼容旧字段 `failure_type`/`process_status`）。

### 4.3 SmartTable 列展示

- `failure_type` 列：改为展示 `test_result` + `failed_reason` 组合（如 "自动化失败 · 自动化问题"）
- `process_status` 列：改为展示 `handle_result` 中文
- 新增 `result_desc` 列（备注，默认不显示，可选列）

### 4.4 标签颜色映射更新

CRH 枚举值的中文标签 + 颜色映射定义在前端常量文件中。

## 5. Skill 支持

### 5.1 `.claude/skills/crh-case-mark.md`

```
---
name: crh-case-mark
description: 对 CRH 平台用例进行标记分类（测试结果、失败原因、处理结果），并同步到 CRH
---

调用平台 API `/api/failures/:id` 更新失败用例分类，自动同步到 CRH。
支持：test_result / failed_reason / handle_result / result_desc。
```

### 5.2 使用方式

AI 助手通过 skill 调用此能力，例如：
- "把 pipeline X 下所有自动化问题的用例标记为 infrastructure"
- "将 case Y 标记为产品 bug，BugID 是 BUG-12345"

Skill 调用链：skill → `Service/export_service/crh/case_sync.js` → CRH PUT API

## 6. 数据库迁移

`database/migrations/` 新增迁移文件，ALTER TABLE `case_failure` 添加 5 个字段。

迁移不破坏现有数据：
- `test_result` 默认 `'auto_failed'`（因为现有记录都是失败用例）
- `handle_result` 默认 `'unhandle'`
- `test_result_detail` / `result_desc` 默认 NULL
- `case_duplicate_id` 默认 NULL

## 7. 涉及文件

| 文件 | 改动 |
|------|------|
| `database/migrations/xxx_add_crh_case_fields.sql` | 新增 5 个字段 |
| `Service/export_service/crh/case_sync.js` | 新建 — CRH 用例标记同步独立模块 |
| `Service/dfx_platform/pipeline.js` | syncBuilds 增加 CRH 标记回填；PUT /api/failures 增加新字段更新 |
| `Service/api_server/server.js` | 注册 crh_case_sync 路由（如需独立路由） |
| `Web_UI/pages/test-suite.js` | 分类模态框重构 + 列展示更新 + 选项常量 |
| `Web_UI/app.html` | 分类模态框 HTML 结构替换 |
| `Web_UI/pages/pipeline-detail.js` | 同步使用新模态框 |
| `Web_UI/common/api.js` | updateFailure 增加 test_result 等字段 |
| `.claude/skills/crh-case-mark.md` | 新建 — skill 定义 |

## 8. 实施顺序

1. 数据库迁移（新增字段）
2. 后端 `Service/export_service/crh/case_sync.js` 独立模块（CRH PUT/GET 封装）
3. 后端 `PUT /api/failures/:id` 扩展（支持新字段 + 异步调 CRH）
4. 后端 `syncBuilds` 扩展（回填 CRH 标记 + 保存 case_duplicate_id）
5. 后端 `GET /api/failures/crh-options`（枚举常量接口）
6. 前端分类模态框重构
7. 前端 SmartTable 列展示更新
8. Skill 定义文件
9. 集成测试 + 重启验证
