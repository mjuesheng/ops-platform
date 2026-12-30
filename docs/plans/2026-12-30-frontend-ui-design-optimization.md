# 前端设计规范统一与交互优化计划

## 1. 范围和原则

本计划针对前端输入框、表单、弹窗、抽屉、主题和旧页面兼容层的视觉与交互统一。计划阶段不改变后端接口、业务数据结构、路由语义或既有 DOM 锚点。

项目继续使用 Vue 3、TypeScript、Vite 和 Naive UI 2.41，不引入新的 UI 框架或第二套视觉体系。页面布局保留现有 CSS 变量和业务模块边界，控件优先复用 Naive UI。

## 2. 当前证据

- `frontend/src/App.vue:12-20` 注册了 `NConfigProvider`、消息 Provider 和 Dialog Provider。
- `frontend/src/app/layout/AppShell.vue:171-201` 定义了 Naive UI 主题覆盖，`284-295` 又嵌套了一组 Provider，主题和 Provider 需要收敛。
- `frontend/src/shell.css:70-85` 已存在页面级颜色和圆角变量，可以作为统一设计令牌的基础。
- 静态扫描发现 42 个 Vue 文件直接使用原生 `input`、`textarea` 或 `select`，同时有 47 个文件使用 Naive UI 输入控件。
- `frontend/src/modules/monitoring/CustomEnvDialog.vue:202-235` 使用 `NModal`，但表单内部仍使用原生输入和下拉控件。
- `frontend/src/modules/settings/WorkspaceAutoUpdateDialog.vue:36-75` 使用 `NModal`，但内部仍使用原生 checkbox 和 number input。
- `frontend/src/modules/ops/OpsPromptModal.vue:160-235` 使用自定义 `.ops-modal`，并在 `195-217` 使用原生 textarea。
- `frontend/src/modules/environments/EnvDialog.vue:114-151` 使用原生 `dialog`，`154-250` 维护独立的遮罩、标题、关闭按钮和焦点样式。
- `frontend/src/modules/personnel/OwnerDetailDialog.vue:34-102` 使用通用 `.modal` 视觉结构。
- `Web_UI/css/modals.css:2-26` 仍维护旧页面的 `.modal` 样式。
- `frontend/src/modules/settings/SettingsPage.vue:174-193` 和 `frontend/src/modules/environments/EnvironmentsPage.vue:2849-2865` 分别维护 Naive UI 暗色输入边框修复，说明同类主题修复尚未集中。
- `frontend/src/components/LegacyWidgets.vue:83-103`、`148-195` 仍维护旧 DOM 挂载点和控件桥接。
- `Web_UI/app.html:20-24`、`39-42` 同时加载旧 CSS、构建产物和对齐样式，`49-67` 还存在用户弹窗内联样式。
- `node scripts/check_ui_kit.js` 当前通过。由于本轮没有工作区改动，该结果仅表示没有新增违规，不能代表历史页面已完全统一。

## 3. 目标规范

### 3.1 组件选择

| 场景 | 统一组件 |
| --- | --- |
| 单行文本 | `NInput` |
| 多行文本 | `NInput type="textarea"` |
| 数字 | `NInputNumber` |
| 下拉选择 | `NSelect` |
| 日期和时间 | `NDatePicker`、`NTimePicker` |
| 表单 | `NForm`、`NFormItem` |
| 普通按钮 | `NButton` |
| 确认和危险操作 | `useDialog()` |
| 表单和详情弹窗 | `NModal preset="card"` |
| 侧边详情 | `NDrawer` |
| 表格 | `NDataTable` |

原生控件只在浏览器特殊能力或旧页面兼容确有需要时保留，并登记保留理由。

### 3.2 主题和尺寸

在现有 CSS 变量基础上统一页面背景、面板背景、文本层级、边框状态、主色、语义色、圆角、控件高度、间距、浮层层级和焦点状态。Naive UI 的公共主题覆盖集中到应用级配置，页面只负责业务布局。

暗色主题下 `NInput`、`NInputNumber`、`NSelect` 和日期控件的边框必须可见。输入控件的 hover、focus、active、disabled 状态必须有一致的边框和背景反馈。

### 3.3 表单

- 使用 `NForm` 和 `NFormItem` 提供标签、帮助文案和校验文案。
- 输入、选择、数字和多行文本控件统一尺寸、圆角、placeholder、禁用态、只读态和错误态。
- 密码输入统一使用密码类型和显示切换。
- 每个输入项必须有可关联的 label 或 `aria-label`。
- 表单提交期间禁止重复提交，校验失败时保留弹窗并定位错误项。

### 3.4 弹窗

| 类型 | 用途 | 实现 |
| --- | --- | --- |
| 表单弹窗 | 新建、编辑、配置 | `NModal preset="card"` |
| 确认弹窗 | 删除、提交、危险操作 | `useDialog()` |
| 详情弹窗 | 查看结果、日志、资源详情 | `NModal` 或 `NDrawer` |
| 长内容弹窗 | 日志、提示词、脚本输出 | `NModal`，内容区独立滚动 |

