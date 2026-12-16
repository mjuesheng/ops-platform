# 清理泄漏的 agent-browser Chromium（21:04）

- 时间：2026-11-26 21:04
- 范围：测试服 `10.84.48.204` 上的一个孤儿进程树；**未改任何代码、未重启平台服务**
- 存证：`/root/backups/leak-chromium-20261126_2105/`（`before.txt` 现场快照 + `after.txt` 结果 + 插件 `package.json`）

## 清理对象与判定依据

`agent-browser` 插件（`@sxf/agent-browser`）在 **14:32:42** 启动的一套 headless Chromium，
其宿主进程早已退出，`agent-browser-linux-x64` 变成 **PPID=1 孤儿**并一直挂着。

清理前逐项确认"确实没人用"：

| 检查 | 结果 |
| --- | --- |
| 父进程 | `159192` PPID=**1**（孤儿），已跑 23,687s（6.6 小时） |
| 对外服务 | 仅与自己的 Chromium 在 `127.0.0.1:35054 ↔ 39781` 互联，**无任何外部客户端** |
| 页面活动 | `History` / `Cookies` 最后写入 **15:46**（5 小时前无操作） |
| CPU | renderer `159343` 处于 **R 状态**，累计 CPU **83 分钟**，瞬时 16.7~21% —— 停摆后仍在空转 |
| 内存 | 整棵树 23 个进程、RSS 合计 **2,427 MB** |
| 是否有别的实例 | 只有一个 agent-browser，不存在误杀正在用的实例 |
| profile 目录 | `/tmp/agent-browser-chrome-ae393525-9dbf-4adb-a713-d46ad7f709b9`（14:32 创建，临时目录） |

## 执行

```bash
kill -TERM 159192
```

**1 秒内退出，整棵 Chromium 树（含 crashpad、zygote、renderer）连带退出，不需要 KILL。**
14 个进程全部确认消失：`159192 159231 159233 159235 159238 159239 159267 159270 159296 159343 159352 159365 159408 160353`；
`/tmp/agent-browser-chrome-*` 由 chromium 退出时自行清理。

## 结果

| 指标 | 清理前 | 清理后（静置 30s） |
| --- | --- | --- |
| 内存 used | 27,579 MB | **23,481 MB** |
| 内存 free | 8,333 MB | **15,169 MB** |
| available | 36,639 MB | **40,733 MB** |
| load average | 2.43 / 1.77 / 1.45 | **1.82 / 1.71 / 1.46** |
| 平台服务 | active | **active**，未重启 |
| `/test/` | 200 | **200 / 11ms** |
| `/api/envs` | 200 | **200 / 21ms** |

## 顺手排除一个虚警：`MemoryCurrent` 6.4 GB 不是泄漏

清理后 `systemctl show ... -p MemoryCurrent` 显示 6,437 MB，看着像泄漏。拆开 cgroup 记账：

| 项 | 值 | 含义 |
| --- | --- | --- |
| `memory.stat:anon` | **282 MB** | 真实堆内存，30 秒观察 **0 增长** |
| `memory.stat:file` | **5,971 MB** | **页缓存**（读升级包带进来的，可随时回收） |
| `memory.stat:kernel` | 184 MB | 内核对象 |
| `memory.max` | `max` | 无上限，不会被 OOM |

来源清楚：`/var/ops-platform-test/upgrade_pkg/` 里 **20:35:25** 新落盘了一个
`ACG3.2.0_P_aarch64(20261126102254)_upgrade.bin`（5.83 GB），服务读取/校验它时把文件页缓存
记进了自己的 cgroup。**这类内存在系统压力下会被立即回收，不属于泄漏。**

结论：服务 anon 稳定在 282 MB，与 19:30 的 122 MB 差异来自正常运行对象分配，非泄漏。

## 注意到的其它负载（都不是平台服务，未处理）

- `prometheus`（pid 1127）长期 **35% CPU / 20.7 GB RSS**，系统监控组件；
- 21:0x 又出现一个新的 `playwright_chromiumdev_profile-E1cGRN` Chromium 实例（pid 1073495），
  是别的进程刚起的 Playwright，**与本轮清理无关，未动**。

如果以后还出现"跑完不收"的 agent-browser，建议直接按同样口径判定后清理：
`PPID=1` + 无外部连接 + History 长时间不更新 + CPU 仍在涨。
