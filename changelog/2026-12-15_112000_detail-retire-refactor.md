# 代码重构：detail.js 退役（活函数迁移，行为完全一致）

- 时间：2026-12-15 10:50–11:15
- 范围：**行为不变的小重构**。按用户要求"功能完全一致；修改前有完整测试用例和验收条件；通过独立子 agent 验收"。
- 对象：测试环境 `/root/workspace/ops-platform-v2`；生产 `/root/workspace/ops-platform` 全程只读、零改动。
- 备份：`/root/backups/codefix-detail-20261215_105930/`（含 `MANIFEST.sha256`）
- 验收条件：`_ops-refactor/_work/refactor-detail/验收条件.md`

## 一、为什么做

`Web_UI/pages/detail.js`（451 行）是旧人员页实现，人员页已迁到 Vue（`<dfx-personnel-page>`），其中大部分代码已不可达。
核实后发现它**不是** 450 行死代码：仍有 5 个全局动作函数被其他模块调用，必须保留：

| 全局入口 | 调用方 |
| --- | --- |
| `showSuitesForOwner(ownerName)` | `frontend/src/components/LegacyWidgets.vue:66`（人员页「测试套」跳转） |
| `showNodeHardware(esn, view)` | `Web_UI/pages/environments.js:3640`（节点硬件详情） |
| `showDetailEnvDetail(envIp)` | `Web_UI/pages/environments.js:3956`（环境详情弹窗） |
| `closeGitLabTokenModal()` | `Web_UI/app.html:1599/1611` |
| `saveGitLabTokenAndReload()` | `Web_UI/app.html:1612` |

另外 `Web_UI/pages/environments.js:1720` 会判断并写入全局 `detailAllData.envs`，`showDetailEnvDetail` 的 `getEnvByIp` 读取它——所以 `detailAllData` 不能整块删掉。

## 二、改了什么

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `Web_UI/pages/detail-actions.js`（新增，266 行） | 从 `detail.js` 逐字搬出上述 5 个全局函数 + 辅助 `getEnvByIp` + 状态 `pendingGitLabUrl`、`detailAllData = { envs: [] }`。**6 个函数体与旧文件逐字一致**（脚本比对 `identical=True`） |
| 2 | `Web_UI/pages/detail.js`（删除，452 行） | 删掉旧人员页死代码：`initDetailPage`/`destroyDetailPage`/`detailFetchAPI`/`loadDetailAllData`/`calculateDetailOwnerData`/`renderOwnerSmartTable`/`renderDetailOwnerSummary`/`showDetailOwnerDetail`/`getStatusClass`、`OWNER_COLUMNS*`、`ownerSmartTable` 及相关状态 |
| 3 | `Web_UI/app.html` | 脚本引用 `pages/detail.js?v=36fa9d5f6a` → `pages/detail-actions.js?v=e2f2b3acc8`；`common/nav.js` 版本号随改动重算为 `9641f4c7a9`（`stamp_asset_versions.js --write`，2 处） |
| 4 | `Web_UI/common/nav.js` | `initPersonnel()` 去掉对 `initDetailPage` 的回退调用；`destroyPersonnel()` 去掉 `destroyDetailPage` 调用（改为空实现；人员页由 Vue `<dfx-personnel-page>` 自行初始化/销毁） |
| 5 | `frontend/src/modules/personnel/ownerStats.parity.test.ts`（删除） | 原对拍测试从 `detail.js` 源码抽 `calculateDetailOwnerData`；旧实现退役后失效 |
| 6 | `frontend/src/modules/personnel/ownerStats.golden.test.ts`（新增，9 条） | 把原对拍用例冻结成显式期望值（2026-12-15 从旧实现实际输出抓取），继续锁住聚合口径 |
| 7 | `tests/api/detail_actions.test.js`（新增，21 条） | 覆盖 5 个入口全部分支、全局接口、`detailAllData.envs` 跨脚本写入、HCI/SCP/异常/空数据、GitLab 成功/失败/空输入、`showSuitesForOwner` 时序与空数据/缺控件、ESN 编码、转义、view 有无；测试从 `app.html` 实际引用的脚本动态定位实现文件，**改造前后同一套断言都要绿** |

