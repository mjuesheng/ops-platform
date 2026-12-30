# AGENTS.md — dfx-ops-console 开发规格（唯一事实来源）

> 本文件是 dfx-ops-console 项目**全部开发规格、验收规则、变更边界与运维约定**的唯一事实来源，面向所有 AI Agent 与开发者。
> 修改任何代码/文档前先读本文件；其他规范/指引文档只保留指针或技术参考，不再重复维护规则；规则变更只改本文件，并按 §4 写 changelog。

## 1. 文档定位与维护

| 文档 | 角色 |
|---|---|
| `AGENTS.md`（本文件） | 全部开发规格、验收规则、变更边界、运维约定的唯一事实来源 |
| `README.md` | 项目概述、功能模块、目录结构、技术栈、启动方式参考 |
| `DEPLOY.md` | 部署与故障排查步骤参考（其中的规范要求以本文件为准） |
| `docs/platform-integration.md` | 平台改版说明与产品口径背景参考 |
| `docs/api/*.md` | 按模块的接口文档（接口增改必须同步，见 §9） |
| `docs/design/`、`docs/specs/`、`docs/plans/`、`docs/superpowers/` | 设计与历史方案归档，不作为规则来源 |
| `Service/assistant/CLAUDE.md` | 平台内置 AI 助手的运行时提示（会复制到助手 home），不是开发规范 |
| `/root/workspace/CLAUDE.md` | 工作区级通用工作原则与工具规范（对 `/root/workspace` 下所有项目生效） |

- 通用工作原则（先查源码再推理、不随意改代码、存疑上报、删除/覆盖/强制 git/发布部署先确认、不跳过 pre-commit 与签名、不在授权范围外操作外部系统）适用于本仓库，详细表述见 `/root/workspace/CLAUDE.md`。
- 冲突处理：本文件与参考文档冲突以本文件为准；与 `/root/workspace/CLAUDE.md` 冲突时，项目范围内以本文件为准。

## 2. 工作原则与红线（强制）

### 2.1 工作原则

1. **不随便改代码** — 分析结果与修复建议先与用户确认再执行。
2. **查源码再推理** — 对接口、参数有疑问先查源码/文档查证，不臆测。
3. **存疑必上报** — 不清楚的地方如实告知用户。
4. **质量优先** — 能一次做好的不分两次；但范围受控（见 §2.2）。
5. 删除/覆盖文件、git 强制操作、发布/部署命令 → 先确认再执行；不在用户明确授权范围外操作外部系统。

### 2.2 变更边界（红线）

| # | 规范 | 级别 |
|---|---|---|
| 2.2.1 | 生产 `/root/workspace/ops-platform` 只读：禁止写文件、重启、变更状态命令、补丁/部署包；仅允许 `cat`/`grep`/`diff` 与只读 SQL | 强制 |
| 2.2.2 | 修复/重构仅落测试环境 `/root/workspace/ops-platform-v2`；生产变更须用户明确授权 | 强制 |
| 2.2.3 | 红线公共资产（`Web_UI/common/*`、`Web_UI/css/*`、`Web_UI/app.html`、`console-assets/*`、`frontend/src/shell.css`、`frontend/src/components/*`）改动前说明影响面并取得确认、备份；任务内用户已明确授权的同类操作（如改写已授权范围内的公共资产、重建 `console-assets`、版本号盖章）沿用至任务剩余部分，不每轮重复请示；超出授权范围或新增类型仍须先确认 | 强制 |
| 2.2.4 | 变更前比对远端文件 sha256/mtime；不一致停止并确认，禁止覆盖别人改过的文件 | 强制 |
| 2.2.5 | 改动前备份至 `/root/backups/<任务>-<yyyyMMdd_HHmmss>/` 并生成 `MANIFEST.sha256`；交付说明写清改了哪些文件、影响面、回滚步骤 | 强制 |
| 2.2.6 | 改动只落在需求范围：不加未要求的"顺手优化"，不重构相邻代码，不改无关页面；发现别处问题仅报告 | 强制 |
| 2.2.7 | 只读页面/模块禁止保留写入入口；旧实现退役后删除旧文件并更新测试 | 强制（重构） |
| 2.2.8 | 前端重构保持接口路径、字段、错误文案口径不变；契约兼容优先 | 强制 |
| 2.2.9 | `Web_UI/base-path.js` 仅在本地副本（根路径 fixture）置 `BASE=''`，严禁回传测试环境/远端仓库 | 强制 |
| 2.2.10 | 提交仅包含本次需求范围改动；任务内他人/父会话的未提交改动不得 `git add -A` | 强制 |

## 3. 项目与环境事实

### 3.1 技术栈与目录

- 后端：Node.js Express REST API（入口 `Service/api_server/server.js`），MySQL，Python 巡检脚本（`Service/dfx_opr/`）。
- 前端：Vue 3 + TypeScript + Vite + naive-ui + Vue Router + Pinia；框架入口 `frontend/src/main.ts`；构建产物 `Web_UI/console-assets/console.js`、`console.css`。全部页面已迁入 Vue 模块，以 `<dfx-*-page>` 挂载于 `Web_UI/app.html`（`LegacyWidgets.vue` 同时保留按钮/分页/状态/表格等少量仍被引用的 `dfx-*` 桥）；旧 `Web_UI/pages/*.js` 已全部迁出并删除，页面继续使用原 Express 接口。
- 旧前端（legacy）：`Web_UI/app.html` + `Web_UI/common/*.js` + `Web_UI/css/*`（`Web_UI/pages` 已清空删除）。
- 目录：`frontend/`（Vue 源码）、`Web_UI/`（旧前端与构建产物）、`Service/`（后端：`api_server/` 服务入口与平台路由、`dfx_platform/` 业务模块、`export_service/` 外部服务、`scheduler/`、`result_server/`、`utils/`）、`config/`（配置）、`database/`（迁移）、`docs/`（文档）、`scripts/`（护栏脚本）、`tests/`（Jest API / e2e / node:test）、`changelog/`（变更记录）。
- 数据库表（主要）：`env_info`、`pipeline_info`、`case_failure`、`case_result`、`inspection_result`、`inspection_log`、`issue_info` 等（详见 README/DEPLOY）。

### 3.2 仓库与运行环境

| 环境 | 路径 | 说明 |
|---|---|---|
| 生产 | `/root/workspace/ops-platform` | **只读**（§2.2.1）；服务 `dfx-ops-console.service`，端口 80，日志 `/var/log/dfx-ops-console/` |
| 测试（本仓库） | `/root/workspace/ops-platform-v2` | 唯一可改环境；服务 `ops-platform-v2-test.service`；对外 `http://cop.sangfor.com/test/`（`OPS_PUBLIC_BASE_PATH=/test`、`OPS_DISABLE_SCHEDULER=1`、`OPS_LISTEN_HOST=127.0.0.1`） |
| 本地副本 | `D:\core3\_ops-refactor\_work\ops-platform-v2-local` | 本机 UI/e2e 工作副本（§7.4） |

