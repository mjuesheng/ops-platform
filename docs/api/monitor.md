# 监控接口

本文档记录 monitor 模块（`Service/api_server/modules/monitor.js`）的 API。

---

## 一、监控启用/禁用

### 1.1 启用监控
```
POST /api/monitor/enable
```

**请求体**：
```json
{
  "clusterIp": "198.51.100.136",
  "monitor_port": 9100,
  "monitor_processes": "vmman,storageman,hostd"
}
```

- 环境接入（`POST /api/platform-monitor/onboard`，请求体 `{ env_id, components, collect_password? }`）支持 `components`：`node` 主机 / `process` 进程 / `k8s` K8s 集群；未传时默认 `node`+`process`。`k8s` 会在集群节点部署主机与进程采集器采集节点指标；HCI/SCP/ACG 均通过 SSH 安装采集器到目的主机，ACG 未登记采集口令时只探测设备自带采集端口。
- 采集器端口统一由 `config/products.yaml` 的 `exporter_ports` 按产品决定（HCI `9100/9256`、SCP/SKE `9254/9255`、ACG `9100/9257`），不再由 `env_info.monitor_port` 推导。

**响应**：
```json
{
  "code": 0,
  "msg": "监控启用成功",
  "data": {
    "cluster_ip": "198.51.100.136",
    "total_nodes": 3,
    "installed_nodes": 3,
    "failed_nodes": [],
    "node_count": 3
  }
}
```

**code 说明**：0=成功, 1=失败/参数错误, 2=部分成功

---

### 1.2 禁用监控
```
POST /api/monitor/disable
```

**请求体**：
```json
{
  "clusterIp": "198.51.100.136"
}
```

**响应**：
```json
{
  "code": 0,
  "msg": "监控已禁用"
}
```

---

## 二、监控状态

### 2.1 查询环境监控状态
```
GET /api/monitor/status/:clusterIp
```

**响应**：
```json
{
  "code": 0,
  "data": {
    "monitor_enabled": 1,
    "monitor_port": 9100,
    "monitor_processes": "vmman,storageman",
    "monitor_nodes": {
      "198.51.100.136": {
        "status": "installed",
        "nodeExporter": "ok",
        "processExporter": "ok"
      }
    },
    "last_metric_time": "...",
    "capacity": {
      "used": 3,
      "max": 50,
      "remaining": 47,
      "percent": 6
    }
  }
}
```

---

### 2.2 查询全局容量
```
GET /api/monitor/capacity
```

**响应**：
```json
{
  "code": 0,
  "data": {
    "used": 3,
    "max": 50,
    "remaining": 47,
    "percent": 6,
    "warning": "ok"
  }
}
```

---

### 2.3 获取已启用监控的环境列表
```
GET /api/monitor/list
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| live | string | `1`=对每个环境的前3个节点实时SSH检测exporter状态（返回前等待，耗时较长），**默认不检测** |

**响应**：
```json
{
  "code": 0,
  "data": [
    {
      "cluster_ip": "198.51.100.136",
      "monitor_enabled": 1,
      "monitor_port": 9100,
      "version": "6.12.0_B\nbuild 2026-04-28 10:57:08",
      "arch": "x86_64",
      "monitor_nodes": { "nodes": { "198.51.100.136": { "nodeExporter": "ok", "processExporter": "ok" } } }
    }
  ],
  "capacity": { "used": 3, "max": 50, "remaining": 47 }
}
```

**说明**：
- `version` 和 `arch` 从 `hardware_db` 实时查询（HCI 从 `node`/`component_cpu`，SCP 从 `vnode`）
- `monitor_nodes` 中的 `nodeExporter` 和 `processExporter` 为健康检查定时任务写入的缓存值
- 推荐使用默认模式（不传 `live`），`live=1` 模式每次调用都会 SSH 到所有节点检测，耗时较长

---

## 三、Prometheus 查询

### 3.1 查询指标
```
GET /api/monitor/query?clusterIp=xxx&nodeIp=xxx&expr=up
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境IP |
| nodeIp | string | 节点IP（可选） |
| expr | string | PromQL 表达式（默认 `up`） |

---

## 四、节点管理

### 4.1 获取环境节点列表
```
GET /api/monitor/nodes/:clusterIp
```

**响应**：
```json
{
  "code": 0,
  "data": {
    "nodeCount": 3,
    "nodes": ["198.51.100.136", "198.51.100.151", "198.51.100.152"],
    "product": "hci"
  }
}
```

---

## 五、进程管理

