# 认证 API

> 实现位置：
> - IDTrust 登录/登出/用户信息：`Service/api_server/modules/auth.js`，挂载于 `/api/auth/*`
> - GitLab Token 校验：`Service/api_server/modules/gitlab.js`，挂载于 `/api/gitlab/*`
> - OAuth 回调：`Service/api_server/server.js` 中的 `handleOAuthCallback`，路径 `/oauth/callback`

## 一、IDTrust 登录态

### 1.1 获取登录授权 URL
```
GET /api/auth/login
```

**说明**：触发 OAuth2 授权流程。后端读取 `idtrust` 配置（`client_id / scope / server_url`），动态生成 `redirect_uri`（基于请求 Host：`<protocol>://<host>/oauth/callback`），返回 IDTrust 授权页 URL，前端跳转过去完成登录后会被回调到 `/oauth/callback`，由 `handleOAuthCallback` 处理换取 token、获取用户信息、写入 `idtrust_user` cookie。

**特殊场景**：
- 请求 IP 命中 bypass 白名单 → 返回 400 `该IP无需登录认证`
- IDTrust 未启用 → 返回 400 `IDTrust 登录未启用`

**响应**：
```json
{ "success": true, "authorizeUrl": "https://idtrust.../oauth2/authorize?response_type=code&client_id=...&redirect_uri=...&scope=...&state=..." }
```

### 1.2 OAuth 回调
```
GET /oauth/callback?code=xxx&state=xxx
```

**说明**：IDTrust 授权后回调入口，由 `server.js` 调用 `auth.handleOAuthCallback`。流程：用 `code` 换 `access_token` → 拉取用户信息 → 字段标准化（`name=工号`、`username=姓名`）→ 写入 `idtrust_user` cookie → 重定向到 `/`。失败时重定向到 `/?auth_error=...`。

### 1.3 获取当前登录用户信息
```
GET /api/auth/userinfo
```

**说明**：按以下优先级返回用户信息：
1. bypass IP 白名单 → 返回 `bypass_mock_user` 并写入 cookie
2. `idtrust_user` cookie 命中并通过 `validateUserInfo` 校验 → 返回缓存（`fromCache: true`）
3. cookie 无效或不存在 → 解析 `ep_jwt_token` cookie，标准化字段后写入 `idtrust_user` 并返回（`fromCache: false`）
4. 上述都不可用 → 返回 `{ success: false, authRequired: true }`，由前端触发登录

IDTrust 未启用时返回 401。

**响应**：
```json
{
  "success": true,
  "data": {
    "username": "张三",
    "userid": "zhangsan",
    "name": "zhangsan",
    "user_name": "张三",
    "group": "DFX",
    "sub_account": "...",
    "desc": "...",
    "role": "..."
  },
  "fromCache": true
}
```

### 1.4 登出
```
POST /api/auth/logout
```

**说明**：清除本地 `idtrust_user` cookie；若 cookie 中含 `access_token`，则异步调用 IDTrust `/oauth2/user_logout` 登出远端（失败仅打 warn 不阻塞响应）。

**响应**：`{ "success": true }`

---

## 二、Token 校验

### 2.1 校验一条凭据（provider 无关）

> 原 `GET /api/gitlab/validate-token` **已移除**。

```
POST /api/credentials/verify
```

**body**：
| 字段 | 类型 | 说明 |
|------|------|------|
| host | string | 必填，**必须带 `http://` 或 `https://`**（纯域名 → `NO_SCHEME`，不猜协议） |
| secret | string | 可选；给了就验这条新输入（覆盖前先试试），**不落库** |
| provider | string | 可选，默认 `gitlab` |
| label | string | 可选；不给 secret 时用它挑选库里那条 |
| probe_path | string | 可选；`ls-remote` 探测的仓库路径，如 `/group/repo` |

不给 `secret` 时按 `provider + host + label` 取**已存**凭据的明文来验，
并把结论回写 `ops_credential.checked_at / check_error`（页面靠这两列显示状态）。
取不到该条 → 404 `CREDENTIAL_NOT_FOUND`。