弹窗统一标题、关闭按钮、内容区、操作区、Escape 行为、遮罩关闭策略、异步提交状态、焦点进入和关闭后的焦点恢复。弹窗宽度、最大高度和间距使用预设，不在业务模板中散落内联值。

## 4. 分阶段实施

### 阶段 0 设计盘点和视觉基线

任务包括建立输入控件和弹窗清单，记录旧 DOM ID、事件和外部调用关系，采集暗色、浅色以及 1440、1280、1050 和窄屏基线截图。

依赖为无。主要风险是遗漏通过 `window` 或 DOM ID 调用的旧弹窗。验收标准是每个控件和弹窗都有模块归属、迁移方案或暂缓理由，且不修改业务逻辑和接口。

### 阶段 1 主题和 Provider 收敛

评估并收敛 `App.vue` 与 `AppShell.vue` 的 Provider 层级，集中管理输入框、选择框、数字框、按钮、Modal 的主题覆盖，统一 CSS 变量和尺寸预设，消除页面级重复的暗色输入边框修复。

依赖为阶段 0。风险是主题优先级和旧 CSS 冲突。验收标准是暗色主题下所有 Naive UI 输入控件边框可见，主题切换后控件颜色一致，业务请求和数据结构不变。

### 阶段 2 表单输入控件统一

第一批改造设置和环境模块，第二批改造监控、问题和 AI 模块，第三批改造运维、流水线和 Testclaw 模块。将原生 input、select、textarea 和 number input 替换为对应 Naive UI 控件，统一表单标签、校验、帮助文案、加载和错误反馈。

依赖为阶段 1。风险包括字符串和数字值类型变化、测试选择器变化以及旧页面直接写入 DOM。验收标准是 API 负载保持不变，组件测试通过，浏览器中输入、清空、校验和提交行为一致，新增代码不再引入原生表单控件。

### 阶段 3 弹窗和抽屉统一

优先改造环境、设置和凭据弹窗，再改造运维、流水线、监控、问题和 Testclaw 弹窗。表单弹窗使用 `NModal preset="card"`，确认操作使用 `useDialog`，详情内容按信息量使用 `NModal` 或 `NDrawer`。保留旧 DOM ID、事件出口和路由契约。

依赖为阶段 2。风险包括 Teleport 后 CSS 作用域变化、浮层层级变化和旧 `.modal.on` 显示契约。验收标准是鼠标、Escape 和键盘操作一致，焦点进入和恢复正确，长内容可滚动，异步提交不可重复触发，旧调用契约仍有效。

### 阶段 4 旧样式和兼容层清理

统计仍被引用的 `.modal`、`.ops-modal`、`.dialog` 样式，删除无引用规则，对仍需兼容的旧页面建立白名单，清理可迁移的 `app.html` 内联布局样式，并保留 `LegacyWidgets.vue` 仅用于确有外部依赖的桥接点。

依赖为阶段 3。风险是旧脚本动态生成的 DOM 仍依赖旧 CSS，以及 `app.html` 锚点和构建产物版本号失配。验收标准是每个遗留样式都有使用依据，页面锚点完整，桥接组件用途可解释，文档与实际目录和构建流程一致。

### 阶段 5 验证和发布

执行 `npm run typecheck`、`npm run test`、`npm run build`、`node scripts/check_ui_kit.js`，使用真实 Chrome 验证所有主页面、主题、响应式尺寸、弹窗状态、浏览器 Console 和关键计算样式，并保留截图和 DOM 证据。

## 5. 优先级和收益

| 优先级 | 内容 | 预期收益 | 影响范围 |
| --- | --- | --- | --- |
| P0 | 主题令牌和 Provider 收敛 | 消除全局颜色、边框和圆角分散 | 全前端 |
| P0 | 输入框和选择框统一 | 消除文本框混用和暗色不可见 | 设置、环境、监控等 |
| P1 | 表单弹窗统一 | 统一标题、按钮、间距和校验 | 业务弹窗 |
| P1 | 确认弹窗统一 | 统一危险操作和二次确认 | 删除、提交、批量操作 |
| P1 | 详情弹窗和抽屉统一 | 改善日志和详情阅读体验 | 监控、流水线、Testclaw |
| P2 | 旧 CSS 和兼容层清理 | 降低样式冲突和维护成本 | `Web_UI/css/*`、兼容桥 |
| P2 | 可访问性和响应式补齐 | 改善键盘、焦点和窄屏体验 | 全前端 |
| P3 | 构建产物和文档同步 | 避免源码、产物和文档失配 | 发布流程 |

## 6. 实施边界

- 不修改后端接口、业务数据结构、页面路由和既有 DOM ID。
- 不新增第二套 UI 框架或自定义视觉体系。
- 不直接手改 `Web_UI/console-assets`，构建产物由构建流程生成。
- `Web_UI/app.html`、`Web_UI/css/*`、`frontend/src/shell.css`、`frontend/src/components/*` 属于公共资产，实际修改前需要备份、说明影响面并执行浏览器验证。
- 迁移顺序建议为设置与环境、监控与问题、运维与流水线、Testclaw、旧兼容层。
