# DFX计划（整体表格）接口

> 页面说明（2026-12-16）：测试计划页面只保留「整体表格」，页面名称改为 **DFX计划**（侧栏/标题/路由展示名同步更新；路由仍为 `#/test-plan` 以兼容旧链接）。旧「版本DFX测试计划 / 个人月度计划 / 周计划」页签及后端旧模块（`test_plan.js`、`personal_plan.js`、`weekly_plan.js`）与对应接口已删除；旧数据库表（`test_plan_row/cell/card`、`test_plan_year_config`、`personal_plan_*`、`weekly_plan_*`）已由迁移 `20261216_125500_drop_old_test_plan_tables.sql` 清理（清理前数据已 mysqldump 备份）。旧迁移文件保留作为历史记录。

本文档记录 DFX计划整体表格接口（`Service/dfx_platform/test_plan_grid.js`）。

## 一、整体表格（Grid）

页面「DFX计划」使用独立表 `test_plan_grid`（产品 × 年份 × sheet_key 一行），产品维度沿用 `req.productCode`（`platformProducts.scope` 注入）。

### 1. 读取整体表格
```
GET /api/test-plan/grid?year=2026
```
**Query 参数**：`year` 必填，2000~2100 的整数。

**响应**（未保存过时 `grid` 为 `null`）：
```json
{
  "success": true,
  "year": 2026,
  "grid": {
    "version": 1,
    "columns": [{ "label": "专项", "width": 96 }],
    "rowCount": 6,
    "cells": { "0:0": "性能专项" },
    "merges": [{ "r1": 0, "c1": 0, "r2": 1, "c2": 1 }]
  },
  "corrupt": false,
  "updated_at": "2026-12-16T10:47:16.000Z",
  "updated_by": "52253"
}
```
- 已保存内容损坏（JSON 非法）时返回 `grid: null` 且 `corrupt: true`，不抛错。
- `year` 非法返回 400 `{ "success": false, "error": "INVALID_YEAR", "detail": "..." }`。
- 读取失败返回 500 `{ "success": false, "error": "GRID_READ_FAILED", "detail": "..." }`。

### 2. 保存整体表格（整份覆盖）
```
PUT /api/test-plan/grid
```
**请求体**：
```json
{ "year": 2026, "grid": { "version": 1, "columns": [...], "rowCount": 6, "cells": {...}, "merges": [...] } }
```
- 服务端规范化后写入/更新；`columns` 非空且不超过 50 列，`rowCount` 为 1~500 的整数，
  `cells` 值为字符串（最长 5000 字符），`merges` 不超过 2000 个且矩形不重叠、不越界。
- `merges` 坐标为闭区间（`r1/c1/r2/c2`，`r1<=r2`、`c1<=c2`，面积 >= 2）；被覆盖单元格不保存内容，
  内容只存左上角锚点（`cells` 键为 `"r:c"`）。
- 成功响应：`{ "success": true, "year": 2026, "updated_at": "...", "updated_by": "52253", "grid": {...规范化后的文档} }`。
- 校验失败返回 400 `{ "success": false, "error": "INVALID_GRID", "detail": "..." }`；写入失败返回 500 `GRID_WRITE_FAILED`。

### 3. 表结构 `test_plan_grid`
| 字段 | 说明 |
|------|------|
| `product_code` | 产品编码（hci/scp/acg），与 `platformProducts.scope` 一致 |
| `year` | 计划年份（2000~2100 整数） |
| `sheet_key` | 页签标识，整体表格固定 `overall` |
| `content` | 整体表格 JSON 文档（`columns/rowCount/cells/merges`） |
| `created_by` / `updated_by` | 创建/更新人工号 |
| `create_time` / `update_time` | 创建/更新时间 |

唯一键：`(product_code, year, sheet_key)`。

---

更新时间：2026-12-16
