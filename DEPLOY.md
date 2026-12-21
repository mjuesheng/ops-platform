# Ops Platform 部署指南

> 本文档为部署与故障排查步骤参考；开发规范、验收规则、变更边界与运维约定以仓库根 [`AGENTS.md`](AGENTS.md) 为唯一事实来源。

本文档供 AI Agent 在指定环境上部署 dfx-ops-console 运维平台。

---

## 1. 项目概述

dfx-ops-console 是一个运维管理平台，提供以下功能：
- **环境管理**: HCI/SCP 测试环境的管理和监控
- **日志采集**: 定时采集环境日志到排障平台
- **环境巡检**: 定时巡检环境操作日志和告警
- **流水线同步**: 同步 GitLab 流水线和构建信息
- **问题追踪**: 管理测试发现的问题和 Issue 创建

---

## 2. 部署前置条件

### 2.1 系统要求
- 操作系统: Linux (CentOS/Ubuntu)
- Node.js: v18+ (推荐 v20+)
- MySQL: 5.7+ 或 8.0+
- Python: 3.8+ (巡检脚本依赖)

### 2.2 必要的访问权限
- MySQL 数据库访问权限
- GitLab API 访问权限 (用于流水线同步和 Issue 创建)
- 排障平台 API 访问权限 (用于日志采集)
- 目标测试环境 SSH/API 访问权限 (用于巡检)

### 2.3 端口要求
- API 服务端口: 80 (正式) / 8099 (调试)
- 需要确保端口未被占用且可访问

---

## 3. 部署步骤

### 3.1 克隆项目代码

```bash
# 克隆代码到指定目录 (默认 /home/workspace/dfx-ops-console)
git clone http://example.internal/00000/dfx-ops /home/workspace/dfx-ops-console
cd /home/workspace/dfx-ops-console
```

### 3.2 安装 Node.js 依赖

```bash
npm install
```

### 3.3 安装 Python 依赖 (巡检功能)

```bash
pip install requests rsa pymysql
```

### 3.4 创建日志目录

```bash
mkdir -p /var/log/dfx-ops-console
mkdir -p /var/log/dfx-ops-console/inspections
```

### 3.5 部署监控与采集组件

部署阶段执行（幂等，目标机需已安装 Prometheus；Grafana 可选）：

```bash
bash scripts/deploy_monitor_stack.sh
```

脚本会在 `/usr/local/bin` 安装仓库自带的 `node_exporter`、`process_exporter`，并注册/启动
`node-exporter`（9100）、`process-exporter`（9256）systemd 服务；同时生成
`/usr/local/prometheus/prometheus.yml`（与生产一致的主机/进程采集任务）并启动
`prometheus`（9090）与已安装的 Grafana。已有 Prometheus 配置默认保留，需要覆盖时设置
`OPS_MONITOR_OVERWRITE_CONFIG=1`。在监控中心「接入监控」登记环境后，平台会通过 SSH 将
采集器安装到目标主机（HCI/SCP 使用硬件平台节点口令，ACG 使用环境登记的采集口令）。

---

## 4. 配置文件

所有配置文件位于 `config/` 目录，部署时需要根据目标环境修改。

### 4.1 环境配置 (config/environment.yaml)

```yaml
# 运行模式：test=测试模式，production=生产模式
mode: production

# API服务正式端口（默认80）
port: 8091

# API服务调试端口（使用--debug参数时启用）
debug_port: 8092

# 各服务主机地址配置
hosts:
  openclaw:
    test: 127.0.0.1
    production: 127.0.0.1
  mysql:
    test: 127.0.0.1
    production: <MYSQL_HOST_IP>
  api_server:
    test: 127.0.0.1
    production: 127.0.0.1
  result_server:
    test: 127.0.0.1
    production: 127.0.0.1
```

