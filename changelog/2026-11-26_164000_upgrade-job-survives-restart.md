# 升级作业被控制台重启杀掉（EPIPE）——根因与修复

- 时间：2026-11-26 16:40
- 范围：仅测试环境 `10.84.48.204`，服务 `ops-platform-v2-test`
- 生产 `ops-platform-old-18080` 未触碰；仓库代码本次一行未改

## 现象

升级作业（目标 `10.103.243.100`）在 `[步骤 4/7] 上传升级包（6.09 GB）` 到 21% 时，日志末行是一条 Node 崩溃栈：

```
Error: write EPIPE
    at WriteWrap.onWriteComplete (node:internal/stream_base_commons:87:19)
Emitted 'error' event on Socket instance at: ...
Node.js v24.14.1
```

任务记录被置为 `failed`，message = `原执行服务已停止，请核对设备状态与执行日志`，回执 `{"ok": null, "may_have_started": false}`。

## 根因（不是升级脚本的缺陷）

EPIPE 是**症状**，不是原因。真正的原因：**执行器的进程树被 `systemctl restart` 杀掉了**。

证据链：

| 证据 | 值 |
| --- | --- |
| 作业日志最后写入时间 | `2026-11-26 16:11` |
| 服务重启（`systemctl restart`）时间 | `2026-11-26 16:11:00`（`ExecMainStartTimestamp`） |
| 单元 `KillMode` | `control-group`（默认：停服务时杀整个 cgroup） |
| 作业进程 pid（DB `platform_upgrade_target.pid`） | `417164`，属被 kill 的旧 cgroup |
| 回执 | `ok: null` → 进程是被信号打断的，`finally` 没跑完 |

执行器是 `python3 -u scripts/upgrade/acg_console_upgrade.py`（spawn 时 `detached: true`），它自己的子进程还有 Playwright 的 driver（node）和 Chromium。`detached` 只换了进程组，**没换 cgroup** —— 所以 `systemctl restart` 把它们一起 SIGTERM 了。Python 先死，Playwright driver 往已经关闭的管道里写，于是抛出那条 `write EPIPE` 崩溃栈，写进同一个作业日志。

触发本次失败的那次重启是**我在 16:11:00 部署「前端密码」补丁时执行的重启**；更早同一批次还有一次 15:45:00 的重启（并发部署）。

同批次更早的一次尝试（15:45，作业 `97761c30`）失败原因不同：XASSOS 密码当时还是导入遗留的 `v1:iv:tag:ct` 密文，登录连续失败 5 次后账号被锁 5 分钟。

## 修复

新增 drop-in，让停/重启服务只杀主进程，不杀作业进程树：

`/etc/systemd/system/ops-platform-v2-test.service.d/20-killmode-process.conf`

```ini
# 升级作业（ACG 执行器）是 python+Playwright 的独立进程树，跑在服务 cgroup 里。
# 默认 KillMode=control-group 会让 systemctl restart/stop 把它一起杀掉，
# 一次 6GB 上传（约 20 分钟）就这样白跑。改成只杀主进程，让作业跑完并写回执。
[Service]
KillMode=process
```

```bash
systemctl daemon-reload    # 已执行
```

### 为什么后端不需要改

`batches.js::reconcile()` 本来就按 pid 判断孤儿作业：

```js
} else if (ownerStopped(t.worker_id)) {
  if (t.pid) { try { process.kill(Number(t.pid), 0); continue; } catch (e) { if (e.code!=='ESRCH') continue; } }
  ... 标记 failed/uncertain
```

作业活着 → 跳过不动；作业没了 → 标 `原执行服务已停止`。作业最终状态由 python 写的回执恢复（`readReceipt` → `ok` 布尔）。日志接口直接读 `upgrade-jobs/<id>.log` 文件，与进程句柄无关，所以重启后页面仍能看到进度。

## 验证（全部实测）

实验方法：把「作业」放进服务的 cgroup（`echo <pid> > /sys/fs/cgroup/system.slice/ops-platform-v2-test.service/cgroup.procs`），再重启服务。

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 基线（无 drop-in）：cgroup 内的进程 + `systemctl restart` | 进程被杀（复现故障） |
| 2 | 加 drop-in 后：cgroup 内的进程 + `systemctl restart` | restart 退出码 0、耗时 **0s**、进程**存活**、服务 active |
| 3 | 端到端：模拟作业每秒写进度 → 重启服务 | 作业存活，日志 4 → 8 → 11 行继续增长，服务 active |
| 4 | 边界：`systemctl stop` 后再 `start`（残留作业还在） | stop 后 `ActiveState=inactive / SubState=dead`；start 退出码 0、耗时 0s、active、HTTP 200，不被残留进程卡住 |
| 5 | reconcile 正向：`status=running` + **活** pid + 旧 worker → 触发批次详情接口 | 保持 `running`（重启后作业仍跑不会被误判失败） |
| 6 | reconcile 反向：`status=running` + **死** pid + 旧 worker → 同一接口 | 标为 `failed` / `原执行服务已停止，请核对设备状态与执行日志` |

第 5、6 项用临时 `platform_module_session`（subject=`test`）调 `/api/platform-upgrade/acg-upgrade/batches/:id`，**验证后已删除会话**；被改的目标行已逐字段还原（与 `/root/backups/target-row-backup.txt` `diff` 一致）；`cgtest-*` 临时单元已 stop/reset-failed；`/tmp` 临时脚本与日志已删。

## 行为变化（需要知道）

- `systemctl stop/restart ops-platform-v2-test` **不再杀掉**服务拉起的子进程。运行中的升级作业会继续跑完并写回执。
- 反过来说，`systemctl stop` 之后残留的作业进程也不会被清理；本平台里唯一长命子进程就是升级执行器，其余（ssh、init 脚本）都是秒级。
- 作业在重启期间无法从页面「取消」（新进程没有旧的 `processes` 句柄，会落到 `uncertain` + 人工核对），需要停就在设备上处理。

## 回滚

```bash
rm -f /etc/systemd/system/ops-platform-v2-test.service.d/20-killmode-process.conf
systemctl daemon-reload
systemctl restart ops-platform-v2-test
```

## 尚未解决

1. **设备侧残留**：本次 6.09 GB 包只上传到约 21% 就中断，`10.103.243.100` 控制台的「系统升级」里可能留下未完成的上传记录，重试前请在该页面取消/清理旧上传。
2. **上传不能续传**：中断后重跑从 0 开始（脚本用 `set_input_files` 交给前端上传，无分片续传能力）。
3. **ACG 账号锁定**：15:45 那次连续登录失败触发「已锁定5分钟」，多人并发跑同一环境时容易撞上。
4. 若作业是被**手动 kill**（不是重启）中断的，日志里仍会看到那条 Playwright driver 的 `write EPIPE` 崩溃栈 —— 属噪音，不影响判定（reconcile 会按 pid/回执处理）。
