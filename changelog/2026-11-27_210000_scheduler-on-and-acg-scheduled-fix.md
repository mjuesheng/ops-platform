# 打开测试环境定时任务 + 修掉 ACG 环境被定时巡检静默跳过

- 时间：2026-11-27 21:00
- 范围：仅测试环境（`ops-platform-v2-test`）；生产 `ops-platform-old-18080` 未触碰
- 备份：`/root/backups/opslist-height-20261127_2045/`（CSS+app.html）、
  `/root/backups/enable-scheduler-20261127_2050/`（unit 副本 + pipeline.yaml）、
  `/root/backups/sched-acg-20261127_2055/`（ops.js）

## 一、AI运维列表：表格不再限制底部高度

与详情页同一手法：整条 flex 链路改为按内容撑开，滚动交给外层
`SECTION.main.business-page`，SmartTable 的内联限高样式用 `!important` 覆盖（**未改
`common/smart-table.js`**）。

**只在 `.th-fill` 存在时生效**（即 AI运维 tab 激活），用 `#page-ops:has(#ops-tab-content.th-fill)`
把页面容器也改成按内容撑开，运维总览 / 运维配置两个 tab 不受影响。

实测（HCI，20 行/页，必然超出视口）：

| 指标 | 改后 |
| --- | --- |
| 表格可视高度 / 内容高度 | **1340 / 1340**（不再限高；原来约 435） |
| 页面可滚区间 | 861px（整页滚动） |
| 滚到中部后表头位置 | theadTop=64 == 容器 top=64（**贴顶**） |
| 滚到底部分页条 | 可见 |
| 控制台错误 | 0 |
| 运维总览 tab | `th-fill` 不存在 → 走原规则，未受影响 |
| 详情页（上一轮改的） | 仍 1287/1287 不限高，未受影响 |

`pages.css?v=20261127-opslist1`（app.html 单行改动 + 回读校验）。

## 二、打开定时任务（调度器）

systemd 主 unit 里是 `Environment=OPS_DISABLE_SCHEDULER=1`，`startScheduledTasks()` 见到就
直接 return，连每分钟的检查定时器都不创建——「按环境 cron 跑 AI 巡检」的逻辑正好在里面，
所以手工点能跑、定时永远不跑。

改法：新增 drop-in `/etc/systemd/system/ops-platform-v2-test.service.d/30-enable-scheduler.conf`，
`OPS_DISABLE_SCHEDULER=0`。**不改主 unit**：将来部署脚本整份替换 unit 时 drop-in 仍然生效
（同名环境变量以最后赋值为准，drop-in 在主 unit 之后应用）。实测进程环境已为 `=0`。

同时关掉 `config/pipeline.yaml` 的 `pipeline_sync.enabled`（true → false）：
它是唯一默认开启的定时任务，每天 04:00 会真去 CRH 拉数据，测试环境不需要。

打开后实际会跑的定时任务（逐个核对 yaml）：

| 任务 | 状态 |
| --- | --- |
| 按环境 cron 的 AI 巡检（CSC-Codex） | ✅ 要 |
| 巡检看门狗（查进度 / 死灰复燃） | ✅ 要 |
| 审核批次回收、日志自动清理 | ✅ 无害 |
| 采集 collect | ❌ `enabled: false` |
| 旧巡检 inspect | ❌ `enabled: false` |
| 资源泄漏 resource_leak | ❌ `enabled: false` |
| MySQL 监控 mysql_monitor | ❌ `enabled: false` |
| 流水线同步 pipeline_sync | ❌ 本次改为 `false` |

启动日志确认：`[定时任务] 通用定时任务检查已启动` / `巡检看门狗已启动` / `日志自动清理已启动`，无 ERROR。

## 三、发现并修掉真正的拦路虎：ACG 环境会被静默跳过

打开调度器后核对代码才发现：`runCscCodexScheduledTasks()` 的**维护人与凭据全部取自硬件库**：

```js
const m = maintainerMap[env.cluster_ip] || null;   // 硬件库无 ACG → null → continue
authInfo = await hardwareDb.getClusterAuthInfo(ip); // ACG → password null → continue
```

实测硬件库 `10.103.93.146/fastapi_db.environment` 只有 **HCI 176 / SCP 18，没有 ACG**。
也就是说：即便调度器打开，用户配的 4 个 ACG 环境每天都会在 `if (!m) continue` 处被**静默跳过**
（连日志都没有）——这正是「配了自动巡检但不生效」的另一半原因。

