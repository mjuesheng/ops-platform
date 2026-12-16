# 代码问题修复：死 UI 残留 + 重复定义 + 无用组件（不做功能重构）

- 时间：2026-12-14 11:35–11:45
- 范围：**只做死代码清理与失效引用修复，不改任何业务逻辑、不改页面行为**
- 关联：`_ops-refactor/重构方案_v4_20261214.md`、`重构方案_v5_组件库优先_20261214.md` 中"违规清单/半死代码"条目
- 备份：`/root/backups/codefix-20261214_113535/`（含 `MANIFEST.sha256`）

## 一、为什么做

重构方案里检测到一批"代码问题"。用户要求：**先不做功能重构，先把这些代码问题修掉**。
先逐条核实，避免照旧结论改错地方——核实结果推翻了三条原判断（见 §四）。

## 二、改了什么

| # | 文件 | 改动 | 行数 |
| --- | --- | --- | --- |
| 1 | `Web_UI/app.html` | 删除 3 个**无任何打开路径**的死弹窗：`hardware-modal`、`mail-modal`、`script-editor-modal`（连同上方的注释行） | -75 行 |
| 2 | `Web_UI/app.html` | 移除 `#detail-info-modal-action` 上的 `onclick="onDetailInfoModalAction()"`（该函数**全仓不存在**；`log-detail.js:541` 会在运行时用 `.onclick` 覆盖，属隐患） | 0 |
| 3 | `Web_UI/app.html` | `?v=` 重算：`pages/test-suite.js` 内容变了，`212a0a1b59` → `1bb2fa87ba`（`stamp_asset_versions.js --write`） | 1 处 |
| 4 | `Web_UI/pages/test-suite.js` | 删除**重复定义**的 `closeDetailModal`（原 3658 行那份，含 JSDoc；1288 行那份保留）。两处函数体完全相同，纯重复 | -6 行 |
| 5 | `frontend/src/components/SmartTableHost.vue` | **删除**。生产代码零引用（只有 `SmartTable.vue` 文件头一句历史注释），是"纯 Vue 渲染表格"被证伪后的遗留物 | -360 行 |
| 6 | `frontend/src/components/SmartTableHost.test.ts` | **删除**（同上，随之无用） | -195 行 |
| 7 | `Web_UI/console-assets.manifest.json` | 重新盖章（源码树 33 文件，`tree_sha256=b44fa9ec…`）。**产物内容未变**，见 §三 | — |

## 三、产物为什么没有重建

删除 `SmartTableHost.vue` 后 `test:assets` 变红（源码树哈希变了）。但先做了验证：

```
cd frontend && npx vite build --outDir /tmp/buildcmp   # 输出到临时目录，不碰线上产物
sha256sum /tmp/buildcmp/console.js /tmp/buildcmp/console.css
  3043fac29fc6862b…  console.js    (1,391,517 字节)
  74e28a3d3c089b5b…  console.css
# 与 Web_UI/console-assets/ 下现有产物 **完全相同**
```

结论：被删的组件本来就没进 bundle，**产物字节级未变**。
因此只做"重新盖章"（`check_console_assets.js --write`），**没有覆盖 `console-assets`**，
规避了"重建产物 = 替换全部控制台页面"的风险。

## 四、核实后**没有**改的（原判断被推翻）

| 原判断 | 核实结果 | 处置 |
| --- | --- | --- |
| `<dfx-button>` 上设 `disabled`/`textContent` 无效，导致设置页保存按钮"卡在保存中" | **复现不了**。5 个带 id 的 `<dfx-button>` 只被设 `hidden`（对自定义元素有效）；"保存中…"那个是原生 `<button class="btn">`，行为正常 | 不改 |
| `closeDetailModal` 两处定义"行为不同、后者静默覆盖" | **两处函数体完全相同**，只是重复 | 只删重复，不改行为 |
| 5 处空 `catch` 吞掉业务异常 | 均为**合理兜底**：3 处在 SSE 流里对心跳/空行做 `JSON.parse`；1 处 `fetch` 失败后有 `if (!envIp) 提示"无法获取环境信息"`；1 处 `localStorage.setItem` 失败静默 | 不改（加日志只会制造噪音） |
| `ai-chat.js` 3008 行"只有少数函数是活的" | **错**。116 个顶层函数从 20 个外部入口（app.html 的 onclick、ai-assistant.js、nav.js、测试）出发**全部可达**；真正无调用的只有 `initAIChatPage`（页面 init，入口已并入 ai-assistant）及其专属链 | 不改，见 §六 |
| `detail.js` 451 行"450 行是死代码" | **错**。至少 6 个函数活着，见 §五 | 未动，见 §五 |
| `batch-tt-list`/`gc-modal` 等重复 id | 各自只在一个文件内重复生成（每次渲染重建），**不冲突** | 不改 |

## 五、`detail.js` 没动的原因（重要）

核实后发现它是"活函数住在半死文件里"，**不是** 450 行死代码：