### 5.1 获取运行进程列表
```
GET /api/monitor/processes?clusterIp=xxx&nodeIp=xxx
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境IP（必填） |
| nodeIp | string | 节点IP（可选，默认第一个节点） |
| allNodes | string | `true`=合并所有节点（可选） |

---

### 5.2 获取进程配置页面数据
```
GET /api/monitor/processes/config?clusterIp=xxx&page=1&pageSize=50&search=vmman&discovery=1
```

**查询参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境IP（必填） |
| page | int | 页码（默认1） |
| pageSize | int | 每页数量（默认50，最大200） |
| search | string | 进程名搜索（可选） |
| discovery | string | `1`=发现模式，不显示已选和模板推荐 |

**说明**：GET 不接受 `custom_nodes`（含节点 SSH 密码的自定义节点信息），带该查询参数时返回 `{ code: 1, msg: 'custom_nodes 不支持通过 URL 传递，请使用 POST /api/monitor/processes/config/scan' }`。

### 5.2.1 获取进程配置页面数据（自定义环境）
```
POST /api/monitor/processes/config/scan
Content-Type: application/json

{
  "clusterIp": "198.51.100.136",
  "page": 1,
  "pageSize": 2000,
  "search": "",
  "groupBy": "all",
  "discovery": 0,
  "product": "hci",
  "custom_nodes": "[{\"nodeIp\":\"198.51.100.136\",\"ssh_user\":\"root\",\"ssh_port\":22,\"ssh_password\":\"***\"}]"
}
```

**请求体参数**：同 5.2 的查询参数，另支持 `product`（自定义环境产品编码，默认 `hci`）与 `custom_nodes`（自定义节点数组或其 JSON 字符串）；响应与 5.2 相同。自定义节点 SSH 凭据只允许通过请求体传递。

---

### 5.3 获取进程模板列表
```
GET /api/monitor/processes/templates
```

---

### 5.4 保存进程模板
```
POST /api/monitor/processes/templates
```

**请求体**：
```json
{
  "product": "hci",
  "version": "6.12.0",
  "essential": ["/sf/bin/vmman"],
  "optional": ["/sf/bin/prometheus"],
  "description": "HCI 6.12.0 推荐进程"
}
```

---

### 5.5 删除进程模板
```
DELETE /api/monitor/processes/templates?product=hci&version=6.12.0
```

---

### 5.6 保存进程配置
```
POST /api/monitor/processes/config
```

**请求体**：
```json
{
  "clusterIp": "198.51.100.136",
  "monitor_processes": "vmman,storageman",
  "monitor_port": 9100
}
```

---

## 六、健康检查

### 6.1 手动触发健康检查
```
POST /api/monitor/health-check/trigger
```

**说明**：立即执行一次健康检查，检测所有已启用监控环境的 exporter 状态，异常时自动恢复。

**响应**：
```json
{ "code": 0, "msg": "健康检查已触发" }
```

**后台行为**：与定时健康检查使用同一套 `doHealthCheck` 函数，检测 node_exporter 和 process_exporter 状态，任一失败触发 `rebuildExporter` 恢复。

### 6.2 查看 SSH 退避状态
```
GET /api/monitor/ssh-backoff-status
```

**说明**：查看当前 SSH 退避记录。当节点 SSH 连接失败时，系统会根据失败次数执行指数退避，避免因频繁重试导致 fail2ban 封禁 IP。

**响应**：
```json
{
  "code": 0,
  "data": [
    {
      "nodeIp": "198.51.100.153",
      "failCount": 3,
      "lastFailTime": "2026-05-26T12:02:53.000Z",
      "backoffUntil": "2026-05-26T12:22:53.000Z",
      "isActive": true,
      "remainMinutes": 18
    }
  ]
}
```

### 6.3 重置 SSH 退避
```
POST /api/monitor/ssh-backoff-reset
```

**说明**：重置指定节点或全部节点的 SSH 退避记录。重置后，下次健康检查将正常尝试 SSH 连接。

**请求体**：
```json
{ "nodeIp": "198.51.100.153" }
```

不传 `nodeIp` 则重置全部退避记录。

**响应**：
```json
{ "code": 0, "msg": "198.51.100.153 退避已重置" }
```

### 6.4 退避策略

SSH 连接失败时，系统执行指数退避：
- 第 1 次失败：退避 1 个健康检查周期（5 分钟）
- 第 2 次失败：退避 2 个周期（10 分钟）
- 第 3 次失败：退避 4 个周期（20 分钟）
- 以此类推，最大退避 2 小时
- 距上次失败超过 1 小时后再次失败，重置计数
- SSH 连接成功后自动重置退避记录

### 6.5 配置参数

健康检查参数在 `config/monitor.yaml` 中配置：

```yaml
health_check:
  interval_minutes: 5      # 健康检查周期（分钟），0 表示禁用
  enabled: true            # 是否启用自动健康检查
