# 2026-12-01 移除所有「平台登录引导」前端代码（附一次覆盖事故与恢复）

## 一、需求

**按钮去掉 / 相关的前端代码都去掉。**

即：不再有「登录升级中心」「登录监控中心」「通过 IDTrust 登录」「登录平台」这类引导，
后端也不再因缺会话而 401（这一层已在 `2026-12-01_1840_plan-a-drop-platform-login.md` 改完）。

## 二、改动清单（9 个文件）

### 2.1 Vue 源码（6 个，需重建产物）

| 文件 | 删除内容 |
| --- | --- |
| `frontend/src/modules/upgrades/AcgUpgradePage.vue` | `needsLogin` / `signIn` / 登录区块模板 / `.acg-login` 样式 / `poll()` 的 401 短路；`api()` 收敛回单行抛错 |
| `frontend/src/modules/upgrades/UpgradePage.vue` | `needsLogin` 声明 / `problem()` 里的 401 标记 / 刷新复位 / `signIn` / 模板按钮 |
| `frontend/src/modules/monitoring/MonitoringCenter.vue` | `needsLogin` / `get()` 的 401 标记 / 复位 / `signIn` / 两处模板按钮（看板、告警） |
| `frontend/src/modules/monitoring/InventoryPanel.vue` | `needsLogin` 及注释 / 401 标记 / `signIn` / 模板 `<template v-if="needsLogin">` 块 |
| `frontend/src/modules/monitoring/OnboardingDialog.vue` | `login` 声明 / reset 复位 / `failure()` 里的 401 标记 / `signIn` / 模板按钮 |
| `frontend/src/app/OwnershipDialog.vue` | `needsLogin` / 401 标记 / 复位 / `windowLogin` / 「通过 IDTrust 登录」按钮 |

**保留**：错误消息本身（用户仍能看到失败原因）；`api()` 抛错仍带 `status` 字段（不破坏其它调用方）。

### 2.2 原生页面（3 个，不进打包，只改版本号）

| 文件 | 删除内容 |
| --- | --- |
| `Web_UI/pages/ops.js` | `syncEnvironmentInformation` 的 401 分支（「同步信息需要平台登录」+ 登录按钮） |
| `Web_UI/pages/settings.js` | `login` 变量 / `login.hidden` 复位 / 两处 401 分支 / `settingsMonitorLogin()` 函数 |
| `Web_UI/app.html` | `#settings-monitor-login` 按钮元素（2 行） |

> `403`（需要管理员权限）分支**全部保留**，它和「登录」不是一回事。

### 2.3 验证

- 6 个 Vue：`@vue/compiler-sfc` 实际编译 → **script ✅ template ✅ 6/6**
- 本地括号配平：全部通过
- `ops.js` / `settings.js`：`node --check` → **PASS**
- `app.html`：`<div>` 634/634，锚点校验 `scripts/check_webui_anchors.sh` → **exit=0**
- 全仓残留扫描：登录引导文案 **0**、`PlatformProduct.authenticate` 调用 **0**

## 三、⚠️ 本次发生的一次覆盖事故（已完整恢复）

### 3.1 经过

我在约 21:13 拉取 `ops.js` / `settings.js` / `app.html`，编辑后于 **21:17:01 / 21:17:29** 上传。
但同事在 **21:13–21:17** 之间也在改这三个文件（21:16 有一批集中提交）。

结果：**我的上传把他们这段时间的改动覆盖了**。

| 文件 | 被覆盖量 | 具体丢失的内容 |
| --- | --- | --- |
| `Web_UI/pages/ops.js` | **183 行** | 「审核状态」列与快捷过滤（`REVIEW_FILTER_STAGES` / `REVIEW_STAGE_LABELS`）、AI 运维历史快捷开关（`thQuickPref` / `TH_QUICK_PREF_KEY`）、`/api/testclaw/results/filter-options` 调用、当前用户工号判断（`thCurrentUser`）等 |
| `Web_UI/pages/settings.js` | **47 行** | 「拉取调试分支到执行机」（`waInstallDebug`）、能力自动更新弹窗相关代码 |
| `Web_UI/app.html` | — | 版本号回退：`common/utils.js` / `common/smart-table.js` / `pages/experience-library.js` 从 `20261201sync1` 退回旧值 |

这违反了 CLAUDE.md 第 3 条红线（不得覆盖别人改过的文件），
原因是我以「拉取时刻的快照」为编辑基线，上传前没有再比对服务器当前版本。

### 3.2 恢复方式

1. 上传前我用 `cp` 做过 `<名称>.bak2` 备份，**它正是「我上传前那一刻的服务器版本」**，即包含同事全部改动；
2. 以 `.bak2` 为基线，**只重新应用我的删除**（逐处校验命中次数必须为 1）；
3. 重新上传并逐项比对。

### 3.3 恢复后核对

