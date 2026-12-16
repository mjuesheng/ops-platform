# 2026-12-01 方案 A：去掉「必须登录升级中心」，改回主站登录态（与生产口径一致）

## 一、为什么改

前一份 changelog（`2026-12-01_1755_upgrade-401-login-entry.md`）只是**补上了登录引导按钮**，
没有质疑「为什么要单独登录」。经核查后确认：这套独立会话是**测试环境重构时新加的，生产根本没有**。

| | 生产 `ops-platform` | 测试 `ops-platform-v2` |
| --- | --- | --- |
| `platform-session.js` | **不存在** | 存在 |
| `/api/platform-upgrade` 路由 | **不存在** | 存在，挂 `platformSession.authorize` |
| `/api/platform-monitor` 路由 | **不存在** | 存在，挂 `platformSession.authorize` |
| 生产对应功能 | `/api/upgrade/*`（环境管理页弹窗） | 独立「升级中心」页 |
| 生产 `/api/upgrade/upload`、`/start`、`/pause`、`/interrupt`、`/download` | **无任何鉴权** | 无（同一套） |
| 二次登录 | 不需要 | **需要（24h 过期）** |

即：**用户在生产上从来不需要二次登录；这是重构版新增的一道门。**

进一步核查发现这道门**实际防护价值接近零**：

- `OPS_PLATFORM_ADMIN_IDS=*` → 任何登录者都是 `admin`，角色分级形同虚设；
- 主站 `idtrust_user` cookie 是客户端可读写的（`getUserFromCookie` 无签名校验），
  但这套独立会话在「主站没身份」时**也无法真正替代主站身份**；
- 内网 IP 命中 IDTrust 白名单时，主站直接 mock 成 `test/99999`，登录这步本来就跳过了。

结论：保留它 = 每天多一次无意义的点击，却没有换来真实的安全边界。

## 二、改动（只改后端一处，前端无需重建）

### `Service/api_server/modules/platform-session.js` 的 `authorize()`

改为**三级回落**，不再硬性 401：

| 顺序 | 条件 | 结果 |
| --- | --- | --- |
| 1 | 有有效 `dfx_platform_session` | 用会话的 `id` + `roleFor(id)`（**点过登录的用户能力不变**） |
| 2 | 无会话，但主站已登录（`getCurrentUser`） | 用主站身份 + `roleFor(主站 id)` |
| 3 | 主站也没身份 | `id='anonymous'`、`role='admin'`，**放行**（与生产「无鉴权」一致） |

实现要点：

```js
// 1) 平台模块会话（保留，点过登录的仍生效）
let id = rows[0]?.subject;
if (isTest && (!localTest || id !== testSubjectPrefix + testRole)) id = null;

let role;
if (id) {
    role = isTest ? testRole : roleFor(id);
} else {
    // 2) 回落主站登录态（与生产口径一致）
    //    延迟 require：auth.js 在模块加载期就引用了本文件，顶层互引会拿到未完成的导出
    let mainUser = null;
    try { mainUser = require('./auth').getCurrentUser(req); } catch (_) { /* auth 未初始化 */ }
    const subject = mainUser && (mainUser.userid || mainUser.name || mainUser.username);
    if (subject) { id = String(subject); role = roleFor(id); }
    else { id = 'anonymous'; role = 'admin'; }   // 3) 主站也无身份：与生产一致放行
}
req.platformActor = { id, role };
```

### 刻意保留的部分

**写操作的 CSRF / 格式防护没有去掉**：

```js
if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
    if (req.platformActor.role === 'viewer') return 403 需要操作员权限;
    if (req.get('sec-fetch-site') === 'cross-site' || !JSON && !multipart && ...) return 403;
}
```

理由：这一层**对正常使用完全无感**（浏览器同源请求天然通过），但能挡住跨站伪造，
是这套代码里**唯一真正起作用的安全改进**。去掉它没有任何收益。

### 没有改的地方

