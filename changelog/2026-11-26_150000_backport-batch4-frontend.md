# 2026-11-26 15:00 回流生产提交（批次 4：前端 8 个文件 + app.html 版本号）

## 背景

批次 1（迁移/配置）、批次 2（后端新模块）、批次 3（后端业务逻辑）已完成。
本批回流生产在分叉后对 **Web_UI 前端**的改动：AI 会话清理/残留检查、执行机能力自动更新、
巡检时间范围筛选（daterange）、表格 fitContent 等。

## 方法：三方合并（同批次 3）

```
git merge-file --diff3  <测试当前版>  <分叉基线 896ff845>  <生产 HEAD 版>
```

两边均从服务器实时取得。8 个文件中 4 个零冲突、4 个有冲突（共 7 处），全部手工解决。
**其中 `pages.css` 不能用行合并**（测试侧把整段重排了，冲突块达 1490 行），改用**选择器级别**的增量合并。

## 逐文件结果

| 文件 | 行数 | 冲突 | 处理 |
| --- | --- | --- | --- |
| `Web_UI/common/nav.js` | 577 | 1（118 行） | **保留测试侧结构，未并入生产改动**（见下） |
| `Web_UI/css/modals.css` | 71 | 0 | 整份套用（新增 2 条 `.modal-close`） |
| `Web_UI/pages/ops.js` | 3614 | 0 | 整份套用（巡检时间列改 `filterType:'daterange'`，`getOptions` 条件收紧） |
| `Web_UI/pages/special-check.js` | 342 | 1 | **保留测试侧**（它已修了同一个 bug 且更完善，见下） |
| `Web_UI/pages/ai-chat.js` | 3008 | 0 | 整份套用（+7 个会话清理/残留函数） |
| `Web_UI/common/smart-table.js` | 1058 | 4 | 4 处全部"两者兼得"（见下） |
| `Web_UI/css/pages.css` | 5521 | 1（1490 行） | **选择器级增量**：追加 77 条规则，测试侧原文一字未动 |
| `Web_UI/pages/settings.js` | 5242 | 0 | 整份套用（+98 个 `wa*` 符号，能力自动更新） |
| `Web_UI/app.html` | — | — | 版本号 bump 9 处 + 补「会话清理」按钮 |

### 三处需要说明的判断

**1. `nav.js` 未并入生产改动（有意）**

生产对 `nav.js` 的改动只有 5 行：
```js
const mainEl = document.querySelector('.main');
if (mainEl) mainEl.classList.toggle('main-table-page', pageName === 'testclaw-detail');
```
插在 `updateNavActive(pageName)` 之前。但**测试侧已删除 `updateNavActive`**（页面切换交给 Vue `ConsoleRouter`），
这个插入点不存在；强行塞进 `switchPage` 也接不准（Vue 路由可能直接调 `ConsoleRouter.go`）。
因此保留测试侧原样，把"详情页分页贴底"这个视觉优化**留给批次 5 与 Vue 外壳一起做**；
配套的 `.main.main-table-page` CSS 规则同批也不加（避免死规则）。

**2. `special-check.js` 保留测试侧（生产修的 bug 测试侧早已修好）**

- 生产的 bug：`/sync` 只返回版本/条目数、不返回 `items`，点"刷新"时列表被赋成空数组。
- 测试侧现状：已是"先 `sync` 再拉列表"两步走，**且**多了竞态守卫（`request !== scListRequest`）
  和 `sync?.stale` 的过期提示——实现比生产更完善。
- 结论：测试侧已覆盖，不引入生产的旧写法。

**3. `smart-table.js` 4 处冲突全部"两者兼得"**

| 位置 | 测试侧 | 生产侧 | 合并结果 |
| --- | --- | --- | --- |
| 筛选计数 | chip 化（`chips.length`） | `filterCount` + daterange 分支 | 保留 chip 化，**并给 chip 加 daterange 支持**（见下） |
| 渲染前变量 | `searchId`/`searchFocus`（焦点保持） | `scrollFlex`（fitContent 布局） | 两者都留 |
| 表格容器 | 无 border（改 CSS 控制）+ `console-list` 类 | `scrollFlex` + 旧式 border | `scrollFlex` + 测试侧的 `console-list`、无 border |
| 表头筛选图标 | `<button class="st-filter">` + `filterMode` 条件 | 旧 `<span>` + daterange `hasFilter` | 生产的 `hasFilter`（含 daterange）+ 测试侧的 button 版 |