- 端口：`config/environment.yaml` 的 `port`（测试库当前 18091，经反向代理对外 `/test/`）；`debug_port`（默认 8099，`--debug` 时启用，本机调试访问 `http://127.0.0.1:8099`）；生产 80。未指定环境时**默认操作 Debug/测试环境**，不操作生产。
- 远端 Node：`export PATH=/usr/local/nodejs/bin:$PATH`（v24）；前端构建需 Node 24。
- 服务重启：测试 `systemctl restart ops-platform-v2-test.service`，查看 `journalctl -u ops-platform-v2-test`；生产 `systemctl restart dfx-ops-console.service`（只读，禁止执行）。
- 数据库：`config/database.yaml`；`platform_db.production` 与 `debug` 当前同名 `dfx_ops_console`（调试库按需在配置中另配）；平台数据库 `support` 账号。硬件数据源为硬件信息平台 REST API（`config/hardware_api.yaml`，默认 `http://10.103.93.146:80`，默认账号 `admin`，凭据仅在配置文件中维护，不写入文档/日志）；`config/database.yaml` 的 `hardware_db` 段为历史遗留，不再直连。
- 迁移：`database/migrate.js`，`--env=debug` / `--env=prod`，`--status` 查看；服务默认自动执行待执行迁移，发布流程可设置 `OPS_AUTO_MIGRATE=0`，在独立迁移完成后启动服务（规则见 §10）。
- 权限/登录：沿用 IDTrust 回调；`OPS_PLATFORM_ADMIN_IDS`（管理员，可维护环境归属）、`OPS_PLATFORM_OPERATOR_IDS`（操作员，可提交接入/升级）、其他已认证用户只读；测试服务当前设 `OPS_PLATFORM_ADMIN_IDS=*`；升级下载来源 `OPS_UPGRADE_DOWNLOAD_ORIGINS=*`（测试）。
- 本机测试登录（仅本机调试实例有效）：PowerShell 启动 —
  ```powershell
  $env:OPS_PLATFORM_TEST_AUTH = '1'
  $env:OPS_PLATFORM_TEST_ROLE = 'viewer'  # viewer 默认 / operator（接入和升级） / admin（含环境归属管理）
  npm start -- --debug
  ```
  访问 `http://127.0.0.1:8099`；正常启动登录走 IDTrust，关闭测试登录需清除 `OPS_PLATFORM_TEST_AUTH` 后重启。
- 前端构建：`frontend/` 下 `npm ci` + `npm run build`（Node 24）；产物写入 `Web_UI/console-assets/`；`npm run dev` 监听重建并沿用 Express 预览。

### 3.3 产品口径

- 顶部产品选择器作用于当前标签页 URL（刷新/收藏/分享保留）；**不提供"全部产品"**，未指定时默认 HCI&SCP；切换具体产品重新加载业务数据，详情页切换返回对应列表；URL 中 `platform_product` 只接受 `hci`/`hosted_cloud`/`acg`/`ske`，其它值（含历史 `all` 与合并前的 `scp`）自动回落 `hci` 并改写地址栏。
- 当前产品分类（2026-12-23 起 HCI 与 SCP 合并为 HCI&SCP，新增托管云；2026-12-28 起 SKE 从 HCI&SCP 拆出为独立产品；内部编码沿用 `hci`）：

| 顶部产品 | 历史产品编码 |
|---|---|
| HCI&SCP | HCI、HCI_SEC、SCP |
| 托管云 | HOSTED_CLOUD |
| ACG | ACG |
| SKE | SKE、SKE_BUSINESS |

- 产品归一仍以 `Service/api_server/modules/product-codes.js` 的 `canonicalProduct`/`aliasesFor` 为准（`scp`/`hci_sec` 归一为 `hci`，`ske_business` 归一为 `ske`）；历史库数据迁移见 `database/migrations/20261223_181200_merge_hci_scp_product.sql`（当时 `ske`/`ske_business` 记录已归入 `hci`，SKE 拆出后不自动回迁）。问题管理仅支持 HCI&SCP：侧栏入口仅 `hci` 显示，接口对非 `hci` 的产品请求返回 400 `问题管理仅支持 HCI&SCP 产品`。

- 产品选择用于查询、统计、详情、附件与业务操作的目标校验。`platform_product_code` 为空的历史记录不会出现在任何产品列表里，只能由管理员在"环境归属"（`GET/PUT /api/platform-products/assignments`）指定归属后恢复可见；升级历史有独立兼容规则（见升级中心说明）。产品选择是数据筛选功能，平台访问权限仍由原登录与业务权限控制。
- 巡检与部分资源历史在写入时保存产品快照，计划依照所属计划或原始版本分类。
- 千流 TP 项目/版本映射见 `config/tp_proxy.yaml` 的 `productProjects`（HCI 用原项目 301 与默认版本 89；SCP、ACG 需现场值）；GitLab 共享仓库可用 `product::<code>` 标签区分业务，专属仓库映射见 `config/gitlab.yaml`。

### 3.4 产品与 SSH 参数

| 产品 | 前台用户 | SSH 用户 | SSH 端口 | 节点表 |
|---|---|---|---|---|
| HCI | admin | root | 22 | node |
| HCI_SEC | sysadmin | sysadmin | 22 | node |
| SCP | admin | sysadm | 22345 | vnode |

- HCI/SCP 环境 SSH 连接密码需追加固定后缀，代码中做幂等拼接（`password.includes(后缀)` 判断，如 `Service/dfx_platform/batch_ops.js:25`、`Service/dfx_platform/experience.js:398`）；新增 SSH 逻辑须保持一致，后缀不得写入前端或日志。

## 4. 修改、提交与评审（强制）

### 4.1 修改流程

1. **写 changelog**（`changelog/YYYY-MM-DD_HHMMSS_<简述>.md`）：时间、范围（文件）、备份路径、生产变更、改动、验证命令与结果、回滚步骤。
2. **提交**：`git add <本次文件>` + `git commit`；提交信息 `type(scope): 中文描述`，正文列改动点、测试、验收、产物/迁移说明。类型：`feat` 新功能、`fix` 修复、`docs` 文档、`refactor` 重构、`style` 格式、`test` 测试。
3. **重启服务**：按环境执行（测试 `systemctl restart ops-platform-v2-test.service`；生产只读）。
4. **禁止 `git undo commit`**；需要回滚时用新的提交覆盖。

| # | 规范 | 级别 |
|---|---|---|
| 4.1.1 | 修改流程：写 changelog → `git add`/`git commit` → 按环境重启服务；禁止 `git undo commit`；回滚以新提交覆盖 | 强制 |
| 4.1.2 | 同一修复的后续补丁合并原 changelog；跨天修复新建 changelog 文件 | 强制 |
| 4.1.3 | changelog 内容：时间、范围（文件）、备份路径、生产变更、改动、验证命令与结果、回滚步骤 | 强制 |
| 4.1.4 | 提交信息 `type(scope): 中文描述`；正文列改动点、测试、验收、产物/迁移说明 | 强制 |
| 4.1.5 | 提交仅包含本次需求范围改动；他人/父会话未提交文件不纳入提交 | 强制 |
| 4.1.6 | 提交前自查：`node --check` 语法检查 + `bash scripts/review_hook.sh`；review_hook 检查 `console.log`、`TODO/FIXME`、硬编码凭据、空 `try/catch`，error 级必须处理 | 强制 |

