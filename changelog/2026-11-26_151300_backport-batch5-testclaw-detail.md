# 2026-11-26 15:13 回流生产提交（批次 5：AI 运维详情页）

## 背景

批次 1~4 已完成。本批回流生产分叉后对 **AI 运维详情页**（`testclaw-detail.js`）的改动，
这是本轮回流中冲突最重的一个文件（生产 +477/-49，与测试侧 7 个函数重叠）。

同批还补了两处**生产漂移**（生产在 14:56 又提交了 `0e9994cb`，落在已回流文件上）。

## 一、补生产漂移（`0e9994cb`，14:56）

生产在批次 4 完成后又提交了一次，触及两个已回流文件。按"批次收尾重跑 `git log`"的纪律发现并补齐：

| 文件 | 生产改动 | 处理 |
| --- | --- | --- |
| `Service/dfx_platform/skill_debug.js` | 重写仓库地址解析：删掉 `GIT_BASE`，技能与插件统一按 slug 查 hub 条目的 `sourceRepoUrl`；无仓库地址时返回明确原因（`HUB_UNAVAILABLE` 等）而不是"分支不存在" | 测试侧该文件从未改过（与分叉基线字节一致）→ **整份套用生产 HEAD**（`31cfd8f6`，389 行） |
| `Web_UI/pages/settings.js` | `waRenderDebugList` 里展示 `r.reason` 真实原因（3 行） | 手打补丁（测试侧该处已有 `escAttr`，位于 `:2809`） |

`app.html` 的那 1 行是版本号，已在本批统一 bump 中覆盖。

## 二、`testclaw-detail.js` 三方合并

```
git merge-file --diff3  <测试 5059 行>  <基线 896ff845>  <生产 HEAD 5546 行>
```

合并结果 **5492 行，4 处冲突**（此前估算 7 处，实测 4 处）。

| # | 冲突内容 | ours（测试） | theirs（生产） | 解决 |
| --- | --- | --- | --- | --- |
| 1 | `getUniqueTypes()` 区域 | 已删除（0 行） | 保留 + 新增 95 行（`tcAnomalyBrief`/`tcFactText`/`tcNodeFirstLine`/`tcRenderCheckSummary`/`tcRenderBatchProgress` 等） | **取生产侧** |
| 2 | 「原始字段」区渲染 | 只把按钮的 `📋 复制` 改成 `复制` | 整块重构成 `<details>` 折叠（`let fieldsHtml` + `tc-raw-fold`） | **取生产侧**（测试侧的 emoji 调整已被新结构取代） |
| 3 | 下发按钮区 | `下发整批处理（N）`（无 emoji） | 新增「投递失败批次 → 🔁 重投（合并新增 N）」分支 | **取生产侧**（这是 `96a0bf16` 的核心功能） |
| 4 | 同冲突 3，另一处渲染路径 | 同上 | 同上 | **取生产侧** |

> 测试侧在 3/4 处只做了去掉 emoji 的微调，而生产加的是「投递失败的批次与后续新动作合并成一次下发」——
> 这是功能不是样式，必须取生产。测试侧文件里其它地方仍在用 🚀/📋，风格一致。

### 合并质量校验

- 冲突标记：**0**
- `node --check`：**OK**
- 生产新增 22 个函数，合并后缺 5 个：`escHtml`、`showsDone`、`tcDraftVerbLabel`、`tcStageHintText`、`tcStageLabel`
  - `escHtml`（179 处调用）**不是缺失**：测试侧已把它收敛到 `Web_UI/common/utils.js`，且 `app.html` 中 `utils.js` 先于 `testclaw-detail.js` 加载 → 运行时正常
  - 其余 4 个：合并后调用次数均为 **0**，是测试侧主动删除的死代码
- 测试侧独有函数：**0 个丢失**
- `fitContent: true` 已并入（946-948 行）

## 三、`pages.css`：追加 `.tc-*` 样式 55 条

生产把详情页的检查项渲染改成了摘要卡 + 折叠区，用到一批新类名。做法同批次 4（选择器级增量）：

