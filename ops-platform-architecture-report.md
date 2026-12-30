# Ops Platform 架构与设计分析报告

## 1. 分析范围与版本

- 仓库：`https://github.com/mjuesheng/ops-platform.git`
- 本地目录：`/Users/shengjue/Documents/projects/ops-platform`
- 分析分支：`main`
- 代码复评基线：`main@c3233a2009356b322b93c8269d8c5e13bd10ce61`
- 本次文档校正基于已推送的非安全优化提交，业务代码不在本次修改范围内。
- 证据格式：`相对路径:起始行-结束行`
- 本报告记录代码复评基线和已完成的非安全优化，当前提交只校正报告与未完成清单的版本、路径和验证状态。
- 本轮安全问题按用户要求暂缓处理，密码、开放 CORS 等内容保留为第二章节待办，不作为本次修复范围。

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
- 定时任务运行器位于 API 进程内，见 `Service/api_server/scheduler-runtime.js:26-124`、`Service/api_server/server.js:331-353`；部分领域模块仍自行创建定时器。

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
| `Web_UI` | 应用壳、公共脚本、页面宿主、静态资源和 Vue 构建产物 |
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
CRH API → pipeline.js → pipeline_info / pipeline_build
→ case_result / case_failure → Dashboard、分析和问题管理
手动批量同步 → pipeline_sync_job → job_id 轮询 → PipelineAnalysis.vue
详情页 → spec-results → 规格去重汇总 → PipelineDetailPage.vue
```

CRH 请求由 `Service/utils/crh.js` 统一封装，流水线同步实现见 `Service/dfx_platform/pipeline.js:1380-1770`，任务状态迁移见 `database/migrations/20261229_223500_pipeline_sync_job.sql`。规格级聚合接口见 `Service/dfx_platform/pipeline.js:3336-3480`。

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
- 迁移目录：`database/migrations`，本轮新增 `pipeline_sync_job` 任务表迁移
- 迁移锁表和排序执行逻辑：`database/migrate.js:87-143`
- 迁移执行逻辑：`database/migrate.js:149-180`
- 服务启动自动迁移：`Service/api_server/server.js:160-170`

### 前端

`frontend/package.json:6-12` 提供构建和测试命令，Vite 将输出写入 `Web_UI/console-assets`，见 `frontend/vite.config.mjs:5-20`。后端通过 Express 静态文件服务暴露 `Web_UI`，见 `Service/api_server/server.js:132-153`。

### 部署文件现状

当前快照未发现 `Dockerfile`、`docker-compose.yml`、Kubernetes manifests 或 PM2 配置。仓库已提供 systemd 示例模板
`deploy/ops-platform.service.example:1-15`，部署指南在 `DEPLOY.md:391-417` 说明了复制、改名和启动方式。实际 unit 名称由部署方决定，文档中的 `dfx-ops-console` 是现有部署约定，不代表仓库内存在同名 unit 文件。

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
| **P2** | 页面主体已迁入 Vue，但应用壳仍通过 `Web_UI/app.html` 的页面宿主和 `LegacyWidgets.vue` 的 Teleport 桥接旧 DOM 生命周期，见 `Web_UI/app.html:69-181`、`frontend/src/components/LegacyWidgets.vue:145-191`。 | 降低双重维护和迁移复杂度 | 全部 Web UI | 需要逐步收口页面宿主和桥接协议 |
| **P2** | 硬件适配层保留大量旧字段和旧状态映射，见 `Service/export_service/hardware_db.js:14-19` 和 `Service/export_service/hardware_adapter.js:8-19`。 | 逐步统一领域模型 | 环境、监控和巡检 | 需要定义新旧契约切换周期 |
| **P2** | 已有 `docs/api/openapi.json`，但当前只覆盖健康检查和 3 个流水线核心路径，共 4 个路径，不能代表完整 API 契约。 | 扩大机器可读契约覆盖范围并接入生成或回归校验 | API 消费者和测试 | 需要维护现有 Markdown 文档与 OpenAPI 的一致性 |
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
- 已发现 `deploy/ops-platform.service.example`，它是 systemd 示例模板，不是已安装的主服务文件。
- 未发现应用级 Redis、Kafka、RabbitMQ 或 BullMQ 依赖。
- 已发现 `docs/api/openapi.json`，当前只覆盖健康检查和 3 个流水线核心路径，共 4 个路径；完整接口仍以模块文档和清单为准。
- 未连接真实 MySQL、GitLab、硬件平台、Prometheus、OpenClaw 或 CSC，因此未验证真实运行时性能、数据一致性和外部接口可用性。
- 未安装依赖、未执行完整测试套件、未执行生产部署。
- 性能瓶颈和扩展性判断基于静态代码、配置、模块规模和调用关系，不能替代压测结论。

## 11. 最新远端代码复评

### 11.1 版本与迁移状态

- 当前 `main` 已包含并推送非安全专项优化提交 `c3233a2`。本次复核只更新文档状态，不改变业务代码。
- `Web_UI/pages/batch-ops.js`、`detail-actions.js`、`inspection-detail.js`、`log-detail.js`、`ops.js`、`testclaw-detail.js` 等旧页面脚本已从仓库删除。页面入口保留在 `Web_UI/app.html:69-181`，由 `frontend/src/components/LegacyWidgets.vue:145-191` 分发到 Vue 组件。
- 路由由 `frontend/src/app/router.ts:29-60` 创建，旧页面名从 `window.legacyConsole.names` 动态注册。`Web_UI/common/nav.js:205-228` 仍承担页面宿主移动和进入/离开事件派发，因此目前属于 Vue 页面与兼容桥并存的过渡架构。

### 11.2 复评问题清单

| 优先级 | 问题与证据 | 优化建议 | 预期收益 | 影响范围 | 实施风险 |
|---|---|---|---|---|---|
| **P1** | 运维环境接口将环境记录整体展开，并额外返回硬件库密码 `node_password`，见 `Service/dfx_platform/ops.js:837-917`。服务入口直接挂载 `opsRouter`，未看到统一的 `platformSession.authorize`，见 `Service/api_server/server.js:225-240`。前端接口类型和 AI 参数组装也明确接收并使用多类密码，见 `frontend/src/api/ops.ts:252-259`、`frontend/src/modules/ops/opsAiModel.ts:318-337`。 | 将环境列表改为只返回展示字段。凭据按一次性、最小权限的动作接口读取，并按用户、环境归属和操作角色校验，同时记录审计日志。 | 减少浏览器、网络抓包和前端状态中的凭据暴露面。 | 运维页、AI 巡检、环境管理和鉴权中间件 | 需要调整前端预填流程和权限口径，可能影响现有自动下发。 |
| **P1** | 全局 CORS 仍为开放配置，见 `Service/api_server/server.js:72-77`。用户信息 Cookie 使用 `httpOnly: false`，见 `Service/api_server/modules/auth.js:225-235`。 | 按部署域名设置允许来源，启用 `HttpOnly`、`Secure` 和合适的 `SameSite`，前端需要展示的信息改由受控接口返回。 | 降低跨站读取和跨站请求风险。 | 登录会话和全部 API | 需要核对测试环境子路径、OAuth 回调和跨域调用方。 |
| **P2** | AI 运维详情操作列把 `action.id` 插入内联 `onclick`，只做 HTML 转义，见 `frontend/src/modules/testclaw-detail/testclawPageModel.ts:741-747`。HTML 转义不能阻止 JavaScript 语法注入，若服务端返回非数值字符串会形成 DOM XSS。 | 使用 Vue 事件绑定或事件委托传递 `dataset` 值。若必须生成字符串，应使用 JavaScript 字符串序列化并拒绝不符合 ID 格式的值。 | 消除数据上下文混用造成的脚本注入风险。 | AI 运维详情表格和异常详情弹窗 | 改动操作列渲染协议，需要补充回归测试。 |
| **P2** | `LegacyWidgets` 在应用外壳启动时为页面宿主 Teleport 全部页面组件，见 `frontend/src/app/layout/AppShell.vue:285-296`、`frontend/src/components/LegacyWidgets.vue:145-168`。页面宿主本身全部常驻于 `#page-cache`，见 `Web_UI/app.html:69-181`。隐藏页面仍需创建组件树并保留监听器和响应式状态。 | 仅常驻通用桥接组件。页面组件按当前路由懒加载，离开页面时销毁或采用明确的 keep-alive 白名单。 | 降低首屏初始化成本、内存占用和隐藏页面副作用。 | 全部前端页面和路由切换 | 需要重新设计旧全局桥接的生命周期，回归范围较大。 |
| **P1** | 当前前端源码与入库产物未完成一次可验证的构建闭环。校验器按源码树哈希和 `.build-meta.json` 判断产物，见 `scripts/check_console_assets.js:90-131`；当前工作区缺少 `Web_UI/console-assets/.build-meta.json`，`node scripts/check_console_assets.js` 失败。 | 恢复前端依赖、重建产物并更新清单，确保源码修复能进入实际页面。 | 前端构建、发布门禁和页面功能 | 需要完整前端依赖，构建可能产生较大产物变更。 |