### 4.2 提交前检查流程

```
修改代码
  → 自行审查：node --check 语法检查 + bash scripts/review_hook.sh 扫描问题
  → 新增/更新对应功能测试用例（覆盖正常/异常/边界/回归测试点）
  → 按改动层级验证（§7.2 分层验证）：L0/L1/L2
  → UI 改动：本地浏览器/本地 Playwright 真实页面验收（截图/DOM/console）
  → 运行对应测试（L0/L1 只跑该模块；L2 全量）
  → 改了后端/接口：bash docs/api/check_apis.sh 自检 + 同步 docs/api/ 文档（§9）
  → 改了 Web_UI/app.html 或前端产物：bash scripts/check_webui_anchors.sh（§8.4）
  → git commit（自动触发 review_hook.sh 扫描变更文件）
  → 推送远端（上传前比对 sha，§2.2.4）
```

### 4.3 Review Hook

`scripts/review_hook.sh` 随 `git commit` 自动触发：ESLint（若安装）扫描 JS 格式/语法；AI Review 检测 `console.log` 残留、硬编码凭据、SQL 注入风险、空 try/catch、未捕获异步错误、TODO/FIXME。仅提醒不阻塞，但 error 级必须处理。

## 5. 服务管理与常用操作

### 5.1 服务管理

| 环境 | 服务名 | 端口 | 日志路径 |
|---|---|---|---|
| 生产（只读） | `dfx-ops-console.service` | 80 | `/var/log/dfx-ops-console/` |
| 测试 | `ops-platform-v2-test.service` | 18091（代理 `/test/`） | `journalctl -u ops-platform-v2-test` |

- 生产重启命令 `systemctl restart dfx-ops-console.service` 仅记录，**禁止在任务中执行**。
- 测试服务重启 `systemctl restart ops-platform-v2-test.service`；部署/验证步骤见 `DEPLOY.md`（其中规则以本文件为准），部署后检查 `/test/app.html` 返回 200 且引用新产物版本。

### 5.2 Grafana 仪表板

- Grafana 仪表板归档配置仅存在于生产仓库 `/root/workspace/ops-platform/config/monitor.json`（测试环境仓库无此文件）；部署路径 `/var/lib/grafana/dashboards/monitor.json`。
- 修改流程（强制顺序，属生产变更，不在测试环境任务中直接操作）：先改归档副本，再同步到部署路径，同步后确认 Grafana 刷新后生效。禁止跳过归档直接改部署路径。

### 5.3 常用操作速查

```bash
# 查看服务状态
systemctl status ops-platform-v2-test.service
journalctl -u ops-platform-v2-test -n 50 --no-pager
# 查看应用日志（生产路径示例）
tail -f /var/log/dfx-ops-console/api_server.log
# 后端语法检查
node --check Service/api_server/server.js
# 运行测试
npm test                         # 全部 Jest API 测试
npx jest tests/api/ops.test.js   # 单模块
npm run test:node                # node:test 增量模块测试
npx playwright test              # E2E（需服务/本地环境，见 §7.4）
npx playwright test tests/e2e/platform-product-shell.spec.js
# 接口文档自检
bash docs/api/check_apis.sh
# 核心契约和脚本引用检查
npm run test:openapi
npm run test:scripts
# 迁移状态/执行
node database/migrate.js --env=debug --status
node database/migrate.js --env=debug
```

- 新增数据库字段/表：写迁移文件（§10 命名 `YYYYMMDD_HHMMSS_<简述>.sql`）→ 提交 → 调试环境执行 → 测试验证 → 生产执行（生产只读，需授权）。
- 新增 API 接口：在 `Service/dfx_platform/` 或 `Service/api_server/modules/` 加路由 → 更新 `docs/api/` 模块文档 → 同步副本与 `tests/api/` → 运行 `bash docs/api/check_apis.sh` → 提交并重启（测试服务）。
- 修 bug：改代码 → 写/改 changelog → 提交 → 重启（测试）。

## 6. 编码规范

### 总则（强制，最高优先级）

所有重构必须符合以下约束：

1. **行为等价**：非需求变更不得改变接口、字段、文案、交互、错误口径。
2. **组件与架构复用**：前端使用 naive-ui 与现有 CSS 变量、页面骨架，不新增设计体系；后端沿用现有模块、路由、日志、配置结构。
3. **语言与框架**：Vue 3 `<script setup lang="ts">` + Composition API；类型化 props/emits；`shallowRef` 优先；生命周期清理；稳定 key；防竞态；`vue-tsc` 零错误；禁止 `any`（细则见 §6.1、§6.4）。
4. **分层清晰**：页面只负责编排与交互；纯逻辑使用 `*Model.ts`；详情/表格独立组件；可复用状态逻辑使用 `useXxx`；禁止大段复制。
5. **契约兼容**：保留既有 DOM 锚点、class、localStorage 键、全局桥接、接口字段、错误文案；桥接必须在卸载时清理。
6. **范围受控**：仅修改需求涉及的页面与逻辑；相邻问题仅报告；公共资产改动前说明影响面并备份（§2.2）。
7. **验证完备**：按 §7 补测试，按 §7.2 分层验证；所有 UI 改动须在本地真实浏览器验证并留证；独立验收、全量回归、破坏性验证仅用于 L2 或用户明确要求。
8. **代码整洁**：无未用代码/导入/变量/参数、`console.log`、空 `catch`、硬编码凭据。

违反任一总则视为不合格。

### 6.1 命名与格式

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 1.1 | `vue-tsc --noEmit` 零错误 | 强制 | 前端 |
| 1.2 | 满足 `strict`、`noUnusedLocals`、`noUnusedParameters`；无未用变量/参数/导入 | 强制 | 前端 |
| 1.3 | 禁止 `any`；接口数据定义类型；`unknown` 收窄后赋值 | 强制（新代码） | 前端 |
| 1.4 | 目录名 kebab-case；组件 PascalCase；纯逻辑 `xxxModel.ts`；组合式函数 `useXxx.ts` | 建议 | 前端 |
| 1.5 | 单测与源码同目录同名：`Foo.vue` ↔ `Foo.test.ts`；`xxxModel.ts` ↔ `xxxModel.test.ts` | 建议 | 测试 |
| 1.6 | 后端文件名以 snake_case 为主（历史 kebab 文件不改名）；领域模块按既有约定导出 `init`/`router` 等 | 建议 | 后端 |
| 1.7 | legacy 页面入口函数沿用 `initXxx`/`destroyXxx` 命名（历史 `sc*`/`pl*`/`ml*`/`el*` 前缀不再新增） | 建议 | legacy |
| 1.8 | 缩进：前端 Vue/TS 2 空格；后端 JS 沿用所在文件既有缩进（`server.js` 4 空格，`Service/dfx_platform/env.js` 2 空格）；仓库无 `.editorconfig` | 建议 | 各自 |
| 1.9 | 用户可见文案、注释、日志、changelog 使用中文 | 建议 | 全局 |
| 1.10 | 私有字段不使用下划线前缀；历史 `_xxx` 仅用于兼容 | 建议 | 全局 |
| 1.11 | 前端 ES6+ 语法；模板字符串拼接（新页面用 Vue 模板而非拼 HTML，见 §6.3 的 3.1）；`fetch` 统一走 API 层（见 §6.3 的 3.2）；CSS 变量管理主题色 | 强制 | 前端 |

