# 采集接口

本文档记录 collect 相关接口（`Service/dfx_platform/ops.js` 内的采集路由）。

---

## 一、采集配置

### 1.1 获取采集环境配置
```
GET /api/collect/env-config
```

---

### 1.2 保存采集环境配置
```
POST /api/collect/env-config
```

---

### 1.3 获取采集配置
```
GET /api/collect/config
```

---

### 1.4 保存采集配置
```
POST /api/collect/config
```

---

## 二、采集执行

### 2.1 触发采集
```
POST /api/collect/trigger
```

**请求体**：
```json
{
  "env_ip": "198.51.100.136",
  "start_date": "2026-04-20",
  "end_date": "2026-04-20"
}
```

---

### 2.2 触发全部采集
```
POST /api/collect/trigger-all
```

---

### 2.3 查询采集状态
```
GET /api/collect/status/:task_id
```

---

### 2.4 获取环境信息
```
GET /api/collect/env-info
```

---

## 三、采集记录

### 3.1 获取采集日志
```
GET /api/collect/logs
```

---

### 3.2 获取所有采集记录
```
GET /api/collect/all-logs
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| env_ip | string | 环境IP筛选（可选，模糊匹配） |
| limit | int | 返回数量（默认100） |

**响应**：
```json
{
  "data": [
    {
      "id": 1,
      "env_ip": "198.51.100.136",
      "collect_log_date_range": "2026-04-20",
      "special_collect_ids": "core",
      "core_files": "{\"app_core\":{...}}",
      "download_link": "...",
      "status": "success",
      "process": 100,
      "create_time": "2026-04-21T03:15:00.000Z"
    }
  ]
}
```

---

更新时间：2026-05-04