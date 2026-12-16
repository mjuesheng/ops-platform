---
name: qianliu-wiki
version: 2.0.0
description: Use when the user mentions "千流知识库", "千流wiki", "内部wiki", "example.internal", or asks to search/read/create/update Confluence pages on the internal wiki.
---

# wiki文档协同平台

通过千流网关访问 Confluence REST API，在对话中直接操作 wiki 页面。


## 配置

| 平台                 | 配置文件路径                                    |
|----------------------|------------------------------------------------|
| Linux / macOS        | `~/.qianliu/config.json`                       |
| Windows (CMD)        | `%USERPROFILE%\.qianliu\config.json`           |
| Windows (PowerShell) | `$env:USERPROFILE\.qianliu\config.json`        |

访问 `https://example.internal/admin` 获取网关token进行配置
```json
{
  "qianliu-gateway": {
    "token": "<REDACTED>"
  }
} 
```
访问 `https://example.internal/plugins/personalaccesstokens/usertokens.action` 获取网关Wiki令牌
通过 `https://example.internal/#/ticket/create?service_id=543` 工单申请权限


## CLI 调用速查表

**所有操作统一通过 `cli.js`，绝不用 `node -e` 或散落脚本直接调用。**

```bash
# 查询
node ~/.claude/skills/qianliu-wiki/scripts/cli.js search   <query>                       [--space-key --limit]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js get      <pageId>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js find-space <spaceName>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js parse-url <wikiUrl>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js get-page-url <pageId>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js get-children <pageId>                  [--limit]

# 创建
node ~/.claude/skills/qianliu-wiki/scripts/cli.js create      <title> <spaceKey>          [--parent-id --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js create-wiki <title> <spaceKey>          [--parent-id --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js create-raw  <title> <spaceKey>          [--parent-id --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js create-blog <title> <spaceKey>          [--content-file <path> | --content-stdin]（type=blogpost，出现在「最近博客」）

# 更新
node ~/.claude/skills/qianliu-wiki/scripts/cli.js update      <pageId>                    [--title --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js update-wiki <pageId>                    [--title --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js update-raw  <pageId>                    [--title --content-file <path> | --content-stdin]

# 附件
node ~/.claude/skills/qianliu-wiki/scripts/cli.js get-attachments      <pageId>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js download-attachment  <pageId> <filename> [--output-dir <dir>]
```

长文本传入（避免 shell 转义）：
- `--content-file <path>` / `--content-stdin` — 页面内容

MD 文件批量更新：`node scripts/convert_and_update.js <md文件> <pageId>`（默认 markdown macro，`--xhtml` 或 `--wiki` 回退）

## 流程

0. **检查 Token**：首次使用前确认 `~/.qianliu/config.json` 存在且包含 `qianliu-gateway.token`。详见 `references/setup.md`。**不要跳过直接调用 API（必定 401 失败）**
1. **搜索/查阅**：`node .../cli.js search <query> --space-key <key>`
2. **空间查找**：`node .../cli.js find-space <spaceName>`
3. **创建页面**：将内容写入临时文件，`node .../cli.js create <title> <spaceKey> --content-file <path>`
4. **创建博客**：`node .../cli.js create-blog <title> <spaceKey> --content-file <path>`（type=blogpost，出现在「最近博客」）
5. **更新页面**：将内容写入临时文件，`node .../cli.js update <pageId> --content-file <path>`
6. **附件操作**：`node .../cli.js get-attachments <pageId>` / `node .../cli.js download-attachment <pageId> <filename>`

## 写入方式选择

| 方式 | CLI action | 何时用 |
|------|-----------|--------|
| **Markdown Macro** (默认) | `create`/`update` | 绝大多数场景——直接写 Markdown，Confluence 原生渲染 |
| **博客 Markdown** | `create-blog` | 创建博客文章（type=blogpost），出现在目标空间的「最近博客 / Recent Blog Posts」，内容用 Markdown macro |
| Wiki Markup | `create-wiki`/`update-wiki` | 需要 Confluence 特有宏（`{toc}`、`{info}`、`{warning}`）时 |
| 手动 XHTML | `create-raw`/`update-raw` | 转换器简陋，仅兼容旧内容 |

## Gotchas

