# 日报接口

本文档记录 daily_report 模块（`Service/dfx_platform/daily_report.js`）的 API。

---

## 一、日报模板 CRUD

### 1.1 获取所有模板列表
```
GET /api/daily-report/templates
```

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "name": "HCI稳定性测试日报",
      "type": "timer",
      "start_date": "2026-06-01",
      "envs": ["198.51.100.51", "198.51.100.63"],
      "td_keyword": "稳定性",
      "td_version": "HCI6.12.0",
      "td_creators": ["zhangsan", "lisi"],
      "td_product_name": "HCI",
      "email_enabled": 1,
      "email_time": "09:00",
      "email_subject": "{产品}{版本}版本稳定性运行日报（{日期}，计时第{天数}天）",
      "email_to": "user12@example.com;user13@example.com",
      "email_cc": "user14@example.com",
      "non_timer_envs": null,
      "created_by": "admin",
      "create_time": "2026-06-09T10:00:00.000Z",
      "update_time": "2026-06-09T10:00:00.000Z"
    }
  ]
}
```

---

### 1.2 获取单个模板详情
```
GET /api/daily-report/templates/:id
```

**响应**：同上结构，含 `html_template` 字段

---

### 1.3 创建模板
```
POST /api/daily-report/templates
```

**请求体**：
```json
{
  "name": "HCI稳定性测试日报",
  "type": "timer",
  "start_date": "2026-06-01",
  "envs": ["198.51.100.51", "198.51.100.63"],
  "td_keyword": "稳定性",
  "td_version": "HCI6.12.0",
  "td_creators": ["zhangsan", "lisi"],
  "td_product_name": "HCI",
  "email_enabled": 1,
  "email_time": "09:00",
  "email_subject": "{产品}{版本}版本稳定性运行日报（{日期}，计时第{天数}天）",
  "email_to": "user12@example.com;user13@example.com",
  "email_cc": "user14@example.com",
  "html_template": "<div>{{变量}}</div>",
  "created_by": "admin"
}
```

**字段说明**：
| 字段 | 类型 | 说明 |
|------|------|------|
| name | string | 必填，模板名称 |
| type | enum | `timer`（计时日报，默认）或 `non_timer`（非计时日报） |
| start_date | string | 计时开始日期（YYYY-MM-DD），仅 timer 类型 |
| envs | string[] | 默认环境IP列表，仅 timer 类型 |
| td_keyword | string | TD搜索关键词 |
| td_version | string | TD版本过滤（如 HCI6.12.0） |
| td_creators | string[] | TD创建人列表 |
| td_product_name | string | TD产品名称（映射到 product_id，如 HCI→10290） |
| non_timer_envs | string[] | 非计时日报展示的环境IP列表，仅 non_timer 类型 |
| email_enabled | number | 1=自动发邮件，0=不自动发 |
| email_time | string | 每天发送时间（HH:mm） |
| email_subject | string | 邮件标题模板（支持 {产品}{版本}{日期}{天数} 变量） |
| email_to | string | 收件人（分号分隔） |
| email_cc | string | 抄送人（分号分隔） |
| html_template | string | HTML模板字符串（含 {{变量}} 占位符） |

**响应**：`{ success: true, id: 1 }`

---

### 1.4 更新模板
```
PUT /api/daily-report/templates/:id
```

**请求体**：同创建，所有字段可选

**响应**：`{ success: true }`

---

### 1.5 删除模板
```
DELETE /api/daily-report/templates/:id
```

**响应**：`{ success: true }`

---

## 二、TD 数据拉取

### 2.1 拉取 TD 缺陷数据
```
GET /api/daily-report/td-fetch?startDate=YYYY-MM-DD&keyword=...&version=...&creators=...&productName=...
```

**参数**：
| 参数 | 说明 | 优先级 |
|------|------|--------|
| keyword | TD搜索关键词 | 传入参数 > 模板配置 > td_session.json default_filters |
| version | TD版本过滤 | 同上 |
| creators | TD创建人（逗号分隔） | 同上 |
| productName | TD产品名称（映射到 product_id） | 同上 |
| templateId | 模板ID（加载默认配置） | - |
| startDate | 搜索开始日期 | 必填 |

**响应**：`{ data: [...], summary: { total, p0, p1, p2, p3 } }`

---

## 三、日报生成

### 3.1 生成日报
```
POST /api/daily-report/generate
```

**请求体**：
```json
{
  "templateId": 1,
  "type": "timer",
  "envs": ["198.51.100.51"],
  "startDate": "2026-06-01",
  "problemList": [],
  "nonTimerEnvs": ["198.51.100.51"]
}
```

**字段说明**：
| 字段 | 说明 |
|------|------|
| templateId | 模板ID（可选），传了则从模板加载默认值 |
| type | `timer`（默认）或 `non_timer` |
| envs | 计时环境列表（不传则用模板默认值） |
| startDate | 计时开始日期（不传则用模板 start_date） |
| problemList | 问题列表 |
| bugStats, issueDesc, department, owner, diagnosis, tdNotes | 其他日报参数 |
| nonTimerEnvs | 非计时日报环境列表（不传则用模板 non_timer_envs） |

**响应**：
```json
{
  "success": true,
  "html": "<!DOCTYPE html>...",
  "titleProduct": "HCI",
  "titleVersion": "6.12.0",
  "daysDiff": 8
}
```

---

## 四、辅助接口

### 4.1 获取环境选项
```
GET /api/daily-report/env-options
```

**响应**：`{ data: [{ cluster_ip, product_version, version, arch, cluster_type, ... }] }`

---

### 4.2 获取环境当日数据
```
GET /api/daily-report/today-data?envs=IP1,IP2
```

**响应**：`{ data: { suitesByEnv, inspections, ... } }`

---

## 五、自动邮件

自动邮件由 `env_health.js` 中每分钟定时器触发，调用 `daily_report.checkAutoEmail()`：
- 查询 `report_template` 中 `email_enabled=1` 且 `email_time` 匹配当前时间的模板
- 生成日报 → 发送邮件 → 更新 `last_email_sent`（防同日重复）

---

更新时间：2026-06-09
