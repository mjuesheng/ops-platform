# 周计划 API（weekly-plan）

测试计划页面"周计划"sheet 的后端接口。

## 数据模型

**weekly_plan_row**：周计划行表，年 × 周起始日期 × 人员（一行一人一周）
- `year`：周起始日期所在年
- `week_start_date`：本周起始日期（周一），格式 `YYYY-MM-DD`
- `person_code` / `person_name`：人员工号/姓名（共用 `config/team.yaml` 的人员列表）
- `month`：周起始日期所在月（1~12），用于按月过滤
- `version_lock`：乐观锁版本号
- `week_plan_content`：本周总计划（人工输入）

**weekly_plan_cell**：日单元格表，行 × 日（1~7）
- `row_id`：关联 `weekly_plan_row.id`
- `day_of_week`：1=周一 ... 7=周日
- `day_plan`：当日计划/进展（人工输入；当 cards 非空时由 cards 名称拼接派生，向后兼容字段）
- `cards`：当日计划/进展结构化卡片数组（JSON），元素结构 `{ status, status_text, name, owner, workload, remark }`，与 `test_plan_card` 字段对齐；为空时回退到 `day_plan`

**weekly_plan_issue**：缺陷单条目表，行 × 日 × 条目
- `issue_no`：缺陷单号（必填）
- `version`：版本号（可选，人工文本输入）
- `severity`：严重程度（P1/P2/P3/P4）
- `department`：开发部门（VT/VN/VS/LMT/SCP/云中台/其他）

**周跨月规则**：周起始日期（周一）落在哪个月，该周即属该月。
例如 2026-07-29~08-04 的起始日 07-29 在 7 月，该周属于 7 月。

**月度计划列**：表格2 的"月度计划"列由后端在 `list` 接口中实时 JOIN
`personal_plan_cell.okr_content`（按 `week_start_date` 所在月对应的人员 row）注入，
**只读不入此表**。

## 接口列表

### GET /api/weekly-plan/personnel

获取人员列表 + 严重程度/部门枚举。

**响应**：
```json
{
  "data": [
    { "code": "63369", "name": "程祖钊" }
  ],
  "severities": ["P1", "P2", "P3", "P4"],
  "departments": ["VT", "VN", "VS", "LMT", "SCP", "云中台", "其他"]
}
```

### GET /api/weekly-plan/weeks?year=2026&month=7

列出某年某月的所有周（按周起始日期归属月规则）。

**响应**：
```json
{
  "data": [
    { "weekStart": "2026-07-06", "weekEnd": "2026-07-12", "label": "0706-0712" }
  ],
  "current_week_start": "2026-07-07",
  "day_names": { "1": "周一", "2": "周二", ... "7": "周日" }
}
```

**错误**：
- `400 { error: "year/month 参数非法" }`

### GET /api/weekly-plan/list?weekStart=2026-07-07

