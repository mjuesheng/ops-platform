# 2026-12-01 升级包页面 401：补上「登录升级中心」入口

## 一、现象

用户反馈：**升级包页面显示「请求失败（HTTP 401）」**。

## 二、根因

### 2.1 401 本身是设计如此，不是故障

升级中心与监控中心是**平台级模块**，它们的接口（`/api/platform-upgrade`、`/api/platform-monitor`）
在 `server.js:226-227` 挂了 `platformSession.authorize` 中间件，用的是**独立会话**
（cookie `dfx_platform_session`，存在 `platform_module_session` 表，**24 小时过期**）。

它和主站登录（`idtrust_user` cookie）是两套东西——主站登录着，不代表升级中心也登录着。

查库确认：

| 表 | 状态 |
| --- | --- |
| `platform_module_session` | 1 条，**已过期**（`alive=0`） |
| `platform_oauth_state` | 0 条 |

即：**很久以前登录过一次，之后会话过期了，没人重新登录。**

### 2.2 真正的缺陷：ACG 升级页不会引导登录

同一个 `401 + PLATFORM_LOGIN_REQUIRED`，三个页面的反应不一样：

| 页面 | 401 时的表现 | 判定 |
| --- | --- | --- |
| HCI/SCP 升级页（`UpgradePage.vue`） | 显示「**登录升级中心**」按钮 | ✅ 正确 |
| 监控看板（`MonitoringCenter.vue`） | 显示「**登录监控中心**」按钮 | ✅ 正确 |
| **ACG 升级页（`AcgUpgradePage.vue`）** | 只显示「请求失败（HTTP 401）」 | ❌ **缺引导** |
| **监控接入清单（`InventoryPanel.vue`）** | 只显示后端原话，无登录入口 | ❌ **缺引导** |

`AcgUpgradePage.vue` 是 11-25 单独做的（ACG 专属），当时照抄了请求封装却**漏了 401 分支**：

```js
// 改前
if (!response.ok || json.code !== 0) throw new Error(json.msg || `请求失败（HTTP ${response.status}）`);
```

即：不认 401、不带 `status`、还优先读 `json.msg`（后端给的是 `json.error`，所以只能落到兜底文案）。

## 三、修法

### 3.1 `frontend/src/modules/upgrades/AcgUpgradePage.vue`

在**统一出口** `api()` 里识别 401（一处改动覆盖全部请求，不用逐个 catch 改）：

```js
const needsLogin = ref(false);

async function api<T>(path, method = 'GET', body?): Promise<T> {
  const response = await fetch('/api/platform-upgrade' + path, { ... });
  const json = await response.json().catch(() => ({}) as ...);
  if (!response.ok || json.code !== 0) {
    if (response.status === 401) needsLogin.value = true;
    throw Object.assign(
      new Error(json.error || json.msg || `请求失败（HTTP ${response.status}）`),
      { status: response.status },
    );
  }
  needsLogin.value = false;
  return json.data as T;
}

function signIn() {
  const auth = window.PlatformProduct?.authenticate;
  if (typeof auth !== 'function') { errorText.value = '当前环境未提供登录入口，请刷新页面后重试'; return; }
  Promise.resolve(auth()).catch((error) => { errorText.value = apiMessage(error); });
}
```

模板首屏加登录区（未登录时**不再**显示那句原始报错）：

```html
<div v-if="needsLogin" class="acg-login" role="alert">
  <p class="acg-error">升级中心需要单独登录（与主站登录不是同一个会话，24 小时后会过期）。</p>
  <NButton type="primary" @click="signIn">登录升级中心</NButton>
</div>
<p v-else-if="errorText" class="acg-error" role="alert">{{ errorText }}</p>
```

顺手修了一处**日志噪音**：`poll()` 每 2 秒跑一次，未登录时会不停打 401。
现在 401 后直接短路，不再轮询。

### 3.2 `frontend/src/modules/monitoring/InventoryPanel.vue`

同样加 `needsLogin` + `signIn`，并在 warning 提示旁给「登录监控中心」按钮（与 `MonitoringCenter` 一致）。

## 四、验证

### 4.1 静态

- 两个组件用 `@vue/compiler-sfc` 实际编译：**script ✅ template ✅**（`parse` 无错、`compileScript` 与 `compileTemplate` 均通过）。
- 括号配平：AcgUpgradePage `{}` 171/171 `()` 391/391 `[]` 25/25；InventoryPanel `{}` 20/20 `()` 39/39。

