# 修：运维总览页不能下拉（内容被裁切，滚不动）

- 时间：2026-12-02 11:00
- 文件：`Web_UI/css/pages.css`（1 处）+ `Web_UI/app.html`（版本号）
- 备份：`/root/backups/overview-scroll-20261202_1100/`（`pages.css.bak`、`ops.js.bak` + md5）

## 一、现象

运维总览 tab 内容比可视区高，但**页面滚不动**，下面的「巡检完成度（按使用人）」等区块看不到也翻不下去。

## 二、原因

实测（1600×1000）：

| 元素 | 高度 |
| --- | --- |
| `#ops-tab-content` 内容高 | **1747px** |
| `#ops-tab-content` 可视高 | **729px** |
| `#page-ops` | 936px，`overflow:hidden` |
| 全页可滚动容器 | **0 个** |

高度链本来是设计好的（`pages.css` 第 421 行，注释写明「其他 tab：内容超长时由 `#ops-tab-content` 的 `overflow:auto` 兜底」）：

```css
#ops-tab-content{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto}
```

但 `pages.css` 第 5492 行又加了一条：

```css
#ops-overview-tab-content, #ops-tab-content { overflow: visible; }
```

**`overflow:auto` 被覆盖成 `visible`** → 内容撑开但不产生滚动条 → 外层 `#page-ops{overflow:hidden}` 把超出部分直接裁掉。

### 这行是谁加的

| 版本 | 有这行吗 |
| --- | --- |
| 生产 `ops-platform` | **没有** |
| 测试 11-30 备份 | 有 |
| 测试 12-01 17:45（我同步前） | 有 |
| 现在 | 有 |

**11-30 之前就存在，不是 12-01 全量同步引入的。** 只是运维总览内容变多（56 个环境的人员表）之后才暴露出来。

## 三、改法

只保留对历史容器 ID 的规则，让 `#ops-tab-content` 回到第 421 行的 `overflow:auto`：

```diff
- #ops-overview-tab-content, #ops-tab-content { overflow: visible; }
+ #ops-overview-tab-content { overflow: visible; }
```

为什么安全：

| tab | 生效规则 | 结果 |
| --- | --- | --- |
| 运维总览 | `#ops-tab-content{overflow:auto}` | 内容 1747 在 729 内滚动 ✅ |
| AI 运维 | `#ops-tab-content.th-fill{overflow:visible}`（第 342 行，选择器更具体） | 不受影响，仍由表格自己滚 ✅ |
| 运维配置 | `#ops-tab-content{overflow:auto}` | 内容未溢出，无变化 ✅ |

> 中途我曾一次误改：把 `max-height:600px;overflow-y:auto` 加到**运维配置**的
> `#ops-overview-data-view-container` 上（生产那行确实有这个内联样式）。
> 但运维配置走 `#ops-tab-content` 的 auto 已经够了，再加会变成双层滚动条，
> 已完整回退（`ops.js` 恢复到备份版本）。

## 四、验证

三个 tab 逐个实测滚轮：

| tab | `overflow-y` | 内容高 / 可视高 | 滚轮后 scrollTop |
| --- | --- | --- | --- |
| 运维总览 | `auto` | 1747 / 729 | **400（能滚）** |
| AI 运维 | `visible` | 363 / 363 | 0（不溢出，正常） |
| 运维配置 | `auto` | 729 / 729 | 0（不溢出，正常） |

- 花括号配平：1986 / 1986
- `node --check pages/ops.js` → PASS
- 静态资源版本号 `?v=20261202105844`（`pages.css` + `pages/ops.js`）

## 五、回滚

```bash
cd /root/workspace/ops-platform-v2
cp /root/backups/overview-scroll-20261202_1100/pages.css.bak Web_UI/css/pages.css
```
`app.html` 只需把 `css/pages.css?v` 一行回退。