查询指定周的所有人员数据。自动补齐缺失人员行（按 `config/team.yaml`），
注入月度计划列（`month_plan_content`，只读）、DFX 周计划列（`dfx_week_plan_content`，只读）。

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "year": 2026,
      "week_start_date": "2026-07-06",
      "person_code": "63369",
      "person_name": "程祖钊",
      "month": 7,
      "version_lock": 0,
      "week_plan_content": "",
      "month_plan_content": "OKR事项：...",
      "dfx_week_plan_content": [
        { "version": "HCI7.0.0", "type": "稳定性", "name": "xxx", "owner": "@sample-user00000", "workload": 1.5, "status": "prog", "status_text": "R1 测试左移" },
        { "version": "HCI7.0.0", "type": "性能", "name": "yyy", "owner": "@sample-user00000", "workload": 2, "status": "prog", "status_text": "◐ 50%" }
      ],
      "cells": {
        "1": { "day_of_week": 1, "day_plan": "周一计划", "cards": [
          { "status": "prog", "status_text": "◐ 60%", "name": "完成 SRM 容灾测试方案", "owner": "@郝伟59032", "workload": 5, "remark": "" }
        ] },
        "2": { "day_of_week": 2, "day_plan": "", "cards": [] },
        ... "7": { "day_of_week": 7, "day_plan": "", "cards": [] }
      },
      "issues": {
        "1": [
          { "id": 10, "issue_no": "BUG-001", "version": "V1.2", "severity": "P1", "department": "VT", "sort": 10 }
        ],
        "2": [], ... "7": []
      }
    }
  ]
}
```

**错误**：
- `400 { error: "weekStart 参数必填 (YYYY-MM-DD)" }`
- `400 { error: "weekStart 格式非法" }`

### PUT /api/weekly-plan/cell

批量保存单元格（周计划 + 7 天计划），乐观锁 `version_lock` +1 成功后返回新版本号。

**请求体**：
```json
{
  "row_id": 1,
  "version_lock": 0,
  "week_plan_content": "本周总计划（可选，仅当传入时更新）",
  "cells": {
    "1": { "day_plan": "周一计划", "cards": [
      { "status": "prog", "status_text": "◐ 60%", "name": "完成 SRM 容灾测试方案", "owner": "@郝伟59032", "workload": 5, "remark": "" }
    ] },
    "3": { "day_plan": "", "cards": [] }
  }
}
```

**响应**：
```json
{ "success": true, "version_lock": 1 }
```

**错误**：
- `400 { error: "row_id 必填" }`
- `400 { error: "version_lock 必填" }`
- `400 { error: "星期非法: 8" }`
- `400 { error: "1日计划超过 16000 字符" }`
- `400 { error: "1日 cards 必须为数组" }`
- `400 { error: "1日 cards 超过 16000 字符" }`
- `404 { error: "行不存在" }`
- `409 { error: "数据已被他人修改，请刷新后重试" }`

### POST /api/weekly-plan/issue

新增一条缺陷单。

**请求体**：
```json
{
  "row_id": 1,
  "day_of_week": 1,
  "issue_no": "BUG-001",
  "version": "V1.2",
  "severity": "P1",
  "department": "VT"
}
```

**响应**：
```json
{ "success": true, "id": 10 }
```

**错误**：
- `400 { error: "row_id 必填" }`
- `400 { error: "缺陷单号必填" }`
- `400 { error: "day_of_week 必须 1~7" }`
- `404 { error: "行不存在" }`

**说明**：
- `severity` 非法时默认 `P3`
- `department` 非法时默认 `其他`

### PUT /api/weekly-plan/issue/:id

修改缺陷单字段（部分更新）。

**请求体**（任一字段可选）：
```json
{ "issue_no": "BUG-001-NEW", "version": "V1.3", "severity": "P2", "department": "云中台" }
```

**响应**：
```json
{ "success": true }
```

**错误**：
- `400 { error: "id 非法" }`
- `400 { error: "缺陷单号不能为空" }`（当 `issue_no` 传入空字符串时）
- `400 { error: "severity 非法" }`
- `400 { error: "department 非法" }`
- `404 { error: "缺陷单不存在" }`

### DELETE /api/weekly-plan/issue/:id

删除一条缺陷单。

**响应**：
```json
{ "success": true }
```

**错误**：
- `400 { error: "id 非法" }`
- `404 { error: "缺陷单不存在" }`

### GET /api/weekly-plan/export?weekStart=2026-07-07

导出 CSV。每行 = 人员 × 日 × 缺陷单（无缺陷单时也输出一行空缺陷单）。

**响应**：`Content-Type: text/csv; charset=utf-8`，文件名 `weekly-plan-YYYY-MM-DD.csv`，含 BOM。

**错误**：
- `400 { error: "weekStart 参数必填" }`
- `400 { error: "weekStart 格式非法" }`

### GET /api/weekly-plan/export-xls?weekStart=2026-07-07

导出 XLS（HTML 伪 xls，两个表格分开）。包含：
- 表格1 缺陷单：人员 × 7 天
- 表格2 今日计划：人员 × 月度计划 × 周计划 × 7 天

**响应**：`Content-Type: application/vnd.ms-excel; charset=utf-8`，文件名 `weekly-plan-YYYY-MM-DD.xls`。

**错误**：
- `400 { error: "weekStart 参数必填" }`
- `400 { error: "weekStart 格式非法" }`

## 与其它 sheet 的关系

| 项 | 关系 |
|----|------|
| 人员列表 | 与 personal sheet 共用 `config/team.yaml` |
| 表格2 月度计划列 | 只读，从 `personal_plan_cell.okr_content` 实时 JOIN（按 `week_start_date` 所在月） |
| 表格2 周计划列 | 上下两区：上半区只读 DFX 第N周计划（按 `(year, month, week_seq)` 与 `card.owner` 工号匹配聚合，返回 array of cards，前端用 `plan-card` 卡片样式渲染）；下半区人工输入存 `weekly_plan_row.week_plan_content` |
| 表格2 7 天计划列 | 人工输入，存 `weekly_plan_cell.cards`（结构化卡片数组）+ `weekly_plan_cell.day_plan`（cards 名称派生文本，向后兼容）；前端按 `plan-card` 卡片样式渲染（参考月计划"第N周"列），cards 为空时回退到 `day_plan` 文本 |
| 表格1 缺陷单 | 人工录入，存 `weekly_plan_issue` |

## 测试

```bash
npx jest tests/api/weekly_plan.test.js
```
