# 问题页面「仅看团队」过滤功能设计

> 状态：历史设计方案。本文描述的是拟实施的结构，不代表当前仓库已经包含对应功能。当前未发现 `config/team_members.yaml`，请以实际代码和 `docs/api` 为准。


日期：2026-07-23

## 背景与目标

问题管理页面（`#issues`）目前展示选中仓库的全部 issue。用户希望增加一个过滤功能：**只展示当前团队内成员提交的、未关闭的 issue**。

团队成员名单当前由用户手动维护，先用 `sample-user00000` 作为种子，后续逐步补充。

## 范围与非目标

**包含**：
- 团队成员名单的配置文件 + 读取接口
- 前端「仅看团队」toggle 切换
- 按 author + state 过滤的展示逻辑

**非目标**（本次不做）：
- 团队成员的 UI 管理界面（添加/删除/编辑）
- 对接 IDTrust 自动按 group path 拉成员
- 多团队支持（一个团队即可）
- GitLab API 服务端按 author 批量过滤

## 现状

`Web_UI/pages/issues.js` 已预留 `issuesAllData.teamMembers`（Set）和 `isTeam` 字段（行 192），但 Set 一直为空，从未被填充。`teamIssues` 统计也已存在（行 288）。

后端 `Service/dfx_platform/env.js` 有 `/api/gitlab/issues` 接口，无"团队"概念。

## 设计

### 方案：纯前端过滤（方案 A）

理由：GitLab API 不支持按 author 列表批量过滤，无论前端还是后端都得拉全部再过滤，区别只是过滤发生在哪一侧。前端过滤改动更小，复用现有 `teamMembers`/`isTeam`/`teamIssues` 字段。

### 1. 配置文件

新增 `config/team_members.yaml`：

```yaml
# 团队成员列表（GitLab username）
# 用于问题页面「仅看团队」过滤
team_members:
  - sample-user00000
  # 后续补充其他成员
```

加载方式：每次请求 `/api/team/members` 时读文件（YAML），不缓存——简单且不需要文件监听。如果文件不存在或为空，返回空数组。

### 2. 后端接口

在 `Service/dfx_platform/env.js` 加路由：

```
GET /api/team/members
→ { members: ['sample-user00000', ...] }
```

实现要点：
- 使用项目已有 YAML 加载模式（参考 `config/index.js` 的 `loadGitlabConfig` 等模式）
- 文件不存在时返回空数组（不报 500）
- 不需要鉴权（团队成员名单非敏感信息）

### 3. 前端改动（`Web_UI/pages/issues.js`）

**3.1 启动时加载团队成员**

页面初始化时（`initIssuesPage` 或类似入口）调 `loadTeamMembers()`：

```js
async function loadTeamMembers() {
    try {
        const resp = await fetch(`${API_BASE}/api/team/members`);
        const result = await resp.json();
        issuesAllData.teamMembers = new Set(result.members || []);
    } catch (e) {
        console.error('加载团队成员失败:', e);
        issuesAllData.teamMembers = new Set();
    }
}
```

**3.2 UI：增加「仅看团队」toggle**

在仓库下拉框（`#issues-repo-filter`）右侧加一个 toggle 开关，HTML 风格用项目已有的 switch 组件（参考其他页面）。状态保存在变量 `issuesTeamOnly = false`，可考虑同时存 localStorage 以便刷新保留。

**3.3 过滤逻辑**

`renderIssuesSmartTable()` 渲染前判断 `issuesTeamOnly`：

- `false` → 渲染 `issuesAllData.gitlabIssues`（完整列表）
- `true` → 渲染 `issuesAllData.gitlabIssues.filter(i =>
    issuesAllData.teamMembers.has(i.author)
    && i.state !== 'closed'
  )`

注意：`i.author` 是 GitLab username（与 team_members 配置的 username 一致）。如果字段实际是 `i.author.username`，需要适配——实施时确认 GitLab API 返回结构。

**3.4 视觉提示**

toggle 开启时：
- 表格上方/标题栏显示"仅展示团队成员未关闭的 Issue（N 条）"
- 统计区显示团队过滤后的数字，避免和总数混淆

### 4. 团队成员管理

本次不做 UI。后续若要做：
- 在设置页面加"团队成员管理"区，可增删 username
- 持久化到 `config/team_members.yaml`（后端加 `PUT /api/team/members`）

不在本次范围。

### 5. 测试

- 启动服务，用 `agent-browser` 打开问题页面
- 选 DFX-issues 仓库，加载 issue 列表
- 开启「仅看团队」toggle
- 期望：只剩 `author == sample-user00000` 且 `state != closed` 的 issue
- 关闭 toggle 恢复完整列表
- 同步按钮、查看、复制等其他功能不受影响

## 数据流

```
config/team_members.yaml
   ↓ (启动时不读，请求时读)
GET /api/team/members
   ↓
issuesAllData.teamMembers (Set)
   ↓
toggle 开启 → filter(author ∈ teamMembers && state != closed)
   ↓
renderIssuesSmartTable (渲染过滤后列表)
```

## 错误处理

- `/api/team/members` 文件不存在：返回 `{ members: [] }`，前端 toggle 仍可开启但无效果
- `/api/team/members` 接口失败：前端 catch，teamMembers 为空 Set，toggle 无效果，不阻塞主流程
- GitLab API 返回的 author 字段结构与预期不符：实施时验证字段名（`author` vs `author.username`），如有差异适配后再过滤

## 实施步骤

1. 创建 `config/team_members.yaml`
2. `Service/dfx_platform/env.js` 加 `GET /api/team/members` 路由
3. `Web_UI/pages/issues.js`：
   - 加 `loadTeamMembers()` + 启动调用
   - 加「仅看团队」toggle UI
   - 加 toggle 状态切换的渲染逻辑
   - `renderIssuesSmartTable` 支持过滤视图
4. 重启服务，agent-browser 端到端验证
5. 更新 `docs/api/` 对应模块文档
6. 写 changelog + commit
