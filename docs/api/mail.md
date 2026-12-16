# 邮件 API

> 实现位置：`Service/dfx_platform/mail.js`。
> 配置：`config/mail.yaml`（含 `email.enabled / smtp_host / from_addr` 等）。
> 发信依赖 `scripts/send_mail.py`，由 Python 通过 SMTP 直接发送。

## 一、配置查询

### 1.1 获取邮件配置
```
GET /api/mail/config
```

**说明**：读取 `config/mail.yaml`，仅返回对外可见的字段（是否启用、SMTP 主机、发件地址）。文件不存在或解析失败时返回 `{ enabled: false }`。

**响应**：
```json
{ "enabled": true, "smtp_host": "smtp.example.com", "from_addr": "user16@example.com" }
```

## 二、发送邮件

### 2.1 发送邮件
```
POST /api/mail/send
```

**请求体**：
| 字段 | 类型 | 说明 |
|------|------|------|
| to | string | 收件人，必填。多个收件人以逗号分隔 |
| subject | string | 主题，必填 |
| body | string | 正文，必填（写入临时文件后通过 `--body-file` 传递给 Python 脚本） |
| cc | string \| string[] | 抄送，可选（数组时按多 `--cc` 参数传递） |
| is_html | boolean | 为 true 时追加 `--html` 标志，正文按 HTML 发送，可选 |

**说明**：调用 `scripts/send_mail.py --json` 发送邮件，使用 `config/mail.yaml` 作为配置文件。Python 退出码为 0 时返回成功；非 0 时返回失败并把 stderr 作为 message。

**响应**：
```json
{ "success": true, "message": "邮件发送成功" }
```

失败：`{ "success": false, "message": "..." }`。

---

更新时间：2026-07-21
