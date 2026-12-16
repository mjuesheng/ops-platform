# 2026-11-26 12:50 脱敏残留导致脚本失效 + 产品参数未校验（P0）

## 一、问题

### P0-A 脱敏残留落在可执行文本里（3 个脚本 + 1 处配置默认值）

11-26 11:14 左右执行过一次针对源码树的脱敏操作（`/root/backups/masked-addr-20261126-111435/`），
把口令后缀、IP、部分 token 替换成字面量 `<REDACTED>`。其中 5 处落在**可执行位置**，
`bash -n` / `ast.parse` 都能通过（语法合法），因此不会在启动时报错，只会**静默用错口令**：

| 文件 | 脱敏后的样子 | 后果 |
| --- | --- | --- |
| `scripts/mount_upgrade_pkg.sh:19` | `grep "password:"<REDACTED>"$CONFIG_FILE"` | 变成从名为 `REDACTED` 的文件做输入重定向，解析出的口令为空，`mount.cifs` 认证失败 |
| `scripts/inspection/host_reboot_check.sh:25` | `SSH_PASSWORD="${PASSWORD}<REDACTED>"` | 口令尾部变成 `REDACTED`，巡检项恒报"SSH连接失败" |
| `scripts/upgrade/hci_auto_upgrade.py:115` | `password = CONFIG["password"] + "<REDACTED>"` | HCI 升级前置 SSH 认证失败，跳过检查的命令不执行 |
| `config/index.js:570-572` | `password_suffix: '<REDACTED>'` | yaml 缺键时拼错口令（当前被 `products.yaml` 覆盖，未暴露） |
| `config/index.js:1564/1597` | `auth_token_env: '<REDACTED>'` | yaml 缺键时去读名为 `<REDACTED>` 的环境变量 |

### P0-B 地址里的产品参数未校验，非法值会让整站接口 400

`Web_UI/common/platform-product.js` 只把 `all` 折叠成 `hci`，其它任意值原样保留并被塞进
`x-platform-product` 头；服务端 `platform-products.js` 对非法值返回 400，且该中间件挂在
`/api` 上，于是**带一个拼错或历史链接的 `platform_product` 参数，页面所有接口都 400**，
表现为白页 + 控制台一片 400。

实测（修复前）：

```
header=foo -> HTTP 400 {"error":"无效的产品范围"}    # 前端会把 foo 原样发出去
```

## 二、改动

### 1. `scripts/mount_upgrade_pkg.sh`

恢复第 19 行的 grep 语法：`grep "password:" "$CONFIG_FILE"`。

### 2. `scripts/inspection/host_reboot_check.sh`

口令后缀不再硬编码：优先环境变量 `HCI_SSH_PASSWORD_SUFFIX`，其次读
`config/products.yaml` 中产品共用的 `password_suffix`（从脚本自身路径推导仓库根），
两者都取不到时按无后缀执行（不做静默拼接）。

### 3. `scripts/upgrade/hci_auto_upgrade.py`

新增 `_password_suffix()`（同上优先级），`step_ssh_command()` 用它拼接 root 口令；
`CONFIG["password"]` 的兜底默认值由 `"<REDACTED>4"` 改为 `""` —— 平台每次都会注入
`HCI_UPGRADE_PASSWORD`（`upgrade.js` 的 `spawnUpgradeScript`），该默认值在真实链路里是死代码，
去掉后不再内置口令字面量。

### 4. `config/index.js`

3 处 `password_suffix: '<REDACTED>'` → `''`：消费方 `ops.js:4175` 是
`productsConfig[product].password_suffix || 'sangfornetwork'`，改成空串后**回落到既有兜底**，
与生产行为一致（原先 `<REDACTED>` 是真值，会拼出一个错误后缀）。
2 处 `auth_token_env: '<REDACTED>'` → `''`：消费方都以假值判断"未配置"，语义不变。

### 5. `Web_UI/common/platform-product.js`

`platform_product` 只接受产品目录里的编码（`hci`/`scp`/`acg`，与
`Service/api_server/modules/product-codes.js` 一致）；`all`、拼错的值、其它任意字符串
一律回落到 `hci`，并用 `history.replaceState` 把地址栏改正，避免非法值被塞进请求头。
未带参数时不改写地址栏（保持干净 URL）。