**响应**：
```json
{ "success": true, "ok": true,  "code": null,   "message": "可用", "identity": null,
  "host": "https://h.com", "probe_path": "/group/repo",
  "can_write": true, "can_write_message": "实测可写（push --dry-run 通过）" }
{ "success": true, "ok": true,  "code": "PUBLIC",
  "message": "凭据被 gitlab 接受。该仓库允许匿名读取，所以读得通不额外证明权限。",
  "identity": { "provider": "gitlab", "username": "59032", "name": "郝伟59032",
                "email": "user6@example.com" },
  "can_write": null, "can_write_message": "写权限无法判定：没有具体仓库路径…" }
{ "success": true, "ok": false, "code": "AUTH", "message": "认证失败（凭据无效或已过期）：...", "identity": null }
```

| 字段 | 说明 |
|------|------|
| `host` | 规范化后的地址（页面用它回填输入框，避免"填的和存的不一样"） |
| `probe_path` | 本次实际用 `ls-remote` 探测的仓库路径；为空表示只验到主机级 |
| `can_write` | `true` 实测可写 / `false` 实测不可写 / `null` **判不了**（见 §2.1.1） |
| `can_write_message` | 写权限结论的一句话说明，页面对应"可写 / 只读 / 权限待验证" |

### 2.1.1 写权限是实测出来的，不是填的

以前 `scope` 是保存表单里的一个「可写」复选框，平台从不验证。实测发现
`example.internal` 的 token 明明能 push，却因为当时没勾而记成
只读，导致 `resolve?scope=write` 取不到它——token 好着，技能却报 `NO_CREDENTIAL`。
权限是客观事实，**必须测，不能填**，因此该复选框已删除。

测法：在临时目录 `git init` + 造一个空提交（否则 push 会因"无事可做"而假成功），
然后 `git push --dry-run --porcelain <host><repoPath> HEAD:refs/heads/credential-permission-probe`。
dry-run 在服务端只做许可判定，不写对象、不建引用，不会在别人仓库里留下痕迹。

三种结论严格分开：

| 情形 | `can_write` | `code` | 回写 `scope` |
|------|-------------|--------|--------------|
| push --dry-run 通过 | `true` | — | `write` |
| 明确权限拒绝 / 分支保护 | `false` | `FORBIDDEN` | `read` |
| 缺仓库路径（无 `repo:` 备注） | `null` | `NO_REPO` | 不动 |
| 只填主机根，读结论为 `IDENTITY_ONLY` | `null`（没仓库可试） | `NO_REPO` | 不动 |
| 网络不通 / 认证失败 | `null` | `NETWORK` / `AUTH` | 不动 |

`can_write=null` 时**不回写** `scope`——把不确定当只读会白白挡住可用凭据。
要实测写权限，备注里必须写 `repo:<仓库地址>`：主机根永远给不出写权限的答案。

`scope` 因此有第三个状态 `unknown`（尚未实测过），与 `read`（实测不可写）分开。
保存凭据时一律置 `unknown`，覆盖保存时只有 secret 真的变了才重置——
重新验证一次不应把已测出的结论抹掉。

`identity` 是**这份凭据在对方系统里是谁**（查得到时才有）。它与 `message`
分开返回：页面要把它显示在"账号"的位置，而 message 只讲结论。只做
`ls-remote` 就能判定时不会去查身份，此时 `identity` 为 `null`。

`code` 取值：

| code | 含义 |
|------|------|
| `null` | 校验通过，且**凭据确实被接受**（私有仓库带凭据能读） |
| `IDENTITY_ONLY` | `ok=true`，`ls-remote` 判不了（主机把未授权路径都 302 到登录页，或**只填了主机根**——根路径本来就不是仓库），改用 API 确认"token 被接受、身份是 X"；**未验证 clone 权限** |
| `PUBLIC` | `ok=true`，但该仓库**匿名也能读**，读权限不能作为凭据有效的证明 |
| `AUTH` | 认证失败（token 无效/过期；被重定向到登录页也归此类） |
| `FORBIDDEN` | 认证通过但无权限下载 |
| `NOT_FOUND` | 主机可达，但该仓库路径不存在或不可见 |
| `NETWORK` | 连不上、解析不到、超时 |
| `NO_HOST` / `NO_SECRET` | 参数缺失，未执行校验 |
| `NO_SCHEME` | 地址没写协议前缀（如 `git.example.com`），无法判断 http/https；报错里给出该写成什么 |
| `UNKNOWN` | 其它 |

