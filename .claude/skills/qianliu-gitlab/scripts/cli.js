#!/usr/bin/env node
/**
 * cli.js — qianliu-gitlab 统一 CLI 入口
 *
 * 所有 API 函数均可通过此文件直接从命令行调用：
 *   node cli.js <action> [positional_args...] [flags...]
 *
 * 长文本参数（MR 描述、文件内容）通过 --desc-file/--desc-stdin
 * 或 --content-file/--content-stdin 传入，避免 shell 转义问题。
 */
'use strict';

const path = require('path');
const os   = require('os');
const fs   = require('fs');
const { execSync } = require('child_process');
const api  = require(path.join(os.homedir(), '.claude/skills/qianliu-gitlab/scripts/gitlab_api'));

// ── 参数解析 ──────────────────────────────────────────────────

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let helpRequested = false;
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    // --help / -h 单独拦截，不进 flags 也不进位置参数
    if (arg === '--help' || arg === '-h') {
      helpRequested = true;
      i++;
      continue;
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      // Boolean flags (no value needed)
      if (arg === '--desc-stdin' || arg === '--content-stdin' || arg === '--no-single-branch') {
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

  return { positional, flags, helpRequested };
}

// ── 从 remote URL 解析项目路径 ──────────────────────────────

function resolveProjectPath(remoteUrl) {
  // SSH 格式: git@host:path.git 或 ssh://git@host/path.git
  // HTTPS 格式: https://host/path.git 或 http://host/path.git
  let projectPath;

  const sshMatch = remoteUrl.match(/^git@[^:]+:(.+?)(?:\.git)?$/);
  if (sshMatch) {
    projectPath = sshMatch[1];
  } else {
    // ssh:// 或 https:// 或 http:// 格式
    const urlMatch = remoteUrl.match(/^(?:ssh|https?):\/\/[^/]+\/(.+?)(?:\.git)?$/);
    if (urlMatch) {
      projectPath = urlMatch[1];
    } else {
      throw new Error(`无法识别的 remote URL 格式: ${remoteUrl}`);
    }
  }

  return projectPath;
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

// 通用 flags 所有 action 都支持，不需要在每个 action 的 allowedFlags 里重复声明
const COMMON_FLAGS = ['instance'];

const ACTIONS = {
  // ── MR 操作 ──────────────────────────────────────────────
  'list-mrs': {
    minArgs: 1,
    allowedFlags: ['state', 'author', 'search', 'targetBranch', 'sourceBranch', 'page', 'perPage'],
    async run(pos, flags) {
      const raw = await api.listMRs(pos[0], {
        instance: flags.instance,
        state: flags.state,
        authorUsername: flags.author,
        search: flags.search,
        targetBranch: flags.targetBranch,
        sourceBranch: flags.sourceBranch,
        page: flags.page ? Number(flags.page) : undefined,
        perPage: flags.perPage ? Number(flags.perPage) : undefined,
      });
      const list = Array.isArray(raw) ? raw : [raw];
      return list.map(mr => api.formatMR(mr));
    },
  },

  'get-mr': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      const raw = await api.getMR(pos[0], Number(pos[1]), flags.instance);
      return api.formatMR(raw);
    },
  },

  'get-mr-diff': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      return api.getMRDiff(pos[0], Number(pos[1]), flags.instance);
    },
  },

  'get-mr-commits': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      return api.getMRCommits(pos[0], Number(pos[1]), flags.instance);
    },
  },

  'create-mr': {
    minArgs: 5,
    allowedFlags: ['descFile', 'descStdin'],
    async run(pos, flags) {
      const [project, source, target, title, assignee, ...reviewers] = pos;
      const description = await readText(flags.descFile, flags.descStdin);
      const result = await api.createMR(
        project, source, target, title,
        description,
        assignee,
        reviewers.length > 0 ? reviewers : undefined,
        flags.instance
      );
      return result;
    },
  },

  'update-mr': {
    minArgs: 2,
    allowedFlags: ['assignee', 'reviewers', 'title', 'labels', 'stateEvent', 'descFile', 'descStdin'],
    async run(pos, flags) {
      const opts = { instance: flags.instance };
      if (flags.assignee) opts.assignee = flags.assignee;
      if (flags.reviewers) opts.reviewers = flags.reviewers.split(',');
      if (flags.title) opts.title = flags.title;
      if (flags.labels) opts.labels = flags.labels.split(',');
      if (flags.stateEvent) opts.state_event = flags.stateEvent;
      if (flags.descFile || flags.descStdin) {
        opts.description = await readText(flags.descFile, flags.descStdin);
      }
      // 空 opts 检查：除 instance 外没有任何字段，直接报错，避免发空请求被 GitLab 400 拒
      const updateFields = Object.keys(opts).filter(k => k !== 'instance');
      if (updateFields.length === 0) {
        throw new Error(
          'update-mr 需要至少一个更新字段，可用 flags：\n' +
          '  --assignee <username>      修改合入人\n' +
          '  --reviewers <u1,u2,...>    修改审核人（逗号分隔）\n' +
          '  --title "<新标题>"          修改标题\n' +
          '  --labels <l1,l2,...>       修改 labels（逗号分隔）\n' +
          '  --state-event <reopen|close>  修改 MR 状态\n' +
          '  --desc-file <path>         从文件读取新描述\n' +
          '  --desc-stdin               从 stdin 读取新描述'
        );
      }
      const result = await api.updateMR(pos[0], Number(pos[1]), opts);
      return result;
    },
  },

  'accept-mr': {
    minArgs: 2,
    allowedFlags: ['removeSourceBranch'],
    async run(pos, flags) {
      const opts = { instance: flags.instance };
      if (flags.removeSourceBranch) {
        opts.should_remove_source_branch = true;
      }
      const raw = await api.acceptMR(pos[0], Number(pos[1]), opts);
      return raw;
    },
  },

  // ── 分支与提交 ───────────────────────────────────────────
  'list-branches': {
    minArgs: 1,
    allowedFlags: [],
    async run(pos, flags) {
      return api.listBranches(pos[0], flags.instance);
    },
  },

  'list-commits': {
    minArgs: 1,
    allowedFlags: ['branch', 'page', 'perPage'],
    async run(pos, flags) {
      return api.listCommits(pos[0], {
        instance: flags.instance,
        branch: flags.branch,
        page: flags.page ? Number(flags.page) : undefined,
        perPage: flags.perPage ? Number(flags.perPage) : undefined,
      });
    },
  },

  'compare': {
    minArgs: 3,
    allowedFlags: ['straight'],
    async run(pos, flags) {
      const raw = await api.compareBranches(pos[0], pos[1], pos[2], {
        instance: flags.instance,
        straight: flags.straight === true,
      });
      return api.formatCompare(raw, pos[1], pos[2]);
    },
  },

  // ── 文件操作 ─────────────────────────────────────────────
  'get-file': {
    minArgs: 2,
    allowedFlags: ['ref'],
    async run(pos, flags) {
      return api.getFile(pos[0], pos[1], flags.ref || 'HEAD', flags.instance);
    },
  },

  'create-file': {
    minArgs: 4,
    allowedFlags: ['contentFile', 'contentStdin'],
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.createFile(pos[0], pos[1], content, pos[2], pos[3], flags.instance);
    },
  },

  'update-file': {
    minArgs: 4,
    allowedFlags: ['contentFile', 'contentStdin'],
    async run(pos, flags) {
      const content = await readText(flags.contentFile, flags.contentStdin);
      return api.updateFile(pos[0], pos[1], content, pos[2], pos[3], flags.instance);
    },
  },

  // ── 项目信息 ─────────────────────────────────────────────
  'resolve-project': {
    minArgs: 0,
    allowedFlags: ['path'],
    async run(pos, flags) {
      const dir = flags.path || pos[0] || process.cwd();
      try {
        const remoteUrl = execSync(
          'git remote get-url origin', { cwd: dir, encoding: 'utf8'
        }).trim();
        const project = resolveProjectPath(remoteUrl);
        return { remote_url: remoteUrl, project };
      } catch (e) {
        throw new Error(`无法从 ${dir} 解析项目路径: ${e.message}`);
      }
    },
  },

  'is-branch-protected': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      return api.isBranchProtected(pos[0], pos[1], flags.instance);
    },
  },

  'get-project': {
    minArgs: 1,
    allowedFlags: [],
    async run(pos, flags) {
      return api.getProjectInfo(pos[0], flags.instance);
    },
  },

  'clone': {
    minArgs: 3,
    allowedFlags: ['noSingleBranch', 'depth'],
    async run(pos, flags) {
      return api.cloneRepo(pos[0], pos[1], pos[2], {
        instance: flags.instance,
        singleBranch: flags.noSingleBranch !== true,
        depth: flags.depth ? Number(flags.depth) : undefined,
      });
    },
  },

  // ── 用户 ─────────────────────────────────────────────────
  'resolve-user-ids': {
    minArgs: 1,
    allowedFlags: [],
    async run(pos, flags) {
      return api.resolveUserIds(pos, flags.instance);
    },
  },

  // ── 评审操作 ─────────────────────────────────────────────
  'get-mr-ticket-status': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      return api.getMRTicketStatus(pos[0], Number(pos[1]), flags.instance);
    },
  },

  'get-ticket-issues': {
    minArgs: 1,
    allowedFlags: ['page', 'perPage'],
    async run(pos, flags) {
      const raw = await api.getTicketIssues(Number(pos[0]), {
        instance: flags.instance,
        page: flags.page ? Number(flags.page) : undefined,
        perPage: flags.perPage ? Number(flags.perPage) : undefined,
      });
      return api.formatTicketIssues(raw);
    },
  },

  'get-mr-ticket-issues': {
    minArgs: 2,
    allowedFlags: ['page', 'perPage'],
    async run(pos, flags) {
      const raw = await api.getMRTicketIssues(pos[0], Number(pos[1]), {
        instance: flags.instance,
        page: flags.page ? Number(flags.page) : undefined,
        perPage: flags.perPage ? Number(flags.perPage) : undefined,
      });
      return { mr: raw.mr, ticket_id: raw.ticket_id, issues: api.formatTicketIssues(raw.issues) };
    },
  },

  'create-ticket-issue': {
    minArgs: 0,
    allowedFlags: ['ticketId', 'projectId', 'body', 'committer', 'reviewer', 'types', 'parentId'],
    async run(pos, flags) {
      if (!flags.ticketId || !flags.projectId || !flags.body || !flags.committer || !flags.reviewer) {
        throw new Error(
          'create-ticket-issue 需要以下 flags：\n' +
          '  --ticket-id, --project-id, --body, --committer, --reviewer\n' +
          '  可选：--types (逗号分隔), --parent-id, --instance'
        );
      }
      return api.createTicketIssue({
        ticket_id: Number(flags.ticketId),
        project_id: Number(flags.projectId),
        body: flags.body,
        committer: flags.committer,
        reviewer: flags.reviewer,
        types: flags.types ? flags.types.split(',').map(Number) : undefined,
        parent_id: flags.parentId ? Number(flags.parentId) : undefined,
        instance: flags.instance,
      });
    },
  },

  'resolve-ticket-issue': {
    minArgs: 2,
    allowedFlags: [],
    async run(pos, flags) {
      return api.resolveTicketIssue(Number(pos[0]), pos[1], { instance: flags.instance });
    },
  },

  'get-review-types': {
    minArgs: 1,
    allowedFlags: [],
    async run(pos, flags) {
      return api.getReviewTypes(Number(pos[0]), { instance: flags.instance });
    },
  },
};