- 从 base+prod 提取生产新增的 `.tc-*` / `#tc-*` 选择器，测试侧缺失的**追加 55 条**；
- 覆盖 `tc-check-*`（摘要卡/状态/命令折叠）、`tc-node*`（节点折叠）、`tc-assignee-*`（指派人搜索）、`tc-na-draft-*`（草稿修改点）、`tc-raw-fold*`（原始字段折叠）；
- 测试侧既有规则**一字未动**。

### 有意未加的一条

`.main.main-table-page`（详情页分页贴底）：

- 生产是在 `nav.js` 的 `switchPage` 里给 `.main` 加这个类；
- **测试侧已无 `.main` 元素**（Vue 外壳取代），也无 `updateNavActive` → 加了是死规则；
- 因此本批**既没改 `nav.js`，也没加这条 CSS**（追加后又移除）。

`fitContent` 本身在 `smart-table.js` 内部通过 `scrollFlex` 生效，不依赖这个类，所以详情页少数据时的留白问题
本批已经解决。

## 四、验证（Playwright + 服务器本地 chromium，真实跑 JS）

### 页面级

| 检查 | 结果 |
| --- | --- |
| 进入 AI 运维详情页（`result_id=6030`） | `display:flex`，表格 20 行 |
| 未捕获异常 / console error | **0** |
| 9 个新函数 | `tcAnomalyBrief`/`tcFactText`/`tcFailedV2Batch`/`tcRedispatchBatch`/`tcRenderCheckSummary`/`tcRenderBatchProgress`/`tcBindAssigneeCombo`/`tcDraftOperation`/`tcNodeFirstLine` 全部 `function` |
| 统计行 `.tc-action-stats` | 存在 |
| 按钮 | 「逐条审核（1090）」「☑️ 批量关闭」「列设置」等正常 |

### 渲染函数级（用真实异常数据，`result_id=6262`，`source=专项检查`）

| 检查 | 结果 |
| --- | --- |
| `tcAnomalyBrief(spec, 100)` | `#27 core检查 · 3/3 节点未通过` |
| `tcRenderCheckSummary(spec, raw)` | 产出 **2882 字符**，含 `tc-check-summary` / `tc-check-head` / `tc-check-state is-bad` / `tc-check-cmd` / `tc-node` |
| 注入 DOM 后 CSS 实测 | 摘要卡 `border 1px` / `radius 8px`、节点卡 `border 1px`、失败态颜色 `rgb(238,133,137)` |
| `tcFactText(['a','b',null,'c'])` | `a / b / c` |
| `tcFactText({k:'v',n:1})` | `k v；n 1` |
| `tcNodeFirstLine({node,output:'line1\nline2'})` | `line1` |

即：生产的"专项检查详情改摘要卡、不再把整段节点输出当标题"（`04bc1a66`）已真正生效。

## 五、影响面

- 仅测试服 `Web_UI/pages/testclaw-detail.js`、`Web_UI/css/pages.css`、`app.html`（版本号）、
  `Service/dfx_platform/skill_debug.js`、`Web_UI/pages/settings.js`；
- 未重建 `Web_UI/console-assets/`；生产树未改。

## 六、回滚

```bash
BK=/root/backups/b5-testclaw-detail-20261126_151012
cp -a $BK/testclaw-detail.js.test /root/workspace/ops-platform-v2/Web_UI/pages/testclaw-detail.js
cp -a $BK/pages.css.test          /root/workspace/ops-platform-v2/Web_UI/css/pages.css
systemctl restart ops-platform-v2-test
```

注意：`pages.css` 在本批上传后又被另一路改过（`2026-11-26_152000_remove-dead-pipeline-env-filter-css.md`），
从备份整份回滚会连带撤销那次改动；如需只回滚本批，请按选择器删除 `.tc-*` 追加区块
（从 `/* ==== AI 运维详情页（生产回流，批次5） ==== */` 起到文件末尾）。

sha256 前 16 位：
`testclaw-detail.js a30b8b9ce1a6e6e4`、`skill_debug.js 31cfd8f6494433a3`、`settings.js cb87b34a2b603a34`。
版本号：`testclaw-detail.js?v=20261126u`。