### 有意删掉的非功能内容
- `detail.js` 里的 `console.log('[detail.js] 开始加载/加载完成')` 调试输出不再保留（不参与任何功能；浏览器验收 console 零 error）。

## 三、修改前先做的测试与验收条件（先绿再改代码）

1. 先写并运行 `tests/api/detail_actions.test.js` —— 对旧 `detail.js` 21/21 全绿。
2. 先写并运行 `ownerStats.golden.test.ts` —— 9/9 全绿。
3. 跑修改前全量基线与护栏：
   - jest：138 套件 / 3033 用例全绿
   - vitest：14 文件 / 227 用例全绿（新旧对拍并存）
   - `vue-tsc --noEmit` 零错误
   - 版本号 0 漂移 / 产物指纹一致 / Web_UI 锚点全过
4. 改造前真实浏览器基线（`http://10.84.48.204/test/`）：
   - 人员页 9 行数据，点「测试套」→ `#/test-suite`
   - 环境详情 `showEnvDetail('200.201.11.19')`：标题「环境详情」，内容 innerHTML 长度 5441，节点列表 3 个
   - 节点硬件详情 `showNodeHardware('F6C4CBD867', ...)`：渲染 CPU (2)
   - 6 个页面 console 零 error

## 四、修改后的验证

| 项 | 结果 |
| --- | --- |
| `tests/api/detail_actions.test.js`（改造后） | ✅ 21/21（断言未改，测试自动定位新文件） |
| `ownerStats.golden.test.ts` | ✅ 9/9 |
| `npx jest --no-coverage` | ✅ 138 套件 / 3033 用例全绿 |
| `cd frontend && npx vitest run` | ✅ 13 文件 / 218 用例全绿（旧对拍 9 条由 golden 9 条替代） |
| `npx vue-tsc --noEmit` | ✅ 零错误 |
| `stamp_asset_versions.js --check` | ✅ 版本号全部一致 |
| `check_console_assets.js` | ✅ 产物与源码树一致 |
| `check_webui_anchors.sh` | ✅ 全部通过 |
| 函数体比对 | ✅ 5 个外部入口 + getEnvByIp 与原文件逐字一致（`identical=True`） |
| 浏览器（缓存破坏后） | ✅ 加载 `pages/detail-actions.js?v=e2f2b3acc8`，不再加载 `pages/detail.js`；环境详情 contentLen=5441 与基线一致；硬件详情 CPU 正常；人员页 9 行、跳转正常；personnel/settings/environments/ops/test-suite/test-plan 零 error |
| 旧文件残留 | ✅ `Web_UI/pages/detail.js` 不存在；全仓仅测试注释里提到旧文件名 |
| 生产零改动 | ✅ `find /root/workspace/ops-platform -newermt "2026-12-15 10:50"` 为空 |

## 五、独立子 agent 验收