```

修改配置后重启服务生效。

---

## 七、重启 / 自定义环境 / 产品类型

### 7.1 重启 exporter（环境重启后恢复监控）
```
POST /api/monitor/restart
```

**说明**：环境重启后 exporter 退出时，调用此接口重启监控服务；会自动检测并补充新加入节点。

**请求体**：
```json
{ "clusterIp": "198.51.100.136" }
```

**响应**：
```json
{
  "code": 0,
  "msg": "重启完成：3 成功，0 失败",
  "data": { "successCount": 3, "failCount": 0, "results": [] }
}
```

**code 说明**：0=全部成功, 2=部分失败, 1=失败/参数错误

### 7.2 重启测试路由
```
POST /api/monitor/restart_test
```

**说明**：测试用路由，固定返回 `{ code: 0, msg: "restart_test 路由正常" }`，用于验证路由可达性。

### 7.3 添加自定义环境并启用监控
```
POST /api/monitor/custom-env
```

**说明**：不依赖 hardware_db，直接传入节点信息创建 env_info 记录并安装监控。

**请求体**：
```json
{
  "cluster_ip": "198.51.100.136",
  "product": "hci",
  "monitor_port": 9100,
  "monitor_processes": "vmman,storageman",
  "nodes": [
    { "nodeIp": "198.51.100.136", "ssh_password": "<REDACTED>" }
  ]
}
```

**必填**：`cluster_ip`、`nodes`（数组，每个节点需含 `nodeIp` 与 `ssh_password`）。

### 7.4 获取产品类型列表
```
GET /api/monitor/product-types
```

**说明**：返回前端下拉用的产品类型列表，从 `config.getProductTypes()` 读取。

**响应**：
```json
{ "code": 0, "data": [{ "value": "hci", "label": "HCI" }] }
```

---

## 八、环境统计数据

### 8.1 查询环境统计详情
```
GET /api/monitor/stats/:clusterIp
```

**说明**：返回指定环境的进程状态、节点延迟、数据异常事件三类聚合统计。

**路径参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境IP |

**响应**：
```json
{
  "code": 0,
  "data": { "processStats": [], "nodeLatency": [], "events": [] }
}
```

---

## 九、主机监控指标配置

### 9.1 查询主机监控展示项
```
GET /api/monitor/metrics/:clusterIp
```

**说明**：返回该环境已保存的展示指标和全量可选指标列表（含 PromQL 表达式）。默认展示 `cpu`、`mem`、`disk`。

**响应**：
```json
{
  "code": 0,
  "data": {
    "saved": ["cpu", "mem", "disk"],
    "all": [{ "key": "cpu", "label": "CPU 使用率", "unit": "%", "expr": "..." }],
    "enabled": [{ "key": "cpu", "label": "CPU 使用率", "unit": "%", "expr": "..." }]
  }
}
```

### 9.2 保存主机监控展示项
```
PUT /api/monitor/metrics/:clusterIp
```

**请求体**：
```json
{ "metrics": ["cpu", "mem", "disk", "net_in"] }
```

传空数组则恢复为默认 `cpu/mem/disk`。

---

## 十、总览维度（按产品+版本分组）

以下接口均按 `产品 + 版本` 分组聚合所有已启用监控的环境，调用 Prometheus 实时查询。

### 10.1 进程维度总览
```
GET /api/monitor/process-overview
```

**说明**：按产品+版本分组，聚合各进程的内存（resident）、线程数、文件描述符数、CPU 使用率统计。

**响应**：
```json
{
  "code": 0,
  "data": {
    "hci": {
      "6.12.0": {
        "envCount": 3,
        "nodeCount": 9,
        "processes": [{ "name": "vmman", "memAvgMB": 120.4, "threadAvg": 30, "fdAvg": 100, "cpuAvg": 1.2 }]
      }
    }
  }
}
```

### 10.2 节点维度总览
```
GET /api/monitor/node-overview
```

**说明**：按产品+版本分组，返回各节点的运行时长、负载、CPU、内存、Swap 使用率，按运行时长倒序排列。

**响应**：
```json
{
  "code": 0,
  "data": {
    "hci": {
      "6.12.0": {
        "envCount": 3,
        "nodeCount": 9,
        "nodes": [{ "ip": "10.x.x.x", "uptime": "12天3时", "load": "0.10", "cpu": "1.5", "mem": "60.2", "swap": "0.0" }]
      }
    }
  }
}
```

### 10.3 存储维度总览
```
GET /api/monitor/storage-overview
```

**说明**：按产品+版本分组，返回每个节点各挂载点的使用率、总大小、可用空间、inode 使用率。

**响应**：
```json
{
  "code": 0,
  "data": {
    "hci": {
      "6.12.0": {
        "envCount": 3,
        "nodeCount": 9,
        "storages": [{ "ip": "10.x.x.x", "filesystems": [{ "mount": "/", "usage": "65.0", "sizeGB": "100.0", "availGB": "35.0", "inode": "10.0" }] }]
      }
    }
  }
}
```

### 10.4 网络维度总览
```
GET /api/monitor/network-overview
```

**说明**：按产品+版本分组，返回每个节点的入/出流量、收发错误、TCP 连接数和前 3 个流量最大的网卡。

**响应**：
```json
{
  "code": 0,
  "data": {
    "hci": {
      "6.12.0": {
        "envCount": 3,
        "nodeCount": 9,
        "networks": [{ "ip": "10.x.x.x", "totalRxMBps": "1.20", "totalTxMBps": "0.50", "rxErr": "0", "txErr": "0", "tcpConn": 12, "interfaces": [{ "device": "eth0", "rx": "1.00", "tx": "0.50" }] }]
      }
    }
  }
}
```

---

## 十一、资源泄露检测

### 11.1 触发泄露检测
```
GET /api/monitor/resource-leak-check?clusterIp=xxx&days=7
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 环境IP（必填） |
| days | int | 检测天数（默认 7） |