### 6.2 目录与模块划分

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 2.1 | 前端按领域分模块 `frontend/src/modules/<domain>/`；统一请求层 `api/`（按域 `api/<domain>.ts`，底层仅 `api/client.ts`）；公共组件 `components/`；外壳/路由 `app/`；全局状态 `stores/`；组合式逻辑 `composables/`；纯数据处理 `common/` | 建议 | 前端 |
| 2.2 | 页面复杂必须拆分：页面仅状态与交互；详情独立组件；纯逻辑 `*Model.ts` | 建议 | 前端 |
| 2.3 | 页面统一以 `<dfx-*-page>` 挂载于 `Web_UI/app.html`；`Web_UI/pages/*.js` 已全部迁出并删除，禁止再新增 legacy 页面脚本 | 建议 | 前端 |
| 2.4 | 后端按领域分模块：业务路由 `Service/dfx_platform/<domain>.js`；平台路由 `Service/api_server/modules/*`；在 `Service/api_server/server.js` 以 `app.use(...)` 注册 | 强制 | 后端 |
| 2.5 | 迁移文件目录 `database/migrations/`；一次改动一文件；命名 `YYYYMMDD_HHMMSS_<简述>.sql` | 强制 | 数据库 |
| 2.6 | API 文档按模块放 `docs/api/<模块>.md`；索引 `docs/api/README.md`；`MANIFEST.md` 由脚本生成 | 强制 | 后端/接口 |
| 2.7 | 测试目录：Jest API `tests/api/*.test.js`；E2E `tests/e2e/*.spec.js`；node:test `tests/*.node.cjs` / `*.test.cjs`；前端单测与源码同目录 | 强制 | 测试 |
| 2.8 | changelog 放 `changelog/YYYY-MM-DD_HHMMSS_<简述>.md` | 强制 | 提交 |
| 2.9 | `.gitignore` 排除依赖、日志、运行时凭据、测试产物 | 强制 | 仓库 |

### 6.3 代码分层与依赖

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 3.1 | 新页面以 Vue 模板/组件渲染；禁止拼接 HTML | 强制 | 前端 |
| 3.2 | 页面/组件/Model 统一通过 `frontend/src/api/<domain>.ts` 访问接口；仅 `api/client.ts` 可调用底层 `fetch`，禁止散落裸 `fetch`；服务端分页参数与响应口径见 `api/pagination.ts`，新页面服务端分页优先复用 `composables/useServerPage.ts`（既有页面暂保持各自分页契约，后续迁移再切换） | 强制 | 前端 |
| 3.3 | 子组件通过 props/emits 通信；禁止直接访问父组件状态 | 建议 | 前端 |
| 3.4 | 跨组件状态使用 Pinia（`stores/`） | 建议 | 前端 |
| 3.5 | legacy 桥接迁入自定义元素（`LegacyWidgets.vue`），负责挂载与销毁 | 建议 | 前端 |
| 3.6 | 路由使用 `vue-router`（`RouterLink` / `useRouter().push`）；禁止修改 `window.location.hash` | 建议 | 前端 |
| 3.7 | 后端领域文件：纯函数导出供单测 + `router.get/post/...`；跨模块通过 `require` 引入 | 建议 | 后端 |
| 3.8 | 鉴权中间件在 `server.js` 集中注册；领域文件不得绕过平台产品与身份隔离守卫 | 强制 | 后端 |
| 3.9 | 依赖方向：页面 → 组件/Model/API；Model 不反向引用组件；composable 不依赖具体页面 | 建议 | 前端 |

### 6.4 Vue 组件规范

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 4.1 | 仅使用 Composition API 与 `<script setup lang="ts">`；禁止 Options API | 强制 | 前端 |
| 4.2 | `shallowRef` 优先：整块替换的数据使用 `shallowRef`；仅局部深层响应式状态使用 `ref`/`reactive` | 强制（新代码） | 前端 |
| 4.3 | 不解构 `defineProps` 的响应式属性；使用 `const props = defineProps<...>()` 与 `props.x` | 建议 | 前端 |
| 4.4 | `defineProps`/`defineEmits` 使用类型声明；事件载荷标注类型 | 强制（新代码） | 前端 |
| 4.5 | 可复用状态逻辑封装为 `useXxx` composable，返回含 ref 的普通对象 | 建议 | 前端 |
| 4.6 | 副作用必须清理：定时器、事件监听、`fetch`/`AbortController`、ResizeObserver 在 `onBeforeUnmount`/`onWatcherCleanup` 中释放 | 强制 | 前端 |
| 4.7 | 列表 key 使用稳定唯一业务 id；禁止数组下标作为 key | 建议 | 前端 |
| 4.8 | 大型列表/复杂组件按需使用 `v-memo`、`v-once`、`KeepAlive`、`Teleport`、`Suspense`；不得破坏既有交互 | 建议 | 前端 |
| 4.9 | 复用 naive-ui 组件（`NDataTable`、`NInput`、`NButton`、`NFlex`、`NDrawer`、`NDescriptions`、`NCard`、`NCollapse` 等）；禁止另造控件与视觉体系 | 强制 | 前端 |
| 4.10 | 样式仅做布局补充：`<style scoped>` + 既有 CSS 变量；覆盖 naive 内部使用 `:deep()`；禁止新增设计体系 | 强制 | 前端 |
| 4.11 | 加载/错误/空状态显式建模；错误文案面向用户可读 | 强制（新代码） | 前端 |
| 4.12 | 异步数据防竞态：使用 `AbortController` 或请求序号；过期/卸载后的响应不得写回状态 | 强制（新代码） | 前端 |
| 4.13 | 保留既有 DOM 锚点、class、localStorage 键、事件名、全局函数；新增元素提供稳定 id 与 `aria-label` | 强制（兼容） | 前端 |
| 4.14 | `window` 全局声明集中于 `frontend/src/legacy.d.ts`；新增代码避免 `window as unknown as`，存量可逐步迁移 | 建议 | 前端 |
| 4.15 | 优先 TypeScript；双向绑定使用 `defineModel`；暴露接口使用 `defineExpose`；组件选项/插槽声明使用 `defineOptions`/`defineSlots` | 建议 | 前端 |
| 4.16 | `watchEffect` 异步副作用使用 `onWatcherCleanup` 或重新执行前取消前序请求；`flush` 按 DOM 读取时机选择，`sync` 慎用 | 建议 | 前端 |

