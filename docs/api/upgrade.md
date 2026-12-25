# 升级管理 API

> 实现位置：`Service/dfx_platform/upgrade.js`。
> 配置：`config/upgrade_pkg.yaml`（含 `upgrade_pkg.mount_path`，默认 `/var/dfx-ops-console/upgrade_pkg`）。

## 一、升级包

### 1.1 列出升级包
```
GET /api/upgrade/packages
```

**说明**：扫描 `upgrade_pkg.mount_path` 目录下所有 `.pkg` 文件，返回文件名、绝对路径、大小（MB/GB）、最后修改时间，按修改时间倒序排列。目录不存在时返回空数组。

**响应**：
```json
{
  "code": 0,
  "packages": [
    {
      "filename": "hci-7.0.0.pkg",
      "path": "/var/dfx-ops-console/upgrade_pkg/hci-7.0.0.pkg",
      "sizeMB": 1024.5,
      "sizeGB": 1.0,
      "mtime": "2026-07-21T03:00:00.000Z"
    }
  ]
}
```

## 二、虚拟机预检测

### 2.1 预检测挂起虚拟机
```
POST /api/upgrade/check-vms
Content-Type: application/json

{ "clusterIp": "xxx", "username": "", "password": "" }
```

**请求体参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境 IP（必填；缺失返回 400 `{ code: 1, msg: '缺少clusterIp参数' }`） |
| username | string | 平台用户名（可选，传入则通过环境变量传给脚本） |
| password | string | 平台密码（可选；仅从请求体读取，不接受 URL query） |

**响应**：SSE 流（`Content-Type: text/event-stream`）。`message` 事件为脚本日志行，结束事件 `event: done` 携带 `{"hasVms":false,"fixed":false,"vms":[],"error":null}`；连接中断/超时（5 分钟）时客户端按失败处理。

**说明**：异步任务模式。请求立即返回 `taskId`，后台 spawn `scripts/upgrade/fix_suspended_vm.js` 检测并尝试关闭挂起的 VM，输出写入 `<logDir>/<clusterIp>.log`。脚本根据 stdout 文本判定是否有挂起 VM、是否已修复。

**响应**：
```json
{ "code": 0, "taskId": "1719xxx_xxxx", "msg": "检测任务已启动" }
```

**任务状态查询**：通过 `GET /api/upgrade/vm-check-status/:taskId` 查询（任务结果保存在内存 Map 中）。

**完成结果结构**：
```json
{
  "hasVms": false,
  "fixed": false,
  "vms": [{ "index": 1, "name": "vm-001", "vmid": 1001 }],
  "error": null
}
```

---

更新时间：2026-07-21