**为什么用 `git ls-remote` 而不是 `/api/v4/user`**：后者是 GitLab 的接口约定，
对 Gitea（API 在 `/api/v1`）永远 404，会把可用 token 报成"验证失败"——实测
`example.internal` 就是 Gitea。凭据的用途是 `git clone/push`，
"能不能 ls-remote 通"才是判据，对 GitLab / Gitea / 其它托管都成立。

**公开仓库的额外探测**：公开仓库匿名也能 `ls-remote` 成功，只按退出码判断会让
一个错 token 显示"可用"。所以带凭据成功后会再用**去掉凭据**的环境跑一次：
匿名也成功 → 返回 `code=PUBLIC` 并注明无法证明凭据有效（`ok` 仍为 `true`，
因为主机与仓库确实可达）。

**主机地址必须带协议前缀（重要）**：

```
✓ https://example.internal
✓ http://example.internal
✗ example.internal            → 400 NO_SCHEME
```

纯域名一律拒绝，保存和校验两步都拒。原因是**协议猜不得**：内网里
"只有 443" 和 "只有 80"（如 `example.internal`）都常见，一律补 https
就对后者必然连不上；而背地里替人试 http，又会把 token 送上明文通道而用户
毫不知情。所以让它写清楚，报错里直接给出该怎么写。

校验接口的 `NO_SCHEME` 不执行任何 git 操作（不会先猜一个协议再试）。

`store.normHost` 仍是唯一的规范化入口，保存 / 查询 / 校验 / 拼接 git 地址
都过它：
- 已带 `http://` / `https://` → 原样保留协议；
- 端口与子路径是地址的一部分（`https://example.internal:8443`、
  `https://h/group/repo` 都可直接填）；
- 只小写 scheme 与 host，**路径大小写原样保留**（仓库路径可能区分大小写）；
- 去掉末尾斜杠；幂等：规范化结果再规范化不变。

`normHost` 内部对不带协议的输入仍会补 `https://`（查库、拼地址时对历史数据
兜底），但写入入口已经先拒掉了，新存进来的记录一定带协议。

**身份探测（退路）**：`ls-remote` 只拿到"重定向到登录页"时，先按备注里的
其它仓库路径重试；仍不行则退一步查身份——先问 `/api/v4/user`（GitLab），
404 再问 `/api/v1/user`（Gitea），401/403 即 `AUTH`。这条只证明
"token 被接受"，文案里明确写了未验证 clone 权限。

**只填主机根时的 `remote: Not found.` 也走这条退路**（重要）：GitLab / Gitea
把仓库放在 `/<owner>/<repo>` 下，**根路径永远不可能是仓库**，所以
`ls-remote https://host/` 必然是 `remote: Not found.`。那说的是"根目录下没有
仓库"，不是 token 坏了。因此 `probePath` 为空时的 `NOT_FOUND` 与"重定向到
登录页"同等处理：先试备注里的其它路径，再查身份。

给了具体仓库路径时的 404 **仍然是** `NOT_FOUND`——那样确实是路径写错。

> 实测踩过的坑：用户删掉后重新添加，备注没填，于是只填了主机根，
> 页面显示"该路径不存在或无权限看到：remote: Not found."，看着像凭据废了；
> 实际同一 token 对 `/u-zuUCORCP/ops-all-check` 能 `ls-remote` 通、能 push。
> 补上 `repo:` 备注后立刻实测出 `can_write=true`。

**配置提示**：`https://` 校验失败时会探测对端 80 端口；若 80 可连则 message
追加"请把地址写成 `http://<主机>`"。

**安全**：明文凭据通过 `GIT_ASKPASS` 脚本经**环境变量**传给 git，不进命令行参数、
不写磁盘、不进 URL；临时目录用完即删；日志只有 `provider / host / owner / ok / code`。