### 6.5 后端服务规范

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 5.1 | 使用 `async/await`；`try/catch` 捕获异常 | 强制 | 后端 |
| 5.2 | 接口或实现变更同步 `docs/api/` 模块文档、`testclaw-agents` 副本与 `tests/api/` 用例，并运行 `bash docs/api/check_apis.sh` 更新 `MANIFEST.md` 自检；实现与文档不一致禁止提交 | 强制 | 后端/接口 |
| 5.3 | 禁止硬编码常量/配置/魔法数字（端口、URL、阈值、状态值、超时）；统一放 `config/index.js` 或 `config/*.yaml` | 强制（新代码） | 后端/配置 |
| 5.4 | 数据库查询必须参数化；JOIN 保证 collation 一致（如 `COLLATE utf8mb4_0900_ai_ci`） | 强制 | 后端 |
| 5.5 | 迁移流程：写迁移文件 → 提交 → 调试环境执行 → 测试通过 → 生产执行（生产只读，需授权） | 强制 | 数据库 |
| 5.6 | Grafana 仪表板：归档配置仅存在于生产仓库 `/root/workspace/ops-platform/config/monitor.json`（测试环境仓库无此文件）；修改时先改归档副本再同步 `/var/lib/grafana/dashboards/monitor.json`，属生产变更，不在测试环境任务中直接操作（§5.2） | 强制（生产变更） | 配置（生产） |
| 5.7 | HCI/SCP 环境 SSH 密码后缀幂等拼接，与 `Service/` 既有实现一致（§3.4） | 强制 | 后端 |

### 6.6 错误处理与日志

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 6.1 | 后端新接口失败响应 `{ success:false, error, detail }` + 对应 HTTP 状态码；旧模块 `{ error }` 及 `{ code, msg, data }` 契约保持兼容 | 强制（新接口） | 后端 |
| 6.2 | 后端错误日志 `log.error('[模块/接口] 说明', 错误)`；新模块使用 `createLogger('模块名')`；操作日志 `log.info()`；调试日志 `log.debug()` | 强制（新代码） | 后端 |
| 6.3 | 禁止生产代码 `console.log/debug/info` | 强制 | 全局 |
| 6.4 | 禁止空 `try/catch`；catch 必须记录日志或转为明确错误 | 强制 | 全局 |
| 6.5 | 禁止硬编码凭据/密钥/token | 强制 | 全局 |
| 6.6 | 前端接口失败必须提供用户可见反馈（naive-ui `useMessage` / `window.showToast` / 错误状态 + 中文提示）；禁止静默吞错 | 强制（新代码） | 前端 |
| 6.7 | 敏感内容不得回传前端或写入日志 | 强制 | 后端 |

### 6.7 注释与文档

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 7.1 | 新增或重构的 `*Model.ts`、API 层、脚本与后端模块顶部写文件头注释：职责、数据来源、口径、关键约定；页面/组件用注释说明复杂逻辑 | 强制（新/重构的 Model/API/脚本/后端模块） | 前后端 |
| 7.2 | 复杂决策注释说明原因；事故背景保留于关键实现与脚本头部 | 建议 | 全局 |
| 7.3 | 注释简洁中文；不替代清晰代码；不改动无关旧注释 | 建议 | 全局 |
| 7.4 | 接口、字段、口径变更写入 `changelog/`（接口文档同步见 §9） | 强制 | 提交 |
| 7.5 | 文档与实现不一致时以代码为准并报告 | 建议 | 全局 |

## 7. 测试与验收

### 7.1 测试规范

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 7.1.1 | 每个功能改造/缺陷修复/重构必须新增或更新测试用例，覆盖正常、异常、边界、回归测试点；没有对应测试用例不得交付 | 强制 | 全局 |
| 7.1.2 | 禁止空壳断言（`expect(true)`、仅断言不报错）及删除/削弱既有断言 | 强制 | 测试 |
| 7.1.3 | Jest API 测试直接校验响应；增删改校验参数与数据库状态 | 强制 | API 测试 |
| 7.1.4 | E2E 验证页面加载、导航切换、按钮可点、交互效果；不依赖数据库具体值（避免空数据误报） | 建议 | E2E |
| 7.1.5 | 测试标题中文；前端组件测试 `describe` 用中文描述组件与场景，并可用 `vi.mock('naive-ui')` stub；后端 API 测试使用 `supertest` + 临时目录 | 建议 | 测试 |
| 7.1.6 | 覆盖率门槛只许上调：语句 34 / 分支 31 / 函数 36 / 行 35（`jest.config.js`） | 强制 | 后端测试 |
| 7.1.7 | 失败用例基线 `tests/baseline/jest-failures.txt` 出现新失败即拦截；仅修复基线失败后 `--record` 更新 | 强制 | API 测试 |

- 测试目录：`tests/setup.js`（全局 mock）、`tests/api/*.test.js`（Jest API 回归）、`tests/e2e/*.spec.js`（Playwright）、`tests/*.cjs`（node:test 增量模块测试）、前端单测同源码目录。
- 运行命令：`npm test`（Jest，`--no-coverage`）、`npm run test:node`、`npm run test:coverage`、`npx playwright test`（见 §7.4 本地环境）、`npm run test:ratchet`。

### 7.2 分层验证（按改动规模）

改动按层级确定验证范围。层级按改动实质判定（一层不满足即取更高层）；同一轮多个小改动按最高层执行。流程提效不降低 §7.1.1/§7.1.2 的测试覆盖与断言质量要求。

| # | 规范 | 级别 |
|---|---|---|
| 7.2.1 | 验证分级：L0 样式/文案微调（只改 CSS、对齐、间距、文案、按钮反馈等视觉项，不动逻辑与接口）；L1 单模块逻辑修复（≤3 个文件，仅影响单页面/单组件）；L2 跨模块/核心/大范围重构（改公共组件、接口、数据流或多页面） | 强制 |
| 7.2.2 | L0 必做：对应组件单测（缺则补断言）+ 1 条针对性 e2e（可复用既有 spec）+ 浅色/暗色各 1 张截图人工核对；改了 `.ts` 或模板逻辑时加 `vue-tsc --noEmit`。不做全量 vitest/jest、全量 e2e、独立子 agent 验收；不单独跑 `check:stage0` | 强制 |
| 7.2.3 | L1 必做：该模块 vitest + 受影响 e2e 单文件 + `npm run test:ui-kit`；不改后端/接口时不跑全量 jest、不跑独立子 agent 验收 | 强制 |
| 7.2.4 | L2 必做：全量 vitest + jest + `npm run check:stage0` + 全量 e2e + 独立子 agent 验收（覆盖全部测试点、逐条核对需求、破坏性变异验证：改坏实现确认测试变红、恢复后核对 sha、结构化验收记录：通过/不通过、验证命令与输出、发现的问题）+ 远端全量回归；不通过禁止交付。实现者不得自证 | 强制 |
| 7.2.5 | 用户明确给出验证范围/层级时以用户范围为准，不再额外加码 | 强制 |
| 7.2.6 | 临时探针（`tests/e2e/_*.spec.js`）仅用于探索；确认场景后固化为正式 e2e spec 复用，后续轮次不重复编写；截图保留最小集合（每场景浅/暗各 1 张），避免逐张人工审阅全部截图 | 建议 |
| 7.2.7 | 同一轮多个小改动先攒齐，再统一执行一次构建、产物清单盖章、版本号盖章、上传远端与远端回归（§8.1）；本地与远端能并行的并行；批次末或 L2 再跑一次 `check:stage0` | 建议 |
| 7.2.8 | 维护进度文档（如 `_ops-refactor/_work/progress-<页面>.md`）：已改文件、本地/远端 commit、产物版本（`console.js?v=`、`console.css?v=`）、备份目录、测试命令与预期通过数、未完成项/下一步；上下文压缩或中断后先读进度文档与 changelog 再决定是否重读源码，读大文件先 grep 定位行号 | 建议 |
| 7.2.9 | 交付报告保持简短：变更、验证结果、备份/回滚、遗留项；不复述过程，验证命令与结果可追溯 | 建议 |

