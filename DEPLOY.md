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
- Node.js: v18+（前端构建建议使用当前 LTS）
- MySQL: 5.7+ 或 8.0+
- Python: 3.8+（仅执行仓库中的独立 Python 运维脚本时需要）

### 2.2 必要的访问权限
- MySQL 数据库访问权限
- GitLab API 访问权限 (用于流水线同步和 Issue 创建)
- 排障平台 API 访问权限 (用于日志采集)
- 目标测试环境 SSH/API 访问权限 (用于巡检)

### 2.3 端口要求
- API 服务端口: 18091（当前配置的正式端口） / 8099（调试）
- `config/environment.yaml` 中的 `redirect_port` 默认是 80，是否启用由实际反向代理配置决定
- 需要确保端口未被占用且可访问

---

## 3. 部署步骤

### 3.1 克隆项目代码

```bash
# 克隆代码到指定目录
git clone https://github.com/mjuesheng/ops-platform.git /home/workspace/ops-platform
cd /home/workspace/ops-platform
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

# API服务正式端口
port: 18091

# API服务调试端口（使用--debug参数时启用）
debug_port: 8099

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

### 4.5 定时任务配置

调度配置分散在以下文件中：

- `config/collect.yaml`：日志采集，当前默认每天 02:00
- `config/inspect.yaml`：环境巡检，当前默认每天 03:00
- `config/pipeline.yaml`：流水线同步，当前默认每 2 小时执行一次（`0 */2 * * *`）
- `config/issue_sync.yaml`：问题同步
- `config/monitor.yaml`：资源泄露检测和监控健康检查

各文件中的 `enabled` 和 `cron` 字段控制对应任务。平台服务通过
`Service/api_server/scheduler-runtime.js` 负责运行时生命周期和重入保护，具体任务仍由
领域模块执行。独立的 `collect-scheduler` 仅用于兼容历史采集脚本。

### 4.6 请求体限制配置

`config/request_limits.yaml` 控制 API 请求体大小。普通 JSON 请求默认限制为 2 MB，
`POST /api/reports/json` 允许最大 50 MB。调整限制后需要同步接口文档并重新执行
API 自检和部署验证。

### 4.7 日志配置 (config/log.yaml)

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

### 4.8 AI 运维助手配置 (config/ai.yaml)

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

### 5.2 执行数据库迁移

服务启动时会自动检查并执行 `database/migrations` 中的待执行迁移。部署前也可以手工查看或执行：

```bash
node database/migrate.js --env=prod --status
node database/migrate.js --env=prod
```

生产发布建议先单独执行迁移，再设置 `OPS_AUTO_MIGRATE=0` 启动 API 服务。未设置该
变量时服务保留启动时自动迁移的兼容行为。

### 5.3 数据库表说明

主要数据表:
| 表名 | 说明 |
|------|------|
| `env_info` | 测试环境信息 |
| `pipeline_info` | 流水线/测试套信息 |
| `pipeline_sync_job` | 失败分析页手动构建同步任务状态 |
| `case_failure` | 用例失败记录 |
| `case_result` | 用例执行结果 |
| `inspection_result` | 巡检结果记录 |
| `inspection_log` | 巡检日志详情 |
| `issue_info` | 问题信息 |

---

## 6. 服务部署

### 6.1 启动 API 服务

仓库提供 `deploy/ops-platform.service.example` 作为 systemd 模板。部署方需要根据实际
安装目录、运行用户和 Node.js 路径复制并调整该文件。也可以直接启动服务：

```bash
node Service/api_server/server.js
```

### 6.2 启动独立任务 worker

生产部署推荐使用 `deploy/ops-platform-worker.service.example` 启动后台任务 worker，并为 API 设置
`OPS_SCHEDULER_MODE=external` 和 `OPS_AUTO_MIGRATE=0`。API 进程在 external 模式下不启动后台任务，也不写入 schema。worker 负责环境健康检查、升级任务恢复与清理、通用任务检查、巡检看门狗、批次回收、日志清理和其他领域定时任务。

```bash
OPS_AUTO_MIGRATE=0 OPS_SCHEDULER_MODE=external node Service/api_server/server.js
OPS_AUTO_MIGRATE=0 OPS_PROCESS_ROLE=worker node Service/worker/worker.js
```

同一环境只能选择一种调度模式。未设置 `OPS_SCHEDULER_MODE` 时 API 保留内嵌调度器，适合本地兼容启动。发布前应先执行独立数据库迁移，再启动 API 和 worker。

### 6.3 启动服务

复制并调整 unit 后执行 `daemon-reload`、`enable` 和 `start`。模板不会覆盖环境文件，
数据库和外部服务参数仍由 `config/` 或 `EnvironmentFile` 提供。

### 6.4 查看服务状态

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
curl http://localhost:18091/api/health
```

预期返回:
```json
{"status": "ok", "timestamp": "2026-01-01T00:00:00.000Z"}
```

### 7.2 检查运维统计接口

```bash
curl http://localhost:18091/api/ops/stats
```

### 7.3 检查前端页面

访问: `http://<SERVER_IP>:18091/`（如果部署了反向代理，也可以使用代理暴露的 80 端口）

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

### 7.3.2 检查脚本和核心契约

```bash
npm run test:scripts
npm run test:openapi
bash docs/api/check_apis.sh
```

`test:scripts` 检查 `package.json` 中的 Node 脚本是否指向真实文件，
`test:openapi` 检查核心契约路径是否仍由服务端注册。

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

1. 检查对应配置文件：`config/collect.yaml`、`config/inspect.yaml`、`config/pipeline.yaml`、`config/issue_sync.yaml` 或 `config/monitor.yaml`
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
git clone https://github.com/mjuesheng/ops-platform.git /home/workspace/ops-platform
cd /home/workspace/ops-platform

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

# 6. 启动 API 服务
node Service/api_server/server.js

# 7. 验证部署
curl http://localhost:18091/api/health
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

