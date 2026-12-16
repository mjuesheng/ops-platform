# 把近期问题固化成回归测试（6 个文件 / 39 个用例）

- 时间：2026-12-02 11:25
- 范围：只新增测试文件，**未改动任何业务代码**
- 新增：`tests/api/` 下 6 个文件
- 备份：不需要（纯新增文件，删除即回滚）

## 一、为什么这么做

这两天连着修了好几个问题，都是「改好了、但没人拦着它再改回去」。
比如运维总览不能滚动，根因只是一行 CSS 被覆盖，改回来只要一行；
但如果下次有人再写一条合并选择器，同样的故障会原样复现，而跑测试是绿的。

所以给每个修过的问题配一条能「抓得住回归」的测试。

## 二、6 个测试文件

| 文件 | 用例数 | 守住什么 |
| --- | --- | --- |
| `ops_overview_scroll.test.js` | 5 | 运维总览能滚动 |
| `ops_ai_env_input.test.js` | 6 | AI 运维环境框可输入 |
| `model_library_no_product_filter.test.js` | 7 | 模型库 ACG 不空白 |
| `ops_table_columns.test.js` | 9 | 表格列（产品列/固定列/宽度/列序） |
| `acg_upgrade_package_options.test.js` | 6 | ACG 升级包下拉有选项 |
| `ops_quick_filter_defaults.test.js` | 8 | 列表默认空的成因与开关语义 |
| **合计** | **39**（jest 计 25 + 14） | |

> jest 里 describe 内的 test 数与文件数略有出入，以 `Tests:` 汇总为准：
> 两次运行分别 25 / 14，合计 **39 个测试全过**。

### 2.1 运维总览滚动（`ops_overview_scroll.test.js`）

事故：`#ops-overview-tab-content, #ops-tab-content { overflow: visible; }`
把 `#ops-tab-content` 的 `overflow:auto` 覆盖掉，内容 1747px / 容器 729px，
外层 `#page-ops{overflow:hidden}` 直接裁掉 → 滚不动。

测试做法：解析 `pages.css` 的规则，只针对**裸选择器**断言：

- `#ops-tab-content` 的 `overflow` 必须**恰好是** `auto`（出现 `visible` 就失败）
- 不允许存在「选择器列表里同时含两个 ID、把 `#ops-tab-content` 设成 visible」的规则
- `#ops-tab-content.th-fill` 仍是 `visible`（AI 运维 tab 靠表格自己滚）
- `#page-ops` 仍是 `hidden`（高度链前提）

### 2.2 环境框可输入（`ops_ai_env_input.test.js`）

守住 `input + datalist` 不回退成原生 `<select>`（原生 select 不能打字），
并且与本页「采集 → 环境IP」保持同一套做法、placeholder 一致；
`syncAiEnvSelect` 必须往 datalist 灌候选（不能 `select.add(new Option(...))`）；
下发巡检读 `input.value` 而不是 `selectedIndex`；
展示名仍由 `opsAiEnvLabel()` 现算，格式 `IP (产品 | 版本 | 状态)` 不变。

### 2.3 模型库不按产品过滤（`model_library_no_product_filter.test.js`）

事故：路由改成 `buildCatalog(req.productCode)`，而数据源里**没有 acg**，
ACG 下过滤成 0 条 → 空白。

测试断言：两个路由都不再传 productCode；注释里写清原因（防后人加回去）；
同时验证**过滤能力仍在**（`buildCatalog('__no_such__')` 应返回空），
并用真实数据证明 `specProducts` 里确实没有 `acg` —— 这是「为什么不能过滤」的证据。

### 2.4 表格列（`ops_table_columns.test.js`）

四件事：

- `TH_COLUMNS` 与 `TH_COLUMNS_DEFAULT` 都没有 `product`
- `actions` 带 `pinned: true`，且两处列映射都透传 `pinned`
- **可见列宽 + 序号 50 ≤ 容器 1122**（超了就会出现「右侧被裁、过滤行对不齐」）
- 运维配置用 `pinnedLeftColumns: ['cluster_ip']`，不是旧字段 `pinnedColumns`

### 2.5 ACG 升级包（`acg_upgrade_package_options.test.js`）

用户报「ACG 新建批次选不了升级包」。我实测**没能复现**（接口有 2 个包、下拉可选），
所以这条测试不是复现 bug，而是**把手上的契约钉死**：