### 7.3 UI 验证（强制）

- **所有 UI 改动必须在本地用真实浏览器/本地 Playwright（本机 Chrome）实际打开页面验证**：渲染、按钮/筛选/排序/分页/弹窗等交互、排版与 console 报错，并保留截图或 DOM 证据；不得只跑单测/只看代码，也不得以"远端测试机没有 Chromium"为由跳过。
- 图层级证据要求见 §7.2.2–§7.2.4（L0 浅/暗各 1 张截图；L1 模块测试 + 受影响 e2e；L2 全量 + 独立验收）。
- 逐项核对清单与常见问题见 §11.2–§11.3。
- 调试/测试环境也可用 `agent-browser` CLI（`which agent-browser`，通常 `/usr/local/nodejs/bin/agent-browser`）在真实页面核对：
  ```bash
  agent-browser open "http://localhost/#<page-name>"
  agent-browser eval "document.cookie = 'idtrust_user=<value>'; 'set'"   # 调试环境 idtrust_user 缓存登录态；先 curl /api/auth/userinfo 取 cookie
  agent-browser open "http://localhost/#<page-name>"                      # 重新打开让 cookie 生效
  agent-browser snapshot                                                  # accessibility tree
  agent-browser click "#button-id"
  agent-browser screenshot /tmp/shot.png                                  # 截图留证
  agent-browser close --all
  ```
  - `agent-browser eval` 只能访问全局函数（`switchPage`/`initXxx`）与 `window.xxx`，拿不到脚本作用域的模块内部变量。
  - **禁止在生产环境用 agent-browser 注入 cookie 验证**。

### 7.4 本地 UI / e2e 运行

本地副本位于 `D:\core3\_ops-refactor\_work\ops-platform-v2-local`（Windows 工作副本，用于本机跑 UI 测试/e2e）。

- 首次准备：根依赖 `npm ci --no-audit --no-fund`；本机无 `/usr/bin/chromium`，改用本机 Chrome `C:\Program Files\Google\Chrome\Application\chrome.exe`（PowerShell 设置 `$env:PW_CHROMIUM_PATH` 指向它）。
- 本地副本 `Web_UI/base-path.js`：`var BASE = '/test';` 改为 `var BASE = '';`（e2e fixture 在根路径 `/` 起 express 服务，`/test` 前缀会 404）。**远端测试环境文件不动，本地 `base-path.js` 严禁回传**（§2.2.9）。
- 运行命令（PowerShell）：

```powershell
cd D:\core3\_ops-refactor\_work\ops-platform-v2-local
$env:PW_CHROMIUM_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'
npx playwright test tests/e2e/platform-product-shell.spec.js -g "运维看板|专项检查列表" --reporter=line
npx playwright test tests/e2e/platform-product-shell.spec.js --reporter=line
```

- 远端 e2e 受限于测试机没有 Chromium / 没有 `base-path` 根路径 fixture，本地用本机 Chrome 跑即可；本地结果与失败项请在交付说明中如实记录，未改的既有失败单独记录。

## 8. 构建产物与护栏

| # | 规范 | 级别 | 适用 |
|---|---|---|---|
| 8.1 | 修改 `frontend/src/**` 后必须 `npm run build`；产物 `Web_UI/console-assets/console.js` 与 `console.css`；禁止手改产物；同一轮多个小改动先攒齐，统一执行一次构建 | 强制 |
| 8.2 | 构建后执行 `node scripts/check_console_assets.js --write` 与 `node scripts/stamp_asset_versions.js --write`（同一轮批量执行） | 强制 |
| 8.3 | 提交前执行 `npm run test:versions`、`npm run test:assets`（秒级）；修改 `app.html` 后执行 `bash scripts/check_webui_anchors.sh`；L0/L1 执行 `npm run test:ui-kit`，L2 或批次收尾执行 `npm run check:stage0`（含 `test:ratchet` 全量 jest 基线校验）；改了后端/接口执行 `bash docs/api/check_apis.sh` | 强制 |
| 8.4 | `app.html` 关键锚点缺失即退出码 1（弹窗/页面容器 id、`?v=` 版本号是否带、已下线入口是否复活、引用的脚本与样式文件是否存在）；先恢复再重启服务 | 强制 |
| 8.5 | 重建 `console-assets` 前必须备份并记录影响面 | 强制 |
| 8.6 | `check_ui_kit.js`：新增/改动行不得出现手写表格标签、手绘控件类名（`class`/`:class` 中 `btn`/`modal`/`dropdown`/`pagination` 开头的类名）、硬编码颜色/背景/圆角/阴影/字号/字重（须用 `var(--...)` 主题令牌；含命名色与 `font` 简写）、新增 CSS 文件、naive-ui 整包注册或私有路径导入；退出码 1 必须修复后再提交。自研组件/样式例外须先在开发规范评审并登记白名单 | 强制 |

- `app.html` 被整份覆盖过两次（2026-11-25 回退 `console.js?v=`；2026-11-26 回流把「默认配置」弹窗容器与 `test-suite.js` 版本号一起回退），都是页面能打开但具体功能坏了。**回流/发布类操作只能改目标行，不能整份覆盖 `app.html`**。部署侧对应 `DEPLOY.md` 7.3.1。
- 重建 `console-assets` 等于替换全部控制台页面，属于影响其它模块的红线操作，必须事先确认并备份（§2.2.3）。
- 改动 `Web_UI/app.html` 或 `frontend/src/**` 后未构建/未盖章会让 `_v=` 与内容不一致，`test:versions`/`test:assets` 会拦截。

## 9. API 文档与接口管理（强制）

- API 文档本地模块化：`docs/api/` 按模块分文件（`docs/api/README.md` 总索引；`docs/api/MANIFEST.md` 由 `bash docs/api/check_apis.sh` 生成）。
- **新增或修改后台接口时，必须同步更新**：
  1. `docs/api/` 下对应模块文件；
  2. `testclaw-agents` 中同步副本 `/root/workspace/testclaw-agents/reliability_helper/skills/dfx-ops-console/api.md`；
  3. `tests/api/` 下的测试用例。