**字段说明**:
- `mode`: 运行模式，`test` 或 `production`
- `port`: API 服务正式端口
- `debug_port`: API 服务调试端口 (启动时加 `--debug` 参数)
- `hosts.mysql.production`: MySQL 数据库服务器 IP

### 4.2 数据库配置 (config/database.yaml)

```yaml
# 平台数据库配置（Ops Platform主数据库）
platform_db:
  production:
    host: <MYSQL_HOST_IP>        # 数据库服务器地址
    port: 3306                   # 数据库端口
    user: <DB_USER>              # 数据库用户名
    password: <REDACTED>      # 数据库密码
    database: perf_test          # 数据库名称
    charset: utf8mb4             # 字符集编码
    connectionLimit: 10          # 连接池最大连接数
  debug:
    host: <MYSQL_HOST_IP>
    port: 3306
    user: <DB_USER>
    password: <REDACTED>
    database: perf_test_debug    # 调试数据库名称
    charset: utf8mb4
    connectionLimit: 10

# 硬件信息平台 API 配置（硬件数据源，替代直连硬件数据库）
hardware_api:
  base_url: http://<HARDWARE_API_HOST>:80
  username: <HARDWARE_API_USER>
  password: <REDACTED>
  timeout_ms: 30000
  cache_ttl_ms: 60000
  page_size: 500
```

**字段说明**:
- `platform_db`: 主数据库，存储环境、流水线、问题等数据
- `hardware_api`: 硬件信息平台 REST API（环境/节点/服务器/用户/外部存储/组件数据源），配置在 `config/hardware_api.yaml`；旧 `database.yaml` 的 `hardware_db` 段为历史遗留

### 4.3 GitLab 配置 (config/gitlab.yaml)

```yaml
# GitLab API基础配置
gitlab:
  base_url: <GITLAB_URL>              # GitLab服务器地址
  project: <PROJECT_ID/NAME>          # 默认Issue项目路径
  token: <REDACTED>               # GitLab API访问令牌
  assignee: <DEFAULT_ASSIGNEE>        # 默认Issue负责人
  labels:                             # 默认Issue标签
    - 待排查
  milestone: ""                       # 默认里程碑

# Issue仓库列表
issue_repos:
  - name: DFX测试问题
    project: <GITLAB_PROJECT_URL>
    description: DFX问题

# 默认仓库选择规则
default_repo_rules:
  - match:
      product_type: scp
    repo: SCP-issue
    description: SCP环境默认提交到SCP-issue仓库
```

**字段说明**:
- `gitlab.base_url`: GitLab 服务器地址
- `gitlab.token`: GitLab API 访问令牌 (需要有创建 Issue 权限)
- `gitlab.assignee`: Issue 默认指派人
- `issue_repos`: 可用的 Issue 仓库列表
- `default_repo_rules`: 根据产品类型自动选择仓库的规则

### 4.4 采集配置 (config/collect.yaml)

```yaml
# 采集平台API配置
collect_api:
  # 采集平台基础URL地址
  base_url: <COLLECT_API_URL>
  # JWT认证token，用于API鉴权
  token: <REDACTED>
  # Cookie认证信息，用于平台登录态
  cookie: <REDACTED>

# HCI/HCI_SEC产品采集参数模板
hci_params:
  product_id: 1              # 产品ID：HCI/HCI_SEC为1
  username: admin            # 平台登录用户名
  http_port: 443             # 平台Web端口
  ssh_user: root             # SSH登录用户名
  ssh_port: 22               # SSH端口
  login_type: 2              # 登录类型：1=HTTP，2=SSH
  collect_type: 1            # 采集类型：1=日志，2=配置
  collect_log_ids: ALL       # 采集日志ID列表
  special_collect_ids: config_compute,log_compute,log_vs,log_common

# SCP产品采集参数模板
scp_params:
  product_id: 2              # 产品ID：SCP为2
  username: admin
  http_port: 443
  ssh_user: sysadm           # SSH用户名，SCP使用sysadm
  ssh_port: 22345            # SSH端口，SCP默认22345
  login_type: 2
  collect_type: 1
  collect_log_ids: ALL
  spc_collect_specials: log_common,config,database,hardware

# 默认使用的参数模板
default_params: hci_params

# 巡检API配置
inspection_api:
  base_url: http://localhost:80

# Core文件忽略规则（文件名匹配这些前缀的app_core将被忽略）
core_ignore_patterns:
  - core-vtp
```