### 2.1.2 不是 git 服务的主机：只读 HTTP 校验

`git ls-remote` 只能验 git 服务。有两个主机需要单独校验，按**主机名**分流
（主机名/仓库路径都从配置读，代码里不写死）：

| 主机 | 来源配置 | 校验方式 |
|------|----------|----------|
| `example.internal` | `collect.yaml` → `collect_api.base_url` | `GET /api/admin/user/profile/info`，头 `Authorization: Bearer <token>` |
| `example.internal` | `experience_git.yaml` → `experience_git.repo_url` | `GET /api/v1/user` → `GET /api/v1/repos/<owner>/<repo>`，头 `Authorization: token <token>` |

**排障平台**：HTTP 200 且业务字段 `code=200` 才算有效——该接口在 token 过期时
可能仍回 HTTP 200、把错误放在 body 的 `code/msg` 里，只看状态码会把过期 token
判成有效。身份取自 `data.username`（昵称/邮箱有则一并显示）。

**Gitea**：先验 `/api/v1/user`（确认 token 本身），再读经验库仓库元信息。
用 API 而不是直接请求 wiki 网页，是因为 Web 路由只认登录 cookie、不认 API token，
拿 token 请求网页会被 SSO 重定向到登录页——那会把有效 token 判成无效。
仓库元信息接口同样能证明"这个 token 能进这个经验库"。

**"非真实读写"**：两个校验都只有只读 GET，不 clone、不 push、不读 wiki 正文。

**写权限怎么判定**：响应新增 `write_check`，三种取值对应三种处理——

| 主机 | `write_check` | `can_write` | 权限列 |
|------|---------------|-------------|--------|
| 排障平台 | `not_applicable` | `null` | **不涉及**（只读服务，没有写操作可测） |
| Gitea 经验库 | `repo_permissions` | 仓库元信息的 `permissions.push`（`true`/`false`；字段缺失则 `null`） | 可写 / 只读；缺字段显示「未测（仓库未返回权限）」 |
| 其它 git 主机 | `git_probe` | push 探测结果 | 可写 / 只读 / 未测（缺仓库） |

Gitea 的 `permissions` 是服务端按"当前 token 所属用户"算好的，读一个 GET
就能知道能不能推，不需要真的 push——仍然满足"非真实读写"。判出明确结论时
`can_write_message` 写"按经验库仓库的 permissions.push 判定"，并**回写 `scope`**；
`not_applicable` 或 `null` 结论**不回写**，避免把"不涉及/测不了"当成只读。

判定结果：

| 情形 | `ok` | `code` |
|------|------|--------|
| 排障平台 200 且 `code=200` / Gitea 用户与仓库均 200 | `true` | — |
| 401/403，或排障平台 body `code≠200` | `false` | `AUTH` |
| Gitea token 有效但仓库 404（私有库对无权者回 404） | `false` | `FORBIDDEN` |
| 连不上 | `false` | `NETWORK` |
| 其它状态码 | `false` | `HTTP_ERROR` |

`FORBIDDEN` 与 `AUTH` 必须分开：私有仓库对无权访问者一律回 404 以不暴露存在性，
判成 `AUTH` 会让人以为 token 填错了。

**列表接口**给每行多返回两个字段：

- `verifiable`（`provider=gitlab` 或主机属于上表）——前端据此决定页面打开时是否自动验一次；
- `write_check`（`git_probe` / `repo_permissions` / `not_applicable`）——前端据此决定
  「权限」一列显示可写、只读、不涉及还是未测。前端按 `scope` 优先、`write_check` 兜底
  的顺序取值，验证完成后同步更新该行 `scope` 并重绘表格，无需刷新整页。

### 2.2 查看某一条已保存的凭据明文

```
GET /api/credentials/secret?provider=gitlab&host=xxx&label=yyy
```

维护页的「查看」按钮用它回答"我当初填的是什么"。与 `/resolve` 的区别：
`resolve` 是给执行机技能按用途**挑一条**（会按默认/共享的优先级自动选），
这里是人**点名看那一条**，必须精确匹配 `host + label`，不做挑选。

