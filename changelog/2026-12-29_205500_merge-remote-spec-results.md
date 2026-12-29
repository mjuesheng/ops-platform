# 合并远端 .204 流水线规格执行明细改动

- 时间：2026-12-29 20:55（本地工作副本 `D:\core3\_ops-refactor\_work\ops-platform-v2-local`）
- 范围：见下表「改动文件」
- 备份：`_work/backups/merge-spec-results-20261229_1946/`（合并前 10 个差异文件的原始副本）
- 生产变更：无（本次只合并到本地仓库与 GitHub 镜像，不触碰生产 `/root/workspace/ops-platform`）

## 背景

远端测试环境（`.204:/root/workspace/ops-platform-v2`）上有 194 个改动文件未提交。逐文件比对后，
**184 个与本地 HEAD 内容一致**，只有 10 个不同。本次把这 10 个差异合并回本地，其中真正带业务内容的是
「流水线详情页新增规格执行明细」：

- 详情页「最新一次执行」卡片下，把该次构建的用例结果按**规格名**合并成「通过/失败 × 模块」分组展示；
  ！这是页面级的展示增强，为什么需要：流水线一次构建可能几十条用例，原来只能看到总数，
  失败后要人肉翻列表才知道是哪个模块挂了、在哪个环境挂的。
- 配套的「立即同步选中测试套」改成**后台串行 + 前端轮询进度**。为什么要改：单条同步要 40~60 秒，
  网关 60 秒超时会把长请求切断，所以不能同步等。

## 改动文件

| 文件 | 来源 | 说明 |
|---|---|---|
| `Service/dfx_platform/pipeline.js` | .204 | 校验复杂（337/4 行）。内容是 .204 的版本，行尾按仓库既有 CRLF 落盘 |
| `frontend/src/api/pipeline.ts` | .204 | 新增 `getPipelineSpecResults` 等接口封装 |
| `frontend/src/modules/pipeline/PipelineDetailPage.vue` | .204 + 本地修正 | 新增规格执行明细分组渲染；`border-radius: 50%` 改为 `var(--pd-radius-4)`（见下） |
| `config/pipeline.yaml` | .204 | 同步 cron 由每天 `00 04 * * *` 改为 `0 */2 * * *` |
| `docs/api/pipeline.md` | 本次新增 | 补 3.3.1 / 3.3.2 / 3.3.3 三个接口文档 |
| `frontend/src/modules/pipeline/PipelineDetailPage.test.ts` | 本次新增 | 补 2 条规格执行明细用例 |
| `Web_UI/console-assets/console.js`、`console.css`、`console-assets.manifest.json`、`Web_UI/app.html` | 构建产物 | 重建并盖章：`console.js?v=246d5f9f92`、`console.css?v=ee0bb44370` |

### 关于 `border-radius: 50%`（按用户决定改掉）

远端版本用 `border-radius: 50%` 画规格状态圆点，`check_ui_kit.js` 报「硬编码设计值」。
查证结论：**该写法来自 .204 合并，本地 HEAD 原本没有**（HEAD 那份文件 2018 行内一处都没有），
`0fb0ee5` 当时护栏干净是因为圆点还不存在。

`50%` 不是圆角尺寸而是「变正圆」，没有任何主题令牌能表达，写成 `var(--pd-radius-50, 50%)` 只是假令牌。
按用户决定采用方案一：**不画圆，改成本地已有的 `var(--pd-radius-4)`（4px）**。
代价是圆点变成小方块，但护栏用真实令牌通过。

## 验证

| 项目 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `vue-tsc --noEmit` | 0 错误 |
| 前端全量单测 | `vitest run` | 176 文件 / 2726 用例全通过 |
| 本模块单测 | `vitest run src/modules/pipeline/PipelineDetailPage.test.ts` | 37/37 |
| 后端流水线接口 | `jest tests/api/pipeline.test.js tests/api/pipeline_config.test.js` | 40/40 |
| 接口文档自检 | `bash docs/api/check_apis.sh` | 代码 472 接口 / 文档 558 / 测试 2685，通过 |
| UI 套件护栏 | `node scripts/check_ui_kit.js` | 5 个改动文件 0 违规 |
| app.html 锚点 | `bash scripts/check_webui_anchors.sh` | 全部通过 |
| 产物版本 | `npm run test:versions` / `test:assets` | 通过 |

### 已知既有失败（非本次引入，不计入本次回归）

`npm run test:ratchet` 报 29 条失败，分布在 7 个文件：`experience_library`(14)、`special_check_library`(7)、
`csc_executor_setup`(3)、`agent_skills`(2)、`model_library_no_product_filter`(1)、`product_library`(1)、
`credential_verify`(1)。

**定性依据**：在干净的 HEAD 工作树（`0978125`）里单独跑同样这 7 个文件，得到**同样的 29 条失败**，
文件集合一致。失败面是经验库 / 专项检查库 / 技能目录 / codex 配置，与流水线无关，判断为本机环境
（缺 testclaw-agents 仓库、本机路径与 ssh/证书条件）导致，不是本次合并引入。

**为什么没有 `--record`**：`tests/baseline/jest-failures.txt` 是守护线，规范 §7.1.7 要求「仅修复基线失败后
`--record` 更新」。这 29 条不修就登记，等于把已有问题洗白，所以留待单独处理，`check:stage0` 暂为红。

## 回滚

```bash
# 代码回滚（以新提交覆盖，禁止 git undo commit）
git revert <本次提交号>
# 或从备份还原合并前状态
cp -r _work/backups/merge-spec-results-20261229_1946/* <repo>/
```
