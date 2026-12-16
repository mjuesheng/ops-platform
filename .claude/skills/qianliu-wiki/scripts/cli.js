#!/usr/bin/env node
/**
 * cli.js — qianliu-wiki 统一 CLI 入口
 *
 * 所有 API 函数均可通过此文件直接从命令行调用：
 *   node cli.js <action> [positional_args...] [flags...]
 *
 * 长文本参数（页面内容）通过 --content-file/--content-stdin
 * 传入，避免 shell 转义问题。
 */
'use strict';

const path = require('path');
const os   = require('os');
const fs   = require('fs');
const homeDir = os.homedir();
const claudeDir  = path.join(homeDir, '.claude');
const costricDir = path.join(homeDir, '.costrict');
const skillsDir  = fs.existsSync(claudeDir) ? '.claude' : '.costrict';
const api = require(path.join(homeDir, skillsDir, 'skills/qianliu-wiki/scripts/confluence_api'));

// ── 参数解析 ──────────────────────────────────────────────────

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (arg === '--content-stdin') {
        flags[key] = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
    i++;
  }

  return { positional, flags };
}

// ── 读取长文本（文件或 stdin） ────────────────────────────────

async function readText(source, stdinFlag) {
  if (source) {
    return fs.readFileSync(source, 'utf8');
  }
  if (stdinFlag) {
    return new Promise((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => data += chunk);
      process.stdin.on('end', () => resolve(data));
      process.stdin.resume();
    });
  }
  return '';
}

// ── Actions 定义 ─────────────────────────────────────────────

const ACTIONS = {
  // ── 查询 ────────────────────────────────────────────────
  'search': {
    minArgs: 1,
    async run(pos, flags) {
      const limit = flags.limit ? Number(flags.limit) : 25;
      return api.search(pos[0], flags.spaceKey, limit);
    },
  },

  'get': {
    minArgs: 1,
    async run(pos, flags) {
      return api.get(pos[0]);
    },
  },

  'find-space': {
    minArgs: 1,
    async run(pos, flags) {
      const r = await api.findSpaceKey(pos[0]);
      if (r.key) return { key: r.key, match: r.match };
      return {
        key: null,
        match: r.match,
        message: r.match === 'ambiguous' ? `找到 ${r.candidates.length} 个匹配，请明确指定` : `未找到空间 "${pos[0]}"`,
        candidates: r.candidates,
      };
    },
  },

  'parse-url': {
    minArgs: 1,
    async run(pos, flags) {
      const r = api.parseWikiUrl(pos[0]);
      return r || { error: '无法解析 wiki URL', url: pos[0] };
    },
  },

  'get-page-url': {
    minArgs: 1,
    async run(pos, flags) {
      return { url: api.getPageUrl(pos[0]) };
    },
  },

  'get-children': {
    minArgs: 1,
    async run(pos, flags) {
      const limit = flags.limit ? Number(flags.limit) : 25;
      return api.getPageChildren(pos[0], limit);
    },
  },

  // ── 创建 ────────────────────────────────────────────────
  'create': {
    minArgs: 2,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.createPageWithMarkdown(pos[0], content, pos[1], flags.parentId);
    },
  },

  'create-wiki': {
    minArgs: 2,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.createPageWithWiki(pos[0], content, pos[1], flags.parentId);
    },
  },

  'create-raw': {
    minArgs: 2,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.create(pos[0], content, pos[1], flags.parentId);
    },
  },

  'create-blog': {
    minArgs: 2,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.createBlogWithMarkdown(pos[0], content, pos[1]);
    },
  },

  // ── 更新 ────────────────────────────────────────────────
  'update': {
    minArgs: 1,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.updatePageWithMarkdown(pos[0], content, flags.title);
    },
  },

  'update-wiki': {
    minArgs: 1,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.updatePageWithWiki(pos[0], content, flags.title);
    },
  },

  'update-raw': {
    minArgs: 1,
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.update(pos[0], content, flags.title);
    },
  },

  // ── 附件 ────────────────────────────────────────────────
  'get-attachments': {
    minArgs: 1,
    async run(pos, flags) {
      return api.getAttachments(pos[0]);
    },
  },

  'download-attachment': {
    minArgs: 2,
    async run(pos, flags) {
      return api.downloadAttachment(pos[0], pos[1], flags.outputDir || '.');
    },
  },
};

// ── Help 文本 ────────────────────────────────────────────────

function showHelp() {
  const cmd = 'node ~/.claude/skills/qianliu-wiki/scripts/cli.js';
  console.log(`
qianliu-wiki CLI — 统一入口

用法: ${cmd} <action> [位置参数...] [flags...]

查询:
  search         <query>                       [--space-key --limit]
  get            <pageId>
  find-space     <spaceName>
  parse-url      <wikiUrl>
  get-page-url   <pageId>
  get-children   <pageId>                       [--limit]

创建:
  create         <title> <spaceKey>            [--parent-id --content-file <path> | --content-stdin]
  create-wiki    <title> <spaceKey>            [--parent-id --content-file <path> | --content-stdin]
  create-raw    <title> <spaceKey>            [--parent-id --content-file <path> | --content-stdin]
  create-blog   <title> <spaceKey>            [--content-file <path> | --content-stdin]

更新:
  update         <pageId>                      [--title --content-file <path> | --content-stdin]
  update-wiki    <pageId>                      [--title --content-file <path> | --content-stdin]
  update-raw    <pageId>                      [--title --content-file <path> | --content-stdin]

附件:
  get-attachments   <pageId>
  download-attachment <pageId> <filename>      [--output-dir <dir>]

长文本传入方式（避免 shell 转义）:
  --content-file <path>    从文件读取页面内容
  --content-stdin         从 stdin 读取页面内容

写入方式选择:
  create/update          — Markdown macro（推荐，Confluence 原生渲染）
  create-wiki/update-wiki — Wiki Markup（Confluence 特有宏）
  create-raw/update-raw  — 原始 XHTML storage（兼容旧内容）
`.trim());
}

// ── 主入口 ───────────────────────────────────────────────────

async function main() {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    showHelp();
    process.exit(0);
  }

  const action = argv[0];
  const rest = argv.slice(1);

  if (!ACTIONS[action]) {
    console.error(`未知 action: "${action}"\n可用 actions: ${Object.keys(ACTIONS).join(', ')}`);
    process.exit(1);
  }

  const { positional, flags } = parseArgs(rest);
  const def = ACTIONS[action];

  if (positional.length < def.minArgs) {
    console.error(`action "${action}" 至少需要 ${def.minArgs} 个位置参数，实际 ${positional.length} 个`);
    console.error(`运行 "node cli.js help" 查看用法`);
    process.exit(1);
  }

  try {
    const result = await def.run(positional, flags);
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  }
}

main();