| 情形 | 响应 |
|------|------|
| 本人的条目（只读/可写均可） | `{success:true, secret, username, scope, ...}` |
| **共享**条目 | 404，`message` 说明"共享凭据不提供查看"——多人依赖同一条，读出明文等于公开口令；要换请覆盖保存 |
| 别人的条目 | 404，与"不存在"同样的响应，不泄漏存在性 |

日志只记"谁看了哪一条"（`查看明文 provider/host/label by=<工号>`），**不记录内容**。
前端默认只显示末 4 位，点「显示全文」才展开，可复制。

---

## 三、平台凭据服务端存储

> 实现位置：`Service/dfx_platform/credential_api.js`（路由）、`credential_store.js`（存取）
> 数据表：`ops_credential`，挂载于 `/api/credentials/*`
> 配置：`config/credential.yaml`（仅 `shared_editors` / 页面预填值）

### 3.1 为什么要有这一层

早期凭据存在浏览器 cookie（`gitlab_tokens`，`{domain: token}`）或 yaml 里（其余），
前者**只有前端能读**，后者是明文进仓库。但两件事必须有服务端凭据：

- 执行机上的技能要拉经验库/知识库，拿不到任何人的浏览器；
- 平台侧推送 commit 需要一个能追溯到人的身份。

所以凭据统一落库，服务端可读。安全约束（比普通接口严）：

- 凭据**绝不出现在日志、错误信息、列表响应**里；对外一律脱敏（`前4***后4`）。
- 明文只在两处出现：拼接带认证的连接串、以及 `resolve` 接口对**已登录本人**下发。
- 验证失败原因入库前先脱敏（`markChecked`），避免带凭据的 URL 落到 `check_error`。

### 3.2 为什么是通用表，不是 GitLab 专用表

表按 **provider** 区分服务，gitlab 只是其中一个值：

```
provider = 'gitlab' | 'crh' | 'qianliu' | 'collect' | 'dim' | ...
```

新接一个服务只是多一个 provider 值，**不需要建新表或新接口**。
目前只启用了 `gitlab`，其余预留。

### 3.3 数据模型：一个人在同一服务同一地址下可以有多条

唯一键是 `UNIQUE(provider, host, owner_id, label)`，`label` 是用户自取的名字
（`日常`/`只读`/某项目名）。同一 `provider + host + owner + label` 重复保存就是
**更新**那一条。

| 列 | 说明 |
|---|---|
| `provider` | 服务标识，如 `gitlab`；缺省按 `gitlab` 处理 |
| `host` | 服务地址/域名；单例类密钥（如 smtp）可为空 |
| `owner_id` | 工号；**空串 = 平台共享凭据**（MySQL 唯一索引允许多个 NULL，所以用空串不用 NULL） |
| `label` | 同一人同一服务下多份凭据的区分名，默认 `default` |
| `secret` | 凭据明文（token/密码/密钥），受库权限保护 |
| `secret_type` | `token` / `password` / `client_secret` / `jwt`，**仅语义标注**，不参与判定 |
| `scope` | `read` / `write` / `unknown`；git 语境。`write` 由实测得出，`unknown` = 尚未实测，两者都不会挡读，但只有 `write` 能被 `resolve?scope=write` 取到 |
| `is_default` | 同一 `provider + host + owner` 下的默认取用项；每人每地址最多一条 |
| `extra_json` | provider 自己的附加字段（GitLab 的 scope、IDTrust 的 client_id 等），仅透传 |
| `checked_at` / `check_error` | 最近一次连通性验证结果（错误已脱敏；**成功时 `check_error` 置 NULL**，否则页面会一直显示旧的失败） |

取用顺序（`store.find`）：

1. 指定了 `label` → 精确匹配那一条；**找不到就报错，不猜**（调用方要的是特定权限）；
2. 否则用本人 `is_default=1` 的那条；
3. 都没有 → 本人 `id` 最大的那条；
4. 本人完全无可用凭据 → 平台共享凭据（同样按 `is_default` → 最新）。

