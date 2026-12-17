# Claude Code 修改指南 — dfx-ops-console

本文档用于指导 AI 修改 dfx-ops-console 项目代码。
通用工作原则和工具规范见 `/root/workspace/CLAUDE.md`。

---

## 一、修改提交流程

每次代码修改完成后，必须执行以下步骤：

1. **写入 changelog**：将本次修改内容追加到 `changelog/YYYY-MM-DD_HHMMSS.md` 文件
2. **提交代码**：`git add` + `git commit`
3. **重启服务**：根据环境执行对应的重启命令
4. **禁止取消git提交**：不允许做git undo commit操作，需要回滚则是出现新的提交覆盖。

### changelog 合并规则

如果后续修改是修复前面的错误，则将修复内容合并到之前的 changelog 中，不单独创建新条目。
例外：修复发生在不同一天，则需要写入新的 changelog 文件。

---

## 一.1 Grafana 仪表板配置管理

Grafana 仪表板配置文件为 `config/monitor.json`，同步部署路径为 `/var/lib/grafana/dashboards/monitor.json`。

**修改流程（强制顺序）**：

1. **先修改** `config/monitor.json`（作为归档/版本管理）
2. **再同步** cp 到 `/var/lib/grafana/dashboards/monitor.json`

禁止跳过归档直接修改部署路径，避免配置变更无法追溯。同步后确认 Grafana 页面刷新生效。

---

## 一.2 跨页面参数传递注意事项

前端使用 `switchPage(pageName, params)` 导航，传参方式有两种：

1. **直接对象**：`switchPage('monitor-processes', { clusterIp, isEnable: true })` → `params.isEnable === true`（Boolean，JS 原生比较 OK）
2. **URL 参数**：`switchPage` 将对象转为 URL query string → `clusterIp=...&isEnable=true` → hash 变化时 `URLSearchParams` 解析出**字符串** `"true"`

**必须同时兼容两种模式**：接收参数时必须对字符串值做显式比较：
```javascript
// ✅ 正确：显式比较字符串 'true' 和 '1'
mpIsEnableMode = params.isEnable === 'true' || params.isEnable === '1';

// ❌ 错误：只比较 Boolean，URL 解析后 params.isEnable 是字符串 'true'，永远不等于 true
mpIsEnableMode = params.isEnable === true;
```

**自检规则**：任何 `getPageParams()` 的读取 + 比较，都要同时处理 Boolean 和 String 类型。搜索 `params.xxx === true` 模式，如果对应的 params 是从 URL 来的（即有 `switchPage` 调用链），必须补充字符串比较。

---

## 二、服务管理

| 环境 | 服务名 | 端口 | 日志路径 |
|------|--------|------|----------|
| 生产 | dfx-ops-console.service | 80 | /var/log/dfx-ops-console |

**重启：**
```bash
systemctl restart dfx-ops-console.service         # 生产
```


**查看日志：**
```bash
tail -f /var/log/dfx-ops-console/dfx-ops-console.log              # 生产
```

---

## 二.1 UI 验证（agent-browser）

前端改动后，用 `agent-browser` CLI 在调试环境实际打开页面验证 UI（避免只看代码不验证）。

**查找方法**：`which agent-browser`（路径 `/usr/local/nodejs/bin/agent-browser`）

**典型流程**：

```bash
# 1. 打开页面（调试环境服务在 http://localhost:80）
agent-browser open "http://localhost/#<page-name>"

# 2. 注入登录 cookie（调试环境用 idtrust_user 缓存登录态，curl /api/auth/userinfo 验证已登录）
agent-browser eval "document.cookie = '<REDACTED>'; 'set'"

# 3. 重新打开页面让 cookie 生效
agent-browser open "http://localhost/#<page-name>"

# 4. 看页面结构（accessibility tree）或检查容器渲染
agent-browser snapshot
agent-browser eval "document.querySelector('#page-xxx')?.innerHTML?.length"

# 5. 操作页面（select 下拉、click 按钮/行、fill 输入框）
agent-browser select "#select-id" "value"
agent-browser click "#button-id"
agent-browser eval "document.querySelector('.row').click()"

# 6. 截图保存（当前模型不支持图片输入，但截图可留作证据/给用户看）
agent-browser screenshot /tmp/shot.png

# 7. 关闭浏览器
agent-browser close --all
```

