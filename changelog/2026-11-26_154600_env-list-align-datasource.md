# 2026-11-26 15:46 环境清单「本地环境/资源池」左对齐「环境列表」Tab

## 问题

环境管理页的「本地环境 / 资源池」切换控件比上方「环境列表」Tab 向右偏 **16px**，两者左边缘对不齐。

## 原因

`Web_UI/css/components.css:77` 的通用规则 `.data-view-list{padding:16px}` 给 DataView 的列表区加了
16px 内边距，工具栏（含「本地环境/资源池」）和表格都落在这个容器里；而「环境列表」等 Tab 栏
（`.env-tabs`）在容器外层、无内边距。实测：

| 元素 | 改动前 left | 改动后 left |
| --- | --- | --- |
| `.env-tabs` / 首个 Tab「环境列表」 | 250 | 250 |
| `.st-toolbar` | **266** | **250** |
| `.env-segment`（本地环境/资源池） | **266** | **250** |
| `.data-table` | **266** | **250** |
| `dfx-pagination` | 266 | 250 |

## 改动

`Web_UI/css/pages.css`（在「数据源切换固定靠工具栏左侧」规则之后新增）：

```css
/* ===== 环境清单：去掉 DataView 默认的 16px 内边距，让「本地环境/资源池」与上方「环境列表」Tab 左对齐 =====
   .data-view-list 在 components.css 里是通用规则（padding:16px），表格/资源池页都依赖它，
   所以只在本页两个容器下覆盖，不影响其它页面。右侧同样归零，保持工具栏在容器内等宽。 */
#env-data-view-container .data-view-list,
#env-pool-view-container .data-view-list { padding-left: 0; padding-right: 0; }
/* 上下留白随之归零会贴到 Tab/分页，单独给回上下间距 */
#env-data-view-container .data-view-list,
#env-pool-view-container .data-view-list { padding-top: 0; padding-bottom: 16px; }
```

**为什么只在两个容器下覆盖**：`.data-view-list` 是 `components.css` 里的公共规则，
流水线、测试计划等页面也在用；直接改公共文件会影响所有表格页（仓库规定的红线）。
这里用 `#env-data-view-container` / `#env-pool-view-container` 限定作用域，其它页面零影响。

**为什么上下留白单独给回**：`padding` 简写原本是四边 16px，只归零左右会让内容贴到 Tab 和分页上；
保留 `padding-top:0`（Tab 与工具栏之间已有间距）与 `padding-bottom:16px`（分页下方留白）。

## 验证（Playwright 实测，1700×1100 视口）

### 本地环境视图

| 元素 | left |
| --- | --- |
| Tab「环境列表」 | 250 |
| `.st-toolbar` | **250** ✅ |
| `.env-segment`（本地环境/资源池） | **250** ✅ |
| `.data-table` | 250 |
| `.smart-table-scroll` | 250 |
| `dfx-pagination` | 250 |
| `.data-view-list` 计算 padding | `0px 0px 16px` |

### 资源池视图（点真实按钮切换，等数据加载完）

| 元素 | left |
| --- | --- |
| Tab「环境列表」 | 250 |
| `.st-toolbar` | **250** ✅ |
| `.env-segment` | **250** ✅ |
| `.data-table`（50 行数据） | 250 |
| `dfx-pagination` | 250 |

### 其它

- 页面错误：**0**（两个视图都检查）
- 右侧筛选项（全部类型/全部架构/搜索框/列设置）仍在右端：`quickRight=1400`，与容器右边界一致
- 截图确认：「本地环境」文字与「环境列表」文字视觉齐平（左侧那 2px 差异是分段控件自身的内边距，
  与 Tab 按钮的内边距同量级，属控件正常内缩，未强行拉平）

## 影响面

- 仅 `#page-environments` 下的本地环境/资源池两个列表容器；
- 未改 `components.css`（公共资产），流水线/测试计划/监控等其它表格页**不受影响**；
- 未改 JS、未重建 `console-assets`；生产环境未动。

## 回滚

```bash
BK=/root/backups/env-align-20261126_154614
cp -a $BK/pages.css /root/workspace/ops-platform-v2/Web_UI/css/pages.css
cp -a $BK/app.html  /root/workspace/ops-platform-v2/Web_UI/app.html
```

版本号：`css/pages.css?v=20261126x`
