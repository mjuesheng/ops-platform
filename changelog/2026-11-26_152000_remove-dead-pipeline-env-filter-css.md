# 2026-11-26 15:20 清理流水线下拉遗留的死 CSS

## 背景

14:55 那轮删掉了流水线管理页的「环境 IP」下拉（`#pipeline-list-env`，与表格「环境」列筛选重复），
但 `Web_UI/css/pages.css` 里对应的两条样式没跟着删 —— 按变更边界当时没动 `Web_UI/css/*`。
本次经用户批准清理。

## 改动

### 1. `Web_UI/css/pages.css`（-19 行，5654 → 5635）

删除以下两条规则（原 3716 / 3725 行，全站唯一引用是被删掉的那段标记）：

```css
.pipeline-environment-filter {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
    color: var(--t2);
    font-size: 13px;
}

.pipeline-environment-filter select {
    max-width: 100%;
    padding: 5px 8px;
    border: 1px solid var(--bd);
    border-radius: 6px;
    background: var(--surface);
    color: var(--t);
    font: inherit;
}
```

### 2. `Web_UI/app.html`

`css/pages.css?v=20261126u` → `v=20261126v`（静态 CSS 靠 URL 版本号失效，不 bump 用户会继续用缓存里的旧文件）。

## 并发处理

`pages.css` 在本次操作前已被并发改动两次（15:03 批次4回流升到 `u`、15:13 追加批次5 的 AI 运维详情页样式 133 行）。

处理方式：先下载当前版本并校验 `sha256 = 7e9ed349...` 与服务器完全一致，在这份**当前内容**上做删除，
上传前用 `Compare-Object` 确认差异**只有这 19 行**（无任何新增行、无其他改动），
并核对并发方追加的 `tc-na-draft*` 等 32 条规则仍在。

## 验证

- 删除面：`grep -c 'pipeline-environment-filter' Web_UI/css/pages.css` = **0**；行数 5654 → 5635（正好 -19）。
- 差异面：与服务器原文件 `Compare-Object` 结果仅 19 条 `<=`（全为上述被删行），无 `=>`。
- 语法：花括号配对 `open=1893 close=1893`。
- 并发方内容：`tc-na-draft` 规则 32 条仍在。
- 其他锚点未受影响：`pages/test-suite.js?v=20261126-nav1`、`#pipeline-sync-config-body` 均 = 1。
- 公网：`/test/` 200，HTML 返回 `pages.css?v=20261126v`，`/test/css/pages.css?v=20261126v` 200。
- 浏览器（`127.0.0.1/test/`）：实际加载 `.../css/pages.css?v=20261126v`；流水线页 20 行正常渲染，
  表头底色/边框计算样式正常，`批量改环境` 按钮在，无 JS 错误；跳转环境管理（51 行）与回到流水线（20 行）正常。
- 截图与删除前对比无差异：`_ops-refactor/_work/pipeline-sync/shots3/css-after.png`。

## 涉及文件

- `Web_UI/css/pages.css`
- `Web_UI/app.html`（仅版本号一行）

## 影响面

- 仅测试服。生产 `ops-platform-old-18080` 未改。
- 删除的是已无任何标记引用的选择器，不作用于任何现存元素；页面渲染对比无变化。
- 其他页面（环境管理、升级等）样式抽查正常。

## 回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1515-css
cd /root/workspace/ops-platform-v2
cp $BK/pages.css Web_UI/css/pages.css
cp $BK/app.html Web_UI/app.html
systemctl restart ops-platform-v2-test
```

注意：该备份取自 15:14，已含批次4/5 回流内容；回滚只会恢复被删的两条死样式并把版本号退回 `u`。