**说明**：同步执行泄露检测，返回各节点内存/句柄增长趋势结果；同一环境并发触发会被拒绝。

### 11.2 获取泄露检测结果列表
```
GET /api/monitor/leak-list
```

**参数**：
| 参数 | 类型 | 说明 |
|------|------|------|
| clusterIp | string | 过滤指定环境（可选） |
| type | string | `memory` / `handle` 过滤泄露类型（可选） |
| threshold | number | r_value 阈值过滤（可选，默认 0.8） |

**响应**：
```json
{
  "code": 0,
  "data": [
    {
      "cluster_ip": "10.x.x.x",
      "run_at": "...",
      "run_type": "...",
      "days": 7,
      "time_range": {},
      "from_ts": "2026-08-02T16:00:00.000Z",
      "to_ts": "2026-08-09T15:59:59.000Z",
      "product": "hci",
      "total_process_count": 10,
      "all_nodes": { "10.x.x.x": [{ "process": "vmman", "type": "memory", "r_value": 0.9, "is_leak": true }] },
      "excluded_count": 3,
      "_running": false,
      "has_leak": true,
      "leak_count": 1,
      "monitor_enabled": true,
      "env_exists": true
    }
  ]
}
```

> `monitor_enabled` / `env_exists` 用于前端区分"当前启用监控"和"历史快照"。
> - `env_exists=false`：env_info 表里已无该集群，对应"已删除"历史快照
> - `monitor_enabled=false` 且 `env_exists=true`：env_info 存在但当前未启用监控，对应"已停用"
> `from_ts` / `to_ts`：检测时刻的具体 UTC 时间窗口，前端 Grafana 跳转链接用其固定时间段（而非相对 now-Xd）；`product`：hci/scp，用于泄露提交 Issue 时选择版本信息获取链路。`product` 从 `hardware_db.environment`（`getBatchClusterProduct`，与 `GET /api/issues/env-version` 的 `getClusterAuthInfo` 同源）获取，`env_info` 仅提供 `monitor_enabled`。

### 11.3 查询节点进程数
```
GET /api/monitor/node-process-count?nodeIp=xxx
```

**参数**：`nodeIp`（string，必填）——节点 IP。

**响应**：`{ "code": 0, "data": { "node_ip": "10.x.x.x", "process_count": 50 } }`

### 11.4 获取排除进程列表
```
GET /api/monitor/leak-excluded-processes
```

**响应**：`{ "code": 0, "data": [{ "pattern": "kworker", "reason": "内核线程" }] }`

### 11.5 添加排除进程
```
POST /api/monitor/leak-excluded-processes
```

**请求体**：`{ "pattern": "kworker", "reason": "内核线程" }`

### 11.6 删除排除进程
```
DELETE /api/monitor/leak-excluded-processes?pattern=kworker
```

### 11.7 获取所有节点的进程名（去重）
```
GET /api/monitor/processes/all
```

**说明**：返回 Prometheus 中所有节点出现过的进程名列表（去重），用于排除进程配置的自动补全。

---

## 十二、进程模板复制

### 12.1 复制进程模板
```
POST /api/monitor/processes/templates/copy
```

**说明**：在同一个产品下复制进程模板文件（`config/process_templates/<product>/<name>.json`）。

**请求体**：
```json
{ "product": "hci", "sourceName": "6.12.0", "targetName": "6.13.0" }
```

**约束**：`product` 必须在产品类型列表内；`targetName` 仅允许字母/数字/点/减号/下划线；目标名称不可已存在。

**响应**：`{ "code": 0, "data": { "name": "6.13.0", "version": "6.13.0", "description": "...的副本", "updatedAt": "..." } }`

---

## 十三、GC 垃圾清理（HCI 存储扫描）

> 实现位置：`Service/dfx_platform/env.js`。监控页面的"垃圾清理"子功能。

### 13.1 列出集群所有存储
```
GET /api/gc/list/:clusterIp
```

**说明**：登录 HCI 前台后返回该集群所有存储和卷（用于阶段一勾选）。

**响应**：
```json
{ "code": 0, "data": [{ "id": "...", "name": "...", "type": "storage" }, { "id": "...", "name": "...", "type": "volume" }] }
```

### 13.2 查询扫描任务状态
```
GET /api/gc/status/:taskId
```

**路径参数**：`taskId` —— `POST /api/gc/scan` 返回的任务 ID。

