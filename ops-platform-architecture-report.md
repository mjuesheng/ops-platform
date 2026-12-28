# Ops Platform 架构与设计分析报告

## 1. 分析范围与版本

- 仓库：`https://github.com/mjuesheng/ops-platform.git`
- 本地目录：`/Users/shengjue/Documents/projects/ops-platform`
- 分析分支：`main`
- 远端提交：`011aba46b1b2619688feaff4e320e6516c9cffee`
- 证据格式：`相对路径:起始行-结束行`
- 本报告只新增本文件，未修改业务代码、配置或测试。

由于当前环境的 SSH 端口 22 被限制，HTTPS 连接也出现 DNS/超时问题，本地代码是通过 GitHub 官方 codeload 归档恢复的同一 `main` 提交。仓库已设置 `origin`，但本地 Git 提交是快照提交，不包含远端原始提交历史。

## 2. 项目定位与核心功能

Ops Platform 是面向 HCI、SCP、ACG 等测试环境的综合运维平台。README 对项目定位和功能的描述见 `README.md:1-44`，主要功能包括：

1. 环境管理、版本和状态展示，以及集群与单节点环境管理。
2. 日志采集、环境巡检、告警和 Core 文件检查。
3. GitLab 流水线同步、构建记录、测试用例失败分析。
4. 问题追踪、GitLab Issue 创建、经验库和产品知识库。
5. OpenClaw、CSC 和平台内置 AI 助手，支持流式响应。
6. Prometheus 监控、exporter 安装、告警规则、环境升级和资源池管理。

## 3. 技术栈与依赖

### 后端

- Node.js + Express，入口为 `Service/api_server/server.js:64-77`。
- MySQL 连接池和迁移，见 `Service/export_service/platform_db.js:16-31`、`database/migrate.js:149-180`。
- SSH 远程执行使用 `ssh2`，见 `Service/export_service/inspection_service.js:19-65`。
- HTTP、WebSocket、YAML、压缩、上传等依赖见 `package.json:23-44`。
- 定时任务主要使用进程内 `setInterval`，见 `Service/api_server/server.js:390-464`。

### 前端

- Vue 3、TypeScript、Vite、Pinia、Vue Router、Naive UI、ECharts，见 `frontend/package.json:14-32`。
- 前端构建产物输出到后端静态目录 `Web_UI/console-assets`，见 `frontend/vite.config.mjs:5-20`。
- 统一 API 请求层位于 `frontend/src/api/client.ts:1-15`，负责 base path、超时、响应解析和错误处理。

### 测试

- Jest、Supertest、Vitest、Playwright 和 Node 原生测试脚本见 `package.json:5-21`、`frontend/package.json:6-12`。
- 当前仓库包含约 138 个 API 测试文件、约 141 个前端 Vitest 测试文件，以及多个 E2E 和平台级测试。

## 4. 目录结构与主要模块职责

| 路径 | 职责 |
|---|---|
| `Service/api_server` | Express 入口、认证、平台监控、平台升级、静态文件服务 |
| `Service/dfx_platform` | 运维、流水线、AI、巡检、问题、知识库、审核、升级等业务模块 |
| `Service/export_service` | MySQL、硬件平台、GitLab、采集平台、SSH、HCI/SCP 等外部适配器 |
| `Service/scheduler` | 采集、升级包清理等独立脚本 |
| `config` | YAML 配置和 `config/index.js` 配置加载、缓存、模式切换 |
| `database` | `schema.sql`、迁移文件和迁移执行器 |
| `frontend/src` | Vue 业务模块、API 层、组件和状态管理 |
| `Web_UI` | 旧版 JavaScript 页面、公共组件、静态资源和 Vue 构建产物 |
| `tests` | API、E2E、平台级和回归测试 |
| `docs` | API、设计、规范和实施计划文档 |

后端模块注册集中在 `Service/api_server/server.js:187-223`。该段初始化了运维、看板、环境、资源池、流水线、AI、测试计划、升级、知识库、审核、凭据和邮件等大量模块。

## 5. 整体架构与关键组件关系

项目是按领域拆分的模块化单体：

```text
Vue/旧版 Web UI
        │
        ▼
Express API Server
        │
 ┌──────┼────────┬──────────┬─────────────┐
 ▼      ▼        ▼          ▼             ▼
Ops DB 硬件 API  SSH/HCI   GitLab       AI/CSC/OpenClaw
        │
        ▼
Prometheus / 采集平台 / 监控平台
```

### 数据源适配

`Service/export_service/hardware_adapter.js:1-19` 明确把硬件数据源字段变化隔离在适配层，并用 `cluster-{cluster_ip}` 和 `single-{environment.id}` 统一环境键。`Service/export_service/hardware_db.js:1-19` 进一步说明了新硬件平台字段到旧业务契约的映射。

### 服务启动

服务启动时初始化数据库、执行迁移并启动环境健康检查，见 `Service/api_server/server.js:160-181`。随后注册大量业务路由，见 `Service/api_server/server.js:187-245`。HTTP 服务监听和 AI WebSocket 注册位于 `Service/api_server/server.js:371-383`。