// ── Help 文本 ────────────────────────────────────────────────

// 每个 action 的用法行（showHelp 和 printActionHelp 共用）
// group: 顶层 help 的分组；usage: 用法行
const ACTION_HELP = {
  'list-mrs':            { group: 'MR 操作',     usage: 'list-mrs  <project>                        [--state --author --search --target-branch --source-branch --page --per-page]' },
  'get-mr':              { group: 'MR 操作',     usage: 'get-mr    <project> <mrIid>' },
  'get-mr-diff':         { group: 'MR 操作',     usage: 'get-mr-diff    <project> <mrIid>' },
  'get-mr-commits':      { group: 'MR 操作',     usage: 'get-mr-commits <project> <mrIid>' },
  'create-mr':           { group: 'MR 操作',     usage: 'create-mr <project> <source> <target> <title> <assignee> [reviewers...]  --desc-file <path> | --desc-stdin' },
  'update-mr':           { group: 'MR 操作',     usage: 'update-mr <project> <mrIid>                [--assignee --reviewers --title --desc-file --desc-stdin --labels --state-event]' },
  'accept-mr':           { group: 'MR 操作',     usage: 'accept-mr <project> <mrIid>                 [--remove-source-branch]' },
  'list-branches':       { group: '分支与提交', usage: 'list-branches <project>' },
  'list-commits':        { group: '分支与提交', usage: 'list-commits  <project>                     [--branch --page --per-page]' },
  'compare':             { group: '分支与提交', usage: 'compare       <project> <from> <to>          [--straight]' },
  'get-file':            { group: '文件操作',    usage: 'get-file     <project> <filePath>            [--ref]' },
  'create-file':         { group: '文件操作',    usage: 'create-file  <project> <filePath> <branch> <commitMessage>  --content-file <path> | --content-stdin' },
  'update-file':         { group: '文件操作',    usage: 'update-file  <project> <filePath> <branch> <commitMessage>  --content-file <path> | --content-stdin' },
  'resolve-project':     { group: '项目与克隆', usage: 'resolve-project [dir]              从本地 git 仓库解析项目路径（默认当前目录，--path 等价于位置参数）' },
  'is-branch-protected': { group: '项目与克隆', usage: 'is-branch-protected <project> <branch>  检查分支是否受保护（Developer 权限即可）' },
  'get-project':         { group: '项目与克隆', usage: 'get-project  <project>' },
  'clone':               { group: '项目与克隆', usage: 'clone        <project> <branch> <targetDir>  [--no-single-branch --depth]' },
  'resolve-user-ids':    { group: '项目与克隆', usage: 'resolve-user-ids <usernames...>' },
  'get-mr-ticket-status':{ group: '评审操作',   usage: 'get-mr-ticket-status <project> <mrIid>' },
  'get-ticket-issues':   { group: '评审操作',   usage: 'get-ticket-issues    <ticketId>              [--page --per-page]' },
  'get-mr-ticket-issues':{ group: '评审操作',   usage: 'get-mr-ticket-issues <project> <mrIid>      [--page --per-page]' },
  'create-ticket-issue': { group: '评审操作',   usage: 'create-ticket-issue                        --ticket-id --project-id --body --committer --reviewer [--types --parent-id]' },
  'resolve-ticket-issue':{ group: '评审操作',   usage: 'resolve-ticket-issue <issueId> <reviewer>' },
  'get-review-types':   { group: '评审操作',   usage: 'get-review-types <projectId>' },
};