### 11.3 本地复评命令与结果

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run check:webui` | 通过 | 页面挂载点、旧脚本下线断言和资源版本断言均通过。 |
| `npm run test:versions` | 通过 | 19 个脚本和样式引用的版本号一致。 |
| `node --check Service/dfx_platform/ops.js`、`node --check Web_UI/common/nav.js`、`node --check Web_UI/common/api.js` | 通过 | 本次静态检查涉及的 JavaScript 语法有效。 |
| `bash -n scripts/check_webui_anchors.sh` | 通过 | 锚点检查脚本语法有效。 |
| `node scripts/check_console_assets.js` | 未通过 | `frontend/src` 已有源码变更，但 `Web_UI/console-assets/.build-meta.json` 缺失，前端产物闭环未完成。 |
| `npm run test:node` | 部分通过 | 共 42 个测试，30 个通过，12 个因 `express`、`js-yaml` 等依赖缺失而失败。 |
| `npm run test:ratchet`、完整 Jest、Vitest、vue-tsc 和 Playwright | 未完成 | 当前工作区未安装完整 root 和 frontend 依赖，无法完成完整测试套件。未连接真实数据库、外部平台或测试服务。 |

### 11.4 最新结论

本次远端迁移已基本完成页面主体从旧脚本到 Vue 的收口，导航、页面宿主和 API 层仍保留兼容桥。当前非安全范围内最需要优先处理的是前端产物构建闭环、完整依赖测试、数据库迁移验收和 API 进程内任务迁移。明文凭据、CORS、Cookie、CSRF、权限审计和内联事件注入仍按用户指令保留为后续安全专项。

### 11.5 本轮第一章节修复结果

| 问题 | 修复内容 | 代码证据 |
|---|---|---|
| 新增流水线接口缺少真实身份校验 | 为批量同步、同步进度、规格明细增加严格平台身份中间件，保留旧接口兼容口径 | `Service/api_server/modules/platform-session.js:127-139`、`Service/api_server/server.js:230-239` |
| 批量同步没有产品隔离和数量上限 | 新增批量流水线归属检查，限制一次最多 50 个测试套 | `Service/dfx_platform/pipeline_product_guard.js:12-20`、`68-73` |
| 手动同步进度是进程全局状态 | 新增 `pipeline_sync_job` 迁移，任务按 `job_id + actor_id + product_code` 查询，重启中断任务按心跳租约回收 | `Service/dfx_platform/pipeline.js:1141-1348`、`database/migrations/20261229_223500_pipeline_sync_job.sql:1-28` |
| 规格统计误用例数口径 | 页面主卡片优先使用规格接口去重结果，没有规格接口数据时明确显示用例总数 | `frontend/src/modules/pipeline/PipelineDetailPage.vue:247-273`、`frontend/src/modules/pipeline/PipelineDetailPage.vue:1235-1250` |
| 规格名解析丢失 `real_case_name` | 规格名、环境和分类统一优先使用 `real_case_name` | `Service/dfx_platform/pipeline.js:3373-3404` |
| CRH 同步失败没有反馈 | history、任务组、用例查询和数据库写入失败会进入 `errors` 并使结果失败 | `Service/dfx_platform/pipeline.js:1466-1476`、`1535-1544`、`1619-1621`、`1687-1689` |
| 文档与接口清单过期 | 更新流水线 API 契约、API 清单、README 和部署说明 | `docs/api/pipeline.md:164-210`、`docs/api/MANIFEST.md:194-250`、`README.md:50-110`、`DEPLOY.md:256-260` |

本轮未修改密码泄漏、开放 CORS、Cookie 属性等第二章节安全问题，按用户要求保留为后续专项。真实 CRH、数据库和内部认证环境未连接，页面逻辑和静态检查已验证，外部数据链路仍需在具备环境后执行验收。

### 11.6 全局重构与文档检视

- `Web_UI/pages` 当前为空，业务页面位于 `frontend/src/modules`，`LegacyWidgets.vue` 和 `Web_UI/common/nav.js` 仍是兼容桥，属于已识别的过渡代码，不判定为死代码。
- `Service/dfx_platform/ai_session.js`、`docs/specs` 和历史 `changelog` 中仍有旧路径文字。这些内容记录历史变更背景，不能作为当前运行路径，已在本报告中明确区分。活动 README、部署指南和 API 清单已更新为当前路径。
- 未发现可以安全删除且没有运行时或历史引用的业务文件。本轮没有删除兼容桥和历史文档，避免影响页面宿主和回滚追溯。

### 11.7 非安全优化计划执行结果

本轮按用户授权执行除第六部分安全专项之外的计划。完成项和证据如下。

| 计划 | 结果 | 代码或文档证据 |
|---|---|---|
| API 初始化与路由注册拆分 | 完成首批边界拆分，服务入口保留基础设施和生命周期编排 | `Service/api_server/module-registry.js:1-89`、`Service/api_server/route-registry.js:1-103`、`Service/api_server/server.js:187-254` |
| 定时任务生命周期和重入保护 | 完成运行器抽取，增加 `start/stop` 和通用任务检查重入保护 | `Service/api_server/scheduler-runtime.js:1-139` |
| 硬件适配字段统一 | 完成环境记录和批量记录的共享领域模型 | `Service/export_service/hardware-domain.js:1-98`、`Service/export_service/hardware_adapter.js:96-124` |
| 前端兼容桥优化 | 业务页面改为 `defineAsyncComponent`，宿主协议暂时保留 | `frontend/src/components/LegacyWidgets.vue:65-104` |
| 请求体限制配置化 | 普通 JSON、报告 JSON 和 URL 编码请求体分级限制 | `config/request_limits.yaml:1-10`、`Service/api_server/server.js:72-82` |
| 前端产物校验稳定化 | Vite 写入 `.build-meta.json`，校验器使用源码树指纹，不再依赖 mtime | `frontend/vite.config.mjs:1-57`、`scripts/check_console_assets.js:103-190` |
| 核心 API 机器可读契约 | 已增加健康检查和流水线核心接口 OpenAPI JSON 及路由校验，完整 API 仍未覆盖 | `docs/api/openapi.json`、`scripts/check_openapi_contract.js:1-55` |
| 失效脚本清理 | 删除指向不存在文件的 `scheduler` 和 `inspect-scheduler` npm 脚本，增加脚本引用检查 | `package.json:5-25`、`scripts/check_package_scripts.js:1-28` |
| 部署文档和 systemd 模板 | 完成文档校正和模板补充 | `deploy/ops-platform.service.example:1-15`、`DEPLOY.md:380-405` |

以下任务因当前环境阻塞后跳过，未宣称完成。

- 数据库迁移未执行。当前环境缺少 `mysql2/promise`，且未连接测试数据库。
- 前端产物未重建。当前环境缺少 `vite`、`vue-tsc` 和完整前端依赖。
- 真实 CRH、内部认证、执行机和浏览器验收未执行。
- 独立 Worker、任务队列和 SSH 完全移出 API 进程需要部署方案、任务迁移和真实环境回归，因此保留当前运行器抽取和重入保护，未直接改变生产执行模型。
- Vue 兼容桥仍保留，懒加载已完成，桥接协议的删除需要后续浏览器回归。

第六部分安全专项全部未执行，包含密码返回、敏感配置、CORS、Cookie、CSRF、权限审计和内联事件注入。
