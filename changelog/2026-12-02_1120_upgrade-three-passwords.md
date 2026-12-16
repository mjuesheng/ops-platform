# 2026-12-02 升级登录口令按版本分流（三个密码各司其职）

## 一、背景

3.2.0_P 设备升级报错：

```
30991 控制台登录失败（30 秒内未离开登录页），请检查管理员账号密码
```

排查确认：**三个口令被混成一个用**，导致 3.2.0_P 设备拿旧控制台的口令去登新控制台。

## 二、三个口令的分工（本次按此拆分）

| # | 口令 | 用途 | 来源 |
| --- | --- | --- | --- |
| 1 | **后台 SSH 口令** | SSH 到设备读 `/var/xaasos/version`，只用于版本判定 | 脚本常量 `BACKEND_SSH_PASSWORD`（`Sangfor@123`） |
| 2 | **旧版 /xos 控制台口令** | 3.2.0_**P 之前**的升级入口 `https://<ip>/xos/`（带验证码） | `env_info.acg_password` |
| 3 | **新版 30991 控制台口令** | 3.2.0_**P 起**的升级入口 `https://<ip>:30991`（无验证码） | **升级表单里填的密码** |

> 关键：设备上**两个入口同时存在**（`/xos/` 和 `30991` 都还在）。走哪个由设备版本决定，口令随之不同。

## 三、根因

`batches.js` 把三个口令当成一条回落链：

```js
const acgPassword = password || acgRow?.acg_password || acgRow?.collect_password || '';
```

而脚本的两条流程（`/xos` 与 30991）**共用同一个 `cfg["password"]`**。

于是 3.2.0_P 设备会拿 `acg_password`（旧 /xos 口令）去登 30991 → 必然 401。

现场证据（10.103.243.100）：

| 口令 | 对 30991 的结果 |
| --- | --- |
| `acg_password`（旧 /xos 口令 `Belscp@123`） | **401 用户名或密码不正确** |
| `collect_password`（后台 SSH 口令） | 401 |
| **30991 实际口令**（设备 Secret `acg-console-admin`） | **200 登录成功** |

补充：`env_info.product_version` 里该环境登记 `3.1.0_P`，设备实际 `3.2.0_P` ——
**数据库版本号不可信**，必须实时读设备。

## 四、改动

### 4.1 `Service/api_server/modules/platform-upgrade/batches.js`

分开取两个控制台口令，不再互相回落：

```js
// 三个口令分工不同，不能互相回落（由脚本按设备实际版本选用）：
//   collect_password：后台 SSH 口令，脚本用它读 /var/xaasos/version
//   acg_password    ：3.2.0_P 之前 /xos 控制台的登录口令
//   表单 password    ：3.2.0_P 起 30991 平台控制台的管理员口令
const newConsolePassword=password || '';
const legacyConsolePassword=acgRow?.acg_password || '';
if(!newConsolePassword && !legacyConsolePassword) fail(409,'该环境未登记 ACG 控制台登录密码，请在升级表单填写平台控制台管理员密码');
```

`supervisedAcg` 通过 stdin 把两个口令一起交给脚本：

```js
child.stdin.end(JSON.stringify({password,legacy_password:legacyPassword})+'\n');
```

### 4.2 `scripts/upgrade/acg_console_upgrade.py`

接收两个口令，按 `use_new`（版本判定结果）选用：

```python
password = request.get("password", "") or ""          # 30991 用
legacy_password = request.get("legacy_password", "") or ""   # /xos 用

if use_new:
    if not password:
        raise RuntimeError(
            "3.2.0_P 及以上版本的升级入口是 30991 平台控制台，"
            "请在升级表单填写该控制台的管理员密码"
            "（环境登记里的密码属于旧版 /xos 控制台，对新控制台无效）"
        )
    console_password = password          # 新版只认表单口令
elif password:
    console_password = password          # 旧版：表单优先
else:
    console_password = legacy_password   # 旧版：回落到登记口令
```

