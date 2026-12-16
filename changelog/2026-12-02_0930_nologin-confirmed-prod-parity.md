# 2026-12-02 确认：登录引导全部移除（含与生产的一致性核对）

## 一、结论

用户确认：**保留全部移除**（升级页 + 监控 + 设置 + 归属弹窗 + 看板，共 9 个文件的登录引导代码全部去掉）。

上一份 `2026-12-01_2125_remove-platform-login-ui.md` 记录的改动即为最终状态，
本文件补充「与生产对齐」的证据与本次复核结果。

## 二、生产环境核对（只读，未做任何改动）

用户问「生产环境也做了这个拦截吗」，核查结果：**生产完全没有，一处都没有。**

| 检查项 | 生产 `ops-platform` | 测试 `ops-platform-v2` |
| --- | --- | --- |
| `Service/api_server/modules/platform-session.js` | **不存在** | 存在 |
| `/api/platform-upgrade` 路由 | **不存在** | 存在，曾挂 `platformSession.authorize` |
| `/api/platform-monitor` 路由 | **不存在** | 存在，曾挂 `platformSession.authorize` |
| `Web_UI/common/platform-product.js` | **不存在** | 存在 |
| `frontend/`（Vue 源码目录） | **不存在** | 存在 |
| `Web_UI/pages/ops.js` 中 401 出现次数 | **0** | 有（已删） |
| `Web_UI/pages/settings.js` 中 401 出现次数 | **0** | 有（已删） |
| `Web_UI/app.html` 中 `settings-monitor-login` | **0** | 有（已删） |
| `/api/hardware/clusters/sync-all`（对应 ops.js 那个登录提示） | **生产没有这条路由** | 有，曾挂 authorize |
| `app.use` 里的全局鉴权 | 只有 `/api/auth` | 同左 + 平台会话 |
| 监控 / 升级的实现位置 | 环境管理页内的弹窗（`environments.js`） | 独立「升级中心」「监控中心」页面 |

**含义**：生产上环境同步、环境导入、监控、升级等功能，主站登录后即可直接使用，
从来没有「需要平台登录」这类提示，也没有二次登录。

测试环境这套「平台模块独立会话」是**重构版新增的**，且配置 `OPS_PLATFORM_ADMIN_IDS=*`
使权限分级形同虚设、会话 24 小时过期，实际只剩「每天多一次麻烦」。

## 三、本次复核（2026-12-02 上午）

### 3.1 源码层

| 检查 | 结果 |
| --- | --- |
| 6 个 Vue 文件登录代码残留 | **全部 0** |
| 全仓登录引导文案（`登录升级中心` / `登录监控中心` / `需要平台登录` / `通过 IDTrust 登录` / `登录平台`） | **0 处** |
| `PlatformProduct.authenticate` 调用点 | **0 处** |
| 后端 `authorize` 仍为「放行」版本（方案 A） | ✅ 在位（`main.js:104` 回落 + `anonymous` 兜底） |
| `ops.js` / `settings.js` / `nav.js` 语法 | **PASS** |
| 打包产物中登录文案 | **0 处** |
| `frontend/src` 中比 `console.js` 新的文件 | **无** → 产物最新，无需重建 |

### 3.2 同事改动完好性（21:36–21:39 那批）

| 功能 | 状态 |
| --- | --- |
| `REVIEW_FILTER_STAGES` / `REVIEW_STAGE_LABELS`（审核状态列） | ✅ 在 |
| `thQuickPref` / `TH_QUICK_PREF_KEY`（AI 运维快捷开关） | ✅ 在 |
| `/api/testclaw/results/filter-options`（筛选项接口） | ✅ 在 |
| `waInstallDebug`（拉取调试分支到执行机） | ✅ 在 |
| `nav.js` 的「登录回跳」恢复逻辑（21:36 新增，主站 IDTrust 流程，与本需求无关） | ✅ 在 |

