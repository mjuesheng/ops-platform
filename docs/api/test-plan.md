# 测试计划接口

> **页面说明（2026-12-16）**：测试计划页面现仅保留「整体表格」，页面名称改为 **DFX计划**（侧栏/标题/路由展示名同步更新；路由仍是 `#/test-plan` 以兼容旧链接）。旧「版本DFX测试计划 / 个人月度计划 / 周计划」三个页签及其前端脚本已下线；下方旧三表接口（`/api/test-plan/list|row|cell|card|...`、`/api/personal-plan/*`、`/api/weekly-plan/*`）与数据表暂保留以兼容历史数据与外部调用。页面数据使用「二、整体表格（Grid）」的 `/api/test-plan/grid`。

本文档记录 test_plan 模块（`Service/dfx_platform/test_plan.js`）的所有 API。

测试计划采用三表结构：
- `test_plan_row`：行表，年份 × 版本 × 测试类型 × 特性
- `test_plan_cell`：单元格表，行 × 月份 × 周序号（0=月计划，1~5=周）
- `test_plan_card`：卡片表，单元格内多卡片

乐观锁：`test_plan_row.version_lock`，每次修改单元格/行时 +1，更新需传入当前值校验。

### 年份（year）字段说明

- `test_plan_row.year` 字段（int, NOT NULL, DEFAULT 2026）独立标识行所属年份。
- 各年份数据独立存储：切换年份查看时，该年份从空数据开始，不影响其他年份。
- 历史年份的所有行/单元格/卡片数据均完整保留，可通过 `year` 过滤回查。
- 新增行时必须显式指定 `year`；查询、过滤、选项聚合均支持按 `year` 过滤。

---

## 一、行（Row）管理

### 1.1 获取所有行（含单元格和卡片）
```
GET /api/test-plan/list
```

