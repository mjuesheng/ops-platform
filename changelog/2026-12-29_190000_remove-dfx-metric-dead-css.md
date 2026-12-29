# 2026-12-29 19:00 清理 dfx-metric 死样式规则

## 时间

2026-12-29 17:23 – 19:00（Asia/Shanghai）

## 范围（文件）

| 文件 | 改动 |
|---|---|
| `Web_UI/css/pages.css` | 删除 4 条 `dfx-metric` 规则（原 4872–4879、5091–5092） |
| `frontend/src/shell.css` | 删除 3 条 `dfx-metric` 规则（原 506、578、639–640） |
| `Web_UI/console-assets/console.css` | 重建产物（404.03 kB → 403.77 kB） |
| `Web_UI/console-assets.manifest.json` | 重新盖章 |
| `Web_UI/app.html` | 版本戳：`console.css?v=5bf01836b8 → 6a84fac456`、`css/pages.css?v=6d14fa07ac → c2be0af7e6` |

`console.js` 未变（仍是 `23aade7763`）。

## 背景

P5（提交 `0fb0ee5`）已删除 `LegacyWidgets.vue` 中的 `dfx-metric` 自定义元素，源码中已无任何渲染来源。但两个 CSS 文件里残留 7 条针对该元素的规则，属于死规则。两文件均为 `AGENTS.md` §2.2.3 列明的红线公共资产，本次经用户明确授权后清理。

## 改动明细

删除的规则（全部只作用于 `dfx-metric` 元素，该元素已无渲染来源）：

- `Web_UI/css/pages.css`
  - `#page-dashboard #dashboard-kpi-grid > dfx-metric { display:block; min-width:0 }`
  - `#page-dashboard #dashboard-kpi-grid > dfx-metric + dfx-metric { border-inline-start:… }`
  - `@media (max-width:840px)` 内 `… > dfx-metric:nth-child(odd) { border-inline-start:0 }`
  - `@media (max-width:840px)` 内 `… > dfx-metric:nth-child(n+3) { border-top:… }`
- `frontend/src/shell.css`
  - `dfx-metric { min-width:0 }`
  - `#dashboard-kpi-grid dfx-metric + dfx-metric { border-inline-start:… }`
  - `@media (max-width:600px)` 内 `…#dashboard-kpi-grid dfx-metric:nth-child(3)/(n+3)` 两条

保留：`.metric-link`、`.metric-note`、`#dashboard-kpi-grid` 两条响应式栅格规则（看板页仍在用）。

## 备份

- 本地：`_ops-refactor/_work/backups/p6-css-20261229_1723/`（`pages.css`、`shell.css` + `MANIFEST.sha256`）
- 备份时 sha256：
  - `pages.css` `6d14fa07acc82754f19b01eb031f87f7d485a23c1db7857d4b39c81b34ab52ab`
  - `shell.css` `5d8d15ab7cbe2189a5f91ea17eec77707de4ed9bcbbf373fd51585a311378512`

## 生产变更

无。仅测试环境，生产只读。

## 验证

| 命令 | 结果 |
|---|---|
| `grep -rn dfx-metric`（源码） | 0 处残留 |
| `frontend/npm run build` | 成功，`console.css` 403.77 kB |
| `node scripts/check_console_assets.js --write` | `tree_sha256=db52221be3526284`，css `6a84fac4560e9927` |
| `node scripts/stamp_asset_versions.js --check` | 版本号全部一致 |
| `node scripts/check_console_assets.js --check` | `[ok] 前端产物与源码树一致` |
| `node scripts/check_ui_kit.js` | 通过（4 个改动文件 0 违规） |
| `bash scripts/check_webui_anchors.sh` | `== 全部通过 ==` |
| 全量 vitest | 176 文件 / 2724 用例通过 |

### 本地 e2e 说明

`tests/e2e/platform-product-shell.spec.js` 5 条失败（含看板用例 :784），全部是 fixture 数据驱动的既有 flaky：`page.route` 拦截的 API 列表与实际请求路径不匹配，页面显示「数据暂不可用」而非期望的 75%。DOM 结构完好（4 张 KPI 卡齐全），与本次 CSS 删除无关。

## 回滚

```bash
# 从备份恢复
cp _ops-refactor/_work/backups/p6-css-20261229_1723/pages.css Web_UI/css/pages.css
cp _ops-refactor/_work/backups/p6-css-20261229_1723/shell.css frontend/src/shell.css
# 重新盖章
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
```
