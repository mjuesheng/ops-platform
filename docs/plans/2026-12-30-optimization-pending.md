# 非安全优化未完成项清单

> 代码复核基线：已推送提交 `c3233a2`。
> 当前清单记录非安全优化中仍未完成或未验证的项目。文档校正提交不改变本清单的代码基线。
> 范围说明：第六部分安全专项按用户指令排除，不作为本清单的待执行任务。

## 执行规则

- 按编号顺序执行。
- 当前项被环境、依赖或外部系统阻塞时，保留阻塞证据并继续后续项。
- 每项完成后补充验证命令、结果和回滚方式。
- 数据库、真实外部平台和生产部署必须使用具备权限的测试环境或发布窗口。

## 待完成清单

### PENDING-01 数据库迁移和任务表验收

- 状态：阻塞
- 依据：`database/migrations/20261229_223500_pipeline_sync_job.sql`
- 阻塞原因：当前工作区未安装完整依赖，无法加载 `mysql2/promise`，且未连接测试数据库。
- 下一步：安装项目依赖，执行 `npm run migrate -- --env=debug --status`，再执行迁移。
- 验收标准：
  - `pipeline_sync_job` 表和索引创建成功
  - 迁移记录写入 `migration_lock`
  - 批量同步返回 `job_id`
  - 跨操作者、跨产品读取任务返回 404
  - 超过 50 个流水线 ID 返回 409
  - 服务重启后任务状态按心跳租约收敛
- 风险：迁移版本不匹配或已有数据库结构存在差异。

### PENDING-02 前端依赖、构建产物和资源清单

- 状态：阻塞
- 依据：`frontend/vite.config.mjs`、`scripts/check_console_assets.js`
- 阻塞原因：当前工作区缺少 `vite`、`vue-tsc`、`pinia`、`vitest` 等完整前端依赖，源码与入库产物也尚未完成一次构建闭环。
- 下一步：恢复 root 和 frontend 依赖，执行以下命令。

```bash
cd frontend && npm install
npm run typecheck
npm run build
cd ..
node scripts/check_console_assets.js --write
npm run test:assets
```

- 验收标准：
  - `vue-tsc` 通过
  - Vite 构建成功
  - `Web_UI/console-assets/.build-meta.json` 与源码树指纹一致
  - `console-assets.manifest.json` 更新
  - `npm run test:assets` 通过
  - 页面引用的新资源版本可访问
- 风险：依赖版本差异导致类型错误或构建产物变化过大。

### PENDING-03 完整测试套件

- 状态：阻塞
- 阻塞原因：root 缺少 Jest，frontend 缺少 Vitest 及相关依赖。当前 `npm run test:node` 共 42 个测试，30 个通过，12 个因 `express`、`js-yaml` 等模块缺失而失败。
- 下一步：完成 PENDING-02 后执行以下测试。

```bash
npm test -- --runInBand
npm run test:node
npm run test:ratchet
cd frontend && npm run test && npm run typecheck
cd ..
npm run test:e2e
```

- 验收标准：
  - Jest API 测试通过
  - node:test 测试通过
  - ratchet 基线无新增失败
  - frontend Vitest 和 `vue-tsc` 通过
  - Playwright 核心页面通过
- 风险：完整测试可能暴露已有历史失败，需要区分本轮回归和基线失败。

### PENDING-04 真实数据和外部系统集成验收

- 状态：阻塞
- 依赖：PENDING-01、PENDING-02、PENDING-03
- 外部系统：测试 MySQL、CRH、内部认证、执行机、硬件信息平台和浏览器环境。
- 验收范围：
  - 登录后访问新增流水线接口
  - 产品切换后的数据隔离
  - CRH history、任务组、用例查询和结果写入失败反馈
  - 规格统计和 `real_case_name` 解析
  - 环境、流水线、运维页面基本操作
  - 报告接口在 2 MB 和 50 MB 边界下的行为
- 风险：内部认证、数据机和特殊网络策略无法在本地复现。