**字段说明**:
- `collect_api`: 排障平台采集 API 配置
- `hci_params`: HCI 环境采集默认参数
- `scp_params`: SCP 环境采集默认参数
- `inspection_api`: 巡检 API 地址 (通常为本机)
- `core_ignore_patterns`: Core文件忽略前缀列表

### 4.5 定时任务配置 (config/schedule.yaml)

```yaml
# 日志采集定时任务
collect:
  enabled: true                    # 是否启用定时采集任务
  cron: "0 2 * * *"                # cron表达式：每天02:00执行
  description: 每天02:00执行采集

# 环境巡检定时任务
inspect:
  enabled: true                    # 是否启用定时巡检任务
  cron: "0 3 * * *"                # cron表达式：每天03:00执行
  description: 每天03:00执行巡检

# 流水线同步定时任务
pipeline_sync:
  enabled: true
  cron: "0 */6 * * *"
  description: 每6小时同步流水线和构建
```

**字段说明**:
- `cron`: cron 表达式，格式 `分钟 小时 日 月 星期`
- 常用表达式:
  - `0 2 * * *`: 每天 02:00
  - `0 */6 * * *`: 每 6 小时
  - `*/30 * * * *`: 每 30 分钟

### 4.6 日志配置 (config/log.yaml)

```yaml
# 正常模式日志存储目录
log_dir: /var/log/dfx-ops-console

# 调试模式日志存储目录
debug_log_dir: /var/log/dfx-ops-console-debug

# 巡检日志子目录名称
inspection_log_subdir: inspections

# 是否在控制台输出日志
console: true

# 单个日志文件最大大小（MB）
max_size_mb: 100

# 日志文件轮转后保留的最大文件数
max_files: 5
```

**字段说明**:
- `log_dir`: 正式模式日志目录
- `debug_log_dir`: 调试模式日志目录
- `console`: 是否输出到控制台
- `max_size_mb`: 单个日志文件最大大小
- `max_files`: 保留的日志文件数量

### 4.7 AI 运维助手配置 (config/ai.yaml)

```yaml
# OpenClaw 服务配置
openclaw:
  base_url: "http://localhost:8765"
  timeout: 60000
  default_agent: "ops-assistant"
  session_prefix: "dfx-ops-console"

# Agent 配置
agents:
  ops-assistant:
    name: "运维助手"
    description: "运维平台智能助手"
    model: null

  log-analyzer:
    name: "日志分析"
    description: "专注分析巡检日志"
    model: null

# 生成参数
settings:
  stream: true
  max_tokens: 2000
  temperature: 0.7
```

**字段说明**:
- `openclaw.base_url`: OpenClaw Gateway 服务地址
- `openclaw.default_agent`: 默认 Agent ID（需在 OpenClaw 中预先配置）
- `openclaw.session_prefix`: 会话前缀，用于区分不同平台的会话
- `agents`: Agent 配置列表，每个 Agent 需在 OpenClaw 中对应配置
- `settings.stream`: 是否启用流式响应
- `settings.max_tokens`: 最大生成 token 数
- `settings.temperature`: 温度参数（0-1）

**会话隔离机制**:
- 平台作为 OpenClaw 的一个"频道"
- 不同客户端 IP 作为该频道下的不同"用户"
- 会话标识格式: `{session_prefix}-{client_ip}`
- 例如: `dfx-ops-console-198.51.100.10`
- 不同 IP 的用户拥有独立的对话上下文