const GROUP_ORDER = ['MR 操作', '分支与提交', '文件操作', '项目与克隆', '评审操作'];

function showHelp() {
  const cmd = 'node ~/.claude/skills/qianliu-gitlab/scripts/cli.js';
  const lines = [];
  lines.push(`qianliu-gitlab CLI — 统一入口`);
  lines.push('');
  lines.push(`用法: ${cmd} <action> [位置参数...] [flags...]`);
  lines.push('');
  lines.push(`通用 flags:`);
  lines.push(`  --instance <code|mq|cs|bj|git>  GitLab 实例（默认 code）`);
  lines.push(`  --help, -h                       显示某个 action 的用法（如 cli.js update-mr --help）`);
  lines.push('');
  for (const group of GROUP_ORDER) {
    lines.push(`${group}:`);
    for (const [name, info] of Object.entries(ACTION_HELP)) {
      if (info.group === group) lines.push(`  ${info.usage}`);
    }
    lines.push('');
  }
  lines.push('长文本传入方式（避免 shell 转义）:');
  lines.push('  --desc-file <path>      从文件读取 MR 描述（支持 markdown）');
  lines.push('  --desc-stdin            从 stdin 读取 MR 描述');
  lines.push('  --content-file <path>   从文件读取文件内容');
  lines.push('  --content-stdin         从 stdin 读取文件内容');
  console.log(lines.join('\n'));
}