| 函数 | 谁在用 |
| --- | --- |
| `showSuitesForOwner` | `frontend/src/components/LegacyWidgets.vue:66`（Vue 人员页「测试套」跳转） |
| `showNodeHardware` | `Web_UI/pages/environments.js:3640`（节点硬件详情） |
| `showDetailEnvDetail` | `Web_UI/pages/environments.js:3956`（环境详情） |
| `closeGitLabTokenModal` / `saveGitLabTokenAndReload` | `app.html:1599/1611/1612` 三个按钮的 `onclick`（GitLab token 弹窗） |
| `initDetailPage` / `destroyDetailPage` | `common/nav.js:252/255` 的 `typeof` 保护回退调用 |
| `calculateDetailOwnerData` | `frontend/src/modules/personnel/ownerStats.parity.test.ts:40` 用 `extractFunction` **从本文件源码抽取**做对拍 |

要退役它必须同时改 `app.html`、`common/nav.js`（红线资产）、`environments.js` 与那个对拍测试，
属于"人员页旧实现退役"的**结构性改动**，与"先不做功能重构"冲突，故本轮不动。

## 六、`ai-chat.js` 去留清单（仅分析，未改代码）

- 顶层函数 116 个；外部入口 20 个（`aiSwitchTab`、`aichatSend`、`aichatNewSession`、`aichatLoadSessions`、`aichatToggleBatchMode`、`aichatShowPermissions`、`aichatOpenRetentionModal`、`aichatSwitchWorkspace`、`aichatSelectSession`、`aichatFilteredSessions`、`aichatOnSessionSearch`、`aichatClearSessionSearch`、`aichatToggleSelectAll`、`aichatBatchDelete`、`aichatOpenInShenma`、`aichatClosePermissions`，以及 `ai-assistant.js` 调的 `aichatPendingFromUrl`/`aichatApplyPending`/`aichatStripPendingParams`，`nav.js` 调的 `destroyAIChatPage`）。
- **结论：整体是活的库模块，不能删**。唯一确认无调用的是 `initAIChatPage()`（定义 240 行），其专属链 `initRuntimeSessionPane()` 随之无入口。
- 若将来要清理，只应删 `initAIChatPage` + `initRuntimeSessionPane`（并在 `ai-assistant.js:75` 的说明注释里同步更新），**不要动其它 114 个函数**。

## 七、验证

| 项 | 结果 |
| --- | --- |
| `app.html` div 平衡 | `<div>` 603 / `</div>` 603，差 0 |
| 9 个核心页面容器 | 全在（dashboard/test-suite/personnel/environments/monitor/ops/settings/test-plan/ai-assistant） |
| `npm run test:versions` | ✅ 43 处引用全部一致，0 处漂移 |
| `npm run test:assets` | ✅ 产物与源码树一致（产物哈希未变） |
| `bash scripts/check_webui_anchors.sh` | ✅ 14 项全部通过 |
| `npx jest --no-coverage` | ✅ 137 套件 / 3012 用例全绿 |
| `cd frontend && npx vitest run` | ✅ 13 文件 / 218 用例全绿（原 14/235，减去 SmartTableHost 的 17 条） |
| 真实浏览器（`http://10.84.48.204/test/`） | ✅ 看板正常渲染；依次打开 personnel/settings/environments/ops/test-suite/test-plan，**零 error / 零 rejection / 零 console.error** |
| 人员页 | ✅ 9 行数据、汇总 1153 个测试套；「测试套」跳转 `#/test-suite` 正常 |
| 环境管理页 | ✅ 50 行数据正常 |
| 依赖 `detail.js` 的 4 个全局函数 | ✅ `showSuitesForOwner`/`showGitLabTokenModal`/`showNodeHardware`/`showDetailEnvDetail` 均可用 |

## 八、影响面与回滚

- **影响页面**：全局（`app.html` 是所有页面外壳），其中 `mail`/`script-editor`/`hardware` 三个弹窗本就无入口，删除对用户可见行为**无变化**；`detail-info-modal` 保留，仅去掉一个无效属性。
- **未受影响**：所有页面数据、接口、逻辑；`console-assets` 产物字节未变。
- **回滚**：

```bash
B=/root/backups/codefix-20261214_113535
cd /root/workspace/ops-platform-v2
cp -a $B/app.html Web_UI/app.html
cp -a $B/test-suite.js Web_UI/pages/test-suite.js
cp -a $B/SmartTableHost.vue frontend/src/components/
cp -a $B/SmartTableHost.test.ts frontend/src/components/
node scripts/stamp_asset_versions.js --write
node scripts/check_console_assets.js --write
systemctl restart ops-platform-v2-test
```

## 九、未做

- `detail.js` 退役（需动 `common/nav.js` 等红线资产，待确认）
- `ai-chat.js` 清理（`initAIChatPage` + `initRuntimeSessionPane` 两个函数，价值低）
- 43 条不可达路由死活判定（需产品决策）
- 服务重启：本轮改动只影响静态资源，`app.html` 由服务直接读盘，**无需重启**（已验证页面实时生效）