**部署前提**:
- OpenClaw 服务需要在内网可访问
- Agent 需要在 OpenClaw 中预先配置（包括 Skills 绑定）
- 本配置文件不存储敏感信息（API Key 等在 OpenClaw 端配置）

---

## 5. 数据库初始化

### 5.1 创建数据库和表结构

```bash
mysql -u <DB_USER> -p<DB_PASSWORD> -h <MYSQL_HOST_IP> < database/schema.sql
```

### 5.2 初始化基础数据 (可选)

```bash
mysql -u <DB_USER> -p<DB_PASSWORD> -h <MYSQL_HOST_IP> < database/init_data.sql
```

### 5.3 数据库表说明

主要数据表:
| 表名 | 说明 |
|------|------|
| `env_info` | 测试环境信息 |
| `pipeline_info` | 流水线/测试套信息 |
| `case_failure` | 用例失败记录 |
| `case_result` | 用例执行结果 |
| `inspection_result` | 巡检结果记录 |
| `inspection_log` | 巡检日志详情 |
| `issue_info` | 问题信息 |

---

## 6. 服务部署

### 6.1 安装 systemd 服务文件

项目已提供 systemd 服务配置文件 `deploy/dfx-ops-console.service`，直接复制安装即可：

```bash
# 复制服务文件到 systemd 目录
cp deploy/dfx-ops-console.service /etc/systemd/system/

# 根据实际部署路径修改 WorkingDirectory（如果不是 /home/workspace/dfx-ops-console）
# sed -i 's|/home/workspace/dfx-ops-console|/your/actual/path|g' /etc/systemd/system/dfx-ops-console.service
```

服务文件内容：
```ini
[Unit]
Description=Ops Platform Service
After=network.target

[Service]
Type=simple
WorkingDirectory=/home/workspace/dfx-ops-console
ExecStart=/usr/local/nodejs/bin/node Service/api_server/server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

### 6.2 启动服务

```bash
# 重载 systemd 配置
systemctl daemon-reload

# 设置开机自启
systemctl enable dfx-ops-console

# 启动服务
systemctl start dfx-ops-console
```

### 6.3 查看服务状态

```bash
systemctl status dfx-ops-console
```

### 6.5 服务管理命令

| 操作 | 命令 |
|------|------|
| 启动服务 | `systemctl start dfx-ops-console` |
| 停止服务 | `systemctl stop dfx-ops-console` |
| 重启服务 | `systemctl restart dfx-ops-console` |
| 查看状态 | `systemctl status dfx-ops-console` |
| 查看日志 | `journalctl -u dfx-ops-console -f` |
| 查看应用日志 | `tail -f /var/log/dfx-ops-console/api_server.log` |

---

## 7. 验证部署

### 7.1 检查 API 服务

```bash
curl http://localhost:80/api/health
```

预期返回:
```json
{"status": "ok", "timestamp": "2026-01-01T00:00:00.000Z"}
```

### 7.2 检查运维统计接口

```bash
curl http://localhost:80/api/ops/stats
```

### 7.3 检查前端页面

访问: `http://<SERVER_IP>:80/`

应显示运维平台首页，页面右下角有 AI 助手悬浮按钮。

### 7.3.1 检查前端关键锚点（必跑）

```bash
bash scripts/check_webui_anchors.sh
```

覆盖或回流 `Web_UI/app.html` 后**必须**跑这一步。历史上 `app.html` 被整份覆盖过两次
（一次把 `console.js?v=` 回退成旧版本、一次把「默认配置」弹窗容器和 `test-suite.js` 版本号一起回退），
两次都是页面看着能打开、用户点到具体功能才发现坏了。

脚本断言的内容：弹窗/页面容器 id、`?v=` 版本号是否带、已下线入口是否复活、引用的脚本与样式文件是否存在。
退出码非 0 就是被覆盖了，先恢复再重启服务。

### 7.4 检查日志