- 选项只取 `status === 'succeeded' && target_path` 非空的下载任务
- value 用 `target_path`（后端按路径找包），label 带架构
- 架构不匹配的环境要禁用
- 后端 `overview` 的 downloads 必须带 `filename / status / target_path / arch`
- 下载任务按 `product_code` 归属

### 2.6 列表默认看不到数据（`ops_quick_filter_defaults.test.js`）

这个查清了真相，值得记下来：**「AI 运维全是失败的 / 列表是空的」不是接口坏了。**

实测（acg 产品，测试账号 99999）：

| 操作 | 表格行数 |
| --- | --- |
| 默认（只看我的 ✓ + 只看今天 ✓） | **0（空表）** |
| 关掉「只看我的」 | 4（都是当天失败的） |
| 再关掉「只看今天」 | **20** |

原因：两个快捷开关默认都开，`operator = [99999]` 这个条件把记录全筛掉了
（测试账号没跑过巡检）。所以用户看到「空」或「全是失败」。

测试守住的是语义而非「不能默认开」：

- 默认值确实是有意的（`mine: true, today: true`），偏好按用户持久化
- 关掉开关必须 `delete filters.operator` / `delete filters.report_time`
  —— 不删的话空表永远出不来
- 「我的」按执行人工号算，不按环境维护人
- 两个开关挂在筛选条尾部插槽，用户能一眼关掉

## 三、变异验证（证明测试真能抓 bug）

只让测试「通过」没有意义 —— 一个永远绿的测试等于没有。
所以把每处修复**故意改回 bug 版本**，确认对应测试会红，再原样恢复：

| 变异 | 改回什么 | 期望 | 结果 |
| --- | --- | --- | --- |
| 1 | CSS 合并选择器 `#ops-overview-tab-content, #ops-tab-content{visible}` | 失败 | ✅ 抓到 |
| 2 | 环境框改回原生 `<select>` | 失败 | ✅ 抓到 |
| 3 | 模型库路由加回 `req.productCode` | 失败 | ✅ 抓到 |
| 4 | 去掉 `actions` 的 `pinned: true` | 失败 | ✅ 抓到 |
| 5 | 升级包选项去掉 `status === 'succeeded'` 过滤 | 失败 | ✅ 抓到 |
| 6 | 关「只看今天」时不 `delete filters.report_time` | 失败 | ✅ 抓到 |

每次变异后立即从临时备份恢复，并复查了：
`buildCatalog()`、`pinned: true`、`delete filters.report_time`、
`job.status === 'succeeded'`、`#ops-overview-tab-content { overflow: visible; }`
均与修复后版本一致，`ops.js` / `experience_library.js` 语法 OK、CSS 花括号 1986/1986。

## 四、整体测试结果

| | 失败 | 通过 | 总计 |
| --- | --- | --- | --- |
| 加测试前 | 235 | — | — |
| 加测试后 | **235**（不变） | 2698 | 2933 |

新增 39 个测试**全部通过**，原有失败数没有增加。

> 那 235 个失败是测试环境本身的环境差异（配置值、凭据、外部服务不可达），
> 与本次改动无关；12-01 全量同步时用「同步前基线树」对比过，属于既有问题。

## 五、两条查清但**没有改**的结论

按仓库规则「发现别处有问题 → 报告，不擅自修改」，这两条只记录：

### 5.1 「AI 运维全是失败」的真因是执行机没连上

最近 5 条记录（12-02 02:30 / 03:00 的定时巡检）全部失败，
错误都是 `建会话失败: {"error":"device not connected"}`。

- 时间线：这类错误在我 12-01 21:37 重启**之前就已经有 11 次**，
  不是那次重启或同步造成的。
- 含义：执行机上的 codex 没有连上云平台，平台建不了会话。
- 影响：定时巡检下发即失败，列表里就只剩失败记录。

这属于环境/运维问题，不是代码回归。

### 5.2 快捷开关默认全开，对「没跑过巡检的账号」表现为空表

如 2.6 所述，这是设计如此（生产同样默认开）。
但测试账号 / 新同事第一次打开会以为坏了。

本次**没有改默认值**。如果希望改善，可选：
- 首次进入（无本地偏好）时默认关掉「只看我的」；或
- 空表时给一句提示：「当前只显示我今天的记录，可点上方开关取消」

要改的话请明确，我再动。

## 六、回滚

纯新增文件，删掉即可：

```bash
cd /root/workspace/ops-platform-v2
rm tests/api/{ops_overview_scroll,ops_ai_env_input,model_library_no_product_filter,ops_table_columns,acg_upgrade_package_options,ops_quick_filter_defaults}.test.js
```
