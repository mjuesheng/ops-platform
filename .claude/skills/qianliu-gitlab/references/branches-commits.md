# 分支与提交操作

## CLI 调用（Bash 中使用）

```bash

# ── 分支操作 ──

# 列出所有分支
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-branches <namespace/project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-branches <namespace/project> --instance mq

# ── 提交记录 ──

# 列出提交记录
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-commits <namespace/project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-commits <namespace/project> --instance git --branch master --per-page 10

# ── 分支对比 ──
# from = 目标分支（基准），to = 源分支（新提交）
# 方向反了会返回空结果
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js compare <namespace/project> master feature/login
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js compare <namespace/project> master feature/login --instance cs
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js compare <namespace/project> master feature/login --straight

# ── 用户解析 ──
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js resolve-user-ids <当前用户名> zhangsan --instance code
```

## JS API 调用（Agent 脚本中使用）

```javascript
const path = require('path');
const os   = require('os');
const api  = require(path.join(os.homedir(), '.claude/skills/qianliu-gitlab/scripts/gitlab_api'));

// 列出所有分支
const branchesCode = await api.listBranches('<namespace/project>');
const branchesMq   = await api.listBranches('<namespace/project>', 'mq');

// 列出提交记录
const commitsCode = await api.listCommits('<namespace/project>');
const commitsGit  = await api.listCommits('<namespace/project>', { instance: 'git', branch: 'master', perPage: 10 });

// 对比两个分支（from=目标分支, to=源分支）
const raw  = await api.compareBranches('<namespace/project>', 'master', 'feature/login', { instance: 'code' });
const diff = api.formatCompare(raw, 'master', 'feature/login');
// diff.commit_count — 新增提交数
// diff.file_count   — 变更文件数
// diff.commits[]    — 提交列表
// diff.files[]      — 文件列表
```

## instance 参数速查

### GitLab 操作

| 函数              | CLI action         | instance 位置       |
|------------------|--------------------|--------------------|
| `listMRs`        | `list-mrs`         | `--instance` flag   |
| `getMR`          | `get-mr`           | `--instance` flag   |
| `getMRDiff`      | `get-mr-diff`      | `--instance` flag   |
| `getMRCommits`   | `get-mr-commits`   | `--instance` flag   |
| `createMR`       | `create-mr`        | `--instance` flag   |
| `acceptMR`       | `accept-mr`        | `--instance` flag   |
| `updateMR`       | `update-mr`        | `--instance` flag   |
| `listBranches`   | `list-branches`    | `--instance` flag   |
| `listCommits`    | `list-commits`     | `--instance` flag   |
| `getFile`        | `get-file`         | `--instance` flag   |
| `createFile`     | `create-file`      | `--instance` flag   |
| `updateFile`     | `update-file`      | `--instance` flag   |
| `getProjectInfo` | `get-project`      | `--instance` flag   |
| `compareBranches`| `compare`           | `--instance` flag   |
| `cloneRepo`      | `clone`            | `--instance` flag   |

### 评审操作

| 函数                | CLI action              | instance 位置       |
|--------------------|------------------------|--------------------|
| `getMRTicketStatus`| `get-mr-ticket-status` | `--instance` flag   |
| `getTicketIssues`  | `get-ticket-issues`    | `--instance` flag   |
| `getMRTicketIssues`| `get-mr-ticket-issues` | `--instance` flag   |
| `createTicketIssue`| `create-ticket-issue`   | `--instance` flag   |
| `resolveTicketIssue`| `resolve-ticket-issue` | `--instance` flag   |
| `getReviewTypes`   | `get-review-types`     | `--instance` flag   |
