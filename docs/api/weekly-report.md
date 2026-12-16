# 周报与日报扩展接口

本文档记录周报生成模块和日报扩展接口。

---

## 一、日报扩展接口（daily_report.js）

### 1.1 TD 筛选选项
```
GET /api/daily-report/td-filter-options
```

**参数**：无

**响应**：
```json
{
  "success": true,
  "options": {
    "versions": ["HCI6.11.6", "HCI6.12.0"],
    "creators": ["张三", "李四"],
    "statuses": ["new", "open", "fixed"],
    "severities": ["P1", "P2", "P3", "P4"]
  }
}
```

### 1.2 TD 数据拉取（增强）
```
GET /api/daily-report/td-fetch?startDate=YYYY-MM-DD
```

**新增参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| version | string | 版本名称过滤 |
| severity | string | 严重程度过滤（P1-P4，自动映射为 severity1-4） |
| status | string | 状态名称过滤 |
| creator | string | 创建人姓名过滤 |
| keyword | string | 标题关键词模糊匹配 |

原有 `startDate` 和 `productId` 参数不变。

### 1.3 HTML 截图
```
POST /api/daily-report/screenshot
```

**Body**：
```json
{
  "html": "<html>...</html>",
  "title": "报表截图名称"
}
```

**响应**：
```json
{
  "success": true,
  "reportId": "1717935600000_a1b2c3d4",
  "filename": "1717935600000_a1b2c3d4.png",
  "url": "/reports/1717935600000_a1b2c3d4.png"
}
```

---

## 二、周报生成接口（weekly_report.js）

### 2.1 获取模板列表
```
GET /api/weekly-report/templates
```

**响应**：
```json
{
  "success": true,
  "templates": [
    { "name": "周报模版", "filename": "周报模版.docx", "isDefault": true }
  ],
  "default": "周报模版.docx"
}
```

### 2.2 上传模板
```
POST /api/weekly-report/template-upload
```

**Content-Type**: `multipart/form-data`

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| template | file | .docx 模板文件（最大 10MB） |

**响应**：
```json
{
  "success": true,
  "filename": "周报模版.docx",
  "name": "周报模版"
}
```

### 2.3 生成周报 HTML 预览
```
POST /api/weekly-report/preview
```

**Body**：
```json
{
  "template_name": "周报模版.docx",
  "startDate": "2026-06-03",
  "versions": ["HCI6.11.6", "HCI6.12.0"]
}
```

**说明**：自动从 TD 拉取问题数据按版本分组填入，自动从 TD 平台截取趋势图，返回完整 HTML 文档（带 `contenteditable` 可编辑区域）。`template_name` 为可选，不传时使用默认模板；传入时会验证模板文件是否存在。

**响应**：
```json
{
  "success": true,
  "html": "<!DOCTYPE html>...",
  "versions": ["HCI6.11.6", "HCI6.12.0"]
}
```

### 2.4 TD 趋势截图
```
POST /api/weekly-report/td-screenshot
```

**Body**：
```json
{
  "version": "HCI6.11.6",
  "startDate": "2026-06-03"
}
```

**说明**：用 Playwright 打开 TD 平台问题列表页面，按版本和日期筛选后截图。

**响应**：
```json
{
  "success": true,
  "url": "/reports/td_trend_HCI6_11_6_xxx.png",
  "filename": "td_trend_HCI6_11_6_xxx.png"
}
```

### 2.5 周报截图保存
```
POST /api/weekly-report/screenshot
```

**Body**：
```json
{
  "html": "<html>...</html>",
  "title": "周报截图"
}
```

**响应**：
```json
{
  "success": true,
  "reportId": "1717935600000_a1b2c3d4",
  "filename": "1717935600000_a1b2c3d4.png",
  "url": "/reports/1717935600000_a1b2c3d4.png"
}
```

### 2.6 获取模板字段结构
```
GET /api/weekly-report/template-fields
```

**响应**：返回模板字段结构（版本卡片格式），兼容旧接口。

---

## 三、周报 V2 接口（Service/dfx_platform/report/weekly.js）

> 路径前缀 `/api/report/weekly/*`，是新版本周报模块，支持配置化模板、TD session、邮件发送、历史记录。

### 3.1 获取周报模板配置
```
GET /api/report/weekly/config
```

**说明**：从 `config` 表 `weekly_report_template` 键读取整份周报配置（含 versions/email/td_filter 等）。无记录时返回默认配置。

