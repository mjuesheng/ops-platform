# AI 运维详情页：表格不再限制底部高度（整页滚动）

- 时间：2026-11-27 18:30
- 范围：测试环境 `10.84.48.204`，只改前端两个文件（CSS + 静态资源版本号），未动服务端
- 备份：`/root/backups/detail-table-height-20261127_1825/`（`files.tar.gz` + `md5-before.txt`）

## 需求

「AI运维详情的表格，也不要限制表格底线。」——表格不要被压在某个固定底部边界内（原来只能在
内层滚动条里翻），改成按内容撑开、由页面滚动。

## 改之前实测（#6267，28 条异常）

| 元素 | clientHeight | scrollHeight | 结论 |
| --- | --- | --- | --- |
| `#tc-detail-groups .smart-table-scroll` | **433** | **1287** | 内层滚动条，一屏只看到 **6 行** |
| `#page-testclaw-detail` | 836 | 836 | `overflow:hidden`，页面本身不滚 |
| 文档 | 900 | 900 | 无页面滚动 |

成因：flex 填充链路刻意把表格压进「视口剩余高度」——
`#page-testclaw-detail(overflow:hidden)` → `#tc-detail-main(overflow:hidden)` →
`#tc-detail-groups(overflow:hidden)` → SmartTable 给 `.smart-table-scroll` 写内联
`flex:0 1 auto;min-height:0`。这是早先为「消除双滚动条」做的设计。

## 改动

只改 `Web_UI/css/pages.css` 里详情页那一段（选择器全部是 `#page-testclaw-detail` /
`#tc-detail-main` / `#tc-detail-groups`，这三个只属于本页），**没有动 `Web_UI/common/smart-table.js`**
（那是全局共用组件，动它会影响所有列表页）。

| 规则 | 改前 | 改后 |
| --- | --- | --- |
| `#page-testclaw-detail` | `overflow:hidden` | `overflow:visible` |
| `#tc-detail-main` | `flex:1;overflow:hidden` | `flex:none;overflow:visible` |
| `#tc-detail-groups` | `flex:1;overflow:hidden` | `flex:none;overflow:visible` |
| `#tc-detail-groups > .smart-table-scroll` | `flex:1 1 auto` | `flex:none !important;max-height:none !important;overflow:visible !important` |

滚动交给**外层已有的** `SECTION.main.business-page`（`overflow:auto`，所有 legacy 页面本来就靠它滚）。

`app.html`：`css/pages.css?v=20261126x` → `v=20261127-detail1`。

### 为什么不用 page-container 自己滚（走过的弯路）

第一版把 `#page-testclaw-detail` 改成 `overflow-y:auto`，能滚，但表头「露缝」：
`platform-console.css` 有 `.main > .page-container{padding:21px 26px}`，
sticky 表头停在 padding 下沿而不是视口顶部（实测 theadTop=85、容器 top=64，差 21px），
上方 21px 能看到上一行被切掉的字。改由外层无 padding 的 SECTION 滚动后，theadTop=64 正好贴顶。

### 为什么必须 `!important`

SmartTable 给 `.smart-table-scroll` 写的是**内联样式**，优先级高于普通选择器。
要解除限高只能对这三条加 `!important`；作用域限定在 `#tc-detail-groups >` 下，不外溢。

## 验证（Playwright，真实页面）

1440×900 与 1280×800 两档：

| 检查 | 1440 | 1280 |
| --- | --- | --- |
| 表格不再限高（scrollHeight == clientHeight） | ✅ 1287 / 1287 | ✅ |
| 表格横向溢出 | 无（1130/1130） | 无（970/970） |
| 页面纵向可滚 | ✅ 833px | ✅ |
| 滚到中部后表头贴顶 | ✅ theadTop=64 == 容器 top | ✅ |
| 滚到底部分页条可见 | ✅ | ✅ |
| 控制台错误 | 0 | 0 |

回归对照（确认没波及别的页面）：

| 页面 | `.smart-table-scroll` 内联样式 | 结论 |
| --- | --- | --- |
| 环境管理列表 | `overflow:auto`，未被改 | 不受影响 |
| 环境运维「AI运维」列表 | `flex:1 1 0%`、`overflow:auto` | **仍是原来的内部滚动**，未受影响 |

公网校验：`/test/app.html` 已引用 `pages.css?v=20261127-detail1`，该 URL 200 且含新规则；花括号 1895/1895 配对。

## ⚠️ 并发覆盖事故（第三次）

`app.html` 在 **18:27:11** 被另一个 agent 整份写入（新增「采集目标同步」设置项、`settings.js?v=20261127-moncfg1`），
把我在 18:25 打的 `pages.css` 版本号回滚了。已**只针对版本号那一行**重新打补丁
（`patch_css_version_line.py` 断言行数不变），对方 18:27 的改动全部保留：
`settings.js?v=20261127-moncfg1` 1 处、`settings-monitor-sync-enabled` 1 处，app.html 现在 2399 行。

这是 `app.html` 第三次被整份覆盖（11-25 回退到 `20261125c`、11-26 回退「默认配置」弹窗、本次回退 CSS 版本号）。
再次印证 CLAUDE.md 里的结论：**回流/发布类操作只能改目标行，不能整份覆盖 app.html**。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/detail-table-height-20261127_1825/files.tar.gz -C /root/workspace/ops-platform-v2
```
注意：备份里的 `app.html` 是 15:32 版本，直接还原会连带丢掉别人 18:27 的改动。
只想回滚样式时，把 `pages.css` 单独还原 + 把版本号改回 `20261126x` 即可。

## 未做

- 环境运维「AI运维」列表、环境管理列表仍保持「内部滚动」，本次只按要求改了详情页。
  若也要改成整页滚动，同样手法，但请确认后我再做（会影响列表的批量操作栏定位）。
