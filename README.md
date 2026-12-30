# Ops Platform - 运维管理平台

> 开发规范、验收规则、变更边界与运维约定见仓库根 [`AGENTS.md`](AGENTS.md)（唯一事实来源）；本文件仅作项目概述与使用参考。

## 项目概述

Ops Platform 是一个运维管理平台，用于管理和监控 HCI/SCP 测试环境，提供日志采集、环境巡检、流水线同步和问题追踪等功能。

## 功能模块

### 1. 环境管理
- 环境信息展示和管理
- 环境状态监控（空闲/使用中/异常/离线）
- 环境版本、架构、存储类型等信息维护

### 2. 日志采集
- 定时采集环境日志到排障平台
- 支持 HCI 和 SCP 两种产品类型
- 可配置采集参数和时间

### 3. 环境巡检
- 定时巡检环境操作日志（ulog）和告警
- 日志去重处理，生成 Issue 模板
- 支持多环境并发巡检

### 4. 流水线同步
- 从 GitLab 同步流水线信息
- 同步构建记录和用例执行结果
- 统计用例失败情况和环境分布

### 5. 问题追踪
- 管理测试发现的问题
- 自动生成 GitLab Issue
- 问题状态跟踪和处理

### 6. AI运维助手
- 集成 OpenClaw AI 服务，提供智能运维辅助
- 会话隔离：不同客户端 IP 拥有独立对话上下文
- 流式响应：逐字输出，提升用户体验
- 多 Agent 支持：运维助手、日志分析等专用智能体
- 功能包括：
  - 分析巡检日志和告警
  - 排查环境问题
  - 提供运维建议和解决方案

## 目录结构

```
ops-platform/
├── Web_UI/                    # 前端界面
│   ├── app.html               # 静态壳与页面挂载点
│   ├── common/                # 产品范围、导航和兼容桥
│   └── console-assets/        # frontend 构建产物
│
├── frontend/src/              # Vue 3 + TypeScript 页面、组件与 API 层
│   ├── app/                   # 应用壳、路由、布局和全局状态
│   ├── api/                   # 领域 API 封装
│   └── modules/               # 业务页面与纯逻辑模型
│
├── Service/                   # 后端服务
│   ├── api_server/            # API 服务
│   │   ├── server.js          # 服务入口
│   │   ├── module-registry.js # 领域模块初始化
│   │   ├── route-registry.js  # 路由注册边界
│   │   ├── scheduler-runtime.js # 进程内任务生命周期
│   │   └── modules/           # 认证、监控、平台监控与升级模块
│   ├── dfx_platform/          # DFX 平台模块
│   │   ├── ops.js             # 运维 API
│   │   ├── dashboard.js       # 仪表盘 API
│   │   ├── pipeline.js        # 流水线 API
│   │   └ test_scene.js        # 测试场景 API
│   ├── export_service/        # 外部服务模块
│   │   ├── gitlab.js          # GitLab 服务
│   │   ├── collect.js         # 采集服务
│   │   ├── hardware_api.js    # 硬件信息平台 API 客户端
│   │   ├── hardware_db.js     # 硬件数据服务（API 数据源，映射旧库字段契约）
│   │   ├── hardware-domain.js  # 硬件环境领域字段模型
│   │   ├── inspection_service.js # 巡检服务
│   ├── scheduler/             # 独立调度脚本
│   │   ├── collect_scheduler.js # 采集调度器
│   └ utils/                   # 工具模块
│       └ logger.js           # 日志模块
│
├── config/                    # 配置文件
│   ├── environment.yaml       # 环境配置
│   ├── database.yaml          # 数据库配置
│   ├── gitlab.yaml            # GitLab 配置
│   ├── collect.yaml           # 采集配置
│   ├── inspect.yaml           # 巡检调度配置
│   ├── pipeline.yaml          # 流水线同步配置
│   ├── issue_sync.yaml        # 问题同步配置
│   ├── request_limits.yaml    # API 请求体限制
│   ├── log.yaml               # 日志配置
│   ├── alert.yaml             # 告警通知配置
│   ├── crh.yaml               # CRH平台认证配置
│   ├── report.yaml            # 报告存储配置
│   ├── ai.yaml                # AI 运维助手配置
│   └ index.js                 # 配置加载模块
│
├── database/                  # 数据库脚本
│   ├── schema.sql             # 初始表结构
│   ├── migrate.js             # 迁移执行器
│   └── migrations/            # 增量迁移
│
├── scripts/                   # 辅助脚本
├── deploy/                    # 部署模板
│   └── ops-platform.service.example # systemd 示例
│
├── logs/                      # 日志目录
│
├── package.json               # Node.js 依赖配置
├── DEPLOY.md                  # 部署指南
├── .gitignore                 # Git 忽略文件
└ README.md                   # 项目说明
```

## 技术栈

### 后端
- **Node.js**: Express.js REST API
- **Python**: 仅用于部分独立运维脚本，不是 API 主链路
- **MySQL**: 数据存储

### 前端
- **Vue 3 + TypeScript**: 主要应用框架
- **Vite**: 构建工具
- **Pinia + Vue Router + Naive UI + ECharts**: 状态、路由、组件和图表
- **Web_UI**: 提供静态应用壳、公共兼容桥和 Vite 构建产物。业务页面已迁入 `frontend/src/modules`，`Web_UI/pages` 已退役。