- 前端 `AcgUpgradePage.vue` / `InventoryPanel.vue` 的 401 引导（上一份 changelog 加的）**保留**：
  现在后端不再返回 401，按钮不会出现；未来若配了严格名单（`OPS_PLATFORM_ADMIN_IDS` 填真实工号），
  它仍是正确的兜底。
- `platform_session` 相关的 OAuth 登录入口、表结构、`/api/auth/login?platform_module=1` 全部保留，
  想恢复严格模式只需改回 `authorize` 一处。

## 三、验证

### 3.1 接口层（直连后端）

| 检查 | 改前 | 改后 |
| --- | --- | --- |
| `GET /api/platform-upgrade/overview`（无 cookie） | 401 `PLATFORM_LOGIN_REQUIRED` | **200** |
| `GET /api/platform-upgrade/acg-upgrade/batches`（无 cookie） | 401 | **200** |
| `GET /api/platform-monitor/configuration`（无 cookie） | 401 | **200** |
| `GET /api/platform-products`（无 cookie） | 401 | **200** |
| 带主站 cookie 的 `overview` | — | 200，`role=admin`，`environments=9`(acg) / `56`(hci) |
| `POST .../configuration/sync`（无 Content-Type） | — | **403 请求来源或格式无效**（CSRF 防护仍在） |
| `POST .../configuration/test`（JSON + 同源） | — | **200**，真实业务执行（"已连接 Prometheus"） |
| `/api/platform-products/session` | — | 200 `{actor:{id:"90001",role:"admin"}}` |

### 3.2 走真实网关（80 端口 + `Host: cop.sangfor.com`，即用户浏览器路径）

```bash
GET http://127.0.0.1/test/api/platform-upgrade/overview   → HTTP 200
     code=0, role=admin, environments=9
GET http://127.0.0.1/test/api/platform-upgrade/acg-upgrade/batches → HTTP 200
     {"items":[{"name":"ACG3.2.0_P_aarch64(20261126102..."}]}
GET http://127.0.0.1/test/api/platform-monitor            → HTTP 200
GET http://127.0.0.1/test/                                → HTTP 200

✅ /test/api/platform-upgrade/overview 不再要求登录
✅ /test/api/platform-monitor         不再要求登录
```

### 3.3 服务状态

- `systemctl restart ops-platform-v2-test` → `active`
- 启动日志无 `TypeError` / `ReferenceError` / `Cannot find module` / 循环引用告警
- `node --check` 通过

## 四、安全影响（需要知情）

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 谁能看升级/监控 | 点过登录的人 | **任何能访问该页面的人**（与生产一致） |
| 谁能做写操作 | `operator`/`admin` | 同上（`roleFor` 仍生效；当前 `*` 全员 admin） |
| 跨站伪造写请求 | 被挡 | **仍被挡**（CSRF 层保留） |
| 权限分级 | 名义存在、实际 `*` 已失效 | 不变，仍可通过配置 `OPS_PLATFORM_ADMIN_IDS` 收紧 |

> 若将来需要真正的权限分级：把 `OPS_PLATFORM_ADMIN_IDS=*` 改成真实工号名单，
> 并把 `authorize` 第 3 级回落改成拒绝（一行改动），即可恢复严格模式。

## 五、回滚

```bash
cp -p /root/backups/plan-a-20261201/platform-session.js.orig \
      /root/workspace/ops-platform-v2/Service/api_server/modules/platform-session.js
systemctl restart ops-platform-v2-test
```

## 六、生产环境

**未做任何改动**（全程只读：`cat` / `grep` / `diff` / 只读 SQL）。

## 七、遗留

1. `platform_module_session` 表里那条过期记录可留可清（不影响功能）。
2. 前端三处（升级页 / 监控看板 / 接入清单）各自写了 401 判断，
   现在都不会触发；若要收敛成公共封装属公共资产改动，需单独确认。
3. 「升级中心」独立页面本身是重构新增（生产为环境管理页内的弹窗），
   是否长期保留属产品口径，未改动。