**差异明细只包含我的删除**：

```
ops.js      : 只剩 401 分支 5 行被删
settings.js : 只剩 login 变量 / login.hidden / 两处 401 分支 / settingsMonitorLogin 共 22 行
app.html    : 只剩登录按钮 2 行 + 4 个版本号
```

**同事的功能逐项确认在位**：

```
✅ REVIEW_FILTER_STAGES      ✅ REVIEW_STAGE_LABELS
✅ thQuickPref               ✅ TH_QUICK_PREF_KEY
✅ filter-options            ✅ waInstallDebug
✅ 拉取调试分支
```

**版本号**：同事设的 `20261201sync1`（utils / smart-table / experience-library / nav）**保持不动**；
只有我确实改过的 `console.js` / `console.css` / `pages/ops.js` / `pages/settings.js` 更新为 `20261201-nologin`。

## 四、期间测试环境短暂中断（非本次改动引起）

21:17:35–21:18:37 服务处于崩溃重启循环（restart counter 13），日志：

```
/root/workspace/ops-platform-v2/Service/dfx_platform/env.js:1750
  normalizeIssueSettingsMembers,
  ^
ReferenceError: normalizeIssueSettingsMembers is not defined
```

`env.js` 的 `module.exports` 引用了 3 个已不存在的函数（`normalizeIssueSettingsMembers` /
`normalizeIssueSettingsRepos` / `normalizeIssueSettingsResponsibility`），
全仓零定义、零引用。该文件由同事在 21:16:24 改动，**我从未修改过 `env.js`**。

我准备紧急修复时，同事于 21:18:27 自行修正（移出这三个导出并加注释说明），21:18:37 服务恢复 `active`。
我因此**中止了紧急修改，未与同事争抢同一文件**。

当前状态：服务 `active`，`/test/` **200**。

## 五、产物重建

按 CLAUDE.md 红线，重建 `console-assets` 已事先取得用户授权。本次为第二次重建：

| 项 | 值 |
| --- | --- |
| 备份 | `/root/backups/console-assets-20261201_211715/`（console.js / console.css / app.html / ops.js / settings.js） |
| 构建 | `vite build` 5210 modules，13.17s，退出码 0 |
| console.js | 1,381,725 → **1,379,809** bytes（−1.9KB，即移除的登录逻辑） |
| console.css | 37,092 → **36,860** bytes |
| 语法 | `node --check console.js` 通过 |
| 产物新旧 | `frontend/src` 中**没有**比产物更新的文件 → 产物已是最新 |

## 六、回滚

```bash
# 回滚到「含同事最新改动 + 含登录引导」的版本
BK=/root/backups/rmlogin-20261201
cp -p $BK/Web_UI__pages__ops.js.bak2      /root/workspace/ops-platform-v2/Web_UI/pages/ops.js
cp -p $BK/Web_UI__pages__settings.js.bak2 /root/workspace/ops-platform-v2/Web_UI/pages/settings.js
cp -p $BK/Web_UI__app.html.bak2           /root/workspace/ops-platform-v2/Web_UI/app.html

# 回滚 6 个 Vue
BK2=/root/backups/rmlogin-20261201
cp -p $BK2/app__OwnershipDialog.vue.bak                       /root/workspace/ops-platform-v2/frontend/src/app/OwnershipDialog.vue
cp -p $BK2/modules__monitoring__InventoryPanel.vue.bak        /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/InventoryPanel.vue
cp -p $BK2/modules__monitoring__OnboardingDialog.vue.bak      /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/OnboardingDialog.vue
cp -p $BK2/modules__monitoring__MonitoringCenter.vue.bak      /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/MonitoringCenter.vue
cp -p $BK2/modules__upgrades__AcgUpgradePage.vue.bak          /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/AcgUpgradePage.vue
cp -p $BK2/modules__upgrades__UpgradePage.vue.bak             /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/UpgradePage.vue

# 回滚打包产物 + 版本号
cp -p /root/backups/console-assets-20261201_211715/console.js \
      /root/backups/console-assets-20261201_211715/console.css \
      /root/workspace/ops-platform-v2/Web_UI/console-assets/
cp -p /root/backups/console-assets-20261201_211715/app.html.bak \
      /root/workspace/ops-platform-v2/Web_UI/app.html
```

## 七、生产环境

**未做任何改动。**

## 八、教训（已记入本次流程）

1. **上传前必须重新比对服务器当前版本**（sha256 或 mtime），与拉取时不一致就停下来问——
   本次 `.bak2` 备份恰好救了场，但不能依赖运气。
2. 原生 JS 文件（`Web_UI/pages/*.js`）**多人频繁改动**，属于高冲突区，改前应先确认无人在动。
3. 发现别人文件坏了（如 `env.js`）时，先确认是否有人正在修，避免双方互相覆盖。
