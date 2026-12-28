# 2026-12-28 监控中心图表 tooltip 溢出修复

- 时间：2026-12-28 20:02（Asia/Shanghai）
- 环境：测试环境 `/root/workspace/ops-platform-v2`（唯一可改环境）；生产 `/root/workspace/ops-platform` 只读未触碰，生产变更：无。
- 备份：本地 `D:\core3\_ops-refactor\_work\backups\monitor-tooltip-20261228_2002\`（旧 `console.js`/`console.css`/`console-assets.manifest.json`/`app.html`）；远端 `/root/backups/monitor-tooltip-20261228_2002/`。

## 改动

| 文件 | 改动 |
| --- | --- |
| `frontend/src/components/RangeChart.vue` | ECharts `tooltip` 增加 `confine: true`、`enterable: true`，`extraCssText` 按图表高度设置 `max-height: Math.max(120, height - 48)px`、`overflow-y: auto`、`overscroll-behavior: contain`、`box-sizing: border-box`；多序列（网络接口 20+ 条）时 tooltip 不再撑出 240px 图表去遮挡相邻面板，改为在图表内限高滚动 |
| `frontend/src/components/RangeChart.test.ts` | 新增 2 个用例：断言 tooltip `confine/enterable` 与按高度计算 `max-height`；过矮图表保留最小可读高度 120px |
| `Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`、`Web_UI/app.html` | 重新构建并盖章（`console.css?v=1cab689c46`、`console.js?v=70cc60ec42`；源码树 `9400ae6bbb93ed9b`）。`app.html` 仅改 2 处 `?v=` 版本号，未整份覆盖 |

## 根因

`RangeChart.vue` 的轴触发 tooltip 未限制在图表区域内，也没有高度上限。序列数量多时（例如主机有 24 个网卡接口），tooltip 内容列高度可达 600px 以上，远超图表自身 240px 高度，默认 `confine: false` 且 `white-space: nowrap`，于是向上溢出被裁切、向下覆盖相邻面板，与用户截图现象一致。

## 验证命令与结果（本地，2026-12-28）

- 单测：`frontend\node_modules\.bin\vitest.cmd run src/components/RangeChart.test.ts src/modules/monitoring/MonitoringCenter.test.ts` → 2 个文件 21 个用例通过（RangeChart 4 条、MonitoringCenter 17 条）。
- 类型检查：`frontend\node_modules\.bin\vue-tsc.cmd --noEmit`（HEAD + 本修复的干净工作树）→ 0 错误。
- 构建与护栏（干净工作树，等价提交内容）：`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write`、`check_console_assets.js`、`stamp_asset_versions.js --check`、`scripts/check_ui_kit.js` 全部通过。
- 真实浏览器复现与对比（本地 Express mock 24 条网卡序列 + Chrome headless 1440×900，`_ops-refactor\_work\verify-tooltip.cjs`）：
  - 修复前：图表区域 `top=374.36 height=240`，tooltip `top=-137.64 height=612`，`overflow-y: visible`、`max-height: none`，向上被视口裁切、向下盖住下方内容；
  - 修复后：tooltip 被限制在图表区域内（`top=374.36 height=192`），`overflow-y: auto`、`max-height: 192px`；鼠标移入 tooltip 滚动后 `scrollTop=200` 且保持可见（`scrollHeight=610/clientHeight=190`，可滚动查看全部条目）；无 `pageerror`。

## 回滚步骤

1. 本地：`git revert <本次提交>`（仅回退 RangeChart、测试、产物清单与 app.html 两处版本号）。
2. 远端：从 `/root/backups/monitor-tooltip-20261228_2002/` 恢复 `console.js`/`console.css`/`console-assets.manifest.json` 与 `app.html`，`systemctl restart ops-platform-v2-test.service`，核对 `/test/app.html` 引用版本号与哈希。