## 6. 核心业务流程与数据流

### 6.1 环境管理

```text
硬件信息平台 → hardware_api.js → hardware_db.js → hardware_adapter.js
→ env.js / ops.js / monitor.js → Vue 环境与监控页面
```

证据：`Service/export_service/hardware_adapter.js:8-19`、`Service/export_service/hardware_db.js:1-19`。

### 6.2 日志采集

```text
用户配置或进程内调度 → ops.js / collect_scheduler.js
→ collect.js → 排障平台 /collect API
→ env_collect_log → 状态轮询与前端展示
```

采集请求和外部认证头由 `Service/export_service/collect.js:1-110` 处理，独立采集脚本位于 `Service/scheduler/collect_scheduler.js`。

### 6.3 环境巡检

```text
环境选择 → inspection_service.js
→ SSH、HCI/SCP HTTP API、日志处理与去重
→ inspection_result / inspection_log / inspection_items
→ Issue、AI 分析、报告和详情页面
```

SSH 连接和远程命令执行见 `Service/export_service/inspection_service.js:19-65`。

### 6.4 流水线同步

```text
GitLab API → pipeline.js → pipeline_info / pipeline_build
→ case_result / case_failure → Dashboard、分析和问题管理
```

GitLab 客户端见 `Service/export_service/gitlab.js:1-140`，数据库表定义见 `database/schema.sql` 中 `pipeline_info`、`pipeline_build`、`case_result` 和 `case_failure`。

### 6.5 AI 巡检和审核

```text
前端 REST/SSE/WebSocket → ai.js / ai_session.js / testclaw.js
→ OpenClaw、CSC 或本地执行端
→ 巡检结果、审核批次、知识库和 Issue
```

WebSocket 注册见 `Service/api_server/server.js:378-382`，AI 会话模块位于 `Service/dfx_platform/ai.js`、`Service/dfx_platform/ai_session.js` 和 `Service/dfx_platform/testclaw.js`。

## 7. 配置与部署

### 配置

配置入口为 `config/index.js`。数据库、采集、身份认证和外部平台配置分别位于 `config/database.yaml`、`config/collect.yaml`、`config/idtrust.yaml` 等文件。

### 数据库

- 初始 schema：`database/schema.sql`
- 迁移目录：`database/migrations`，当前约 172 个 SQL 文件
- 迁移锁表和排序执行逻辑：`database/migrate.js:87-143`
- 迁移执行逻辑：`database/migrate.js:149-180`
- 服务启动自动迁移：`Service/api_server/server.js:160-170`

### 前端

`frontend/package.json:6-12` 提供构建和测试命令，Vite 将输出写入 `Web_UI/console-assets`，见 `frontend/vite.config.mjs:5-20`。后端通过 Express 静态文件服务暴露 `Web_UI`，见 `Service/api_server/server.js:132-153`。

### 未发现的部署文件

当前快照未发现 `Dockerfile`、`docker-compose.yml`、Kubernetes manifests、PM2 配置或 `deploy` 目录下的 systemd 主服务文件。`DEPLOY.md:390-399` 和 `DEPLOY.md:579-580` 引用了 `deploy/dfx-ops-console.service`，但该路径在仓库中不存在，属于文档与代码快照不一致。

## 8. 设计亮点

1. **领域模块已形成**：后端和前端均按业务域拆分，便于继续演进。
2. **硬件数据源隔离较好**：适配层以 `envKey` 和字段映射隔离外部模型变化，见 `Service/export_service/hardware_adapter.js:4-19`。
3. **前端请求层统一**：`frontend/src/api/client.ts:1-15` 统一了请求、错误、超时和 base path 处理。
4. **测试覆盖面较广**：API、前端、E2E 和平台测试脚本均存在，见 `package.json:10-21` 和 `frontend/package.json:10-12`。
5. **运维稳定性考虑较多**：异步定时任务捕获错误、审核批次防重入、日志清理和 WebSocket 注册等逻辑见 `Service/api_server/server.js:400-461`。
6. **设计文档较完整**：`docs/api`、`docs/design`、`docs/specs` 和 `docs/standards` 提供了接口、状态机和迁移设计依据。

## 9. 主要问题与优化建议