- 提交前检查：修改了 `Service/api_server/` 或 `Service/dfx_platform/` 中的文件 → 必须同步更新 `docs/api/`；修改了 `docs/api/` → 必须同步测试用例；接口实现与文档不一致时禁止提交；运行 `bash docs/api/check_apis.sh` 自检（输出当前代码接口数、测试用例数、各模块覆盖率）。
- 新接口响应约定与日志规范见 §6.6；跨模块通用规则（字符集、端口/环境、认证、日志、SSH 参数）已集中于 §3.2、§3.4、§6.6。

## 10. 数据库迁移管理（强制）

- 使用 `database/migrations/` 管理数据库变更，每次改动生成带序号前缀的迁移文件；命名 `YYYYMMDD_HHMMSS_<简述>.sql`（旧示例 `002_add_xxx.sql` 已被时间戳命名取代）。
- 目录结构：`database/schema.sql`（完整 schema 快照，历史，无需再执行）、`database/migrate.js`（迁移执行脚本）、`database/migrations/*.sql`、`database/init_data.sql`（初始化基础数据，可选）。
- **服务重启时自动执行**：迁移默认集成在服务启动流程，重启自动检测并执行未执行迁移。发布流程可以先手动执行迁移，再用 `OPS_AUTO_MIGRATE=0` 启动服务。手动查看/执行：
  ```bash
  node database/migrate.js --env=debug --status
  node database/migrate.js --env=debug
  node database/migrate.js --env=prod      # 生产只读，需用户明确授权
  ```
- 迁移锁：每个数据库独立 `migration_lock` 表记录已执行迁移文件名；已有数据库自动标记 `001_init.sql` 已执行。
- 新增功能改动流程：写迁移文件 → `git commit`（含迁移文件）→ 调试环境执行/重启自动执行 → 测试验证通过 → 生产执行（需授权）。
- 增量迁移（如 `20261123_` 开头）要求数据库用户对已有表有读写权限、建表/修改表及创建触发器权限；全新库用 `database/schema.sql`，生产升级走 `database/migrate.js`（`platform-integration.md` 部署说明）。

## 11. 前端界面规范与重点监视清单

### 11.1 UI 细节规范

- 表格对齐/列宽/省略号与内部按钮文字对齐（`NDataTable` 列默认左对齐，居中需逐列 `align: 'center'`，按钮盒本身也要居中；单元测试断言列 `align`）。
- 标题与下方内容间距统一（标题被包进组件根元素后全局 `.business-page > .page-container > .header` 直接子选择器失效；知识库/模型库/环境升级统一 24px，验收量 header 底到下一块顶 23–28px）。
- 每个路由页面任何产品分支都渲染统一 `<header class="header">`（h1 + 副标题/刷新按钮），标题与内容同一套页面 padding（`.main > .page-container` 的 `21px 26px`，≤820px 时 `14px`），子组件不再叠加 padding，子组件首个元素不要带 margin-top。
- 输入框/搜索框聚焦效果与全站 `filter-input` 一致（边框 `var(--c)`、`box-shadow: 0 0 0 3px rgba(0,212,255,0.15)`、高度 34px/13px 字、内层 input `outline: none`）；页级 `#page-xxx input:focus-visible` 会叠出内层方框，需 `:deep(.n-input input:focus-visible){ outline:none !important }`。
- **暗色主题输入框边框必须可见**：naive-ui 暗色主题把 `NInput` 与 `NBaseSelection`（NSelect/NDatePicker 内部）的默认边框写死为透明（`border: 1px solid #0000`），`NConfigProvider` 的 `common.borderColor` 只对浅色主题生效，因此暗色下输入框、搜索框、下拉、日期选择器看起来没有边框。任何新页面/弹窗使用 naive-ui 输入控件时，必须为页面容器与弹窗根节点上的 `:is(.n-input, .n-input-number, .n-base-selection)` 重置 `--n-border: 1px solid var(--input-border)`（hover/focus/active/disabled 同步：`--input-border-hover` / `--primary` / `--primary` / `--input-border`），并在 `:root:not([data-theme='light'])` 下把 `--n-color`、`--n-color-hover`、`--n-color-focus` 设为 `var(--surface-2)`；参考 `SettingsPage.vue`、`EnvironmentsPage.vue`、`IssuePage.vue` 的全局 `<style>` 块。
- 交互组件双重处理：naive-ui 组件自带点击逻辑时外层容器不要重复处理同一事件；浮层按钮内部有子元素时 mousedown 判断认按钮整体（非仅 `target.id`）。
- 全局脚本 `platform-product.js` 在捕获阶段把页内锚点改写成带 `platform_product` 的同页绝对地址；页内锚点判断要兼容，不能只看 `href.startsWith('#')`。
- 旧页面遗留样式/规则（`Web_UI/css/*` 中 `#page-xxx input:focus-visible`、`#el-search-input` 等）仍会命中新组件内部元素；新组件样式需显式覆盖并用真实浏览器核对，共享 CSS 属红线文件不随手修改。
- 阅读区/面板高度：定高 flex 容器（`height:100%`）内用 `flex:1 0 0`，显式 `min-height: max(clamp(...), calc(100vh - 318px))` 覆盖 flex 项默认 `min-height:auto`，网格容器加 `grid-template-rows: minmax(0,1fr)`，窄屏 media query 恢复固定高度；真实浏览器量面板高度与底部间距，确认默认态无滚动条并测长正文/展开折叠项场景。
- legacy 跨页面 `switchPage(pageName, params)` 参数传递两种方式（直接对象 / URL query string）；接收参数必须同时兼容 Boolean 与字符串：`params.isEnable === 'true' || params.isEnable === '1'`；自检所有 `getPageParams()` 读取处（搜索 `params.xxx === true` 并补字符串比较）。

### 11.2 UI 迁移/重构重点监视清单

> 记录在页面迁移、组件重构中反复出现、需要在后续改动和验收时重点检查的 UI 细节。每次新增发现都追加到本表；验收时逐条核对。

