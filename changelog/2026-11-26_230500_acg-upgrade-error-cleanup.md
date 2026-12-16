# ACG 升级：SSH/架构错误分离、包清理、登录锁号保护与完成判定加固

- 日期：2026-11-26 23:05
- 环境：`10.84.48.204:/root/workspace/ops-platform-v2`（`ops-platform-v2-test`）
- 备份：`/root/backups/ops-platform-v2-20261126_210920`（batches.js）、
  `/root/backups/ops-platform-v2-20261126_211244`（脚本前一版）、
  `/root/backups/ops-platform-v2-20261126_230323`（files.js + 脚本前一版）
- 改动文件（3 个，均在测试服）：
  - `Service/api_server/modules/platform-upgrade/batches.js`
  - `Service/api_server/modules/platform-upgrade/files.js`
  - `scripts/upgrade/acg_console_upgrade.py`

## 一、SSH 连不上不再被报成"未能核实设备架构"

**起因**：批次 `ACG3.2.0_P_aarch64(20261126102254)` 两个目标同时失败、开始=结束同一秒、错误均为
`未能核实设备架构`。实际原因是 `10.84.48.10/.15` 的 22 端口拒连（平台库 `probe_at` 停在 11-25 16:39），
`architecture()` 里 `ssh.execCommand('uname -m')` 拿到非 0 退出码，和"命令跑通但架构认不出"合并成同一句话。

**改动**（`batches.js` 的 `architecture()`）：拆成三种可区分的原因
- SSH 抛异常 → `无法通过 SSH 连接目标环境 <ip>:<port>（<user>）：<原因>。请先确认该环境 SSH 可用再发起升级`
- SSH 退出码非 0 → 同上，并带上 ssh 的 stderr
- 命令跑通但架构认不出 → `未能核实设备架构（uname -m 返回 <原始输出>）`

验证（走真实 `batches.precheck()`，未建批次）：
```
[通过] 10.84.48.10 {"host_arch":"arm","package_arch":"arm"}
[拒绝] 10.103.243.100 409 实机架构与升级包不一致
[拒绝] 200.201.11.200 409 无法通过 SSH 连接目标环境 200.201.11.200:22（root）：ssh 退出码 255...
[拒绝] 200.201.11.235 409 无法通过 SSH 连接目标环境 200.201.11.235:22（root）：ssh 退出码 255...
```

## 二、升级包清理

**起因**：删除下载任务时被 `升级包已登记或关联升级历史，请保留文件` 挡住，17G 包无法清理
（实测 `upgrade_record` 里 ACG 引用为 0，真正挡住的是"已登记"）。

**改动**（`files.js`）：
- `retire()`（升级包列表的删除）**仅对 ACG**：注销登记 + 删除磁盘文件 + 清同名下载任务；
  HCI/SCP 保持原行为（只注销登记、不动文件）。有 pending/running 批次在用该包时拒绝。
- `remove()`（下载任务删除）：不再因"已登记 / 关联升级历史"拒绝——升级历史只按包名留痕，
  不需要文件本体；保留"目录内文件内容已变化"校验以防误删。

**验证**（调真实 `files.retire()`）：
```
清理前 17G / 3 个包  →  清理后 12G / 2 个包
ACG3.1.0_P_x86_64(20261124162028)_upgrade.bin  文件已删、retired=1、下载任务已删
```

## 三、登录失败立即停止，不再把账号试到锁定

**起因**：21:07 一次作业对 `10.84.48.10` 连续重试，日志出现 `用户名或密码错误,还剩下1次机会`，
最后一次触发 `登录失败次数超限，已锁定5分钟`。原逻辑只对验证码错（20004）重试，
对密码错（20006）和已锁定（20003）也继续循环。

**改动**：20006/含"用户名或密码错误"、20003/含"锁定" → 立即抛错并停止，提示核对「XASSOS 密码」。

验证：用故意错误口令跑，第 20 次命中 20006 后立即退出，未再消耗次数。

## 四、升级完成判定加后台版本兜底

**起因**：`3.1.0_P → 3.2.0_P` 升级完成后设备换到新控制台，老 `/xos` 页面可能读取失败；
原代码在 `page.evaluate` 持续异常时静默 `sleep(5)` 重试到 4 小时超时，不留痕迹。
（本轮两台实际都正常走完，但该分支确实会吊死作业，属防御性修复。）

**改动**：
- 等待完成期间每 60 秒用后台账号读一次 `/var/xaasos/version` 的 `buildTime`，
  8 位日期与升级包名目标一致即判定完成——不依赖页面文案，也不受控制台换版影响。
- 页面连续读取失败 60 次（约 5 分钟）→ 明确报错退出，不再静默空转。

## 五、本轮真实升级结果

`10.84.48.10` / `10.84.48.15` 均从 `3.1.0_P` 升级到 `3.2.0_P` 成功：
```
version=3.2.0_P  buildTime=20261126102255  gitBranch=release-acg-3.2.0-p
```
批次状态 `succeeded`，进度 `2/2`（两条均为"从持久执行回执恢复"）。

## 六、发现但未处理（需产品侧确认）

1. **升级到 3.2.0_P 后，环境登记的口令对新控制台无效**：`.10` 的 30991 已换成
   "深信服混合算力平台"，用库里 `acg_password` 登录返回
   `401 用户名或密码不正确！剩余重试次数：2`。老 `/xos` 口令可登录，说明新旧控制台口令不同。
   未继续试探（避免锁号），需确认 3.2.0_P 新控制台的管理员口令来源。
2. **升级包页按钮文案是「停用」，但 ACG 下行为已改为删除文件**，文案与行为不一致。
   文案在 `Web_UI/console-assets/console.js`（打包产物），按仓库红线未擅自重建。
3. 服务端预检 `consoleProbe()` 仍只探 `443` 的 `/xos/_login.html`；若后续版本移除老控制台，
   预检会先失败、新分支跑不到。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
cp -a /root/backups/ops-platform-v2-20261126_210920/batches.js.orig Service/api_server/modules/platform-upgrade/batches.js
cp -a /root/backups/ops-platform-v2-20261126_230323/files.js.orig Service/api_server/modules/platform-upgrade/files.js
cp -a /root/backups/ops-platform-v2-20261126_230323/acg_console_upgrade.py.prev2 scripts/upgrade/acg_console_upgrade.py
systemctl restart ops-platform-v2-test
```