**响应**：
```json
{
  "code": 0,
  "data": {
    "taskId": "...",
    "clusterIp": "10.x.x.x",
    "status": "running",
    "done": false,
    "summary": null,
    "items": [{ "id": "...", "name": "...", "type": "storage", "step": "scanning", "label": "...", "message": "...", "result": null }]
  }
}
```

`done=true` 时 `summary` 包含 `{ total, cleaned, freedMB }`。

---

## 十四、mysql 进程监控

监控总览页 **「🐬 mysql 进程」** Tab。用于在 C86 / ARM 使用 goldenDB 的环境上
确认数据库进程是否在跑。

**检测口径**：探针只认**可执行文件名精确等于 `mysql`** 的进程（读 `/proc/<pid>/comm`），
不看命令行里是否含 `mysql` 字符串，也不识别 `goldendb_engine` 等其它进程名。
目标是判断环境上**有没有 mysql 进程**。

**运作方式**：

1. 批量操作页手动勾选环境 → 一键部署：把探针（`scripts/mysql_monitor/proc_watch.py`）
   下发到**每个节点**的 `/sf/data/local/ops_mysql/`，并以 systemd 服务常驻；
2. 探针以 **systemd 服务** `proc-watch-mysql` 托管（`/etc/systemd/system/` 下写 unit，
   `systemctl enable`）：节点重启后自动拉起，异常退出 10 秒后自动重启；
   重复部署会先 `stop` 旧服务再 `restart`，避免两个探针同时写日志；同时**清空**
   `proc_watch.jsonl` / `proc_watch.log`，避免旧口径的历史命中被当成当前结果。
   节点没有 systemd 时部署会明确报错，不会静默降级（可在 `config/mysql_monitor.yaml`
   里把 `systemd.enabled` 关掉，退回「裸进程 + start」方式，此时节点重启后需重新部署）；
3. 探针每秒扫一次本机 `/proc`，命中时追加一行 JSON 到
   `/sf/data/local/ops_mysql/report/log/proc_watch.jsonl`（本地时间、无时区）；
   `stop` 前会校验 pid 属于本探针，避免 pid 复用误杀无关进程；
4. 平台每天 **05:00** 读取各节点日志，统计最近 `check_window_hours`（默认 24）内的
   命中条数，按 (环境, 节点) 落库。

SCP 产品的节点为虚拟节点，命令经 `ssh_host` 转发到宿主机，监控的是宿主机 `/proc`。

### 14.1 一键部署

```
POST /api/mysql-monitor/deploy
```

**请求体**：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| env_ips | string[] | 是 | 目标环境 IP 列表 |
| env_metas | object[] | 否 | 元信息，用于落库展示：`[{ cluster_ip, env_key, name, arch }]` |

**响应**：

```json
{
  "success": true,
  "total": 1,
  "success_count": 1,
  "remote_dir": "/sf/data/local/ops_mysql",
  "results": [
    {
      "env_ip": "10.x.x.x",
      "product_type": "hci",
      "node_count": 3,
      "status": "success",
      "error": null,
      "nodes": [{ "node_ip": "10.x.x.y", "status": "success", "running": true, "steps": [], "error": null }]
    }
  ]
}
```

`status`：`success`（全部节点成功）/ `partial`（部分失败）/ `failed`。
部署结果写入 `mysql_proc_monitor_target`（`cluster_ip` 唯一，重复部署覆盖）。

节点对象额外字段：`managed`（是否 systemd 托管）、`service`（托管时的服务名，
非托管为 `null`）。节点不支持 systemd 时该节点 `status=failed`，`error` 会说明原因。

### 14.2 立即检查

```
POST /api/mysql-monitor/check
```

**请求体**：`{ "env_ips": ["10.x.x.x"] }`（可选）。不传时检查
`mysql_proc_monitor_target` 中 `deploy_status <> 'failed'` 的全部环境。

**响应**：

```json
{
  "success": true,
  "run_at": "2026-11-03 05:00:00",
  "summary": { "total": 3, "hit": 1, "absent": 1, "unknown": 1, "error": 0 },
  "results": [
    {
      "env_ip": "10.x.x.x",
      "status": "ok",
      "nodes": [
        { "node_ip": "10.x.x.y", "status": "ok", "hits": 12, "sample": "pid=92855 comm=mysql /usr/sbin/mysql --defaults-file=/etc/my.cnf", "error_msg": null }
      ],
      "error_msg": null
    }
  ]
}
```

节点级 `status`：`ok`（窗口内有命中）/ `absent`（探针在跑但无命中）/
`unknown`（探针未运行）/ `error`（读日志失败）。
环境级 `status`：任一节点 `ok` → `ok`；否则任一 `unknown`/`error` → `unknown`；否则 `absent`。

### 14.3 监控总览

```
GET /api/mysql-monitor/overview
```

返回最新一轮检查（`MAX(run_at)`）按环境聚合的结果，以及已部署目标清单：