- 验收人：新起独立 subagent `acceptance-reviewer`（反驳型，默认假设改动有问题）。
- **【结论】通过（无阻断项）**。
- 子 agent 独立完成的验证（摘要）：
  - 6 个迁移函数与原 `detail.js` 逐字节比对：全部 IDENTICAL（含注释/空行）。
  - 破坏性验证：改坏新文件成功提示 → `detail_actions.test.js` 1 失败；删掉 `pendingGitLabUrl = ''` → 2 失败；改坏 golden 期望值 → vitest 1 失败；均恢复并核对 sha256。
  - 临时把旧 `detail.js` + 旧 `app.html` 放回测试环境，同一套 21 条断言也全绿（证明改造前后同一套断言、不是测副本），随后恢复新状态。
  - 异常输入：null/undefined/空串/超长/中文/emoji/控制字符/畸形接口数据等全部无意外抛错；唯一抛错是手动把 `detailAllData.envs` 塞 `[null]`（与旧实现逐字一致，`environments.js` 实际不会写入 null）。
  - 全量回归：jest 138/3033、vitest 13/218、vue-tsc 零错误、版本号/产物指纹/锚点/失败基线全部通过。
  - 浏览器 L3：新脚本 `pages/detail-actions.js?v=e2f2b3acc8` 加载、旧 detail.js 不再加载；人员页 9 行、测试套跳转；环境详情 contentLen=5441；节点硬件 CPU (2)；6 个页面零 error。
  - 生产零改动：`find /root/workspace/ops-platform -newermt "2026-12-15 10:50"` → 0 文件。
- 子 agent 提出的非阻断发现（均为改造前既有，不是本次引入）：
  1. 验收文档原写“点测试套并带负责人筛选”与实际不符：现行 `test-suite.js` 里没有 `#ts-suite-owner-filter`，该筛选分支是历史遗留死分支；已修正验收文档，行为与改造前一致。
  2. `pendingGitLabUrl` 全仓无任何运行时代码写入非空值，真实 UI 中“保存 GitLab 令牌”成功分支不可达（测试通过直接赋值覆盖成功/失败分支）；与旧实现完全相同，本次按“行为完全一致”保留。
  3. 旧 e2e 用例名仍叫「detail.js Owner表格渲染正常」（实际测 Vue 人员页）；纯命名陈旧，未改。
  4. 旧实现 `showDetailEnvDetail` 异常消息未转义、ESN 拼入内联 onclick 等既有健壮性问题；与旧实现一致，另单处理。
  5. 测试环境非 git 仓库；本次改动面用备份 + sha256 比对确认。
- 未运行的验证：Playwright e2e 全量（浏览器 L3 已手工覆盖关键路径）；`showNodeHardware` 的 view 分支做了单测与实现逐字一致验证，浏览器只覆盖了无 view 分支。
- 备注：子 agent 破坏实验与回归运行后已恢复全部文件并核对 sha256；源树 10:50 后改动仅 5 个预期文件 + 一条既有测试副作用（`scripts/inspection/test.sh` mtime 变化、内容未变）。

## 六、影响面与回滚

- 影响：任何调用这 5 个全局函数/`detailAllData.envs` 的路径（人员页跳转、环境详情、节点硬件详情、GitLab 令牌弹窗）；行为保持逐字一致。
- 回滚：
```bash
B=/root/backups/codefix-detail-20261215_105930
cd /root/workspace/ops-platform-v2
cp -a $B/detail.js Web_UI/pages/detail.js
rm -f Web_UI/pages/detail-actions.js
cp -a $B/app.html Web_UI/app.html
cp -a $B/nav.js Web_UI/common/nav.js
cp -a $B/ownerStats.parity.test.ts frontend/src/modules/personnel/
rm -f frontend/src/modules/personnel/ownerStats.golden.test.ts
# 新测试文件 tests/api/detail_actions.test.js 如保留不影响；如需回退旧态可删除
node scripts/stamp_asset_versions.js --write
node scripts/check_console_assets.js --write
```
- 说明：`detail-actions.js` 是静态资源，由 `app.html` 直接引用，改完即生效，无需重启服务。

## 七、未做 / 遗留

- e2e `tests/e2e/smart-table-p1-migration.spec.js` 里测试名仍叫「detail.js Owner表格渲染正常」（实际测的是现人员页）；未改名字，避免无关改动。
- `frontend/src/modules/personnel/ownerStats.ts`、`PersonnelPage.vue` 等注释仍提到历史 `detail.js` 来源，未改（纯注释）。
- `getStatusClass` 是旧 `detail.js` 内的死函数（未被任何活路径调用，`test-suite.js` 有自己的同名实现），随旧文件删除。