| # | 区域 | 注意事项 | 检查方法 | 记录日期 |
|---|---|---|---|---|
| 1 | 标题与内容间距 | 页面标题（`.header`）被包进组件根元素后，全局 `.business-page > .page-container > .header` 的直接子选择器不再命中；组件 scoped 样式写 `margin: 0` 会让标题贴住下方选项卡/内容 | 标题底部到下一块（选项卡/内容）的间距保持统一：观察现有页面为 20–24px（环境管理 20、看板 24）；知识库/模型库/环境升级统一 24px，验收时量 header 底到下一块顶应在 23–28px（旧 20px 或 0 都不合格） | 2026-12-16 |
| 2 | 表格内容居中 | `NDataTable` 列默认左对齐；需要居中的表格要给每列设 `align: 'center'`（表头会自动跟随），自定义渲染里的按钮（如 `.kb-text-action` 是 `display: block; width: auto`，`text-align` 只作用于按钮内容盒，按钮盒子会贴左）必须让按钮盒子本身居中：`display: inline-block; max-width: 100%; text-align: left` 由 td 的 `text-align: center` 居中，长标题可正常省略号截断 | 检查表头 `th`、单元格 `td` 与标题按钮盒/文本中心相对 td 内容中心的偏移（≤1px），而不是只查按钮 `text-align`；单元测试断言列 `align`；专项检查列表同样要求全部列居中（名称/描述不能左对齐） | 2026-12-16 |
| 3 | 搜索框/输入框聚焦效果 | 新迁移的 `NInput` 搜索框用 naive-ui 默认聚焦样式（主色边框 + 内层 input 的 `outline`），与旧 `.filter-input`（青色边框 + 3px 柔光）不一致；页级 `#page-xxx input:focus-visible` 还会叠出内层方框 | 聚焦后比对输入框：边框 `var(--c)`、`box-shadow: 0 0 0 3px rgba(0,212,255,0.15)`、高度 34px/13px 字、内层 input `outline: none`；CSS 变量块可参考模型库 `ModelLibraryPage.vue`，但模型库自身仍有 `#page-model-library :focus-visible` 的内层 outline（既有），要彻底无内层方框需像知识库一样加 `:deep(.n-input input:focus-visible) { outline: none !important; }` | 2026-12-16 |
| 4 | 交互组件的双重处理 | naive-ui 组件自带点击逻辑时，外层容器不要再重复处理同一事件（如提交历史的展开箭头与行点击曾相互抵消）；浮层按钮内部有子元素时，mousedown 判断要认按钮整体而不是只认 `target.id` | 本地真实浏览器逐项点击（含按钮文字/图标/箭头），补单测和 e2e | 2026-12-16 |
| 5 | 全局脚本改写链接 | `platform-product.js` 会在捕获阶段把页内锚点改写成带 `platform_product` 的同页绝对地址，页面内锚点判断要兼容 | 点正文页内锚点应只滚动、不整页跳转；不要只看 `href.startsWith('#')` | 2026-12-16 |
| 6 | 旧页面遗留样式/规则 | 迁移后旧 `Web_UI/css/*` 里以 `#page-xxx input:focus-visible`、`#el-search-input` 等为目标的规则仍会命中新组件内部元素，产生双边框或尺寸不一致 | 新组件聚焦/间距样式要显式覆盖并用真实浏览器核对；共享 CSS 属红线文件，不随手修改 | 2026-12-16 |
| 7 | 阅读区/面板高度 | 迁移页面沿用固定 `height: clamp(420px, 59vh, 740px)` 等 vh 值，页面实际可用高度变化后会在底部留白、内容展示受限；若直接 `flex:1` 又会在展开下方折叠区时被压矮，长正文/长文件树还会把面板撑高 | 阅读区（文件树 + 正文）放在定高 flex 容器（`height:100%`）内用 `flex:1 0 0` 分配剩余高度；显式 `min-height: max(clamp(...), calc(100vh - 318px))` 覆盖 flex 项默认 `min-height:auto`（防止长正文/长文件树撑高面板，正文只在自身容器内滚动）并作为展开折叠区时的下限；网格容器加 `grid-template-rows: minmax(0,1fr)` 约束行高为容器高度（默认 stretch 使两侧等高）；窄屏 media query 恢复固定高度；真实浏览器量面板高度与底部间距，确认默认态无滚动条，并测长正文与展开折叠项场景 | 2026-12-16 |
| 8 | 页面标题与页头统一 | 路由顶层 Vue 页面（如环境升级 UpgradePage）如果只渲染子组件（ACG 分支）会完全没有 `h1` 标题；页面 padding 各写一套（升级页 28px、子组件再叠 28px）会与其他页面缩进不一致 | 每个路由页面任何产品分支都渲染统一 `<header class="header">`（h1 + 副标题/刷新按钮），标题和内容用同一套页面 padding（`.main > .page-container` 的 `21px 26px`，≤820px 时 `14px`），子组件不再叠加 padding，且子组件首个元素不要再带 margin-top（会与页头 margin-bottom 叠加，如 ACG 的 `.acg-tabs` 曾造成 36px 间距）；真实浏览器量标题存在、h1 字号/间距与其他页面一致 | 2026-12-16 |
| 9 | 暗色主题输入框边框 | naive-ui 暗色主题默认把 `NInput`/`NBaseSelection` 边框设为透明（`1px solid #0000`），`NConfigProvider` 的 `common.borderColor` 只对浅色生效；暗色下输入框、搜索框、下拉、日期选择器看起来没有边框，容易被误判为"没有输入框" | 每个使用 naive-ui 输入控件的页面/弹窗（含 NModal 渲染到 body 的弹窗根节点 id）在全局样式里重置 `--n-border: 1px solid var(--input-border)`、`--n-border-hover: 1px solid var(--input-border-hover)`、`--n-border-focus/active: 1px solid var(--primary)`、`--n-border-disabled: 1px solid var(--input-border)`，并在 `:root:not([data-theme='light'])` 下把 `--n-color/--n-color-hover/--n-color-focus` 设为 `var(--surface-2)`；参考 `SettingsPage.vue`、`EnvironmentsPage.vue`、`IssuePage.vue`；真实浏览器暗色下用 `getComputedStyle` 核对 `.n-input__border` / `.n-base-selection__border` 的 `borderTopColor` 为非透明 | 2026-12-24 |

### 11.3 验收时逐项清单

1. 标题与下方内容间距（含 tabs/工具条）。
2. 表格对齐/列宽/省略号与内部按钮文字对齐。
3. 输入框、搜索框、下拉的聚焦/选中状态是否与全站 filter-input 一致。
4. 可点击组件（行、展开箭头、按钮内文字/图标、浮层）用真实鼠标点一遍。
5. 页内锚点、相对链接、外链在新页面中行为正确。
6. 迁移页面在本地真实 Chrome 截图/TD 计算样式留证。
7. 阅读区/面板高度是否撑满可用空间、展开折叠区后是否明显跳矮、默认态是否出现多余滚动条。
8. 每个产品分支下页面都有统一标题、页头层级与缩进（padding）一致。

## 12. 平台改版与部署补充说明

- 随包提供编译资源 `Web_UI/console-assets`，按原方式启动服务即可使用；修改前端后按 §3.2、§8.1 构建。
- 部署前保存原程序、数据库备份和当前配置；沿用原部署目录、运行用户、数据库配置和文件挂载；`../sample-db/sample_db.sql` 仅用于新建测试库，生产升级使用原数据库迁移流程（§10）。
- 认证角色、本机测试登录、产品选择口径与页面入口见 §3.2–§3.4；产品选择器/页面行为描述与 `docs/platform-integration.md` 的历史背景说明一致。
- 部署后验证：`curl http://localhost:80/api/health`（生产参考）、前端页面可访问、**覆盖/回流 `app.html` 后必须** `bash scripts/check_webui_anchors.sh`（§8.4），退出码非 0 先恢复再重启；测试环境验证 `/test/app.html` 200 且引用新产物版本。
- 测试环境与生产差异：测试服务带 `OPS_PUBLIC_BASE_PATH=/test`、`OPS_DISABLE_SCHEDULER=1`；生产日志 `/var/log/dfx-ops-console/`；`DEPLOY.md` 为部署步骤参考（其配置值示例随部署环境调整，不作为规则来源）。
