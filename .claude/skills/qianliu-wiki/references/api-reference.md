# API 完整调用示例

```javascript
const path = require('path');
const os   = require('os');
const fs   = require('fs');
const homeDir = os.homedir();
const skillsDir = fs.existsSync(path.join(homeDir, '.claude')) ? '.claude' : '.costrict';
const api = require(path.join(homeDir, skillsDir, 'skills/qianliu-wiki/scripts/confluence_api'));

// ── 搜索与查阅 ──────────────────────────────────────────────

// 通过空间名称查找空间 key
const spaceKey = await api.findSpaceKey('EE（工程效能团队）');
// 返回: "DEVOPS"

const spaceKey = await api.findSpaceKey('AI-Native');
// 返回: "ainative"

// 搜索页面（不传空间参数则查所有有权限的空间）
const results = await api.search('接口认证');
// 返回: [{ id, title, url, excerpt }]

// 搜索指定空间
const results = await api.search('接口认证', 'KnowledgeBase');

// 查阅页面内容
const page = await api.get('252191091');
// 返回: { id, title, version, content, url }

// ── 创建页面 ────────────────────────────────────────────────

// 推荐：Markdown Macro 方式创建（直接写 Markdown）
const created = await api.createPageWithMarkdown('文档标题', '# 标题\n\n正文内容', 'KnowledgeBase');
// 创建子页面：api.createPageWithMarkdown('子页面', '# 标题', 'KnowledgeBase', '父页面ID')
// 返回: { id, title, url }

// 备选：Wiki Markup 方式创建
const created = await api.createPageWithWiki('文档标题', 'h1. 标题\n\n正文', 'KnowledgeBase');

// 通用方式：直接传 XHTML storage 格式
const created = await api.create('文档标题', '<p>文档内容</p>', 'KnowledgeBase');

// ── 更新页面 ────────────────────────────────────────────────

// 推荐：Markdown Macro 方式更新（版本号自动递增）
const updated = await api.updatePageWithMarkdown('252191091', '# 标题\n\n更新后的内容');
// 同时修改标题：api.updatePageWithMarkdown('252191091', '# 内容', '新标题')
// 返回: { id, title, version, url }

// 备选：Wiki Markup 方式更新
const updated = await api.updatePageWithWiki('252191091', 'h1. 标题\n\n更新内容');

// 通用方式：直接传 XHTML storage 格式
const updated = await api.update('252191091', '<p>更新后的内容</p>');

// ── 工具函数 ────────────────────────────────────────────────

// 将 Markdown 包裹为 markdown macro（用于 storage representation）
const storageContent = api.wrapMarkdownMacro('# 标题\n\n正文');

// 将 Markdown 转为 Confluence Wiki Markup（用于 wiki representation）
const wikiMarkup = api.markdownToWikiMarkup('# 标题\n\n- 列表项');
```

## CLI 工具

```bash
# 统一 CLI 入口（所有操作均通过 cli.js）
node ~/.claude/skills/qianliu-wiki/scripts/cli.js search   <query>                  [--space-key --limit]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js get      <pageId>
node ~/.claude/skills/qianliu-wiki/scripts/cli.js create   <title> <spaceKey>       [--parent-id --content-file <path> | --content-stdin]
node ~/.claude/skills/qianliu-wiki/scripts/cli.js update   <pageId>                 [--title --content-file <path> | --content-stdin]

# Markdown 文件上传（默认 markdown macro）
node scripts/convert_and_update.js ./API_DOCUMENT.md 252192514

# 回退到 XHTML 转换
node scripts/convert_and_update.js ./API_DOCUMENT.md 252192514 --xhtml

# 使用 wiki representation
node scripts/convert_and_update.js ./API_DOCUMENT.md 252192514 --wiki
```