**个人凭据存在但 scope 不满足（要 write 而他只有 read）时不静默退回共享凭据**——
否则会让人以为用自己的身份推了，实际用的是平台凭据。此外要 `write` 时，
`scope='unknown'`（还没实测过）的凭据也会被纳入候选并**排在 read 之前**：
没测过不等于只读，直接排除会漏掉可用凭据。

`scope` 过滤只对 `provider='gitlab'` 生效；其他服务不区分读写，忽略此列。

### 3.4 列出凭据（不含明文）
```
GET /api/credentials?provider=gitlab
```
不传 `provider` 则列全部服务。返回「我的 + 平台共享」，**永不含凭据明文**。

```json
{ "success": true, "credentials": [
  { "id": 1, "provider": "gitlab",
    "host": "example.internal",
    "owner_id": "59032", "owner_name": "王小明", "mine": true,
    "label": "日常", "is_default": true, "scope": "read", "secret_type": "<REDACTED>",
    "note": null, "enabled": true, "checked_at": null, "check_error": null,
    "update_time": "2026-10-23T10:00:00.000Z" }
] }
```

### 3.5 保存凭据
```
POST /api/credentials
```
| 字段 | 类型 | 说明 |
|---|---|---|
| provider | string | 可选，默认 `gitlab` |
| host | string | 完整地址，**必须带 `http://` 或 `https://`**（纯域名 → 400 `NO_SCHEME`）；`gitlab` 必填，其他服务可空（单例密钥） |
| secret | string | 必填，凭据内容 |
| label | string | 可选，默认 `default`；同 provider+host+owner+label 覆盖 |
| scope | string | **不再由调用方指定**：一律置 `unknown`（实测得出，见 §2.1.1）。传了也忽略 |
| secret_type | string | `token`（默认）/ `password` / `client_secret` / `jwt` |
| extra | object | provider 附加字段，存为 JSON 透传 |
| is_default | bool | 设为默认；会把同一归属的其他默认清掉 |
| username | string | HTTP Basic 用户名；`gitlab` 默认 `oauth2` |
| note | string | 备注 |
| shared | bool | `true` = 写平台共享凭据（`owner_id=''`），**仅维护者** |

`shared: true` 且调用者不在 `config/credential.yaml` 的 `shared_editors` 里 → 403 `FORBIDDEN`。
（fail-closed：`shared_editors` 默认空，即无人可改共享凭据。）

响应：`{ success, provider, host, owner_id, label, scope, is_default, shared }`。

### 3.6 删除凭据
```
DELETE /api/credentials/:host?provider=gitlab&shared=1&label=日常
```
- 不传 `label` → 删该归属在该地址下的**全部**；
- 传 `label` → 只删那一条；
- `provider` 缺省按 `gitlab`；只影响该 provider 的行；
- `shared=1` 需维护者权限。

响应：`{ "success": true }`。

### 3.7 取用凭据（返回明文，供执行机技能）
```
GET /api/credentials/resolve?provider=gitlab&host=xxx&label=yyy&scope=read
```

| 参数 | 说明 |
|---|---|
| provider | 可选，默认 `gitlab` |
| host | 必填 |
| label | 可选；指定则精确取，取不到直接报错，不回落 |
| scope | `read`（默认）/ `write`；`write` 只匹配 write 凭据（仅 gitlab 生效） |

优先级同服务端（个人 > 共享）。**只返回该用户自己或平台共享的凭据**，不能按地址横向拿别人的。

```json
{ "success": true, "provider": "gitlab", "host": "...",
  "username": "oauth2", "secret": "<REDACTED>", "scope": "read",
  "owner_id": "59032", "label": "日常", "secret_type": "<REDACTED>", "extra": null }
```

无可用凭据 → 404 `{ "success": false, "error": "NO_CREDENTIAL", "message": "..." }`。
未登录 → 401，且响应体不含任何凭据。

**安全说明**：明文出现在响应体里，因此必须走 HTTPS（平台由前置反代提供）；
该接口**不打印任何 query/响应内容**，日志只有 `provider / host / owner / label / scope / by=工号`。

---

更新时间：2026-10-26