> 说明：`nav.js` 里的「登录回跳」是**主站 IDTrust 登录**的体验优化（登录后回到原页面），
> 与「平台模块二次登录」是两件事，未做任何改动。

### 3.3 浏览器实测（agent-browser）

```json
升级页  { "hasLoginUpgrade": false, "hasAcgLoginBox": false, "hasTabs": 3, "rendered": "upgrade-page" }
监控页  { "hasLoginMonitor": false, "pageExists": true }
设置页  { "loginBtn": false, "retryBtn": true, "pageExists": true }
运维看板 { "pageExists": true }
```

- 升级页三个页签正常、无登录区块
- 设置页「重新加载」按钮保留，只去掉了登录按钮
- 运维看板页面容器正常

### 3.4 服务

- `ops-platform-v2-test`：`active`
- 本地 `/test/`：**200**，公网 `/test/`：**200**
- 近 20 分钟日志无 `TypeError` / `ReferenceError` / `Cannot find`

## 四、直接连端口的一个已知现象（与本次改动无关）

浏览器直接访问 `127.0.0.1:18091`（不经网关）时，页面会显示
`加载失败: Unexpected token '<', "<!DOCTYPE "... is not valid JSON`。

原因：测试环境前端固定按 `/test` 前缀请求，而直连后端端口时 `/test/api/*` 落到静态回退、返回首页 HTML。
**经网关（`cop.sangfor.com/test/`）访问不会出现**，curl 实测经网关所有接口均正常 200。

## 五、回滚

```bash
# 恢复 6 个 Vue（含登录引导）
BK2=/root/backups/rmlogin-20261201
cp -p $BK2/app__OwnershipDialog.vue.bak                  /root/workspace/ops-platform-v2/frontend/src/app/OwnershipDialog.vue
cp -p $BK2/modules__monitoring__InventoryPanel.vue.bak   /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/InventoryPanel.vue
cp -p $BK2/modules__monitoring__OnboardingDialog.vue.bak /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/OnboardingDialog.vue
cp -p $BK2/modules__monitoring__MonitoringCenter.vue.bak /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/MonitoringCenter.vue
cp -p $BK2/modules__upgrades__AcgUpgradePage.vue.bak     /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/AcgUpgradePage.vue
cp -p $BK2/modules__upgrades__UpgradePage.vue.bak        /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/UpgradePage.vue

# 恢复 3 个原生文件
cp -p $BK2/Web_UI__pages__ops.js.bak2      /root/workspace/ops-platform-v2/Web_UI/pages/ops.js
cp -p $BK2/Web_UI__pages__settings.js.bak2 /root/workspace/ops-platform-v2/Web_UI/pages/settings.js
cp -p $BK2/Web_UI__app.html.bak2           /root/workspace/ops-platform-v2/Web_UI/app.html

# 恢复打包产物
cp -p /root/backups/console-assets-20261201_211715/console.js \
      /root/backups/console-assets-20261201_211715/console.css \
      /root/workspace/ops-platform-v2/Web_UI/console-assets/
```

> 注意：`.bak2` 是 2026-12-01 21:16 的快照，同事在 21:36–21:39 之后又改过 `ops.js` / `app.html`，
> 若要精确回滚到当前状态，需先备份现文件再从备份恢复。

## 六、生产环境

**未做任何改动。** 本次仅执行 `cat` / `grep` / `diff` / `stat` / 只读 `curl` 与只读 SQL。
`pipeline.js` sha256 仍为 `cb4198cb82b35ad6…`，服务 `active`，入口 200。

## 七、遗留

1. 后端 `platform-session.js` 的 OAuth 登录入口、`platform_module_session` 表仍保留
   （不产生任何拦截，因为 `authorize` 已是放行版）。要彻底清理需要单独确认。
2. 前端仍有 `PlatformProduct`（产品选择器）在正常使用，**与本需求无关，未动**。
3. `ops.js` / `settings.js` / `app.html` 属于多人高频改动区，后续如需再改，务必先比对服务器当前版本。