**注意事项**：
- `agent-browser eval` 在页面上下文执行，但 `const`/`let` 声明的模块内部变量（如 `nav.js` 的 `pageModules`/`currentUser`）从 eval 拿不到（脚本作用域），只能访问全局函数（`switchPage`/`initXxx`）和 `window.xxx`
- 调试环境登录用 `idtrust_user` cookie，可 `curl -c cj.txt http://localhost/api/auth/userinfo` 拿到 cookie 值后注入
- 不要在生产环境用 agent-browser 注入 cookie 验证

---

## 三、API 文档管理

- **本地模块化**：`docs/api/` 目录（按模块分文件）
  - `docs/api/README.md` — 总索引
  - `docs/api/ops.md` — 巡检、环境相关
  - `docs/api/test-scenes.md` — 测试场景
  - `docs/api/collect.md` — 日志采集
  - `docs/api/experience.md` — 经验库
  - `docs/api/monitor.md` — 监控
  - `docs/api/common.md` — 通用说明
- **同步副本**：`/root/workspace/testclaw-agents/reliability_helper/skills/dfx-ops-console/api.md`

**新增或修改后台接口时，必须同步更新：**
1. `docs/api/` 下对应模块文件
2. `testclaw-agents` 中的同步副本
3. `tests/api/` 下的测试用例

**提交前检查**：
- 修改了 `Service/api_server/` 或 `Service/dfx_platform/` 中的文件 → 必须同步更新 docs/api/
- 修改了 docs/api/ → 必须同步测试用例
- 接口实现与文档不一致时禁止提交

---

## 四、数据库迁移管理

使用 `database/migrations/` 目录管理数据库变更，每次改动生成带序号前缀的迁移文件。

### 迁移目录结构

```
database/
├── schema.sql              # 完整 schema 快照（历史，无需再执行）
├── migrate.js              # 迁移执行脚本
└── migrations/
    ├── 001_init.sql        # 初始建表
    ├── 002_add_xxx.sql     # 新增字段/表
    └── 003_add_yyy.sql     # 后续改动
```

### 迁移文件命名

格式：`{序号}_{简短描述}.sql`，示例：
- `002_add_feature_flag.sql` — 新增特性开关字段
- `003_add_inspection_detail.sql` — 巡检结果表增加详情字段

### 执行迁移

**服务重启时自动执行**：迁移脚本集成在服务启动流程中，重启服务时会自动检测并执行未执行的迁移文件。

```bash
systemctl restart dfx-ops-console.service         # 生产环境（自动执行迁移）

# 也可手动执行（仅调试用）
node database/migrate.js --env=debug
node database/migrate.js --env=prod

# 查看迁移状态
node database/migrate.js --env=debug --status
node database/migrate.js --env=prod --status
```

### 新增功能的数据库改动流程

1. 写迁移文件到 `database/migrations/{序号}_{描述}.sql`
2. `git commit` 代码（包含迁移文件）
3. 调试环境执行 `node database/migrate.js --env=debug`
4. 测试验证通过
5. 生产环境执行 `node database/migrate.js --env=prod`

### 迁移锁机制

每个数据库有独立的 `migration_lock` 表，记录已执行的迁移文件名。
已有数据库会自动标记 `001_init.sql` 为已执行。

---

## 五、代码规范

### 后端代码

- 使用 `async/await` 处理异步操作
- 使用 `try/catch` 捕获异常
- 错误日志使用 `log.error()`
- 操作日志使用 `log.info()`

### 前端代码

- 使用 ES6+ 语法
- 使用模板字符串拼接 HTML
- 使用 `fetch` 调用 API
- 使用 CSS 变量管理主题色

### 数据库查询

- 使用参数化查询防止 SQL 注入
- 注意字符集排序规则一致性（如 `COLLATE utf8mb4_0900_ai_ci`）

### 禁止硬编码

- **不允许**将常量、配置项、魔法数字直接写入代码
- 统一放入 `config/index.js` 或独立常量文件
- 示例：端口号、URL、阈值、状态值、超时时间等均需配置化
- 违例示例：`const TIMEOUT = 30000`（应从 config 读取）