修复（只加 ACG 分支，HCI/SCP 逐字不动）：

1. 环境查询补列：`env_key, platform_product_code, maintainer, env_user, ssh_user, ssh_port,
   acg_username, acg_password, front_password, collect_password`；
2. 维护人回落：`maintainerMap[ip] || env.maintainer || env.env_user`，都取不到时**打日志**再跳过
   （原来静默 continue，是最难查的地方）；
3. 凭据：硬件库有密码 → 沿用原路径（含 `sangfornetwork` 后缀）；
   否则若为 ACG → 新增 `acgCredentialFromEnvRow()`，从 `env_info` 拼三套口令：
   前台 `acg_username/acg_password`（空则退回 `front_password`）、后台 `ssh_user/collect_password`，
   **不加 `sangfornetwork` 后缀**（那是 HCI/SCP 的约定）；缺 SSH 口令返回 null 并打日志跳过。

验证（不真的下发、不消耗 AI）：直接跑补丁后的 SQL + 从 ops.js 里抠出真函数喂真实行：

```
acg-10.103.243.105: 维护人=许昌胜79816  cron=(空→0 3 * * *)
acg-10.103.243.100: 维护人=许昌胜79816  cron=30 02 * * *
acg-10.84.48.10   : 维护人=许昌胜79816  cron=00 03 * * *
acg-10.84.48.15   : 维护人=许昌胜79816  cron=(空→0 3 * * *)

acgCredentialFromEnvRow() →
  productType=ACG 前台=admin/<10 字符> 后台=root/<11 字符> 后缀=false
反向：缺 collect_password → null；空行 → null
```

`node --check` 通过，服务重启后 scheduler 正常启动、`/test/` 与 `/api/envs` 均 200。

## 四、下次真实执行时间

| 环境 | 时间 |
| --- | --- |
| acg-10.103.243.100 | 每天 **02:30** |
| acg-10.84.48.10 | 每天 **03:00** |
| acg-10.103.243.105 | 每天 **03:00**（未单独配 cron，用默认 `0 3 * * *`） |
| acg-10.84.48.15 | 每天 **03:00**（同上） |

## 五、⚠️ 报告回写还差最后一步：codex 需要重启

`COP_BASE` 已经写进执行机的 `/config/.codex/config.toml`，但 `shell_environment_policy`
是 **codex 进程启动时**读取的。实测该机器 codex 进程是 **11-25 09:13** 启动的，
配置是 **11-27 10:04(UTC)=18:04 CST** 写的 → **旧值仍在生效**，今夜的报告仍会被推到生产并 409。

要彻底生效必须重启 codex 子进程（`cs-cloud restart-agent`），代价是**打断该执行机上正在跑的
AI 会话**。检查时发现 20:40 有一个用户手工发起的巡检（id 6272）在 `pending`，所以**本次没有重启**，
等确认后再做。

## 六、涉及文件

| 文件 | 改动 |
| --- | --- |
| `Web_UI/css/pages.css` | AI运维 tab 整条链路改为按内容撑开 + `.smart-table-scroll` 解除限高（限 `.th-fill`） |
| `Web_UI/app.html` | 仅 `pages.css?v` 一行 → `20261127-opslist1` |
| `Service/dfx_platform/ops.js` | 定时巡检：补列、维护人回落、ACG 凭据分支、跳过时打日志 |
| `config/pipeline.yaml` | `pipeline_sync.enabled` true → false |
| `/etc/systemd/system/ops-platform-v2-test.service.d/30-enable-scheduler.conf` | 新增，`OPS_DISABLE_SCHEDULER=0` |

## 七、回滚

```bash
# 关闭定时任务（回到原状态）
rm -f /etc/systemd/system/ops-platform-v2-test.service.d/30-enable-scheduler.conf
systemctl daemon-reload && systemctl restart ops-platform-v2-test

# 代码/配置
cd /root/workspace/ops-platform-v2
cp /root/backups/sched-acg-20261127_2055/ops.js.bak Service/dfx_platform/ops.js
cp /root/backups/enable-scheduler-20261127_2050/pipeline.yaml.bak config/pipeline.yaml
tar -xzf /root/backups/opslist-height-20261127_2045/files.tar.gz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```

## 八、未做

- 没有为验证而临时改 cron 真跑一次（会消耗一次真实 AI 巡检、并因 codex 未重启而留下 409 记录）；
  数据侧已用真函数 + 真数据库验证，链路侧靠今夜 02:30 的首跑确认。
- 没有重启执行机 codex（见第五节）。
