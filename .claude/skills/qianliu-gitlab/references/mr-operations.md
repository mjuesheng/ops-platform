# MR 查询与创建

## CLI 调用（Bash 中使用）

```bash

# ── 查询 ──

# 查 MR 列表
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-mrs <namespace/project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-mrs <namespace/project> --instance cs
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-mrs <namespace/project> --state merged --author zhangsan
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-mrs <namespace/project> --search "登录" --target-branch master

# 查单个 MR 详情（mrIid 是 URL 中 ! 后面的数字）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr <namespace/project> 7
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr <namespace/project> 7 --instance cs

# 查 MR 代码变更
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-diff <namespace/project> 7
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-diff <namespace/project> 7 --instance bj

# 查 MR 包含的提交
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-commits <namespace/project> 7
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-commits <namespace/project> 7 --instance mq

# ── 创建 MR ──
# 长描述必须用 --desc-file 或 --desc-stdin，绝不在命令行直接传

# 方式 1：从文件读取描述（推荐，支持 markdown）
cat > /tmp/mr-desc.md << 'EOF'
## 变更说明

修复登录页面样式问题，包括：

- 按钮对齐修复
- 输入框宽度自适应

审核人：@审核人1 @审核人2
EOF
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-mr <namespace/project> personal/feat/fix-login master "[ui] fix: login page style" <assignee> \
  --desc-file /tmp/mr-desc.md

# 方式 2：从 stdin 管道传入描述
echo "$DESC" | node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-mr <namespace/project> personal/feat/fix-login master "[ui] fix: login page style" <assignee> \
  --desc-stdin

# 创建 MR 并指定审核人（位置参数，跟在 assignee 后面）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-mr <namespace/project> personal/feat/fix-login master "[ui] fix: login page style" <assignee> 审核人1 审核人2 \
  --desc-file /tmp/mr-desc.md

# ── 更新 MR ──
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <namespace/project> 7 --assignee zhangsan
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <namespace/project> 7 --reviewers 审核人1,审核人2
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <namespace/project> 7 --title "新标题" --labels bug,ui
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <namespace/project> 7 --state-event reopen
# 更新描述（markdown 格式）
cat > /tmp/mr-desc-update.md << 'EOF'
## 更新说明

新内容...
EOF
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <namespace/project> 7 --desc-file /tmp/mr-desc-update.md

# ── 合入 MR（⚠️ 高危，需用户确认）──
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js accept-mr <namespace/project> 7 --remove-source-branch
```

## JS API 调用（Agent 脚本中使用）

```javascript
const path = require('path');
const os   = require('os');
const api  = require(path.join(os.homedir(), '.claude/skills/qianliu-gitlab/scripts/gitlab_api'));

// 查 MR 列表
const mrs   = await api.listMRs('<namespace/project>');
const mrCs  = await api.listMRs('<namespace/project>', { instance: 'cs' });
const mrMq  = await api.listMRs('<namespace/project>', { instance: 'mq', state: 'merged', authorUsername: 'zhangsan' });

// 查单个 MR 详情（mrIid 是 URL 中 ! 后面的数字）
const mrCode     = api.formatMR(await api.getMR('<namespace/project>', 7));
const mrDetailCs = api.formatMR(await api.getMR('<namespace/project>', 7, 'cs'));

// 查 MR 代码变更
const diffsCode = await api.getMRDiff('<namespace/project>', 7);
const diffsBj  = await api.getMRDiff('<namespace/project>', 7, 'bj');

// 查 MR 包含的提交
const mrCommits   = await api.getMRCommits('<namespace/project>', 7);
const mrCommitsMq = await api.getMRCommits('<namespace/project>', 7, 'mq');

// 对比分支差异（from=目标分支, to=源分支）
const raw  = await api.compareBranches('<namespace/project>', 'master', 'feature/login', { instance: 'cs' });
const diff = api.formatCompare(raw, 'master', 'feature/login');

// 创建 MR（合入人=用户名/GitLab ID，审核人=工号列表，描述中 @提及）
const newMR = await api.createMR(
  '<namespace/project>', 'feature/login', 'master',
  title, description,
  assignee, reviewers, 'cs'
);
// newMR.url — MR 直达链接

// 更新已有 MR 的合入人和审核人
await api.updateMR('<namespace/project>', 7, {
  assignee, reviewers, instance: 'cs',
});

// ⚠️ 合入 MR（高危操作，严禁自行调用）
// 必须满足：1) 用户显式要求 2) merge_status 为 can_be_merged 3) 向用户二次确认
const result = await api.acceptMR('<namespace/project>', 7, {
  should_remove_source_branch: true, instance: 'cs',
});
```

## MR 字段说明

| 字段             | 说明                                     |
|-----------------|------------------------------------------|
| `iid`           | MR 在项目内的序号（URL 中 `!` 后面的数字）|
| `title`         | MR 标题                                  |
| `state`         | 状态：opened / merged / closed           |
| `author`        | 创建人                                   |
| `assignees`     | 指派的合入人列表                          |
| `source_branch` | 源分支                                   |
| `target_branch` | 目标分支                                 |
| `merge_status`  | 合并状态（can_be_merged 等）             |
| `labels`        | 标签列表                                 |
| `url`           | MR 直达链接                              |