> 需求口径依据：`_ops-refactor/环境隔离需求.md:25` 与 `_ops-refactor/DFX运维平台_环境信息.md:111`
> 均为"产品选择器不提供'全部产品'，默认进入 HCI；业务请求必须带具体产品"。
> 代码库内 `docs/platform-integration.md` 原写"默认打开全部产品"，属过期表述，本次一并修正。

### 6. `docs/platform-integration.md`

第 3 行改为"不提供全部产品、默认 HCI、非法 `platform_product` 自动回落并改写地址栏"；
第 43 行把"缺少可靠依据的历史记录仍可在'全部产品'查看"改为
"归属为空的历史记录不出现在任何产品列表，需管理员在环境归属中指定后恢复可见"。

## 三、影响面

- 脚本与配置：仅测试服自身的升级/巡检/挂载链路；生产 `ops-platform` 未改动。
- 前端：只改 `Web_UI/common/platform-product.js`（普通静态脚本），**未重建
  `Web_UI/console-assets/`**。该文件响应头为 `Cache-Control: no-cache, no-store`，
  因此无需 bump `app.html` 里的 `?v=`（未改 app.html）。
- 产品隔离语义未变：`hci`/`scp`/`acg` 三个取值与缺省回落行为保持原样，仅多做了合法性收口。

## 四、验证

### P0-A

- `bash -n` / `ast.parse` 通过。
- `mount_upgrade_pkg.sh`：直接执行第 19 行，解析结果与 `config/upgrade.yaml` 原值一致；
  空跑一次脚本 → 输出"挂载成功"（说明口令正确，修复前会因空口令失败）。
  **注意：空跑真的把 CIFS 挂到了 `/var/ops-platform-test/upgrade_pkg`，随后已 `umount` 还原**，
  目录恢复为本地目录且两个真实升级包文件完好（未做任何写入）。
- `host_reboot_check.sh`：用假 `sshpass` 拦截实际口令，验证长度 = 传入(5) + 后缀(14) = 19、
  尾部即产品后缀、前缀完整保留；`HCI_SSH_PASSWORD_SUFFIX=XYZ` 时长度 8，覆盖生效。
- `hci_auto_upgrade.py`：AST 抽取 `_password_suffix()` 执行，读到长度 14；环境变量覆盖生效。
- `config/index.js`：重启后 `loadProductsConfig()` 五个产品的 `password_suffix` 长度均为 14
  （来自 `products.yaml`），空默认值未破坏解析。
- 可执行文本中已无 `<REDACTED>` 残留（保留 `send_mail.py` 的 smtp 兜底默认值、
  `batch_edit_pipeline.py` 的注释行，均不影响运行，属后续单独收敛项）。

### P0-B

- 新增 `vm` 沙箱用例 15 项：修复后全 PASS；原文件对照 6 项 FAIL
  （其中"业务请求头 = 清洗后的 hci"在原文件上实际发出 `foo`）。
- 线上文件已生效（`curl /common/platform-product.js` 可见 `KNOWN_PRODUCTS`）。
- 服务端口径未变：`hci`→56、`scp`→14、`acg`→9、`all`→79、`foo`→400。
- 现状数据：`env_info` 79 条全部有归属，`platform_product_code IS NULL` 为 **0 条**；
  hci 视图 56 条中空归属 0 条 → "归属为空数据不可见"当前是潜在风险而非现存问题。

## 五、遗留（需另行决策，不在本次范围）

1. `frontend/src/app/OwnershipDialog.vue` 实现了"环境产品归属"弹窗（调 `/assignments`），
   但**没有任何组件 import 它**，属于死代码；补齐入口需要改 `frontend/src/` 并重建
   `console-assets/console.js`，按仓库约定需单独确认后再做。
2. `scripts/send_mail.py:105` 的 `smtp_password` 兜底默认值仍是 `<REDACTED>`，当前被
   `config/mail.yaml` 覆盖，属死路径；建议后续改为空串 + 显式报错。
3. `Service/dfx_platform/ops.js:4175` 仍保留 `|| 'sangfornetwork'` 兜底字面量（脱敏未覆盖），
   本次刻意不改，避免与生产同文件产生新分叉。

## 六、回滚

```bash
BK=/root/backups/p0fix-20261126_124427
cp -a $BK/src.tgz /tmp/rollback.tgz && tar xzf /tmp/rollback.tgz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```

单文件回滚：`*.p0bak` 为本次上传前的原文件（已在验证后清理，如需回滚请用上面的 tar）。