**响应**：
```json
{
  "success": true,
  "config": {
    "versions": [{ "name": "", "priority": "", "summary_template": "...", "td_filter": { "start_date_offset_days": -7 }, "testing_items": [], "blocking_points": [], "risk_points": [] }],
    "email": { "sender_name": "DFX测试组", "to": [], "cc": [], "subject_template": "DFX测试周报 {week_range}" }
  }
}
```

### 3.2 保存周报模板配置
```
POST /api/report/weekly/config
```

**请求体**：`{ "config": { "versions": [...], "email": {...} } }` —— 完整配置对象，必填 `versions`。

### 3.3 获取 TD Session 配置
```
GET /api/report/weekly/td-config
```

**说明**：读取 `config/td_session.json`（cookie 与默认过滤项），供前端展示当前 TD 登录态。

### 3.4 保存 TD Session 配置
```
POST /api/report/weekly/td-config
```

**请求体**：`{ "config": { "cookie": {...}, "default_filters": {...} } }` —— 写入 `config/td_session.json`。

### 3.5 列出可用模板
```
GET /api/report/weekly/templates
```

**说明**：扫描 `template_dir`（默认 `/var/dfx-ops-console/weekly-templates`）下的 `.docx` 文件并标记默认模板。

**响应**：
```json
{ "success": true, "templates": [{ "name": "周报模版", "filename": "周报模版.docx", "isDefault": true }], "default": "周报模版.docx" }
```

### 3.6 上传新模板
```
POST /api/report/weekly/template-upload
```

**Content-Type**: `multipart/form-data`，字段名 `template`，仅允许 `.docx`，最大 10MB。

**响应**：`{ "success": true, "filename": "...", "name": "..." }`

### 3.7 生成周报 HTML 预览
```
POST /api/report/weekly/preview
```

**请求体**：`{ "startDate": "2026-07-21", "versions": ["HCI6.12.0"] }`

`versions` 可选；不传则使用配置中的全部版本。

**说明**：从 TD 拉取问题数据按版本填入模板，并调用 TD 趋势截图接口。返回完整 HTML（含 `contenteditable` 可编辑区域）。

**响应**：`{ "success": true, "html": "...", "versions": ["HCI6.12.0"] }`

### 3.8 生成周报并发送邮件
```
POST /api/report/weekly/generate-and-send
```

**请求体**：
```json
{ "startDate": "2026-07-21", "versions": ["HCI6.12.0"], "editedHtml": "<html>...</html>" }
```

`editedHtml` 可选：传入则直接用该 HTML 发送；不传则按 `startDate`+`versions` 现场生成。

**说明**：使用 `config.email` 中的 `to/cc/subject_template` 发送邮件，并把 HTML 存档到 `report_info` 表（`source='weekly_report'`）。

### 3.9 获取周报历史记录
```
GET /api/report/weekly/history
```

**说明**：返回最近 50 条 `source='weekly_report'` 的历史记录。

**响应**：
```json
{ "success": true, "history": [{ "id": 1, "report_id": "...", "filename": "...", "name": "...", "source": "weekly_report", "file_size": 12345, "content_type": "text/html", "create_time": "..." }] }
```

### 3.10 TD 趋势截图
```
POST /api/report/weekly/td-screenshot
```

**请求体**：`{ "version": "HCI6.12.0", "startDate": "2026-07-21" }`（均必填，需先配置 TD session）。

**说明**：用 Playwright 打开 TD 问题列表页（按 version+startDate 筛选）截图，保存到 `report_dir`。

**响应**：`{ "success": true, "url": "/reports/td_trend_...png", "filename": "..." }`

### 3.11 HTML 截图保存
```
POST /api/report/weekly/screenshot
```

**请求体**：`{ "html": "<html>...</html>", "title": "周报截图" }`

**说明**：用 Playwright 把传入的 HTML 渲染为整页 PNG，写入 `report_dir`，并在 `report_info` 表插入一条 `source='weekly_screenshot'` 记录。

**响应**：`{ "success": true, "reportId": "...", "filename": "...", "url": "/reports/..." }`

### 3.12 获取模板字段结构
```
GET /api/report/weekly/template-fields
```

**说明**：返回周报模板字段结构（含 `versions` 和 `common`），用于前端表单渲染，兼容旧接口。

**响应**：`{ "success": true, "fields": { "versions": [{ "name": "", "priority": "", ... }], "common": { "executePlans": "", "executingItems": [] } } }`