| 优先级 | 结论与代码证据 | 预期收益 | 影响范围 | 实施风险 |
|---|---|---|---|---|
| **P0** | 多个配置文件直接保存凭据。数据库账号密码见 `config/database.yaml:2-29`，采集 token/cookie 见 `config/collect.yaml:1-4`，OAuth client secret 见 `config/idtrust.yaml:4-16`，告警、硬件 API 和邮件凭据分别见 `config/alert.yaml:7-11`、`config/hardware_api.yaml:1-9`、`config/mail.yaml:1-8`。 | 防止凭据泄露和横向访问 | 数据库、采集、身份认证、告警、邮件 | 需要轮换凭据并安排双配置过渡 |
| **P0** | CORS 对所有来源开放，见 `Service/api_server/server.js:72-77`。用户信息 Cookie 明确设置 `httpOnly: false`，见 `Service/api_server/modules/auth.js:231-235`。 | 降低跨站请求和 Cookie 窃取风险 | 所有 API 和登录会话 | 需要确认实际部署域名和前端访问方式 |
| **P1** | 单个 API 入口集中初始化大量模块，见 `Service/api_server/server.js:187-223`。运维和流水线模块分别约 5750、5275 行，集中在 `Service/dfx_platform/ops.js` 和 `Service/dfx_platform/pipeline.js`。 | 降低耦合和变更回归 | API 服务、运维、流水线 | 需要保持现有路由兼容 |
| **P1** | 定时任务主要运行在 API 进程内，每分钟执行 `checkScheduledTasks`，见 `Service/api_server/server.js:392-408`，并在同一进程启动看门狗、批次回收和日志清理，见 `Service/api_server/server.js:410-461`。 | 避免多实例重复采集、同步和下发 | 采集、巡检、审核、流水线 | 需要迁移任务状态并引入租约或队列 |
| **P1** | 服务启动自动执行数据库迁移，见 `Service/api_server/server.js:160-170`。迁移文件按文件名排序执行，见 `database/migrate.js:130-143`。 | 降低生产发布期间的不可控变更风险 | 数据库发布流程 | 需要独立 migration job 和回滚策略 |
| **P1** | 所有 JSON 和 URL 编码请求体统一允许 `50mb`，见 `Service/api_server/server.js:72-76`。 | 降低大请求带来的内存和 DoS 风险 | Express API、上传和报告接口 | 需要按接口设定大小上限 |
| **P1** | SSH 远程执行位于 API 业务进程，见 `Service/export_service/inspection_service.js:30-64`。升级、监控安装和巡检都依赖同步的网络任务模型。 | 提升 API 并发和故障隔离 | 巡检、升级、监控安装 | 引入 worker 后需要处理任务状态迁移 |
| **P2** | Vue 新前端与旧版 `Web_UI` 页面并存。Vue 构建输出到旧静态目录，见 `frontend/vite.config.mjs:5-20`，入口仍由 `Web_UI/app.html` 同时加载旧脚本和 `console-assets/console.js`。 | 降低双重维护和迁移复杂度 | 全部 Web UI | 需要逐页迁移和兼容旧链接 |
| **P2** | 硬件适配层保留大量旧字段和旧状态映射，见 `Service/export_service/hardware_db.js:14-19` 和 `Service/export_service/hardware_adapter.js:8-19`。 | 逐步统一领域模型 | 环境、监控和巡检 | 需要定义新旧契约切换周期 |
| **P2** | 未发现 OpenAPI/Swagger 机器可读规范，发现的是 Markdown API 文档，例如 `docs/api/README.md` 和 `docs/api/monitor.md`。 | 支持契约校验和客户端生成 | API 消费者和测试 | 初始整理成本较高 |
| **P2** | `package.json:23-39` 未发现 Redis、Kafka、RabbitMQ、BullMQ 等消息队列依赖，长任务主要依赖数据库状态和进程内定时器。 | 改善任务重试、限流和水平扩展 | AI、采集、升级、审核 | 增加队列组件会提高部署复杂度 |
| **P2** | 部署文档引用缺失的 systemd 文件，见 `DEPLOY.md:390-399`，仓库中未发现 `deploy` 目录。 | 防止部署文档误导 | 发布和运维 | 需要补齐文件或修正文档 |

### 建议实施顺序

1. 立即轮换已提交凭据，并把敏感配置迁移到环境变量或 Secret 管理系统。
2. 收紧 CORS、Cookie、CSRF 和反向代理信任策略。
3. 将采集、巡检、流水线同步、升级和审核回收迁移到独立 worker 或任务队列，并增加幂等键、租约、超时和重试。
4. 从 `ops.js` 和 `pipeline.js` 开始按路由、应用服务、外部适配器、数据访问和调度器拆分。
5. 统一 Vue 作为长期前端入口，制定旧 `Web_UI/pages` 的淘汰计划。
6. 将数据库迁移从 API 启动过程分离，并补充迁移前检查、备份和回滚策略。
7. 让 `DEPLOY.md` 与仓库实际文件自动校验，补齐选定部署方式的完整产物。

## 10. 明确未发现或未验证内容

- 未发现 Docker、Compose、Kubernetes 部署定义。
- 未发现仓库中实际存在的 systemd 主服务文件。
- 未发现应用级 Redis、Kafka、RabbitMQ 或 BullMQ 依赖。
- 未发现 OpenAPI/Swagger 机器可读接口规范。
- 未连接真实 MySQL、GitLab、硬件平台、Prometheus、OpenClaw 或 CSC，因此未验证真实运行时性能、数据一致性和外部接口可用性。
- 未安装依赖、未执行完整测试套件、未执行生产部署。
- 性能瓶颈和扩展性判断基于静态代码、配置、模块规模和调用关系，不能替代压测结论。