登录失败提示也改为指向表单：

```
30991 平台控制台登录失败（30 秒内未离开登录页）：请核对升级表单里填写的管理员密码是否正确
（该密码是 30991 控制台的口令，不是环境登记里的旧版 /xos 口令）
```

### 4.3 `frontend/src/modules/upgrades/UpgradePage.vue`（源码已改，**产物待重建**）

```
设备确认密码  →  ACG 控制台密码（3.2.0 及以上版本必填）
```

## 五、验证（三个场景，用演练模式实跑）

> 演练模式 = 只登录 + 打开升级页，不上传、不升级。

### 场景 A：填正确的新版口令 `Admin@123` → 成功

```
后台版本（/var/xaasos/version）: 3.2.0_P
版本 3.2.0_P 不低于 3.2.0_P，走 30991 平台控制台升级流程
[步骤 1/6] 打开 30991 登录页 https://10.103.243.100:30991 ...
   登录成功: https://10.103.243.100:30991/#/overview
[步骤 2/6] 进入 系统管理 → 系统升级 ...
   已进入系统升级页: .../#/system-management/upgrade/system
[步骤 3/6] 点击「导入升级包」... 导入弹窗已打开
演练通过：已登录并打开 30991 控制台的系统升级导入页
```

目标状态：`succeeded`（10 秒内）

### 场景 B：不填表单口令 → 立刻明确报错（不再空试 30 秒）

```
failed（5 秒内）
执行失败：... 3.2.0_P 及以上版本的升级入口是 30991 平台控制台，
请在升级表单填写该控制台的管理员密码（环境登记里的密码属于旧版 /xos 控制台，对新控制台无效）
```

### 场景 C：对照组 —— 表单填旧版 /xos 口令 `Belscp@123` → 登录失败

```
[步骤 1/6] 打开 30991 登录页 ...
30991 平台控制台登录失败（30 秒内未离开登录页）...
```

**这条证明「确实用的是表单口令」**：填旧口令就会失败，没有偷偷回落到数据库。

### 静态校验

| 项 | 结果 |
| --- | --- |
| `batches.js` `node --check` | PASS（本地 + 服务器） |
| `acg_console_upgrade.py` `py_compile` | PASS（本地 + 服务器） |
| 旧统一回落已移除 | grep = 0 ✅ |

## 六、测试数据清理

| 项 | 处理 |
| --- | --- |
| 演练批次 `pwdA-*` / `pwdB-*` / `pwdC-*`（3 条） | 已删除（含 target 行与作业日志） |
| 设备上的升级批次 | **未产生**（演练模式不上传、不升级） |

## 七、回滚

```bash
BK=/root/backups/fix-3passwords-20261202
cp -p $BK/Service__api_server__modules__platform-upgrade__batches.js.bak \
      /root/workspace/ops-platform-v2/Service/api_server/modules/platform-upgrade/batches.js
cp -p $BK/scripts__upgrade__acg_console_upgrade.py.bak \
      /root/workspace/ops-platform-v2/scripts/upgrade/acg_console_upgrade.py
systemctl restart ops-platform-v2-test
```

## 八、生产环境

**未做任何改动**（只读检查）。

## 九、还需用户决定

1. **前端产物待重建**：文案改动在源码里，`console-assets` 里仍是「设备确认密码」。重建后才对用户可见。
2. **各环境口令是否补齐**：现在 9 个 ACG 环境都登记了旧 /xos 口令，但 3.2.0_P 及以上的
   （`200.201.11.203`、`200.201.11.137`、`10.103.243.119`，以及实际已是 3.2.0_P 但库里记 3.1.0_P 的
   `10.103.243.100`）**每次升级都需要人工填 30991 口令**。
   是否要在 `env_info` 里加一列专门存新版控制台口令，属产品决策，本次未做。
3. **后台 SSH 口令仍硬编码**在脚本里（`BACKEND_SSH_PASSWORD`），属既有技术债，本次未动。