### 4.2 重建产物

按仓库红线（重建 `console-assets` 等于替换所有控制台页面），**已取得用户明确授权**后执行：

| 项 | 值 |
| --- | --- |
| 备份 | `/root/backups/console-assets-20261201_175602/`（console.js / console.css / app.html） |
| 构建 | `vite build` → 5210 modules，12.64s，退出码 0 |
| console.js | 1,380,504 → **1,381,725** bytes（+1.2KB） |
| console.css | 36,863 → **37,092** bytes |
| 语法校验 | `node --check console.js` 通过 |
| 版本号 | `?v=20261201-fix401`（逐行 sed，未整份覆盖 app.html） |
| 锚点校验 | `scripts/check_webui_anchors.sh --quiet` → **exit=0** |
| 冒烟 | `/test/` 200、`console-assets/console.js` 200、公网 `/test/` 200 |

### 4.3 浏览器实测（agent-browser）

由于测试环境前端固定按 `/test` 前缀发请求，**直连 18091** 时 `/test/api/*` 会落到静态回退返回 HTML（既有现象，非本次缺陷），
所以改用「注入 401 响应」验证 UI 反应：

**ACG 升级页（升级包页签）**：

```json
{ "hasLoginBox": true, "loginBtnText": "登录升级中心",
  "hint": "升级中心需要单独登录（与主站登录不是同一个会话，24 小时后会过期）。",
  "stillShowsRawError": false }
```

切到「升级包」页签后仍然保持登录引导 ✅（截图 `fix401-proof.png`）

**监控接入清单**：

```json
{ "hasLoginBtn": true, "alertText": "请通过原平台 IDTrust 登录以使用此功能 登录监控中心" }
```

### 4.4 登录链路可用性（curl 实测）

```bash
curl -H 'Host: cop.sangfor.com' 'http://127.0.0.1:18091/api/auth/login?platform_module=1'
→ HTTP 200
{ "success": true,
  "authorizeUrl": "https://idtrust.atrust.sangfor.com/oauth2/authorize?...
                   redirect_uri=http%3A%2F%2Fcop.sangfor.com%2Ftest%2Foauth%2Fcallback&..." }
```

`redirect_uri` 与 `config/idtrust.yaml` 的配置一致；网关会传 `X-Forwarded-Proto` / `X-Forwarded-Host`，
经网关访问时能生成 `http://cop.sangfor.com/test/oauth/callback`。

## 五、用户当前可选的两条路

1. **直接用**：在升级页（ACG 或 HCI 均可）点「**登录升级中心**」→ 走 IDTrust 登录 → 回到原页面。
2. **临时绕过**：顶部切到 HCI → 进「环境升级」→ 点登录 → 成功后切回 ACG。

> 注意：会话 **24 小时**过期一次，过期后需要重新点一次登录。这是设计如此
> （平台模块与主站登录分离，避免主站登出影响运维模块的授权粒度）。

## 六、回滚

```bash
# 只回滚打包产物与版本号
BK=/root/backups/console-assets-20261201_175602
cp -p $BK/console.js $BK/console.css /root/workspace/ops-platform-v2/Web_UI/console-assets/
cp -p $BK/app.html.bak /root/workspace/ops-platform-v2/Web_UI/app.html

# 回滚源码
cp -p /root/backups/fix401-20261201/AcgUpgradePage.vue.orig \
      /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/AcgUpgradePage.vue
cp -p /root/backups/fix401-20261201/InventoryPanel.vue.orig \
      /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/InventoryPanel.vue
```

## 七、生产环境

**未做任何改动**。本次只动测试环境 `/root/workspace/ops-platform-v2`。

## 八、遗留 / 需产品决策

1. **会话时长**：`platform_module_session` 固定 24 小时（`platform-session.js` 的 `lifetime`）。
   若运维侧希望「一次登录用一周」，需要单独评估（涉及安全口径，未擅自改动）。
2. **同源 401 处理不统一**：目前三个页面各写了一遍 401 判断。若要根治，应抽一个
   「平台模块请求」公共封装（带 401 → 登录引导），但那属于公共资产改动，需要单独确认。
3. **`Web_UI/pages/settings.js`** 里也调 `/api/platform-monitor/configuration`，已有 401 处理
   （grep 命中 2 处），本次未动。
