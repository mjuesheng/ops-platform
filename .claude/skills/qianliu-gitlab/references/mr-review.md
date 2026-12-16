# MR 评审

## CLI 调用（Bash 中使用）

```bash

# ── 查询评审信息 ──

# 查 MR 关联的 ticket 状态（3 步自动完成）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-ticket-status <namespace/project> <mrIid>

# 查 ticket 问题列表（直接根据 ticket_id）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-ticket-issues <ticketId>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-ticket-issues <ticketId> --page 2 --per-page 20

# 查 MR 问题列表（便捷方法：自动获取 ticket_id → 查问题列表）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-ticket-issues <namespace/project> <mrIid>

# 获取可用的评审问题类型
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-review-types <projectId>
# 常见类型：逻辑错误(3), 优化建议(4), 质疑疑问(5), 性能问题(7),
#          安全漏洞(8), 需求问题(23), DFX考虑不足(24), 自测不足(26),
#          资源泄露(27), 代码规范(28), 其他问题(9)

# ── 创建评审问题 ──
# reviewer = 提出问题的人（页面显示为"问题创建人"）
# committer = 被评审的代码作者（需修复问题的人）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-ticket-issue \
  --ticket-id <ticketId> \
  --project-id <projectId> \
  --body "问题描述内容" \
  --committer 代码作者（需修复人）工号 \
  --reviewer 提出问题人工号 \
  --types 28

# 回复已有问题（--reviewer 填回复的人工号，页面显示为"回复人"；--committer 仍填代码作者）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-ticket-issue \
  --ticket-id <ticketId> \
  --project-id <projectId> \
  --body "回复内容" \
  --committer 代码作者（需修复人）工号 \
  --reviewer 回复人工号 \
  --parent-id <issueId>

# ── 解决评审问题 ──
# reviewer = 解决人（把问题标记为已解决的人，谁解决的填谁；页面显示为"修复人"）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js resolve-ticket-issue <issueId> 解决人工号
```

## JS API 调用（Agent 脚本中使用）

```javascript
const path = require('path');
const os   = require('os');
const api  = require(path.join(os.homedir(), '.claude/skills/qianliu-gitlab/scripts/gitlab_api'));

// 查 MR 关联的 ticket 状态
const result = await api.getMRTicketStatus('<namespace/project>', <mrIid>);
// result.mr        — MR 原始详情
// result.ticket_id — ticket ID
// result.ticket    — ticket 状态信息

// 查 ticket 问题列表
const raw    = await api.getTicketIssues(<ticketId>, { page: 1, perPage: 10 });
const issues = api.formatTicketIssues(raw);
// issues.total — 问题总数
// issues.list[] — .id / .body / .state(中文) / .types / .committer / .reviewer

// 查 MR 问题列表（便捷方法）
const result2 = await api.getMRTicketIssues('<namespace/project>', <mrIid>, { page: 1, perPage: 10 });
const issues2 = api.formatTicketIssues(result2.issues);

// 获取评审问题类型
const types = await api.getReviewTypes(<projectId>);

// 创建评审问题（reviewer=提出问题的人，页面显示"问题创建人"）
const issue = await api.createTicketIssue({
  body:       '问题描述内容',
  committer:  '代码作者（需修复人）工号',
  reviewer:   '提出问题人工号',
  ticket_id:  <ticketId>,
  project_id: <projectId>,
  types:      [28],
});

// 回复已有问题（reviewer=回复的人，页面显示"回复人"）
await api.createTicketIssue({
  body:       '回复内容',
  committer:  '代码作者（需修复人）工号',
  reviewer:   '回复人工号',
  ticket_id:  <ticketId>,
  project_id: <projectId>,
  types:      [28],
  parent_id:  <issueId>,
});

// 解决评审问题（reviewer=把问题标记为已解决的人，页面显示"修复人"）
await api.resolveTicketIssue(<issueId>, '解决人工号');
```