**额外补的一处**：测试侧的 chip 逻辑用 `value?.length` 判断，daterange 的值是 `{from,to}` 对象
（没有 `length`）——会导致"范围筛选生效了却不出 chip、也没法清除"。合并时补了对象分支：

```js
if (typeof value === 'object' && !Array.isArray(value)) {
    if (!value.from && !value.to) return [];
    const span = [value.from, value.to].filter(Boolean).join(' ~ ');
    // → chip 显示「巡检时间：2026-11-10 ~ 2026-11-20×」
}
```

### `pages.css` 的选择器级增量（为什么不用行合并）

生产改动 +183/-4，但测试侧把相关整段重排了，行级合并冲突块 1490 行、无法人工处理。
改为：从 base+prod 提取"生产新增/变化的规则"（135 条），逐条用选择器在测试侧查重，只追加缺失的。

**追加 77 条**（对应本批已合并的前端）：
- `.ai-retention-*` / `.ai-residual-*` / `.ai-cleanup-*` / `.ai-panel*` + `@media(max-width:640px)` → 45 条，配 `ai-chat.js`
- `details.wa-*` / `.wa-skill-detail*` / `.wa-fold-body` 等 → 31 条，配 `settings.js`

**有意未追加**：
- `.tc-*`（约 55 条）→ 批次 5 `testclaw-detail.js` 一起做
- `.main.main-table-page` → 依赖 Vue 外壳加 class，当前无代码添加
- 3 条同名选择器的值差异（`#tc-detail-main` 的 padding、`.tc-action-stats` 的 gap）→ 与 fitContent 配套，批次 5 一起改

### 补的遗漏：`app.html` 的「会话清理」入口

`ai-chat.js` 的 7 个函数装好了，但测试侧 `app.html` 没有入口按钮（生产在 `:1176`）。
已按测试侧的 `dfx-button` 风格补上（测试侧从 `.btn` 迁到了 `dfx-button`）：

```html
<dfx-button onclick="aichatOpenRetentionModal()" data-kind="default"
            data-label="⚙ 会话清理" title="按工作区配置会话保留天数"></dfx-button>
```

### `app.html` 版本号

bump 9 处（`20261126t`）：`smart-table.js`、`ops.js`、`special-check.js`、`ai-chat.js`、`settings.js`、
`pages.css`、`modals.css`，以及 **F-23** 的两个：`console.js`（11-25f → 11-26t）、`console.css`（11-24n → 11-26t）
——这两个产物 11-26 11:01 就重建了，但 `?v=` 一直停在旧值，是"改了看不到"的典型成因。

`nav.js` 内容未变，版本号保持 `20261125a` 未动。
**保留另一路对 app.html 的改动**（`test-suite.js?v=20261126-nav1`、删"批量管理环境"按钮、`config-modal` 动态渲染）。

## 验证

### 静态检查
- 冲突标记：8 个文件全部 0；
- `node --check`：6 个 JS 全部 OK；
- 上传前 precheck：8 个文件与服务器基线全部 MATCH（含另一路 14:24 改过的 `settings.js`）；
- `app.html` 引用的 43 个静态资源：**全部 200**，无一缺失。

### 运行时验证（Playwright + 服务器本地 chromium，真实跑 JS）

| 检查 | 结果 |
| --- | --- |
| 页面加载 | title「DFX运维平台」，19 个 `.page-container`，`#/dashboard` |
| 未捕获异常（pageerror） | **0** |
| 全局对象 | `legacyConsole`/`ConsoleRouter`/`PlatformProduct`/`SmartTable` 全部就位 |
| 本批新函数 | `aichatOpenRetentionModal`、`aichatRenderResidualList`、`waOpenAutoUpdateDialog`、`waSaveAutoUpdate`、`scLoad`、`switchPage` —— **全部 function** |
| 会话清理按钮 | `retentionBtnInDom: true` |
| 新 CSS 生效 | `.ai-retention-wrap` 计算样式 `display:block` |