---

## 六、回归测试

### 测试目录

```
tests/
├── setup.js              # 全局 mock（config、export_service、logger 等）
├── api/                  # Jest API 回归测试（143 个用例）
└── e2e/                  # Playwright E2E 测试（fixture 套件可用本地 Chrome 独立运行）
    ├── ops.spec.js       # 运维页面
    └── monitor-enable.script.js  # 监控启用流程（脚本模式）
```
    ├── pipeline_config.test.js # 流水线配置
    ├── ai.test.js       # AI 对话
    ├── report.test.js    # 报告
    ├── detail.test.js    # 硬件/环境详情
    ├── experience.test.js # 经验库
    ├── test_scene.test.js # 测试场景
    ├── monitor.test.js   # 监控
```

### 运行测试

```bash
# API 回归测试
npm test                       # 全部测试
npx jest tests/api/ops.test.js # 单个模块
npx jest --watch               # 监听模式

# E2E 测试（需先启动服务）
systemctl start dfx-ops-console.service
npx playwright test            # 全部 E2E 测试
npx playwright test tests/e2e/platform-product-shell.spec.js  # 单个文件
```

### 测试规范

- **Jest API 测试**：查询接口直接调用检查响应；增删改接口验证参数校验和数据库状态
- **Playwright E2E 测试**：验证页面加载、导航切换、按钮可点，数据从接口获取的不检查具体值（避免空数据导致误报）
- **自检脚本**（代码变更前后必跑）：
  ```bash
  bash docs/api/check_apis.sh
  ```
  输出当前代码接口数、测试用例数、各模块覆盖率

### 强制测试与验收规范（强制，优先级高于本节其它约定）

1. **每个功能改造/缺陷修复/重构都必须生成对应的测试用例**：按功能逐一新增或更新测试用例（单元/组件/API/e2e，按改动面选择），覆盖该功能的正常路径、异常路径、边界条件与回归测试点；没有对应测试用例不得交付。禁止空壳断言（`expect(true)`、只断言不报错）、禁止删除或削弱已有断言来让测试变绿。
2. **验证按改动层级执行（见 `docs/standards/开发规范.md` 第十二章）**：L0 样式/文案微调只做对应单测 + 1 条针对性 e2e + 浅色/暗色各 1 张截图核对；L1 单模块逻辑修复做该模块测试 + 受影响 e2e 单文件 + `npm run test:ui-kit`；L2 跨模块/核心/大范围重构才做全量回归（vitest + jest + `check:stage0` + 全量 e2e）并由独立子 agent 验收（实现者不得自证）：覆盖全部测试点、逐条核对需求、对关键改动做反驳式/破坏性验证（例如改坏实现确认测试会红，恢复后核对哈希）、输出结构化验收记录（通过/不通过、验证命令与输出、发现的问题），验收不通过不得交付。
3. **UI 测试必须使用本地工具验收**：UI 相关改动必须在本地用真实浏览器/本地 Playwright（本机 Chrome）或本地浏览器工具实际打开页面，检查页面渲染、按钮/筛选/排序/分页/弹窗等交互、排版与 console 报错，并保留截图或 DOM 证据；不得只跑单测/只看代码，也不得以“远端测试机没有 Chromium”为由跳过。本地运行方法见工作区 `_ops-refactor/_work/ops-platform-v2-local/README-local-e2e.md`（该本地副本的 `base-path.js` 仅本地把 `BASE` 置空用于 fixture，严禁回传测试环境）。

### 提交前检查流程

```
修改代码
  → 自行审查：node --check 检查语法 + bash scripts/review_hook.sh 扫描问题
  → 新增/更新对应功能测试用例（覆盖正常/异常/边界/回归测试点）
  → 按改动层级验证（docs/standards/开发规范.md 第十二章）：L0 单测 + 1 条针对性 e2e + 浅/暗各 1 张截图；L1 模块测试 + 受影响 e2e + npm run test:ui-kit；L2 全量回归 + 独立子 agent 验收
  → UI 改动：本地浏览器/本地 Playwright 真实页面验收（截图/DOM/console）
  → 运行 npm test 验证测试通过（L0/L1 可只跑该模块测试）
  → 运行 bash docs/api/check_apis.sh 自检（改了后端/接口时必跑）
  → 改了 Web_UI/app.html 或前端产物：bash scripts/check_webui_anchors.sh（必须，见下）
  → git commit（自动触发 review_hook.sh 扫描变更文件）
  → 同步 docs/api/ 模块文档
  → git push
