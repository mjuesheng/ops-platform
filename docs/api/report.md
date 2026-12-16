# 报告接口

本文档记录 report 模块（`Service/dfx_platform/report.js`）的 API。

---

## 一、报告 CRUD

### 1.1 创建报告
```
POST /api/reports
```

**请求体**：报告对象

---

### 1.2 获取报告列表
```
GET /api/reports
```

**响应**：`{ data: [...] }`

---

### 1.3 获取报告详情
```
GET /api/reports/:id
```

---

### 1.4 删除报告
```
DELETE /api/reports/:id
```

---

更新时间：2026-05-04