```bash
tail -f /var/log/dfx-ops-console/api_server.log
```

---

## 8. 常见问题排查

### 8.1 服务无法启动

1. 检查 Node.js 版本: `node -v`（需要 v18+）
2. 检查依赖是否安装: `npm list`
3. 检查配置文件是否正确: `cat config/environment.yaml`
4. 检查日志目录是否存在: `ls -la /var/log/dfx-ops-console/`
5. 检查服务日志: `journalctl -u dfx-ops-console -n 50`

### 8.2 数据库连接失败

1. 检查数据库配置: `config/database.yaml`
2. 检查数据库是否可访问: `mysql -u <user> -p -h <host>`
3. 检查网络连通性: `ping <mysql_host>`
4. 确认数据库已创建: `mysql -e "SHOW DATABASES LIKE 'dfx_ops_console';"`

### 8.3 定时任务不执行

1. 检查定时配置: `config/schedule.yaml`
2. 检查 `enabled` 字段是否为 `true`
3. 查看定时任务日志: `grep "定时任务" /var/log/dfx-ops-console/ops.log`

### 8.4 巡检失败

1. 检查目标环境是否可访问
2. 检查用户名密码是否正确
3. 检查 SSH/API 连接是否正常
4. 查看巡检日志: `/var/log/dfx-ops-console/ops.log`

### 8.5 AI 助手无响应

1. 检查 OpenClaw 服务是否运行: `curl http://localhost:8765/health`
2. 检查 AI 配置: `cat config/ai.yaml`
3. 确认 Agent 已在 OpenClaw 中配置
4. 查看日志搜索 OpenClaw: `grep "OpenClaw" /var/log/dfx-ops-console/api_server.log`

---

## 9. 配置参数汇总

部署时需要提供的关键参数:

| 参数 | 说明 | 配置文件 |
|------|------|---------|
| `MYSQL_HOST_IP` | MySQL 数据库服务器 IP | database.yaml, environment.yaml |
| `DB_USER` | 数据库用户名 | database.yaml |
| `DB_PASSWORD` | 数据库密码 | database.yaml |
| `GITLAB_URL` | GitLab 服务器地址 | gitlab.yaml |
| `GITLAB_TOKEN` | GitLab API Token | gitlab.yaml |
| `COLLECT_API_URL` | 排障平台采集 API 地址 | collect.yaml |
| `COLLECT_API_TOKEN` | 排障平台 API Token | collect.yaml |
| `OPENCLAW_URL` | OpenClaw Gateway 地址 | ai.yaml |

---

## 10. 部署示例

完整的部署命令序列:

```bash
# 1. 克隆代码
git clone http://example.internal/00000/dfx-ops /home/workspace/dfx-ops-console
cd /home/workspace/dfx-ops-console

# 2. 安装依赖
npm install
pip install requests rsa pymysql

# 3. 创建日志目录
mkdir -p /var/log/dfx-ops-console/inspections

# 4. 配置文件修改 (根据实际环境)
# 修改 config/environment.yaml
# 修改 config/database.yaml
# 修改 config/gitlab.yaml
# 修改 config/collect.yaml
# 修改 config/ai.yaml（如需启用 AI 助手）

# 5. 初始化数据库
mysql -u root -p<password> -h <mysql_host> < database/schema.sql

# 6. 安装 systemd 服务
cp deploy/dfx-ops-console.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable dfx-ops-console
systemctl start dfx-ops-console

# 7. 验证部署
curl http://localhost:80/api/health
```

---

## 附录: 日志文件说明

| 日志文件 | 说明 |
|---------|------|
| `api_server.log` | API 服务日志 |
| `ops.log` | 运维操作日志 (采集、巡检) |
| `pipeline.log` | 流水线同步日志 |
| `collect.log` | 日志采集任务日志 |
| `gitlab.log` | GitLab 操作日志 |
| `inspections/*.log` | 单次巡检详细日志 |