- **绝不用 `node -e` 调用 confluence_api.js** — shell 转义必崩。所有 Bash 调用必须走 `cli.js`
- **绝不用散落脚本** — `get.js`/`search.js`/`create.js`/`update.js` 已废弃，统一走 `cli.js`
- **页面内容绝不在命令行直接传** — 必须用 `--content-file <path>` 或 `--content-stdin`
- **绝不直接用 `storage` representation 写原始 Markdown** — Confluence 不会渲染，会当纯文本显示。Markdown 必须包在 markdown macro 中，或用 `wiki` representation + wiki markup
- **`editor` representation 写 Markdown 也当纯文本** — 实测确认
- **`wiki` representation 只接受 Confluence Wiki Markup** — 不是 Markdown。`h1.` 而非 `#`，语法参考见 `references/wiki-markup-reference.md`
- **搜索结果标题含高亮标记** — `@@@hl@@@词@@@endhl@@@`，展示前必须清理
- **页面 ID 提取规则** — 优先 `cli.js parse-url <url>` 自动解析两种 URL 格式，返回 `{pageId?, spaceKey?, pageTitle?}`。URL 两种格式：① `pageId=<ID>` → 直接取 pageId；② `display/<spaceKey>/<pageTitle>` → 直接取 spaceKey + pageTitle。绝不凭 URL 猜测 ID 或 spaceKey
- **创建页面必须指定空间 key** — 先按"空间寻址决策树"拿 spaceKey，不要猜测
- **find-space 行为契约** — 输入空间中文名，返回 `{key, match, candidates?, message?}`。match 取值：`exact`（精确匹配唯一）/`fuzzy`（模糊匹配唯一）/`ambiguous`（多个匹配，看 candidates）/`none`（无匹配，看 candidates 候选）。**不要**在 ambiguous 时硬选第一个，让用户决策

## 空间寻址决策树

**给 wiki URL 建子页面的场景**——按顺序尝试，0/1 次 API 调用拿到 spaceKey：

1. **URL 是 `display/<spaceKey>/<pageTitle>` 格式** → `cli.js parse-url <url>` 直接拿 spaceKey（0 API 调用）
2. **URL 是 `viewpage.action?pageId=<ID>` 格式** → `cli.js get <pageId>` 取返回值 `spaceKey` 字段（1 API 调用）
3. **只知道空间中文名** → `cli.js find-space <name>`，看返回值：
   - `match: exact` → 直接用 `key`
   - `match: fuzzy` → 直接用 `key`（仅一个模糊匹配）
   - `match: ambiguous` → 看 `candidates` 列表，让用户选一个
   - `match: none` → 看 `candidates` 列表（可能是名字记错），或换关键字重试

**绝不**：
- 凭 URL 猜测 spaceKey（`display/foo/bar` 的 foo 才是真 spaceKey，不是页面 slug）
- 在 `create` 时缺 spaceKey 还硬提交（必失败）
- 用 `node -e` 绕过 skill 调内部 API（破坏 skill 边界）
- **更新页面会覆盖全部内容** — Confluence API 没有 patch/append
- **markdownToXhtml 转换器简陋** — 新内容一律用 markdown macro
- **写入后必须读回验证** — `cli.js update` 后立即 `cli.js get <pageId>`，确认包含 `ac:name="markdown"` 和 `<![CDATA[`
- **500 自动重试** — 千流网关偶发 500，`request()` 遇 500 自动重试最多 2 次（间隔 1s），3 次仍失败才报错
- **大文件更新优先用 `--content-stdin`** — 千流网关对 `--content-file` 大内容偶发 500（17KB+），`--content-stdin` 通过管道传入更可靠。用法：`cat file.md | node .../cli.js update <pageId> --content-stdin`
- **老页面内容是 HTML，新页面是 Markdown macro** — `cli.js get` 返回原始 storage 内容。markdown macro 页面可直接读 `<![CDATA[` 内的 Markdown；纯 HTML 老页面需用 `~/.claude/bin/html2md` 转换：`cli.js get <id> | jq -r .content > /tmp/page.html && ~/.claude/bin/html2md /tmp/page.html`

## 参考

- API 完整调用示例：`references/api-reference.md`
- Wiki Markup 语法速查：`references/wiki-markup-reference.md`
- 配置说明（Token 申请等）：`references/setup.md`
