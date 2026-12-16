# 个人月度计划接口

本文档记录 personal_plan 模块（`Service/dfx_platform/personal_plan.js`）的所有 API。

个人月度计划用于在测试计划页的"个人月度计划{年份}" sheet 中管理 16 个测试人员每月的计划正文。
共用 `test_plan_year_config` 表的年度月份配置；人员列表来自团队唯一来源 `config/team.yaml`（`loadPersonalPlanConfig` 由 `team.team` 派生为 `personnel`）。

表结构：
- `personal_plan_row`：行表，年份 × 人员工号（一行一人一年）
- `personal_plan_cell`：单元格表，行 × 月份
  - `okr_content`：OKR 事项正文（可编辑，单行文本，多个事项之间以空格分隔，≤ 16000 字符）
  - `version_content`：保留列，本期不写入；版本事项由后端实时 JOIN `test_plan_card` 注入 `version_items` 字段（只读）

乐观锁：`personal_plan_row.version_lock`，每次保存单元格 +1，更新需传入当前值校验。

---

## 一、人员与模板

### 1.1 获取人员列表与模板
```
GET /api/personal-plan/personnel
```

**响应**：
```json
{
  "data": [
    { "code": "00000", "name": "sample-user" },
    { "code": "63369", "name": "程祖钊" }
  ],
  "content_template": "1、OKR事项：事项1： 事项2：\n"
}
```

人员列表顺序与 `config/team.yaml` 中 `team` 字段一致（`loadPersonalPlanConfig` 派生为 `personnel`）。

---

## 二、计划查询

### 2.1 获取年度计划列表
```
GET /api/personal-plan/list
```

**Query 参数**：
- `year`（可选）：年份，int，默认当前年
- `months`（可选）：月份过滤，逗号分隔，如 `6,7,8`

**行为**：
- 自动补齐配置中所有人员的 row（缺失才建），保证人员列永远完整
- 返回 16 行 × 可见月份的 cells（缺失 cell 返回空 okr_content）
- `version_items` 由后端实时 JOIN `test_plan_card` 按 owner 工号汇总，只读、不可编辑

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "year": 2026,
      "person_code": "00000",
      "person_name": "sample-user",
      "sort": 120,
      "version_lock": 0,
      "created_by": "00000",
      "updated_by": null,
      "create_time": "2026-07-17T10:00:00.000Z",
      "update_time": "2026-07-17T10:00:00.000Z",
      "cells": {
        "1": {
          "id": 10,
          "month": 1,
          "okr_content": "1、OKR事项：事项1：xxx 事项2：yyy",
          "version_items": [
            { "version": "HCI6.11.1", "type": "可靠性", "name": "可靠性测试", "workload": 5, "status": "prog", "status_text": "60%", "card_ids": [101] }
          ],
          "updated_by": "00000",
          "update_time": "..."
        },
        "2": { "id": 11, "month": 2, "okr_content": "", "version_items": [], "updated_by": null, "update_time": null }
      }
    }
  ]
}
```

---

## 三、单元格保存

### 3.1 批量保存单元格（按行）
```
PUT /api/personal-plan/cell
```

**Body**：
```json
{
  "row_id": 1,
  "version_lock": 0,
  "cells": {
    "1": { "okr_content": "1、OKR事项：事项1：xxx 事项2：yyy" },
    "2": { "okr_content": "" }
  }
}
```

**校验**：
- `row_id` 必填，整数
- `version_lock` 必填，与数据库当前值一致（乐观锁）
- 月份必须 1~12
- 单个 okr_content 长度 ≤ 16000 字符
- `version_content`、`version_items` 字段被忽略，不允许通过此接口写入

**响应**：
```json
{ "success": true, "version_lock": 1 }
```

**错误**：
- 404：行不存在
- 409：数据已被他人修改（VERSION_CONFLICT），前端应刷新后重试

---

## 四、导出

### 4.1 导出 CSV
```
GET /api/personal-plan/export?year=2026&months=6,7
```

**响应**：`text/csv; charset=utf-8`（带 BOM），UTF-8
- 列：人员 | 月份 | OKR事项 | 版本事项（多行以 `\n` 连接，每条一行：`版本 · 类型 · 事项 · {workload}人天 · 状态`）
- 每行（人员 × 月份）输出一条记录；`版本事项` 列由后端实时 JOIN `test_plan_card` 汇总，无数据时为空字符串

### 4.2 导出 XLS（HTML 伪 xls）
```
GET /api/personal-plan/export-xls?year=2026&months=6,7
```

**响应**：`application/vnd.ms-excel`，Excel/WPS 可直接打开
- 行=人员，列=月份，单元格内上半部分为 `okr_content` 文本，下半部分为 `version_items` 汇总（每条一行：`版本 · 类型 · 事项 · 人天 · 状态`），无版本事项时显示"暂无版本事项"

---

## 五、导入

### 5.1 下载导入模板
```
GET /api/personal-plan/import-template
```

返回固定示例 CSV，列：人员 姓名(工号) | 月份 | OKR事项（3 列模板，不包含版本事项）。

> 若 CSV 含"版本事项"列，导入时忽略该列、只写 `okr_content`。

### 5.2 批量导入 CSV
```
POST /api/personal-plan/import
```

**Body**：
```json
{
  "year": 2026,
  "mode": "merge",
  "csv": "人员,月份,OKR事项\nsample-user(00000),1,1、OKR事项：事项1：xxx 事项2：yyy"
}
```

**表头识别**：
- 必填列：`人员`、`月份`、`OKR事项`（兼容旧表头 `月度计划内容`，按此列写入 `okr_content`）
- 可选列：`版本事项`（导入时忽略，版本事项由 DFX 实时 JOIN 注入，不可写入）

**模式**：
- `merge`（默认）：按人员 + 月份 upsert，已有 `okr_content` 被覆盖
- `replace`：先删除该年份所有 personal_plan_row（级联 cell），再导入

**人员识别**：支持 `姓名(工号)` / `工号` / `姓名` 三种格式（优先匹配配置中人员）

**响应**：
```json
{
  "success": true,
  "summary": { "newRows": 1, "updatedCells": 5, "errors": 0 },
  "errors": []
}
```

---

## 六、年度月份配置

个人月度计划共用 test-plan 的年度月份配置接口：

- `GET /api/test-plan/year-config?year=2026` — 获取可见月份
- `PUT /api/test-plan/year-config` — 修改可见月份

详见 `test-plan.md`。两 sheet 共用同一份年度配置。
