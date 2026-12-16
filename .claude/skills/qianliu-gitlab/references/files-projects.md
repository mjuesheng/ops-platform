# 文件操作与项目

## CLI 调用（Bash 中使用）

```bash

# ── 文件操作 ──

# 读取文件
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-file <namespace/project> src/foo.py --ref master
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-file <namespace/project> src/foo.py --ref master --instance git

# 新建文件（内容通过 --content-file 传入，避免 shell 转义）
cat > /tmp/file-content.txt << 'EOF'
# this is the file content
print("hello")
EOF
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-file <namespace/project> src/foo.py feature/login "add foo.py" \
  --content-file /tmp/file-content.txt --instance git

# 也可以用 --content-stdin 管道传入
echo "$CONTENT" | node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-file <namespace/project> src/foo.py feature/login "add foo.py" \
  --content-stdin

# 更新文件
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-file <namespace/project> src/foo.py feature/login "update foo.py" \
  --content-file /tmp/file-content.txt --instance git

# ── 项目信息 ──

# 获取项目基本信息
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-project <namespace/project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-project <namespace/project> --instance bj

# ── 克隆仓库 ──

# 拉代码到本地
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js clone <namespace/project> feature/login /path/to/local/dir --instance cs
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js clone <namespace/project> feature/login /path/to/local/dir --instance cs --depth 1
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js clone <namespace/project> feature/login /path/to/local/dir --instance cs --no-single-branch
```

## JS API 调用（Agent 脚本中使用）

```javascript
const path = require('path');
const os   = require('os');
const api  = require(path.join(os.homedir(), '.claude/skills/qianliu-gitlab/scripts/gitlab_api'));

// 读取文件
const file = await api.getFile('<namespace/project>', 'src/foo.py', 'master', 'git');
// file.content   — 文件内容（已自动 base64 解码）
// file.commit_id — 最后修改的 commit SHA

// 新建文件
await api.createFile('<namespace/project>', 'src/foo.py', '# content', 'feature/login', 'add foo.py', 'git');

// 更新文件
await api.updateFile('<namespace/project>', 'src/foo.py', '# new content', 'feature/login', 'update foo.py', 'git');

// 获取项目基本信息
const info = await api.getProjectInfo('<namespace/project>', 'bj');
// info.http_url_to_repo  — HTTP clone 地址
// info.default_branch    — 默认分支

// 拉代码到本地
const result = await api.cloneRepo(
  '<namespace/project>', 'feature/login', '/path/to/local/dir',
  { instance: 'cs', singleBranch: true, depth: 1 }
);
// result.action  — 'clone' / 'pull' / 'init+checkout'
// result.success — true
// result.path    — 本地目录
// result.branch  — 实际拉取的分支
```