### `daterange` 全链路实测（页面内构造 SmartTable 实例）

| 步骤 | 结果 |
| --- | --- |
| `applyDateRangeFilter` / `clearDateRangeFilter` | 均为 function |
| 表头「巡检时间」筛选按钮 | 找到并点击 |
| 弹窗 | 打开，**2 个 `input[type=date]` + "清除"按钮** |
| 设 from=2026-11-10 / to=2026-11-20 | 4 行数据 → **过滤为 1 行**（仅 `2026-11-15` 那条） |
| 内部状态 | `{"from":"2026-11-10","to":"2026-11-20"}` |
| chip | 出现「巡检时间：2026-11-10 ~ 2026-11-20×」 |
| 清除后 | 恢复 4 行，chip 清零 |

### 服务
- `is-active: active`；`/`、`/api/envs`、`/api/environments`、`/api/ops/inspections`、`/api/testclaw/results` 全 200；
- 近 3 分钟非 401 的 ERROR：**0 行**；
- 公网 `http://cop.sangfor.com/test/` 已返回 `console.js?v=20261126t`、`smart-table.js?v=20261126t`、`ai-chat.js?v=20261126t`。

## 验证过程中发现的既有问题（非本批引入）

直连 `http://127.0.0.1:18091/` 时，**所有 `/api/*` 请求都返回 HTML 而非 JSON**，控制台报
`SyntaxError: Unexpected token '<'`。原因是 `Web_UI/base-path.js` 把 `window.__OPS_BASE__` 写成 `/test`
并重写 `/api/*` → `/test/api/*`，而 18091 服务本身不带 `/test` 前缀（前缀由公网网关剥掉）。

这正是对比报告里的 **F-13**（前端前缀写死、与后端 `OPS_PUBLIC_BASE_PATH` 无联动）。
走公网 `/test/` 访问时正常，所以不是线上故障；但**直连端口调试时会全站接口失败**，
排查时容易误判为"页面坏了"。本次验证通过在 Playwright 层把 `/test/api/` 改写回 `/api/` 绕开，
改写后 **pageerror 归零**，证实上述判断。

## 遗留（批次 5 一起做）

1. `.tc-*` 约 55 条样式（AI 运维详情页）；
2. `#tc-detail-main` 的 `padding:16px → 16px 0 0`、`#page-testclaw-detail .tc-action-stats` 的 `gap` 收窄；
3. `.main.main-table-page` + `nav.js` 的 5 行（依赖 Vue 外壳按路由加 class）；
4. `Web_UI/pages/testclaw-detail.js` 本体（+477/-49、7 个同函数冲突）；
5. `Service/dfx_platform/skill_sync.js`（M9，被另一路占用中，本轮未动）。

## 回滚

```bash
BK=/root/backups/b4-frontend-20261126_145230
# 单文件回滚
cp -a $BK/test/Web_UI/. /root/workspace/ops-platform-v2/Web_UI/
cp -a $BK/app.html /root/workspace/ops-platform-v2/Web_UI/app.html
# 产物回滚（若后续重建过 console-assets）
cp -a $BK/console-assets/. /root/workspace/ops-platform-v2/Web_UI/console-assets/
# 整包
tar xzf $BK/web.tgz -C /root/workspace/ops-platform-v2
```

本次 8 个文件 sha256 前 16 位：
`nav.js a322bc37c4531f8d`（未变）、`modals.css 9492e56d81301f50`、`ops.js 5c40409a3f98413c`、
`special-check.js 27227ade49705736`、`ai-chat.js b319ca80076fcdcd`、
`smart-table.js 73b0de070748d854`、`pages.css 11b2674fc746bb69`、`settings.js 9fa7607321767862`、
`app.html c34c947adac06c83`。