```json
{
  "success": true,
  "run_at": "2026-11-03 05:00:00",
  "envs": [
    {
      "cluster_ip": "10.x.x.x", "env_name": "golden-arm", "arch": "ARM",
      "deploy_status": "success", "last_deploy_at": "2026-11-02 18:20:00",
      "run_at": "2026-11-03 05:00:00", "run_type": 0,
      "status": "ok", "total_nodes": 3,
      "hit_nodes": ["10.x.x.y"], "unknown_nodes": [], "sample": "...", "error_msg": null
    }
  ],
  "targets": [{ "cluster_ip": "10.x.x.x", "env_name": "golden-arm", "arch": "ARM", "node_ips": "10.x.x.y,...", "deploy_status": "success", "deploy_msg": null, "last_deploy_at": "..." }]
}
```

### 14.4 单环境历史

```
GET /api/mysql-monitor/history?cluster_ip=10.x.x.x&limit=20
```

`limit` 取值 1~200，缺省 20。返回该环境最近若干条节点级检查记录（`run_at DESC`）。

### 14.5 定时任务与配置

- 定时任务名 `mysql_monitor`，由 `ops.checkScheduledTasks()` 每 60 秒巡检触发，
  默认 cron `00 05 * * *`（每天 05:00），只检查 `deploy_status IN ('success','partial')` 的环境；
- 配置在 `config/mysql_monitor.yaml`（`remote_dir`、`status_log_dir`、
  `check_window_hours`、并发数、超时、`systemd.enabled` / `systemd.service_name` /
  `systemd.restart_sec` 等），通过 `config.loadMysqlMonitorConfig()` 读取；
- 结果表：`mysql_proc_check_result`（每环境每节点每轮一行，`run_type` 0=定时 1=手动）。

---

## 十五、监控接入配置与采集目标同步

设置页「系统设置 → 监控接入」= `platform_monitor_configuration`（单行表，id=1）。
地址与同步配置都从这里读，改完立即生效，不需要重启。

### 15.1 读取配置

```
GET /api/platform-monitor/configuration
```

需平台会话 + 管理员。返回：

| 字段 | 说明 |
| --- | --- |
| `prometheus_url` / `console_url` | 生效值（已保存 > 环境变量 > 配置文件 > 默认） |
| `source.prometheus_url` / `source.console_url` | 该值来源：`saved` / `environment` / `file` / `default` / `unset` |
| `sync_environments` | 是否从监控平台自动同步采集目标 |
| `sync_interval_minutes` | 自动同步周期（1~1440 分钟） |
| `sync_products` | 参与同步的产品编码，逗号分隔（默认 `acg`） |
| `last_sync_at` / `last_sync` | 上次同步时间与摘要（`environments` / `nodes` / `remote_clusters` / `actor`） |

### 15.2 保存配置

```
PUT /api/platform-monitor/configuration
Content-Type: application/json

{ "prometheus_url": "http://127.0.0.1:9090", "console_url": "http://10.103.243.125:8081",
  "sync_environments": true, "sync_interval_minutes": 30, "sync_products": ["acg"] }
```

- 两个地址可留空（恢复服务端默认）；同步三项可缺省（沿用库里现值）。
- 地址校验同前：只接受 HTTP/HTTPS 根地址，不允许凭据、查询串、锚点、云元数据地址。
- `sync_products` 只接受 `hci` / `scp` / `acg`，且不能为空数组。

### 15.3 立即同步采集目标

```
POST /api/platform-monitor/configuration/sync
Content-Type: application/json

{}
```

返回 `{ at, actor, products, remote_clusters, environments, nodes, items[] }`。

语义：读监控平台 OpenAPI `GET /openapi/v1/environments` → 按入口 IP / `acg-<IP>` 集群名
匹配本平台 `env_info` → 按 `config/products.yaml` 的 `exporter_ports` 写
`targets_dir` 下的 `node_*.json` / `process_*.json`（`env_name` 标签用 `env_key`）→
`POST /-/reload`。**只读监控平台的接入结果，不在被监控机上安装任何东西。**

- 已存在的采集目标会保留原 `process_names`，不会覆盖采集侧的选择。
- 只用于「采集器由监控平台安装」的产品（默认 ACG）；HCI/SCP 的采集器由本平台安装，勾选需谨慎。
- 自动同步在 `OPS_DISABLE_SCHEDULER=1` 的实例上不启动（测试环境），只能手动触发。

### 15.4 采集器端口唯一来源

`config/products.yaml` 的 `exporter_ports`：HCI `9100/9256`、SCP `9254/9255`、ACG `9100/9257`。
看板、存储/网卡诊断、资源泄露检测与节点进程数统计都按产品/节点归属取这两个端口，
不再用 `env_info.monitor_port` 推导（该列存在历史脏值，部分 SCP 环境误写 9100）。

### 15.5 内置监控栈部署

部署阶段执行 `bash scripts/deploy_monitor_stack.sh`（幂等）：安装/启动本机
node_exporter（9100）、process_exporter（9256）、Prometheus（9090，生成与生产一致的
`prometheus.yml` 与 `targets` 目录）以及已安装的 Grafana；已有 Prometheus 配置默认保留，
设置 `OPS_MONITOR_OVERWRITE_CONFIG=1` 才覆盖。环境接入时由平台通过 SSH 将采集器部署到
目的主机（HCI/SCP 使用硬件平台节点 SSH，ACG 使用环境登记的采集口令）。

