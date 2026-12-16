# 2026-11-26 16:00 按生产源码对齐：批量改环境链路 + 定时任务增量 + 测试与流程加固

## 一、批量改环境：确认与生产一致，无需修正

用户要求「参考生产环境的源码，按照生产环境的逻辑来」，据此逐层核对了生产 `/root/workspace/ops-platform`：

**生产的真实设计**（两处都查了代码与数据）：

| 入口 | 后端 | 落库 | 是否推 CRH |
| --- | --- | --- | --- |
| 「批量环境管理」工具栏 | `/api/pipeline-configs/batch-env` | `pipeline_config.env_ips` | **否**，纯本地写 |
| 「修改环境」（批量编辑菜单内） | `/api/pipelines/batch-edit` | `pipeline_config.env_version` + `pipeline_info.env_version` | **是**：`editConfig.build_info.env_version = ...` → `savePipelineToCrh()` |

生产数据（只读核对）：`pipeline_info` 210 条、`env_version` 全 NULL；`pipeline_config` 218 条、`env_version` 84 条有值、**`env_ips` 全为空**。

**结论**：上一轮把「批量改环境」统一到 `batch-edit` 的做法与生产一致，且**不会被同步覆盖** ——
因为 `batch-edit` 会把改动 push 到 CRH，下次 `syncPipelines` 拉回来的就是新值。
`batch-env`（写 `env_ips`）在生产也是个死链路，本次不再使用它。

测试环境同一份逻辑已在 1571/1954 行确认（`editConfig.build_info.env_version` 赋值 + 7 处 `savePipelineToCrh`）。

## 二、同步构建：按生产设计区分为「手动重拉」与「定时增量」

问题：上一轮把 `syncBuilds` 统一改成「按配置重拉覆盖」，若倒流到生产，每日 04:00 的定时任务会变成全窗口重拉。
用户要求先看生产怎么设计，按生产设计。

**生产的设计**（`runPipelineSync` → `syncBuilds()`）：

- 范围：`SELECT ... FROM pipeline_info` 全量遍历，**不受 sync_rules 约束**
- 行为：`existingBuildIds.has(buildId) → continue`，**增量跳过**，只补新增

**本次改为两种模式共存**（`Service/dfx_platform/pipeline.js`）：

| 调用方 | 模式 | 范围 | 已同步 build |
| --- | --- | --- | --- |
| 页面「同步构建」/ 详情页（默认） | `resync` | 按 `sync_rules` 规则匹配 | 不跳过，窗口内全部重拉并覆盖 |
| 定时任务 `runPipelineSync` | `incremental` | 全部流水线（同生产） | 跳过已同步，只补新增 |

- 签名：`syncBuilds(pipeline_id, product, options)`，`options.incremental === true` 走增量。
- 定时任务调用改为 `syncBuilds(null, null, { incremental: true })`（4824 行）。
- 两个手动路由（1308、2407 行）不传 options，保持重拉。
- 响应新增 `mode` 字段（`resync` / `incremental`），`scope` 新增 `all`。

这样倒流到生产后：**定时任务行为与改造前完全一致**（零风险），页面按钮才走用户要的「重拉并覆盖」。

顺带核实的倒流影响面：生产 `sync_rules` 4 条规则覆盖 **210/210 = 100%** 流水线，
所以即便走重拉模式，范围与「全部」也是等价的。

## 三、依赖安装与测试执行（此前未做，本次补齐）

测试机 `node_modules` 缺 devDependencies，且内网 npm 源不可达（`registry.npmmirror.com` ENOTFOUND）。

从 125（`10.103.243.125:/root/ops-platform`）拷贝：两边 `package.json` 的 devDependencies 完全一致
（`@playwright/test ^1.60.0` / `jest ^30.3.0` / `supertest ^7.2.2`），实际安装版本也匹配。

- 做法：测试服 → 125 计算缺失包差集（203 个）→ 125 打包（7.7 MB）→ 测试服 scp 拉取 → 解压进 `node_modules`
- 结果：包数 131 → 334；`jest 30.3.0` / `jest-cli 30.3.0` / `supertest 7.2.2` / `@playwright/test 1.60.0`
- 运行方式：`node node_modules/jest-cli/bin/jest.js`（`node_modules/.bin/jest` 软链缺失）

**测试结果**：

- `tests/api/pipeline.test.js` + `tests/api/pipeline_config.test.js`：**40 passed, 40 total**
- `tests/e2e/pipeline-workspace.spec.js`：**2 passed**（需要 `PW_CHROMIUM_PATH=/usr/bin/chromium-browser`，
  配置里默认的 `/usr/bin/chromium` 不存在，系统只有 `chromium-browser`）
