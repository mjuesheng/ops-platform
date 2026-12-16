# 2026-11-26 14:55 流水线管理页按钮梳理 + 同步构建改为按配置重拉覆盖

## 一、背景

### 1.1 按钮重复与失效（用户要求梳理）

「流水线管理」页上这几个入口存在重叠或根本没生效：

| 入口 | 位置 | 实际行为 | 问题 |
| --- | --- | --- | --- |
| 环境 IP 下拉 | 表格上方 | 精确单 IP 过滤 `pipeline_info` 派生的 `env_version` | 与表格「环境」列文本筛选是同一件事，两套状态 |
| 场景下拉 | 表格筛选栏 | 按场景过滤 | 可用 |
| 批量编辑 | 表格筛选栏 | 进入勾选模式；进入后再点改名打开动作菜单 | 同一个名字两种行为，容易误点 |
| 退出批量 | 表格筛选栏（批量模式） | 退出勾选模式 | 必要出口，保留 |
| 修改环境 | 批量编辑动作菜单 | 走 `/api/pipelines/batch-edit`，改 `pipeline_config.env_version` | 与下面的批量管理环境重复 |
| 批量管理环境 | 工具栏 | 走 `/api/pipeline-configs/batch-env`，改 `pipeline_config.env_ips` | **该列全库为空、无人读取，点了页面不会有任何变化** |

`pipeline_config.env_ips` 全表 0 条非空值；列表「环境」列读的是 `pipeline_info.env_version`（全 NULL，回落到 `pipeline_config.env_version`，91 条有值）。
即「批量管理环境」是写废弃列的死功能，而「修改环境」才是能用的那条。

### 1.2 同步构建只增量、不覆盖

`syncBuilds` 遍历**全部** `pipeline_info`（217 条，与「默认配置」无关），且 `existingBuildIds.has(buildId)` 直接 `continue`：
本地已有的 build 永不重拉，`case_result` / `case_failure` 只在首次同步时写入，CRH 侧改过的状态、失败原因不会回流。

### 1.3 另一处并发事故（本条目顺带修复）

14:23 的生产回流（`changelog/2026-11-26_142100_backport-batch1-2.md`）声称"Web_UI 与前端产物未改"，
但实际用旧基线整份覆盖了 `Web_UI/app.html`：12:59 交付的「默认配置」弹窗容器（`#pipeline-sync-config-body`）
和 `pages/test-suite.js?v=20261126-sync3` 被一起回退成旧弹窗 + `v=20261124-tabs1`。
由于 `test-suite.js` 未被覆盖，`openConfigModal()` 找不到容器 —— 弹窗点开只有一句"加载中"。
本次已恢复容器，并保留对方的 `pages/settings.js?v=20261126a` 改动。

## 二、改动

### 2.1 `Web_UI/app.html`

- 删除表格上方的「环境 IP」`label + select#pipeline-list-env`（改由表格「环境」列筛选承担）。
- 删除工具栏上孤立的「批量管理环境」按钮（挪进筛选栏，见 2.2）。
- 恢复 `#config-modal` 的 `#pipeline-sync-config-body` 容器（见 1.3）。
- `pages/test-suite.js` 版本提升为 `20261126-nav1`。

### 2.2 `Web_UI/pages/test-suite.js`

按钮收敛到**一条筛选栏**，语义统一为"对当前列表做什么"：

```
[全部场景▾]  [批量编辑]  [批量改环境]              ← 未进入批量
[全部场景▾]  [批量操作]  [批量改环境]  [退出批量] 已选 N   ← 已进入批量
```

- 「批量编辑」只在进入时出现；进入后第一个按钮改名为「批量操作」，避免同名两义。
- 「批量操作」菜单里删掉「🌍 修改环境」项（与「批量改环境」重复），其余 11 项不动。
- 「批量改环境」改为唯一入口，修好原来的死链路：
  - 从 `/api/pipeline-configs/batch-env`（写废弃列 `env_ips`）改为 `/api/pipelines/batch-edit`（写 `pipeline_config.env_version`）；
  - 作用范围两档：「已勾选的流水线（N 条）」或「当前列表全部流水线（N 条）」，不再需要先进批量模式才能用；
  - 超过 50 条先二次确认；覆盖模式留空 IP = 清空，另有不可撤销确认。
- 「环境 IP」下拉及其并行状态全部删除：`suiteEnvironmentFilter`、`renderSuiteEnvironmentOptions()`、
  `setSuiteEnvironmentFilter()`、`applySuiteFilters()` 里的环境分支。
- 按环境筛选改为复用表格「环境」列：新增 `filterSuiteByEnv(envIp)`，内部调 `SmartTable.applyTextFilter('env_version', ip)`；
  `jumpToSuiteListByEnv()`（运行总览点环境）和 `?env=` 深链（环境管理页跳转）都走这一条。

### 2.3 `Service/dfx_platform/pipeline.js`

同步构建改为**按配置范围重拉覆盖**：

- 范围：不传 `pipeline_id` 时用 `pipeline_sync.sync_rules`（产品 + 版本 + 路径前缀，`LEFT()` 前缀比较）匹配本地流水线；
  单条 `pipeline_id`（详情页）不受规则限制。当前产品无规则时返回 `success:false` 并给出可操作提示，不静默。