### 15.6 告警规则配置

内置主流主机/进程告警规则（共 9 条），由平台写入本机 Prometheus 规则文件并在页面
（监控中心 → 告警中心）配置开关、阈值、级别与持续时长。

| 规则 key | 告警 | 分类 | 默认级别 | 默认时长 | 阈值 |
| --- | --- | --- | --- | --- | --- |
| `node_down` | 主机采集不可达 | 主机 | critical | 1m | 固定条件 |
| `node_cpu_high` | 主机 CPU 使用率过高 | 主机 | warning | 5m | 1~100 %，默认 85 |
| `node_memory_high` | 主机内存使用率过高 | 主机 | warning | 5m | 1~100 %，默认 90 |
| `node_disk_high` | 主机磁盘使用率过高 | 主机 | warning | 5m | 1~100 %，默认 85 |
| `node_load_high` | 主机负载过高 | 主机 | warning | 5m | 0.1~64 核，默认 2 |
| `node_disk_io_high` | 主机磁盘 IO 繁忙 | 主机 | warning | 5m | 1~100 %，默认 90 |
| `process_down` | 进程采集不可达 | 进程 | warning | 1m | 固定条件 |
| `process_cpu_high` | 进程 CPU 使用率过高 | 进程 | warning | 5m | 1~100 %，默认 80 |
| `process_memory_high` | 进程内存占用过高 | 进程 | warning | 10m | 16~1048576 MB，默认 2048 |

- 规则文件：`<rules_dir>/ops-platform.yml`，目录取环境变量 `OPS_MONITOR_RULES_DIR`，
  否则 `config/monitor.yaml` 的 `rules_dir`，再否则 `targets_dir` 同级 `rules/`
  （默认 `/usr/local/prometheus/rules`）；`prometheus.yml` 的 `rule_files` 指向该文件。
- 页面覆盖值存 `platform_monitor_alert_rule`（迁移
  `20261221_170000_platform_monitor_alert_rule.sql`），未保存的规则沿用内置默认值。
- 采集器 `job` 标签为节点 IP（由 targets relabel 写入），告警表达式按
  `instance` 端口区分主机（9100/9254）与进程（9255/9256/9257）采集器，不依赖 `job` 名称。
- 告警摘要里的当前值统一按两位小数输出（Prometheus 模板 `printf "%.2f" $value`）。
- `process_cpu_high` 的 CPU 使用率按所在主机总 CPU 归一（取值 0~100%）：
  `sum by (instance, groupname, nodename) (rate(namedprocess_namegroup_cpu_seconds_total[5m])) * 100`
  除以同 `nodename` 的主机核数（`count by (nodename) (node_cpu_seconds_total{mode="idle"})`）；
  主机缺少 node_exporter 指标时不产生该告警。

```
GET /api/platform-monitor/alert-rules
```

需平台会话（任意角色可读）。返回：

| 字段 | 说明 |
| --- | --- |
| `rules[]` | 规则列表：`key` / `title` / `category` / `description` / `enabled` / `threshold` / `threshold_min` / `threshold_max` / `threshold_unit` / `severity` / `duration` / `default_threshold` / `default_severity` / `default_duration` |
| `updated_by` / `updated_at` | 最近一次保存人与时间 |
| `rules_file` | 实际写入的规则文件路径 |
| `can_edit` | 当前用户是否平台管理员 |

```
PUT /api/platform-monitor/alert-rules
Content-Type: application/json

{
  "rules": [
    { "key": "node_cpu_high", "enabled": true, "threshold": 85, "severity": "warning", "duration": "5m" }
  ]
}
```

- 需平台管理员，响应体 `{ error }` 失败口径（`400` 参数错误、`500` 文件写入或保存失败）。
- `rules` 可只提交需要修改的规则，字段均可缺省；`enabled` 接受布尔值，`threshold` 为
  数值且需在规则范围内（固定条件规则不支持阈值），`severity` 为 `warning`/`critical`，
  `duration` 为 `1m`/`5m`/`10m`/`15m`/`30m`/`1h`；未知 key 或重复 key 返回 `400`。
- 保存先写规则文件与数据库，再调用 Prometheus `POST /-/reload`；重载失败时返回
  `{"applied":false,"apply_error":"..."}` 且规则文件已写入，页面提示「已保存，但
  Prometheus 重载失败：...」。

### 15.7 接入清单健康检查

`GET /api/platform-monitor`（监控中心 → 接入管理 → 平台接入清单，需 `x-platform-product`）
每次刷新时检查已接入环境的监控采集目标是否正常，`items[]` 在原有字段外新增：