```

### 前端锚点校验（改 app.html 后必跑）

`app.html` 被整份覆盖过两次（2026-11-25 回退 `console.js?v=`；2026-11-26 回流把「默认配置」弹窗容器与
`test-suite.js` 版本号一起回退），两次都是页面能打开、用户点到具体功能才发现坏了。

```bash
bash scripts/check_webui_anchors.sh          # 全量输出
bash scripts/check_webui_anchors.sh --quiet  # 只输出失败项，适合挂 CI / 部署钩子
```

退出码非 0 就是锚点丢失（弹窗/页面容器 id、`?v=` 版本号、引用的脚本与样式文件、已下线入口是否复活），
先恢复再重启服务。部署侧对应 `DEPLOY.md` 7.3.1。

### Review Hook

每次 `git commit` 自动触发 `scripts/review_hook.sh`：
- **ESLint**（安装后）：扫描 JS 文件格式和语法问题
- **AI Review**：检测 console.log 残留、硬编码凭据、SQL 注入风险、空 try/catch、未捕获异步错误、TODO/FIXME 等
- 仅作提醒，不阻塞提交；严重问题（error 级别）会高亮提示

---

## 八、提交信息格式

```bash
git commit -m "$(cat <<'EOF'
[类型]: 简短描述

详细说明（可选）

Co-Authored-By: Claude Opus 4.6 <user1@example.com>
EOF
)"
```

| 类型 | 说明 |
|------|------|
| feat | 新功能 |
| fix | 修复 bug |
| docs | 文档更新 |
| refactor | 重构 |
| style | 格式调整 |
| test | 测试相关 |

---

## 九、常见操作示例

### 新增数据库字段/表

```bash
# 1. 创建迁移文件
# database/migrations/004_add_feature_flag.sql
ALTER TABLE `env_info` ADD COLUMN `feature_flag` varchar(32) DEFAULT NULL COMMENT '特性开关';

# 2. 提交
git add database/migrations/004_add_feature_flag.sql
git commit -m "feat: 新增feature_flag字段"

# 3. 执行迁移
node database/migrate.js --env=debug
```

### 新增 API 接口

```bash
# 1. 在 Service/dfx_platform/xxx.js 或 Service/api_server/modules/xxx.js 中添加路由
# 2. 更新 docs/api/ 下对应模块文件
# 3. 同步测试用例：新增或更新 tests/api/ 下对应测试文件
# 4. 运行 npm test 验证测试通过
# 5. 同步到 testclaw-agents 中的副本
# 6. 提交并重启
git add . && git commit -m "feat: 新增xxx接口"
systemctl restart dfx-ops-console.service
```

### 修复 bug 并提交

```bash
# 1. 修改代码
# 2. 更新 changelog
echo "## 修改内容" >> changelog/2026-04-21_143000.md
# 3. 提交
git add . && git commit -m "fix: 修复xxx问题"
# 4. 重启
systemctl restart dfx-ops-console.service
```

### 查看服务状态

```bash
systemctl status dfx-ops-console.service
grep ERROR /var/log/dfx-ops-console/dfx-ops-console.log | tail -20
```

---

## 十、开发规范

规范正文：`docs/standards/开发规范.md`。

- 所有重构必须符合最佳实践：行为等价、组件与架构复用、现代写法、清晰分层、契约兼容、范围受控、验证完备、代码整洁。
- 强制项：测试与验收、Vue 3 最佳实践、构建产物护栏、变更边界与备份。
- 验证按改动层级执行（第十二章）：L0/L1 不过度加码，L2 才全量回归 + 独立子 agent 验收；流程提效不降低测试与断言质量要求。
- 提交信息：`type(scope): 中文描述`；迁移文件：`YYYYMMDD_HHMMSS_<简述>.sql`。
- 前端类型检查：`vue-tsc --noEmit`；提交前检查：`scripts/review_hook.sh`。
- 口径冲突以 `docs/standards/开发规范.md` 为准。