- 覆盖：删除 `existingBuildIds.has(buildId) → continue` 的增量跳过。窗口（`build_history_days`，默认 3 天）内每次全部重拉。
- upsert 补全覆盖字段：`pipeline_build` 增加 `group_id/build_number/start_time/build_url`（`IFNULL` 保护，不会被 null 覆盖）；
  `case_result` 增加 `case_name`。
- `case_failure` 维持原保护：只覆盖 CRH 侧字段，`failure_type/process_status/handle_result/test_result/test_result_detail/result_desc/issue_url`
  一律不动；`failure_count` 仍只在出现新 `build_url` 时 +1。
- `results.builds` 改为只计**新增**构建（重拉已存在的 build 不再虚增）。
- 新增流水线级有界并发 `pipeline_sync.build_sync_concurrency`（默认 4），复用 `batch-edit` 同款 cursor/workers 写法。

### 2.4 文档与测试

- `docs/api/pipeline.md`：3.2/3.3 补充范围、覆盖字段、并发与耗时口径。
- `tests/e2e/pipeline-workspace.spec.js`：`批量管理`→`批量改环境`、第二次点击改 `批量操作`、
  `#pipeline-list-env` 断言改为 `jumpToSuiteListByEnv` + 列筛选断言，并把「批量改环境」验证移到切「按环境」之前
  （它挂在「按流水线」筛选栏里）。

## 三、验证

- `node --check`：`pipeline.js`、`test-suite.js`、`pipeline-workspace.spec.js` 均通过；服务 active；公网 `/test/` 200 且返回 `v=20261126-nav1`。
- 范围：全量调用日志 `按同步配置 4 条规则匹配到本地流水线 210 条`、`并发度 4`，不再是 217 条全部。
- 无规则产品：`x-platform-product: scp` 调用返回 `{"success":false,"scope":"empty",...}` 与可操作提示。
- 重拉覆盖（流水线 `69b2c34c6ee4c99a8402692c` 连跑三次）：
  - 第 1 次 `builds=20, cases=40`；第 2 次 `builds=19, cases=59`；第 3 次 `builds=0, cases=59`
  - 第 3 次仍 `cases=59` → 已不再增量跳过；`builds=0` → 计数不再虚高
  - 该流水线 `failure_count` 全为 1（跑 3 次未膨胀），`build_urls` 无重复累积
  - 全库人工处理结果仍为 **24593 条**（改动前后一致，未被覆盖）
- UI（agent-browser，`/test/`）：筛选栏为 `全部场景 | 批量编辑 | 批量改环境`；进入批量后变 `批量操作 | 批量改环境 | 退出批量 | 已选 N`；
  批量操作菜单 11 项且无「修改环境」；批量改环境弹窗作用范围默认「当前列表全部流水线（210 条）」、已勾选档在未勾选时禁用；
  拦截请求体验证 `{"action":"remove_env","values":["203.0.113.99"],"pipeline_ids":[2368,2369]}`；
  环境列筛选 210→42→清空回 210；场景下拉 10 项；默认配置弹窗 `bodyLen=6774` 正常；无 JS 控制台错误。

## 四、影响面

- 只改测试服：`Web_UI/app.html`、`Web_UI/pages/test-suite.js`、`Service/dfx_platform/pipeline.js`、`docs/api/pipeline.md`、`tests/e2e/pipeline-workspace.spec.js`。
- 生产 `ops-platform-old-18080` 未改。
- 其他页面不受影响：`SmartTable.applyTextFilter` 是既有公开方法，未改 `smart-table.js`。
- 未改 `Web_UI/css/*`：`.pipeline-environment-filter` 两条样式随下拉删除已成为死样式，按边界未动，留待确认是否清理。

## 五、已知风险 / 待确认

1. **耗时**：重拉是重活。单条流水线 3 天窗口实测 40~90 秒；210 条 + 并发 4 约半小时级。
   如需更快可调 `config/pipeline.yaml` 的 `pipeline_sync.build_history_days`（缩小窗口）或 `build_sync_concurrency`（默认 4）。
   两个参数目前只在 yaml 里，未放进「默认配置」弹窗。
2. **`npm test` 未执行**：测试机 `node_modules` 未安装 jest/supertest/playwright（devDependencies 未装），用例需在装好依赖的环境跑。
3. **`app.html` 反复被整份覆盖**：本次已是第二次（11-25 曾回退到 `20261125c`）。建议回流/搬运类操作只改目标行，
   或改完立即校验 `pages/test-suite.js?v=` 与关键容器 id 是否还在。

## 六、回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1429
cd /root/workspace/ops-platform-v2
cp $BK/app.html Web_UI/app.html
cp $BK/test-suite.js Web_UI/pages/test-suite.js
cp $BK/pipeline.js Service/dfx_platform/pipeline.js
cp $BK/pipeline.md docs/api/pipeline.md
cp $BK/pipeline.test.js tests/api/pipeline.test.js
systemctl restart ops-platform-v2-test
```

注意：该备份是本次改动**之前**的状态，其中 `app.html` 仍缺「默认配置」弹窗容器（被 14:23 覆盖后的样子），
单独回滚它会让默认配置弹窗再次失效；只想回滚按钮改动而保留弹窗，应只回滚 `test-suite.js` 并保留新 `app.html`。