| 字段 | 说明 |
| --- | --- |
| `health` | 监控健康状态：`ok` 正常 / `abnormal` 异常 / `unknown` 无法检查 / `unmonitored` 未接入 |
| `health_detail` | 异常或无法检查时的原因（如 `采集目标不可达：10.x.x.x:9256`、`采集器安装失败：10.x.x.x`） |
| `components` | 上次接入的采集组件（`node`/`process`），重新接入时沿用 |

判定口径：

- `unmonitored`：环境未绑定（`monitor_enabled=0`）；
- `unknown`：Prometheus 数据源不可用，或读取 `up` 指标失败（`health_detail` 给出原因，不误判为异常）；
- `abnormal`：已绑定但未登记采集节点/采集目标，或按产品端口（HCI `9100/9256`、SCP
  `9254/9255`、ACG `9100/9257`）推算的采集目标在 Prometheus `up` 中不为 1；
- `ok`：所有推算采集目标 `up=1`（以实时 `up` 为准，历史安装状态记为失败但已恢复也判正常）。

- 仅当本产品存在已绑定且有采集节点的环境时才查询一次 Prometheus `up`，避免无接入环境时多余请求。
- 页面（接入清单）对 `abnormal` 行提供「重新接入」与「清除」：重新接入调用
  `POST /api/platform-monitor/onboard`（`{ env_id, components }`，沿用原采集组件）；
  清除调用 `POST /api/platform-monitor/unlink`（`{ env_id }`，移除本平台采集目标并清空本地
  监控状态，设备上的采集器保留）。两者均为异步作业，需写权限（`can_write`）。

### 15.8 告警中心：实时告警确认与历史告警

监控中心 → 告警中心分为三个维度：实时告警（可确认）、历史告警、告警配置。

```
GET /api/platform-monitor/alerts
```

需平台会话（任意角色）。`/alerts` 原字段外新增：

| 字段 | 说明 |
| --- | --- |
| `key` | 告警身份（Prometheus 标签去 `__*` 与 `alertstate` 后排序哈希 sha1），用于确认 |
| `acked` | 当前告警是否已确认 |
| `acked_by` | 确认人（未确认为空串） |
| `acked_at` | 确认时间（未确认为空串） |

```
POST /api/platform-monitor/alerts/ack
Content-Type: application/json

{ "key": "告警身份" }
```

- 需操作员/管理员（只读角色返回 `403`）；`key` 为空或超长返回 `400 告警标识无效`；
  `key` 不在当前产品的实时告警中返回 `404 告警已恢复，无法确认`；未配置存储返回
  `503 告警确认能力未就绪`。
- 成功返回 `{ key, acked: true, acked_by, acked_at }`；确认记录写入
  `platform_monitor_alert_ack`（迁移 `20261221_230000_platform_monitor_alert_ack.sql`，
  按 `(product_code, alert_key, active_at)` 唯一）。
- 只对仍存在的实时告警生效；告警恢复后确认记录保留，供历史告警匹配。

```
GET /api/platform-monitor/alerts/history?start=1700000000&end=1700604800
```

- 需平台会话（任意角色）。`start`/`end` 为秒级时间戳，缺省为近 7 天，最大 30 天，
  步长不超过 5 分钟；参数非法返回 `400`。
- 读取本机 Prometheus `ALERTS{alertstate="firing"}` 的区间，按采样点聚合为「一次触发」：
  相邻采样间隔超过 1.5 步长视为新的一次；窗口末尾仍在触发记为 `firing`，否则 `resolved`。
- 返回数组，每项：

| 字段 | 说明 |
| --- | --- |
| `key` | 告警身份，与实时告警一致 |
| `name` / `target` / `severity` | 告警名称 / 范围（cluster 或 instance）/ 级别 |
| `state` | `firing` 告警中 / `pending` 待触发 / `resolved` 已恢复 |
| `active_at` / `resolved_at` | 触发时间 / 恢复时间（仍在触发为空串） |
| `duration_seconds` | 持续秒数 |
| `acked` / `acked_by` / `acked_at` | 该次触发对应的确认状态（确认时间落在触发区间内，或仍在触发且已确认） |

- 已确认但不在触发历史里的告警（待触发确认或已恢复）也会按确认记录合成条目返回：
  `state` 取实时告警状态（已恢复为 `resolved`），`active_at` 为确认记录对应的触发时间。
- 页面：实时告警只列出未确认的告警，表格「操作」列提供「确认」按钮；确认成功后该告警
  移出实时告警并归入历史告警（下次进入历史维度时重新读取）。历史告警支持
  「近 24 小时 / 近 7 天 / 近 30 天」时间范围切换，展示告警中/待触发/已恢复与持续时长；
  接口仍返回 `acked` / `acked_by` / `acked_at` 字段，页面不再展示确认状态列。
- 性能：实时告警与历史告警表格均为前端分页（每页 20 条）；维度切换在工具条，状态过滤
  「告警状态」位于实时告警卡片头部；历史告警加载后在同一次会话内切换维度不重复请求。

---

更新时间：2026-12-23