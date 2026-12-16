# 经验库接口

本文档记录 experience 模块（`Service/dfx_platform/experience.js`）的 API。

---

## 一、经验管理

### 1.1 获取经验列表
```
GET /api/experience/list
```

**响应**：`{ data: [{ id, name, description, update_time, ... }] }`

---

### 1.2 获取经验详情
```
GET /api/experience/:id
```

---

### 1.3 创建经验
```
POST /api/experience
```

**请求体**：`{ name, description, script_content, ... }`

---

### 1.4 更新经验
```
PUT /api/experience/:id
```

**请求体**：`{ name, description, script_content, ... }`

---

### 1.5 删除经验
```
DELETE /api/experience/:id
```

---

## 二、脚本管理

### 2.1 获取可用脚本列表
```
GET /api/experience/scripts
```

**响应**：`{ data: ["check_core_files.sh", "host_reboot_check.sh"] }`

---

### 2.2 上传脚本
```
POST /api/experience/scripts
```

**请求体**：`{ filename, content }`

---

### 2.3 下载脚本
```
GET /api/experience/scripts/:filename
```

---

## 三、经验执行

### 3.1 智能匹配经验
```
POST /api/experience/match
```

**请求体**：`{ env_ip, node_ip, description }`

---

### 3.2 执行经验脚本
```
POST /api/experience/execute
```

**请求体**：
```json
{
  "experience_id": 1,
  "env_ip": "198.51.100.136",
  "node_ip": "198.51.100.136",
  "password": "<REDACTED>"
}
```

---

更新时间：2026-05-04