### PENDING-05 独立迁移发布和回滚演练

- 状态：待测试环境可用后执行
- 依据：`OPS_AUTO_MIGRATE=0`、`npm run migrate`
- 下一步：
  1. 备份测试数据库
  2. 独立执行迁移
  3. 使用 `OPS_AUTO_MIGRATE=0` 启动服务
  4. 完成健康检查和接口冒烟
  5. 演练恢复备份和应用回滚
- 验收标准：API 启动不会隐式修改 schema，迁移失败阻止发布，回滚步骤可执行。
- 风险：迁移和应用版本不匹配时可能导致服务不可用。

### PENDING-06 Worker 和任务队列迁移

- 状态：待架构决策和运行环境
- 依据：`Service/api_server/scheduler-runtime.js` 已完成运行器抽取和重入保护。
- 下一步：
  - 选择数据库队列或消息队列方案
  - 设计任务表、租约、心跳、幂等键、重试和死信状态
  - 创建独立 worker 进程
  - 迁移采集、巡检、流水线同步、审核回收和问题同步任务
  - 增加多实例竞争和重启恢复测试
- 验收标准：API 进程不执行长任务，多实例不重复执行，任务可恢复、重试和追踪。
- 风险：任务状态迁移遗漏、重复执行和部署复杂度增加。

### PENDING-07 SSH 远程执行隔离

- 状态：依赖 PENDING-06
- 依据：`Service/export_service/inspection_service.js:30-64`
- 下一步：将巡检、升级和监控安装中的 SSH 操作迁移到 worker，增加连接超时、命令超时、取消和并发限制。
- 验收标准：SSH 阻塞不会拖慢 API，同一环境不会出现冲突并发，失败任务可重试。
- 风险：执行状态和 API 状态不一致，需要真实 SSH 环境回归。

### PENDING-08 Vue 兼容桥完全收口

- 状态：部分完成，等待浏览器回归
- 已完成：`LegacyWidgets.vue` 中业务页面使用异步组件。
- 待完成：
  - 按路由懒加载和销毁页面组件
  - 明确 keep-alive 白名单
  - 清理不再需要的 Teleport 宿主
  - 删除旧导航桥和无引用兼容代码
  - 补充浅色、暗色和多页面切换回归
- 验收标准：隐藏页面不创建业务组件树，页面切换无残留监听器，旧入口清理后路由仍可用。
- 风险：全局弹窗、页面事件和历史入口依赖兼容桥。

### PENDING-09 硬件领域模型真实数据兼容验证

- 状态：部分完成，等待硬件数据源
- 已完成：字段归一逻辑集中到 `hardware-domain.js`。
- 待完成：使用真实环境数据验证单节点、集群、产品、架构、维护人、状态和版本字段。
- 验收标准：新旧硬件数据均能生成稳定 `envKey`，页面展示字段与硬件平台一致，历史数据无回归。
- 风险：历史字段缺失或字段含义不一致。

### PENDING-10 性能和容量验证

- 状态：待测试环境可用后执行
- 测试范围：
  - API 并发和大请求边界
  - 流水线批量同步 1、10、50 个 ID
  - 多实例定时任务竞争
  - 页面首屏和路由切换性能
  - 长时间任务的内存、连接池和日志增长
- 验收标准：形成基线数据，确认 P95 延迟、错误率、内存和数据库连接池均在目标范围内。
- 风险：当前没有生产规模数据，静态分析不能替代压测。

## 排除项

第六部分安全专项不在本清单执行范围，包括敏感配置迁移、CORS、Cookie、CSRF、
密码返回移除、权限审计和内联事件注入修复。

## 本次文档校正

- 更新架构报告和本清单的代码复核基线，移除已推送状态的过期描述。
- 修正 systemd 模板、OpenAPI 文件和前端构建校验的现状描述。
- 记录当前依赖缺失、前端产物缺少 `.build-meta.json` 以及 Node 测试的实际结果。
