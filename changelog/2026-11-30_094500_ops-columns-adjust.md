# 环境运维页面四项调整（AI运维去产品列 / 操作列固定 / 过滤行对齐 / 运维配置列序与过滤条）

- 时间：2026-11-30 09:45
- 范围：测试环境，只改 `Web_UI/pages/ops.js` + `Web_UI/css/pages.css` + `app.html` 版本号
- 备份：`/root/backups/ops-cols-20261130_0935/`（`files.tar.gz` + `md5-before.txt`）

## 一、需求（用户原话）

1. 测试环境的 AI运维列表，去掉产品列；
2. 操作列参考其他表格样式，固定在右侧；
3. 表格的过滤行与下方的右侧没对齐；
4. 运维配置的环境IP列调整到最前面；
5. 运维配置的过滤列表，靠左排列，不要放在中间。

## 二、根因（都先实测再改）

### 2.1 操作列根本没「固定」

`smart-table.js` 只在**列对象带 `pinned === true`** 时才注入 `st-pinned-col` + `position:sticky`（`_buildTh` 与 td 渲染两处都只读 `col.pinned`）。
而 `pinnedRightColumns: ['actions']` 只影响**列顺序**，不产生固定效果；两处列映射（AI运维的 `columns: TH_COLUMNS.map(...)`、运维配置 DataView 的 `listView.columns`）又把 `pinned` 字段丢掉了。
→ 所以环境管理列表（列定义里直接写 `pinned: true`）是固定的，这两张表不是。**这就是「参考其他表格样式」的差距。**

### 2.2 过滤行与表格右侧没对齐

AI运维表实测宽 **1284**，容器/过滤行 **1122**；上一轮为解除高度上限把 `.smart-table-scroll` 改成 `overflow:visible`（横向不再可滚），于是表格右侧 162px 直接伸到视口外：
表格右边界 1555 > 容器 1393，「操作」列点不到，过滤条（1122）与表格（1284）右边界自然对不上。

### 2.3 运维配置的「环境IP」跑到最后一列

该表用旧字段 `pinnedColumns: ['cluster_ip','actions']`。`smart-table.js` 的兼容逻辑把 `pinnedColumns` 一律**排到末尾**（注释写着"旧字段兼容：当作尾部固定"），于是 `cluster_ip` 被挪到最后。

### 2.4 运维配置过滤条居中

`.env-quick-filters` 在该容器下有 `margin-left: auto`，把整排筛选推到右边（实测左侧空出 230px）。

## 三、改动

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `ops.js` `TH_COLUMNS` / `TH_COLUMNS_DEFAULT` | 删除「产品」列；`renderCell` 与 `getValue` 里对应分支一并删除（含随之无用的 `productMap` 变量） |
| 1b | `ops.js` `storageKey` | `th_visible_columns_v4` → `v5`：老用户 localStorage 存着 `product`，不升版本会出现「勾了但没这列」的错位（与 v4 升级同一处理） |
| 2 | `ops.js` | `actions` 列加 `pinned: true`；**两处列映射都透传 `pinned`**（`pinned: !!col.pinned` / `pinned: col.pinned === true`） |
| 3 | `pages.css` | AI运维表 `width:100%` + `table-layout:fixed`；列宽按容器重排（见下） |
| 4 | `ops.js` | `pinnedColumns: ['cluster_ip','actions']` → `pinnedLeftColumns: ['cluster_ip']`（排最前且不可隐藏），`actions` 由 `pinnedRightColumns` + `pinned:true` 负责 |
| 5 | `pages.css` | `#ops-overview-data-view-container .env-quick-filters { margin-left: 0 }`；该容器 `.st-toolbar` 显式 flex 靠左；`.st-view-options` 保留 `margin-left:auto` 让「列设置」仍靠右 |

### 列宽重排（AI运维，容器 1122 − 序号 50 = 1072 可用）

| 列 | 原 | 新 | 说明 |
| --- | --- | --- | --- |
| 状态 | 80 | 76 | 「巡检完成」单行 |
| 集群IP | 130 | 122 | 三位数末段 IP（200.201.200.100）不折断 |
| 版本 | 120 | 66 | `7.0.0` 够用 |
| 测试类型 | 80 | 118 | 「CSC-Codex可靠性巡检」 |
| 经验判定 | 330 | 208 | |
| 审核状态 | 280 | 178 | |
| 总检查项 | 70 | 70 | 默认隐藏 |
| 巡检时间 | 150 | 104 | |
| 维护人 | 80 | 76 | |
| 操作 | 170 | 124 | 「查看 + 会话」并排不越界 |
| 合计（可见 9 列） | — | **1072 + 序号 50 = 1122** | 正好等于容器宽 |

> 说明：`table-layout: fixed` 是必须的——`auto` 布局以内容最小宽度为下限，9 列最小宽度仍 1211 > 1122，改用 auto 后表格撑到 1471，越改越宽。

## 四、验证（Playwright，1440×900，HCI）

| 检查 | 结果 |
| --- | --- |
| AI运维表头 | 序号/状态/集群IP/版本/测试类型/经验判定/审核状态/巡检时间/维护人/操作 —— **无「产品」列** |
| 表宽 vs 过滤行宽 | **1123 vs 1122**，`rightAligned: true` |
| 横向溢出 | 无（`fits: true`） |
| 操作列 | th/td 都有 `st-pinned-col`，`position: sticky`；「查看」「会话 ↗」完整可见（内容右界 1391 < 格子右界 1394） |
| 运维配置首列 / 末列 | **环境IP** / 操作（操作也有 `st-pinned-col`） |
| 运维配置过滤条 | 左边界 288 == 容器左边界 288（`margin-left: 0px`）；「列设置」仍贴右 1376 |
| 运维总览 tab | 正常渲染，未受影响 |
| 详情页（acg 产品，id=6267） | 11 列、20 行、无高度上限，正常 |
| 环境管理页（未改，对照） | `.smart-table-scroll` 仍是内部滚动 `overflow:auto` |
| 控制台错误 | **0** |

## 五、已知未处理（视觉可接受，记录在此）

- 「经验判定」「审核状态」两列的 badge 容器实测各溢出格子 11~13px（`scrollWidth` 略大于 `clientWidth`），
  因为 badge 之间不换行。视觉上看不出遮挡，且不影响操作列；如要彻底消除需调 cell 内部 flex 换行策略，
  属另外的样式细节，本次未动。

## 六、回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/ops-cols-20261130_0935/files.tar.gz -C /root/workspace/ops-platform-v2
```
`app.html` 若期间被别人整份覆盖，只需把 `pages/ops.js?v` 与 `css/pages.css?v` 两行回退即可，勿整份还原。