// 显示单个 action 的用法（<action> --help 或位置参数不足时调用）
function printActionHelp(action) {
  const info = ACTION_HELP[action];
  if (!info) {
    showHelp();
    return;
  }
  const cmd = 'node ~/.claude/skills/qianliu-gitlab/scripts/cli.js';
  const def = ACTIONS[action];
  const allowed = [...(def.allowedFlags || []), ...COMMON_FLAGS];
  const flagsDisplay = allowed.length > 0
    ? allowed.map(k => '--' + k.replace(/([A-Z])/g, '-$1').toLowerCase()).join(' ')
    : '(无 flags，仅位置参数)';
  console.log(`${info.usage}`);
  console.log('');
  console.log(`可用 flags: ${flagsDisplay}`);
  console.log(`运行 "${cmd} help" 查看完整用法`);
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

  const { positional, flags, helpRequested } = parseArgs(rest);
  const def = ACTIONS[action];

  // <action> --help / -h：显示该 action 的用法
  if (helpRequested) {
    printActionHelp(action);
    process.exit(0);
  }

  if (positional.length < def.minArgs) {
    console.error(`action "${action}" 至少需要 ${def.minArgs} 个位置参数，实际 ${positional.length} 个`);
    console.error('');
    printActionHelp(action);
    process.exit(1);
  }

  // 未知 flag 校验：flags 的 key 必须在 action 的 allowedFlags + COMMON_FLAGS 内
  const allowed = new Set([...(def.allowedFlags || []), ...COMMON_FLAGS]);
  const unknownFlags = Object.keys(flags).filter(k => !allowed.has(k));
  if (unknownFlags.length > 0) {
    const flagNames = unknownFlags.map(k => '--' + k.replace(/([A-Z])/g, '-$1').toLowerCase());
    console.error(`Error: action "${action}" 不支持 flag: ${flagNames.join(', ')}`);
    console.error('');
    printActionHelp(action);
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