### 外部依赖
- **GitLab API**: 流水线同步、Issue 创建
- **排障平台 API**: 日志采集
- **HCI/SCP API**: 环境巡检
- **OpenClaw API**: AI 运维助手（可选）

## 数据库表结构

| 表名 | 说明 |
|------|------|
| `env_info` | 测试环境信息 |
| `pipeline_info` | 流水线/测试套信息 |
| `case_failure` | 用例失败记录（去重汇总） |
| `case_result` | 用例执行结果 |
| `inspection_result` | 巡检结果 |
| `inspection_log` | 巡检日志详情 |
| `issue_info` | 问题信息 |

## 服务端口

| 服务 | 端口 | 说明 |
|------|------|------|
| API 服务 | 18091 | 当前配置的正式端口，可通过环境变量覆盖 |
| API 重定向 | 80 | 配置文件中的重定向端口，是否启用取决于部署方式 |
| API 服务 | 8099 | 调试端口 (--debug) |

## 快速开始

### 安装依赖

```bash
# Node.js 依赖
npm install

# 可选的 Python 运维脚本依赖，只有执行对应脚本时才需要
pip install requests rsa pymysql
```

### 配置文件

根据实际环境修改 `config/` 目录下的配置文件：
- `config/database.yaml`: 数据库连接
- `config/gitlab.yaml`: GitLab API 配置
- `config/collect.yaml`: 采集 API 配置

### 初始化数据库

```bash
mysql -u root -p -h <mysql_host> < database/schema.sql
```

### 启动服务

```bash
# 正式模式
npm start

# 调试模式
node Service/api_server/server.js --debug

# 直接启动 API 服务
node Service/api_server/server.js
```

### 创建日志目录

```bash
mkdir -p /var/log/dfx-ops-console
mkdir -p /var/log/dfx-ops-console/inspections
```

## 定时任务

调度配置分散在以下文件中：

- `config/collect.yaml`：日志采集
- `config/inspect.yaml`：环境巡检
- `config/pipeline.yaml`：流水线同步
- `config/issue_sync.yaml`：问题同步
- `config/monitor.yaml`：资源泄露检测和监控健康检查
- `config/request_limits.yaml`：按接口设置 JSON 和 URL 编码请求体上限

| 任务 | 默认时间 | 说明 |
|------|---------|------|
| 日志采集 | 每天 02:00 | 采集环境日志到排障平台 |
| 环境巡检 | 每天 03:00 | 获取操作日志和告警 |
| 流水线同步 | 每 2 小时 | 同步流水线和构建信息 |

## AI 运维助手

### 功能概述

AI 运维助手集成 OpenClaw AI 服务，为运维人员提供智能辅助：

- **会话隔离**: 不同客户端 IP 拥有独立的对话上下文
- **多 Agent 支持**: 可配置多个专用智能体（运维助手、日志分析等）
- **流式响应**: 实时逐字输出，提升交互体验

### 配置文件 (config/ai.yaml)

```yaml
# OpenClaw 服务配置
openclaw:
  base_url: "http://localhost:8765"  # OpenClaw Gateway 地址
  default_agent: "ops-assistant"     # 默认 Agent
  session_prefix: "dfx-ops-console"     # 会话前缀

# Agent 配置
agents:
  ops-assistant:
    name: "运维助手"
    description: "运维平台智能助手"
```

### 使用方式

1. 页面右下角悬浮按钮点击打开聊天窗口
2. 输入问题与 AI 助手对话
3. 可切换不同的 Agent（如日志分析）
4. 点击清除按钮重新开始对话

### API 接口

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/ai/chat` | POST | 发送消息（支持流式） |
| `/api/ai/agents` | GET | 获取 Agent 列表 |
| `/api/ai/config` | GET | 获取 AI 配置 |
| `/api/ai/clear-session` | POST | 清除会话上下文 |

## 日志文件

日志统一存放在 `/var/log/dfx-ops-console/`：

| 日志文件 | 说明 |
|---------|------|
| `api_server.log` | API 服务日志 |
| `ops.log` | 运维操作日志 |
| `pipeline.log` | 流水线同步日志 |
| `scheduler.log` | 定时任务日志 |
| `collect.log` | 日志采集日志 |
| `gitlab.log` | GitLab 操作日志 |
| `inspections/*.log` | 巡检详细日志 |

## 部署说明

详细部署步骤请参考 [DEPLOY.md](DEPLOY.md)。

## 产品支持

| 产品 | 前台用户 | SSH 用户 | SSH 端口 |
|------|---------|---------|---------|
| HCI | admin | root | 22 |
| HCI_SEC | sysadmin | sysadmin | 22 |
| SCP | admin | sysadm | 22345 |

## API 接口

主要 API 接口：

| 接口 | 方法 | 说明 |
|------|------|------|
| `/api/env/list` | GET | 获取环境列表 |
| `/api/env/import` | POST | 导入环境 |
| `/api/inspect/run` | POST | 执行巡检 |
| `/api/collect/run` | POST | 执行采集 |
| `/api/pipelines` | GET | 获取流水线列表 |
| `/api/pipelines/sync` | POST | 同步流水线 |
| `/api/pipelines/sync-builds-batch` | POST | 启动选中测试套的后台构建同步 |
| `/api/failures/all` | GET | 获取失败用例列表 |
| `/api/issues` | GET | 查询问题聚合 |

完整接口契约见 [`docs/api/README.md`](docs/api/README.md)，构建同步任务的状态表为 `pipeline_sync_job`。
