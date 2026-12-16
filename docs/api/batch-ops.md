# 批量操作 API

## 概述

对多个环境串行执行命令或上传文件。结果直接返回，不持久化。

批量操作页面共三个 Tab：**执行命令**（`/api/batch-ops/execute`）、**上传文件**
（`/api/batch-ops/upload`）、**mysql 进程监控**（部署探针，见
[monitor.md 十四、mysql 进程监控](./monitor.md#十四mysql-进程监控)）。
mysql 进程监控的部署入口为 `POST /api/mysql-monitor/deploy`，环境由用户在
Tab 内手动勾选（支持按 ARM / C86 架构筛选，不做自动判定）。

---

## POST /api/batch-ops/execute

批量执行命令（串行）。

### 请求体

```json
{
  "env_ips": ["198.51.100.12", "198.51.100.145"],
  "command": "ls /tmp/"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| env_ips | string[] | 是 | 目标环境 IP 列表 |
| command | string | 是 | 要执行的命令（bash） |

### 响应

```json
{
  "success": true,
  "total": 2,
  "success_count": 2,
  "results": [
    {
      "env_ip": "198.51.100.12",
      "env_type": "hci",
      "status": "success",
      "output": "file1  file2",
      "error": null,
      "duration_seconds": 3
    },
    {
      "env_ip": "198.51.100.145",
      "env_type": "hci",
      "status": "failed",
      "output": "",
      "error": "Permission denied",
      "duration_seconds": 2
    }
  ]
}
```

### 执行模式

- **串行执行**：按 env_ips 顺序逐个执行，一个环境完成后才执行下一个
- **超时**：每个环境 3 分钟

---

## POST /api/batch-ops/upload

批量上传文件到多个环境（串行）。

### 请求体

```json
{
  "env_ips": ["198.51.100.12", "198.51.100.145"],
  "remote_path": "/tmp/cleanup.sh",
  "run_after_upload": true,
  "file_name": "cleanup.sh",
  "file_content": "base64编码的文件内容"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| env_ips | string[] | 是 | 目标环境 IP 列表 |
| remote_path | string | 是 | 远程目标路径 |
| run_after_upload | boolean | 否 | 上传后是否自动执行（仅 .sh/.py 文件） |
| file_name | string | 是 | 文件名 |
| file_content | string | 是 | 文件内容的 base64 编码 |

### 响应

```json
{
  "success": true,
  "total": 2,
  "success_count": 2,
  "results": [
    {
      "env_ip": "198.51.100.12",
      "env_type": "hci",
      "status": "success",
      "upload_error": null,
      "exec_result": {
        "status": "success",
        "output": "cleaned 10 files",
        "error": null
      },
      "duration_seconds": 5
    }
  ]
}
```

### 执行逻辑

1. 将文件内容 base64 解码，保存到临时目录
2. scp 上传到每个环境的 remote_path
3. 如果是 .sh/.py 文件且 run_after_upload=true，自动执行（bash 或 python3）
4. 清理临时文件

---

## POST /api/batch-ops/vm-clean

按名称批量清理 HCI/SCP 环境上自动化残留的虚拟机（串行，逐环境）。

集成自离线脚本 `vm_clean.py`，改为原生调用 HCI vAPI（`Service/export_service/hci/vm.js`），不依赖 e-cloud / Python 环境。
登录账号取自环境信息：产品类型查 `config/products.yaml` 的 `front_user`（hci/scp 均为 admin），密码取裸密码（HCI 用 `getNodePassword`，SCP 用 `getVnodePassword`）。均为**裸密码**，不带 `<REDACTED>` 后缀。

### 请求体

```json
{
  "env_ips": ["198.51.100.132"],
  "vm_names": ["data_erase_test", "rd_"],
  "exact": false,
  "group": "",
  "power_off": true,
  "purge": false,
  "erase": false,
  "confirm": false
}
```

| 字段 | 类型 | 必填 | 默认 | 说明 |
|------|------|------|------|------|
| env_ips | string[] | 是 | - | 目标环境 IP 列表（非空） |
| vm_names | string[] | 是 | - | 要匹配的虚拟机名称（非空，每项一个关键字） |
| exact | boolean | 否 | false | 名称精确匹配；false 为模糊包含 |
| group | string | 否 | '' | 只匹配 groupname 精确等于该值的虚拟机 |
| power_off | boolean | 否 | true | 开机/挂起态虚拟机是否先自动关机（挂起先 resume 再 stop） |
| purge | boolean | 否 | false | 删除后再从回收站彻底清除（不可恢复） |
| erase | boolean | 否 | false | 回收站清除时是否擦除磁盘数据（is_erase），仅在 purge=true 时生效 |
| confirm | boolean | 否 | false | false=仅预览不删除；true=执行删除 |

### 响应

```json
{
  "success": true,
  "mode": "preview",
  "total": 1,
  "matched_count": 3,
  "deleted_count": 0,
  "failed_count": 0,
  "results": [
    {
      "env_ip": "198.51.100.132",
      "env_type": "hci",
      "status": "preview",
      "total": 120,
      "matched_count": 3,
      "running_count": 1,
      "vms": [
        { "vmid": "123", "name": "data_erase_test", "status": "running", "groupname": "02-运维操作虚拟机" }
      ]
    }
  ]
}
```

执行（`confirm=true`）时，单个环境结果额外包含：

| 字段 | 说明 |
|------|------|
| deleted_count | 已提交删除的数量（进入回收站） |
| purged_count | 已从回收站彻底清除的数量（purge=true 时） |
| purge_skipped | 等待超时仍未进入回收站、被跳过未擦除的数量（purge=true 时） |
| purge_error | 回收站清除失败原因（部分失败时） |
| power_off_skipped | 关机超时仍未停止、被跳过未删除的数量（power_off=true 且存在运行态命中时） |
| power_off | 关机记录 `[{name, vmid, ok, error}]` |

`status` 取值：`preview`（预览）/ `success`（执行完成）/ `failed`（登录、取列表或删除失败）。

### 关机与删除的时序保障

关机接口（`POST .../vm/{vmid}/status/stop`）只**提交**断电请求，HCI 后台**异步**关闭
电源；接口返回并不代表虚拟机已停止。若紧接着下发删除，HCI 会以「正在运行的虚拟机不可删除」
（错误码 `0x0000080404020046`）拒绝。

因此 `power_off=true` 且存在运行态命中时，关机与删除之间会先轮询虚拟机列表等待其停止：

- 仅对本次**运行态命中**的虚拟机等待（本就非运行态的无须等待）；
- 超时仍未停止的计入 `power_off_skipped`，**不删除**（避免制造「不可删除」失败）；
- 等待时长与轮询间隔取自 `config/vm_clean.yaml`
  （`poweroff_wait_timeout_ms` 默认 60000、`poweroff_poll_interval_ms` 默认 2000）。

### 回收站清除的时序保障

HCI 批量删除接口（`delete_vms`）只**提交**删除请求，后台**异步**把虚拟机挪入回收站，
接口返回并不代表已进回收站。若紧接着用 `recyclebin/clear` 擦除，会用回收站中尚不存在
的 `devid` 触发**大量失败**（表现为同一环境、同一秒内十几条「彻底删除虚拟机」失败）。

因此 `purge=true` 时，删除与擦除之间会先轮询回收站列表，直到命中的虚拟机全部出现或超时：

- 只对**已进回收站**的虚拟机执行擦除；
- 超时仍未进入回收站的计入 `purge_skipped`，**不擦除、不报错**（避免制造失败日志）；
- 等待时长随**待入站台数动态放宽**，避免大批量清理在 60s 内整体超时跳过
  （实测 383 台在固定 60s 窗口内一台都未进入回收站）：
  `timeout = min(recyclebin_wait_max_timeout_ms, recyclebin_wait_timeout_ms + 台数 × recyclebin_wait_per_vm_ms)`；
  相关配置取自 `config/vm_clean.yaml`
  （`recyclebin_wait_timeout_ms` 默认 60000、`recyclebin_wait_per_vm_ms` 默认 10000、
  `recyclebin_wait_max_timeout_ms` 默认 3600000、`recyclebin_poll_interval_ms` 默认 2000）。
- 擦除调用 `POST /vapi/extjs/cluster/recyclebin/clear` 时固定携带 `delbackup=1`
  （连同虚拟机备份一并删除，避免残留备份）；`devids` 仅含本次命中的虚拟机 id，
  **不会清空整个回收站**（HCI 该接口只清除传入的 `devids`）。

#### 回收站列表接口的兼容回退

拉取回收站列表优先调用 `GET /vapi/extjs/cluster/recyclebin/vms`。实测部分 HCI 版本
（如 `7.0.0_P2`）该**子接口本身不可用**：会话有效时仍恒定返回
`{"success":0,"status":401,"message":"授权失败，请检查主控是否在线！"}`，与「会话过期」
无法由响应区分，导致擦除阶段直接抛错中止。

修复：该子接口返回 401 时，**回退到上级接口** `GET /vapi/extjs/cluster/recyclebin`
（返回回收站条目数组，取 `type==='vm'` 条目的 `id`），并在会话层把该端点标记为
「恒定认证失败」——后续调用不再触发无意义的重登，也不误报「会话过期」日志。
真实会话过期仍由会话层原有的重登机制处理（不受影响）。

### 会话失效处理

HCI 会话票据在服务端过期时，列表接口可能返回 `success=1` 但 `data` 为空，
或返回 `status=401` / `success=0` 且消息为「授权失败，请检查主控是否在线！」，
与「环境上确实没有虚拟机」无法区分。为避免预览误报「命中 0 台」、以及回收站
列表因 401 直接抛错中止擦除：

- 会话层统一在 `sendRequest` 响应后识别失效（HTTP `status=401`、`success=0` 且
  消息含认证关键词或中文「授权失败」/「主控是否在线」、重定向到 `/login`）；
- 识别为失效后 `get`/`post` 会**自动重登并复取一次**；
- 列表接口（`listVms`、`listRecycleBinVms`）取到空列表时另有一次**重登复取**保护，
  仍为空才认定为真实空列表；
- 响应结构无法识别（既非数组也非 `data.list`/`data.vms`）时**直接报错**（该环境
  `status=failed`），不再静默返回空列表。

### 安全语义

- **默认 dry_run**：`confirm=false` 只返回命中的虚拟机列表，不做任何变更。
- 布尔参数（`exact` / `power_off` / `purge` / `erase` / `confirm`）同时兼容布尔真值与字符串 `"true"`/`"1"`；`power_off` 缺省为 `true`，其余缺省为 `false`。
- **批量上限**：删除与回收站清除每次不超过 100 台（HCI 接口限制）。
- 删除默认 `diskremain=1`（保留磁盘），删除后进入回收站，可恢复；仅 `purge=true` 才彻底清除。