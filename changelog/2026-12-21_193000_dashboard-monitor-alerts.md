# 运维看板接入监控告警并联动告警中心（2026-12-21）

- 时间：2026-12-21 19:25
- 范围（文件）：
  - `frontend/src/modules/dashboard/DashboardPage.vue`
  - `frontend/src/modules/dashboard/DashboardPage.test.ts`
  - `frontend/src/api/monitoring.ts`
  - `tests/e2e/dashboard-page-layout.spec.js`
  - `tests/e2e/dashboard-page-layout.spec.js`（仅断言与 stub 更新）
  - `docs/platform-integration.md`（运维看板入口说明）
  - `Web_UI/app.html`、`Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`（构建产物与版本号盖章）
- 备份路径：
  - 远端 `/root/backups/monitor-alerts-dash-20261221_192842/`（含 MANIFEST.md5）
  - 本地 `_ops-refactor/_work/backup-console-assets-<时间戳>/`
- 生产变更：无（仅在测试环境 `/root/workspace/ops-platform-v2` 部署，生产 `/root/workspace/ops-platform` 未改动）
- 改动：
  1. 看板数据加载新增第 8 个接口 `GET /api/platform-monitor/alerts`（复用监控告警中心数据源，10 秒超时，独立失败不拖垮其它 7 项）。
  2. 页头「查看告警」按钮增加告警总数角标（`alert-badge`）并保留跳转告警中心。
  3. 全景观测右侧「异常告警」节点改由告警数据驱动：显示告警总数，副标题「告警中 N · 待触发 M / 暂无监控告警 / 数据暂不可用」，有 firing 告警时节点高亮 danger，告警接口失败时显示「—」不伪造 0。
  4. 「监控中心」指标卡底部补充「告警中 N」，采集失败且有配置中告警时卡片圆点高亮 danger。
  5. 「近期异常」面板改名「近期告警与异常」并合并真实告警行：按严重级别（严重/警告）、状态（告警中/待触发）排序，告警行可点 IP 打开环境详情、点「查看」进入告警中心；无告警无异常时显示「暂无近期告警与异常」。
  6. 状态栏成功文案改为「监控告警 N 条（告警中 M） · 异常描述」；告警接口失败时刷新失败模块名中包含「监控告警」。
  7. `frontend/src/api/monitoring.ts` 的 `getMonitorAlerts` 支持传入超时参数（兼容旧调用）。
- 验证命令与结果：
  - 本地 `cd frontend && npx vue-tsc --noEmit` → 通过
  - 本地 `npx vitest run src/modules/dashboard src/modules/monitoring src/api/domains.test.ts` → 19 文件 218 passed
  - 本地 `npx playwright test tests/e2e/dashboard-page-layout.spec.js --reporter=line` → 1 passed（含浅/暗色截图）
  - 本地 `node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`npm run test:versions`、`npm run test:assets` → 全部通过
  - 远端 `npm run test:versions`、`npm run test:assets`、`bash scripts/check_webui_anchors.sh` → 通过
  - 远端 `cd frontend && npx vue-tsc --noEmit` → 0 错；`npx vitest run src/modules/dashboard src/modules/monitoring` → 18 文件 198 passed
  - 远端 `npm run check:stage0` → 通过（jest 2959/2959、ui-kit 无违规）
  - 远端 `systemctl restart ops-platform-v2-test.service` → active；`http://cop.sangfor.com/test/app.html` 200 且引用 `console.js?v=b0b91c6426`、`console.css?v=de5ba69125`、`base-path.js?v=a60e31d94b`；`/test/api/platform-monitor/alerts` 200
- 回滚步骤：
  1. 从 `/root/backups/monitor-alerts-dash-20261221_192842/` 按 MANIFEST.md5 覆盖回 9 个文件；
  2. `systemctl restart ops-platform-v2-test.service`；
  3. 用旧版本 git 提交 `a1f3b63` 校验 `/test/app.html` 引用 `console.js?v=6c78dfd6a8`、`console.css?v=773f6d470f`。