- 全量 `jest`：37 个套件失败 / 234 个用例失败，**均与本轮改动无关**（session/agent/skill/shenma/ai/credential 等模块），
  典型成因是脱敏残留（`http://example.internal` vs `http://artifacts.sangfor.com`）。`pipeline` 相关全部 PASS。

**e2e 脚手架修复**（此前用例已失效，不是本轮功能问题）：

- `Web_UI/base-path.js` 硬编码 `BASE = '/test'`，会把 `/api/*` 改写成 `/test/api/*`；而 spec 的 mock 只挂在根路径 → 全部 404、表格「暂无数据」。
  修法：API 路由抽成一个 Router，同时挂 `/api` 与 `/test/api`，两种部署都能跑。
- `page.waitForRequest` 断言 `pathname === '/api/...'` 在 `/test` 前缀下永远不匹配 → 改为 `endsWith('/api/...')`。
- 按环境过滤的场景要先 `switchPage('test-suite')` 再调 `jumpToSuiteListByEnv`（原用例在环境管理页直接调，页面是 hidden 的）。

## 四、Web_UI 锚点校验脚本（落地到部署流程）

新增 `scripts/check_webui_anchors.sh`：

- 断言：`app.html` 完整、`#config-modal` / `#pipeline-sync-config-body`、7 个页面容器 id、
  3 个静态资源 `?v=` 版本号、引用的脚本与样式文件存在、已下线入口（`#pipeline-list-env`、`批量管理环境`）未复活
- 支持 `--quiet`（只输出失败项），退出码 0/1
- **故障注入验证**：临时把 `id="pipeline-sync-config-body"` 改坏 → 脚本报 `FAIL 默认配置弹窗容器`、退出码 1；恢复后退出码 0

挂进三处：

1. `DEPLOY.md` 新增 7.3.1 节「检查前端关键锚点（必跑）」
2. `CLAUDE.md` 提交前检查流程加一步，并新增「前端锚点校验」小节
3. `package.json` 新增 `"check:webui": "bash scripts/check_webui_anchors.sh"`

## 五、同步构建耗时提示

实测全量重拉 210 条 / 并发 4 = **722 秒（≈12 分钟）**，此前按钮只显示固定的「⏳ 重拉中...」，容易让人以为卡死。

`Web_UI/pages/test-suite.js` 的 `syncAllBuilds()` 改为：

- 按钮上跑计时器 `⏳ 重拉中 mm:ss`，每秒刷新
- 完成后 toast 带实际耗时（`重拉完成（722 秒）! ...`）
- `finally` 里 `clearInterval` 并恢复原文案（不再写死「同步构建」）

实测（拦截 fetch 模拟 4 秒请求）：`00:01 → 00:02 → 00:03 → 00:04`，结束后按钮恢复 `同步构建 | disabled=false`。

## 六、遗留项核查结论

- `test_suite_default` 旧配置行：`user_config` 表按 `config_key LIKE '%test_suite%'` 查询 **0 行**，无需清理。
- `pipeline_build.start_time` 有大量 NULL（CRH history 未给时间）：本次未改，不影响重拉正确性（upsert 按 `build_id`）；
  但按时间窗口统计构建数会漏算 —— 若要修需单独评估字段来源，本轮未动。
- `Web_UI/app.html.bak-20261125-acg` 遗留备份：未动（不属于本轮范围）。

## 七、涉及文件

- `Service/dfx_platform/pipeline.js`（模式拆分）
- `Web_UI/pages/test-suite.js`（按钮计时器）
- `Web_UI/app.html`（`pages/test-suite.js?v=20261126-prog1`）
- `docs/api/pipeline.md`（3.2/3.3 补两种模式）
- `tests/e2e/pipeline-workspace.spec.js`（`/test` 前缀 + 页面切换修复）
- `scripts/check_webui_anchors.sh`（新增）
- `DEPLOY.md`、`CLAUDE.md`、`package.json`（挂载校验入口）

## 八、验证

- `node --check`：`pipeline.js`（host）、`test-suite.js`、`pipeline-workspace.spec.js` 通过
- 服务 active；公网 `/test/` 200，返回 `pages/test-suite.js?v=20261126-prog1`
- 锚点脚本 exit 0；`npm run check:webui` exit 0
- 定时任务参数核对：`syncBuilds(null, null, { incremental: true })`；增量跳过条件仅在 `incremental` 分支
- 手动接口：`x-platform-product: scp` 返回 `{"success":false,"scope":"empty","mode":"resync",...}` 与可操作提示
- jest 40 passed；e2e 2 passed

## 九、回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1429   # 本轮改动前的 app.html / test-suite.js / pipeline.js
cd /root/workspace/ops-platform-v2
cp $BK/pipeline.js Service/dfx_platform/pipeline.js
systemctl restart ops-platform-v2-test
```

依赖（node_modules 新增 203 个包）无副作用，无需回滚；`scripts/check_webui_anchors.sh` 为新增文件，删除即可。
