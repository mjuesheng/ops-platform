# 运维看板 Vue 最佳实践修复（第 1 项）

- 时间：2026-12-16 11:12–11:25
- 范围：`frontend/src/modules/dashboard/DashboardPage.vue`、`DashboardPage.test.ts`、`frontend/src/legacy.d.ts`
- 备份：`/root/backups/dashboard-vue-fix-20261216_112000/`（旧 Vue/测试、legacy.d.ts、app.html、console 产物 + MANIFEST.sha256）
- 生产环境：未改动（全程只操作测试环境 ops-platform-v2）

## 改动

1. **去掉 `any` 与 `reactive`**
   - 为 7 个看板接口定义类型：`MonitorSummary`、`HealthSummary`、`OpsSummary`、`PipelineSuiteStats`、`TestclawTypeStats/TestclawStats`、`DashboardAnomaly`、`EnvStatItem` 与聚合 `DashboardData`；`SOURCES` 用 `as const satisfies ReadonlyArray<readonly [keyof DashboardData, string, string]>` 约束键名。
   - `data` 从 `reactive<Record<string, any>>({})` 改为 `shallowRef<DashboardData>({})`；脚本内改用 `data.value.xxx`。
   - 刷新时把本次结果汇总成新对象 `next = { ...data.value }` 后一次性赋值：保留“部分接口失败时之前成功的指标保留”的旧行为，同时只触发一次 `shallowRef` 更新。
   - `fetch` 返回值先按 `unknown` 收窄（`isRecord` 类型守卫），再按 key 赋给各自类型；不再有隐式/显式 `any`（组件与测试均无 `any`）。
   - `metrics` 的 `click` 改为路由名联合类型 `DashboardRouteName`。
   - `aiTotal` 参数改为 `keyof TestclawTypeStats`。
2. **改用 vue-router**
   - 使用 `RouterLink` 替换 KPI 卡片、各面板“查看…”链接、异常/采集失败环境链接中的 `<a href="#/...">`。
   - 环境链接改用 `:to="{ name: 'environments', query: { envIp: ... } }"`；路由名均来自 `AppShell`/`router.ts` 中真实存在的路由。
   - `goAlerts()` 改为 `router.push({ name: 'monitor', query: { tab: 'alerts' } })`，移除 `window.ConsoleRouter` / `window.location.hash` 兜底；删除 `envLink()`。
3. **类型补充**
   - `legacy.d.ts` 增加 `API_BASE?: string`，`apiBase()` 直接读取 `window.API_BASE ?? ''`，去掉一处 `window as unknown as`。
4. **测试**
   - `DashboardPage.test.ts` 使用真实的 `createRouter + createWebHashHistory`（提供 dashboard/monitor/environments/ops/test-suite 路由）挂载页面；
   - “查看告警”用例改为断言 `router.push({ name: 'monitor', query: { tab: 'alerts' } })`；
   - 原有 7 条断言（7 接口并发、指标、失败保留旧值、空异常、事件生命周期、href 等）全部保留并通过。

## 验证

- 定向：`npx vitest run src/modules/dashboard` **7 条**通过
- `vue-tsc --noEmit`：0 错误
- 全量 vitest：**29 文件 / 398 条**全绿
- 全量 jest：**140 套件 / 3051 条**全绿
- 构建产物：`console.js?v=c3f0e5bb0e`、`console.css?v=56fd302bd1`；`stamp_asset_versions --check`、`check_console_assets`、`check_webui_anchors.sh` 全过
- 本地真实 Chrome：`platform-product-shell.spec.js -g "运维看板"` 通过
- 真实测试环境（HTTP 只读探测）：
  - 加载新 `console-assets/console.js?v=c3f0e5bb0e`，看板正常显示（近 24h 1 条异常等）
  - KPI 卡片 href 依次 `#/test-suite`、`#/ops`、`#/environments`、`#/monitor`；面板链接/环境链接为 `#/ops`、`#/environments?envIp=...` 等
  - 点击“查看告警”后地址变为 `#/monitor?tab=alerts`，面包屑为“HCI / 监控中心”
  - 页面 console error / pageerror 为 0
- 说明：构建完成后测试机 SSH 曾暂时拒绝连接（HTTP 仍可访问），SSH 恢复后已补传远端 changelog；代码/产物在断开前已写入并验证。

## 回滚

```bash
B=/root/backups/dashboard-vue-fix-20261216_112000
cd /root/workspace/ops-platform-v2
cp $B/DashboardPage.vue frontend/src/modules/dashboard/DashboardPage.vue
cp $B/DashboardPage.test.ts frontend/src/modules/dashboard/DashboardPage.test.ts
cp $B/legacy.d.ts frontend/src/legacy.d.ts
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```