**Query 参数**：
- `year`（可选）：年份过滤，int，如 `2026`；不传则返回所有年份的行
- `version`（可选）：版本号过滤
- `type`（可选）：测试类型过滤
- `feature`（可选）：特性名关键词（LIKE 模糊匹配）
- `months`（可选）：月份过滤，逗号分隔，如 `6,7,8`

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "year": 2026,
      "version": "HCI7.0.0",
      "type": "可靠性",
      "feature": "Epic1 HCI外置存储双活功能",
      "strategy": "可靠性基线测试+混沌故障测试...",
      "sort": 100,
      "version_lock": 0,
      "created_by": "22582",
      "updated_by": "22582",
      "create_time": "2026-07-07T10:00:00.000Z",
      "update_time": "2026-07-07T10:00:00.000Z",
      "cells": {
        "6": {
          "0": { "id": 1, "month": 6, "week_seq": 0, "placeholder": null, "cards": [] },
          "4": {
            "id": 5,
            "month": 6,
            "week_seq": 4,
            "placeholder": null,
            "cards": [
              {
                "id": 1,
                "seq": 0,
                "status": "neutral",
                "status_text": "·",
                "name": "方案/用例编写",
                "owner": null,
                "workload": null,
                "wrap": false
              }
            ]
          }
        }
      }
    }
  ]
}
```

**注意**：单次查询使用 IN(...) 批量拉取 cell 和 card，应用层按 row_id/cell_id 分组，避免 N+1 查询。

---

### 1.2 获取单行详情
```
GET /api/test-plan/row/:id
```

**响应**：行对象（含完整 cells 嵌套结构），不存在返回 404。

---

### 1.3 新增行
```
POST /api/test-plan/row
```

**请求体**：
```json
{
  "year": 2026,
  "version": "HCI7.0.0",
  "type": "可靠性",
  "feature": "新特性名称",
  "strategy": "测试策略描述（可选）",
  "sort": 100
}
```

**校验**：
- `year`（int, 必填，如 2026）、`version`、`type`、`feature` 必填，缺一返回 400
- 唯一约束 `(version, type, feature)` 冲突返回 400

**响应**：`{ "success": true, "id": 123 }`

---

### 1.4 修改行（带乐观锁校验）
```
PUT /api/test-plan/row/:id
```

**请求体**：
```json
{
  "year": 2026,
  "version": "HCI7.0.0",
  "type": "可靠性",
  "feature": "修改后的特性名称",
  "strategy": "修改后的策略",
  "sort": 90,
  "version_lock": 0
}
```

**校验**：
- `year`（int, 必填，如 2026）、`version`、`type`、`feature` 必填
- `version_lock` 必填，与数据库当前值不匹配返回 409
- 行不存在返回 404
- 唯一约束冲突返回 400

**响应**：`{ "success": true, "version_lock": 1 }`（version_lock 已 +1）

---

### 1.5 删除行（事务级联删 cell+card）
```
DELETE /api/test-plan/row/:id
```

**实现**：事务内删除 `test_plan_card`（JOIN cell） → `test_plan_cell` → `test_plan_row`。

**响应**：`{ "success": true }`，行不存在返回 404。

---

## 二、CSV 导出

### 2.1 导出测试计划 CSV
```
GET /api/test-plan/export
```

**Query 参数**：
- `year`（可选）：年份过滤，int，如 `2026`
- `version`（可选）：版本号过滤
- `type`（可选）：测试类型过滤
- `feature`（可选）：特性名关键词（LIKE 模糊匹配）
- `months`（可选）：月份过滤，逗号分隔，如 `6,7,8`；不传时按年份展示月份配置（fallback：2026 = 6~12，其他年 = 1~12）

**响应**：`text/csv; charset=utf-8`，带 UTF-8 BOM（防 Excel 乱码）和 `Content-Disposition: attachment`，文件名形如 `test-plan-2026-2026-07-09.csv`。

**CSV 列**：版本, 类型, 特性, 总体策略, 月份, 周序号, 状态, 事项描述, 责任人, 工作量, 进展, 备注

**扁平化规则**：
- 每行（特性）针对每个展示月份的每个周（含 `week_seq=0` 月计划）输出一条或多条 CSV 行
- 周序号列：`0` 显示为 `月计划`，`1~5` 显示为 `第1周` ~ `第5周`
- 状态列：`done`→`已完成` / `prog`→`进行中` / `block`→`阻塞` / `todo`→`待办`
- 单元格无卡片或 `placeholder='/'` → 输出一条事项字段全空的行
- 单元格有多张卡片 → 每张卡片输出一行
- 月份在该行无任何单元格数据 → 输出一条占位行（周序号 0，事项字段空）
- 字段含逗号/引号/换行 → CSV 标准转义（双引号包裹，内部双引号翻倍）

**实现**：复用 `fetchRowsWithCells` 拉取数据，应用层按 `行 → 月份 → 周序号 → 卡片` 维度扁平化。

---

## 三、单元格（Cell）批量保存

### 3.1 批量保存单元格卡片
```
PUT /api/test-plan/cell
```

**请求体**：
```json
{
  "row_id": 1,
  "version_lock": 0,
  "cells": {
    "6": {
      "0": {
        "placeholder": null,
        "cards": [
          { "status": "done", "status_text": "✓", "name": "事项描述", "owner": "@梁锦荣49275", "workload": 1.0, "wrap": false }
        ]
      },
      "4": {
        "placeholder": null,
        "cards": [
          { "status": "neutral", "status_text": "·", "name": "方案/用例编写", "owner": null, "workload": null, "wrap": false }
        ]
      }
    },
    "7": {
      "0": {
        "placeholder": "/",
        "cards": []
      }
    }
  }
}
```

**说明**：
- `cells` 以月份（6~12）为第一层 key，周序号（0=月计划, 1~5=周）为第二层 key
- `placeholder`：`"/"` 表示该单元格显示 "/"（不参与），`null` 表示正常显示卡片
- `cards`：卡片数组，每个卡片含 `status`/`status_text`/`name`/`owner`/`workload`/`wrap`
- `status` 枚举：`done`/`prog`/`block`/`todo`
- 事务内执行：校验乐观锁 → upsert cell → "先删后插"卡片 → version_lock+1

**校验**：
- `row_id`、`version_lock`、`cells` 必填
- 乐观锁不匹配返回 409
- 行不存在返回 404
- 卡片 `owner`、`workload` 必填，缺一返回 400
- 卡片字段非法（status 枚举、name 非空）返回 400
- 月份（1~12）、周序号（0~5）越界返回 400

**响应**：`{ "success": true, "version_lock": 1 }`

---

### 3.2 修改卡片进度（仅 status / status_text）

```
PUT /api/test-plan/card/:id
```

**用途**：周计划页"周计划"列上半区 DFX 卡片（来自 `buildWeekPlanFromDfx` 实时 JOIN）可在周计划页直接编辑进度，其它字段（name / owner / workload / version / type / wrap / remark）保持只读。此接口仅更新 `status` 和 `status_text` 两字段，不增 `version_lock`。

**路径参数**：
- `id`：卡片主键，int，必填

**请求体**：
```json
{
  "status": "prog",
  "status_text": "60%"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| status | string | 是 | 状态枚举：`done` / `prog` / `block` / `todo` / `neutral` |
| status_text | string | 否 | 进展文本。仅 `prog` 状态保留（通常为百分比，如 `60%`）；其他状态会被自动清空 |

**响应**：
```json
{
  "success": true,
  "status": "prog",
  "status_text": "60%"
}
```

**错误码**：
| HTTP | error | 场景 |
|------|-------|------|
| 400 | id 非法 | path 参数不是正整数 |
| 400 | status 必填 | 请求体未传 status |
| 400 | status 非法 | status 不在 5 个枚举值中 |
| 404 | 卡片不存在 | 按 id 查不到 test_plan_card |
| 500 | <错误信息> | 数据库或异常 |

**实现**：
- 跳过 `test_plan_row.version_lock`（进度编辑低风险）
- `done` / `block` / `todo` / `neutral`：`status_text` 强制清空
- `prog`：保留请求体 `status_text`（trim 后）

---

## 四、选项聚合

### 4.1 获取版本和类型列表
```
GET /api/test-plan/options
```

**Query 参数**：
- `year`（可选）：年份过滤，int，如 `2026`；不传则聚合所有年份

**响应**：
```json
{
  "versions": ["HCI6.11.6", "HCI7.0.0", "SCP6.12.1"],
  "types": ["可靠性", "性能", "稳定性", "大集群"]
}
```

**实现**：`SELECT DISTINCT version` 和 `SELECT DISTINCT type` 聚合查询（可按 `year` 过滤）。

---

## 五、导入 / 导出

### 5.1 下载导入模板
```
GET /api/test-plan/import-template
```

**说明**：返回 HTML 伪 xls 透视表模板（文件名 `test-plan-import-template.xls`），与页面展示表格格式一致：列含 `版本/类型/特性/总体策略` + 每月「月计划 + 第N周」，每月周数与周标签与前端 `computeWeeksOfMonth` 一致（按周一~周日、第1周为该月第一个完整周）。模板内附一条示例行说明卡片文本格式：`事项【责任人】工作量d [状态 进展] 备注:xxx`，单元格内多卡片用换行拼接。零依赖，Excel/WPS 可直接打开，保存后走前端「批量导入」的透视表 xls 解析回传。

**响应**：`Content-Type: application/vnd.ms-excel; charset=utf-8`，`Content-Disposition: attachment; filename="test-plan-import-template.xls"`。

### 5.2 导出透视表 Excel
```
GET /api/test-plan/export-xls?year=2026&version=&type=&feature=&months=6,7
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| year | int | 年份（可选） |
| version | string | 版本过滤（可选） |
| type | string | 类型过滤（可选） |
| feature | string | 特性过滤（可选） |
| months | string | 逗号分隔的月份列表，如 `6,7`（可选） |

**说明**：生成 HTML 伪 xls（带样式：表头底色/冻结/列宽/斑马纹/自动换行），透视表结构每月固定含"月计划(0)+第1-4周"，Excel/WPS 可直接打开。零依赖。

### 5.3 CSV 导入
```
POST /api/test-plan/import
```

**请求体**：
```json
{
  "year": 2026,
  "mode": "merge",
  "csv": "版本,类型,特性,...\nHCI7.0.0,稳定性,..."
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| year | int | 年份（可选，默认当前年） |
| mode | string | `replace`=先清空该年数据，默认 `merge`（按 `版本+类型+特性` upsert） |
| csv | string | CSV 内容（必填，至少表头+1 行） |

**说明**：CSV 列顺序：`版本,类型,特性,总体策略,月份,周序号,事项描述,责任人,工作量,状态/进展,备注`；事项/责任人/工时/状态进展/备注按 `\n` 拆成多张卡片；状态词前缀（已完成/进行中/阻塞/待办）会自动拆分为 `status` + `status_text`。错误行跳过并附在返回的 `errors` 中。

**响应**：`{ "success": true, "summary": { newRows, updatedRows, newCells, newCards, errors: 0 }, "errors": [] }`

### 5.4 透视表批量导入
```
POST /api/test-plan/import-pivot
```

**请求体**：
```json
{
  "year": 2026,
  "mode": "merge",
  "rows": [
    {
      "version": "HCI7.0.0", "type": "稳定性", "feature": "Epic1",
      "strategy": "...",
      "cells": { "6": { "0": [ { "status": "done", "status_text": "✓", "name": "xx", "owner": "@xx12345", "workload": 1, "remark": "" } ] } }
    }
  ]
}
```

**说明**：与 `import` 等价的批量结构化导入接口，前端可直接传透视 JSON 而无需 CSV 中转。`mode=replace` 先删除该年所有行再插入；`merge` 模式按 `版本+类型+特性` upsert。事务内执行，出错回滚。重复键冲突返回 400。

前端「批量导入测试计划」选择 xls 文件时即做格式校验并实时预览：结构错误（非透视 xls / 行数不足 / 未找到版本类型表头 / 无月份计划列）与行/卡片级错误（缺版本类型特性、卡片无法识别、缺责任人/工时、工时越界、状态非法、备注超长）会在预览上方逐条列出，有错误时禁用「确认导入」，全部通过才允许入库。响应 `errors` 数组承载未导入的非法卡片信息（`row` 为 null 表示由后端兜底跳过）。

**响应**：`{ "success": true, "summary": { newRows, updatedRows, newCells, newCards, errors: 0 }, "errors": [] }`

### 5.5 真实二进制 Excel(.xls/.xlsx) 导入
```
POST /api/test-plan/import-excel
Content-Type: multipart/form-data
字段: file (需为 .xls / .xlsx)
```

**说明**：支持导入用户用 Excel/WPS 编辑保存的**真实二进制** `.xls`（OLE2）`.xlsx`（zip）文件。后端用 `python3 scripts/xls2html.py`（xlrd 解析 .xls / openpyxl 解析 .xlsx）把表格转成与「下载模板」一致的 HTML 表格结构返回，前端复用 `tpParsePivotXls` 继续走原有透视表解析与校验流程，因此对用户而言 HTML 伪 xls 与真实二进制 Excel 都能导入。

转换规则：`版本/类型/特性/总体策略` 固定四列 + 每月（`月计划 + 第N周`）列宽由表头中 `N月` 合并范围推导；表头之外的说明横幅行、日期标签行会被自动折叠；月份连续、可含多个月。

**校验**：扩展名非 `.xls/.xlsx`、文件魔数非 OLE2(PK) 会返回明确错误提示（提示使用「下载模板」模板）；转换失败（表头缺失/无月份列/损坏文件）返回 `error` 文案。

**成功响应**：
```json
{ "code": 0, "data": { "html": "<html>...<table>...</table></html>", "months": [8, 9, 10, 11] } }
```
前端拿到 `data.html` 后复用原有 `tpParsePivotXls` + `tpValidatePivotData` 做预览和校验，再走 `/api/test-plan/import-pivot` 落库（本接口不落库）。

**错误响应**：`{ "code": 1, "msg": "..." }`（400：文件缺失/扩展名/非二进制/转换失败；500：转换脚本异常）。

---

## 六、种子数据（仅 Debug）

### 6.1 灌入种子数据
```
POST /api/test-plan/seed
```

**限制**：仅 debug 模式（`config.isDebugMode() === true`）可调用，生产环境返回 403。

**实现**：
- 数据源：`Service/dfx_platform/test_plan_seed.js`，7 行 HCI7.0.0 × 可靠性数据
- 事务内先清空三表（card → cell → row），再按顺序插入
- 允许重复执行（幂等）

**响应**：
```json
{
  "success": true,
  "rows": 7,
  "cells": 80,
  "cards": 50
}
```

---

## 七、年份展示月份配置

年份展示月份配置用于控制某个年份的测试计划在 UI 上展示哪些月份。配置存储在 `test_plan_year_config` 表中，按 `year` 唯一约束保存；未配置时按 fallback 规则返回默认月份。

### 表结构

`test_plan_year_config`：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | int | 主键，自增 |
| `year` | int | 年份，如 2026 |
| `months` | JSON | 展示月份列表，int 数组，元素范围 1~12，如 `[1, 6, 7, 8]` |
| `create_time` | datetime | 创建时间 |
| `update_time` | datetime | 更新时间 |

UNIQUE KEY `uk_year`：保证每个 `year` 只有一条配置记录。

---

### 7.1 获取年份展示月份配置
```
GET /api/test-plan/year-config?year=2026
```

**Query 参数**：
- `year`（必填）：年份，int，如 `2026`

**响应**：
```json
{
  "year": 2026,
  "months": [6, 7, 8, 9, 10, 11, 12]
}
```

**fallback 规则**（数据库无对应 `year` 配置时）：
- `year === 2026`：返回 `[6, 7, 8, 9, 10, 11, 12]`（6~12 月）
- 其他年份：返回 `[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]`（1~12 月）

---

### 7.2 保存或更新年份展示月份配置
```
PUT /api/test-plan/year-config
```

**请求体**：
```json
{
  "year": 2026,
  "months": [1, 6, 7, 8]
}
```

**字段**：
- `year`（必填，int）：年份，如 `2026`
- `months`（必填，int 数组）：展示月份列表，元素范围 1~12，长度 >= 1

**校验**：
- `year` 缺失返回 400
- `months` 非数组或长度为 0 返回 400
- 元素超出 1~12 返回 400

**实现**：upsert 逻辑，按 `uk_year` 唯一约束：存在则更新 `months` 和 `update_time`，不存在则插入新记录。

**响应**：`{ "success": true }`

---

## 字段说明

### 卡片字段

| 字段 | 类型 | 说明 | 是否必填 |
|------|------|------|----------|
| `status` | string | 卡片状态枚举（见下表） | 必填 |
| `status_text` | string | 状态展示文本，如 `✓`、`·` | 必填 |
| `name` | string | 事项名称，非空 | 必填 |
| `owner` | string | 责任人标记，格式 `@姓名+工号`，如 `@梁锦荣49275` | 必填 |
| `workload` | number | 工作量人天数，范围 0~999.9，支持 0.5 半天粒度，如 `1.0` | 必填 |
| `wrap` | boolean | 是否换行展示 | 必填 |
| `remark` | string | 备注（周计划编辑器中"备注"字段），最长 500 字符，可空 | 可选 |

### 卡片 status 枚举

| status | 含义 | 典型 status_text |
|--------|------|-------------------|
| `done` | 完成 | `✓` |
| `prog` | 进行中 | `◐ 50%` |
| `block` | 阻塞 | `✗` |
| `todo` | 待办 | `R1 测试左移` |

**说明**：`neutral` 已从枚举中移除，不再允许新建/编辑。历史遗留的 `neutral` 卡片仍可渲染展示（前端保留兼容 CSS），但无法通过 PUT 接口保存为 `neutral`（返回 400）。

### 单元格 placeholder

- `null`：正常显示卡片
- `"/"`：显示 "/"，表示该单元格不参与（如 Epic7 本地化特性在可靠性月份中显示 "/"）

### 行（row）字段

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | int | 行 ID |
| `year` | int | 年份，如 2026，独立存储，各年数据互不影响 |
| `version` | string | 版本号 |
| `type` | string | 测试类型 |
| `feature` | string | 特性名称 |
| `strategy` | string | 测试策略 |
| `sort` | int | 排序权重 |
| `version_lock` | int | 乐观锁版本号 |
| `cells` | object | 单元格嵌套结构（月份→周序号→cell） |

---

## 二、整体表格（Grid）

页面「测试计划 → 整体表格」页签使用独立表 `test_plan_grid`（产品 × 年份 × sheet_key 一行），
与上面的 `test_plan_row/cell/card` 三表互不影响；产品维度沿用 `req.productCode`（`platformProducts.scope` 注入）。

### 2.1 读取整体表格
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

### 2.2 保存整体表格（整份覆盖）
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

---

更新时间：2026-12-16
