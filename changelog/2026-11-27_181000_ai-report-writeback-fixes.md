# AI 运维报告回写链路修复：回放历史报告 + 两个 NULL bug + COP_BASE 注入

- 时间：2026-11-27 18:10
- 范围：仅测试环境 `10.84.48.204:/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test`）
- 未触碰：生产 `ops-platform-old-18080`；**未开启调度器**（等用户确认）
- 备份：`/root/backups/report-replay-20261127_1725/`（6267 行数据 + 回放前字段快照）、
  `/root/backups/report-bugs-fix-20261127_1800/`（4 个文件 + `md5-before.txt`）
- 规范：已写入 `_ops-refactor/DFX运维平台_环境信息.md` 的 **5.23（测试↔生产切换检查单）** 与 **5.24**

## 一、A：回放执行机上的真实报告（已完成）

`task_20261126190534_fbf3ef2a`（id 6267）执行机跑完、报告落盘 187 KB，但被推到生产 → 409 未入库，
测试库该行停在 `failed`、`raw_report` 为空。

- 从执行机 `10.103.93.186:/config/data/ops/results/acg-10.103.243.100/20261126_190853/report_data_20261126_190853.json`
  取回载荷（base64 传输，校验 `task_id` 一致后 POST）。
- `POST /test/api/reports/json` → **200**，`item_count=28`。
- 结果：`env_status=failed → ready`、`report_time=2026-11-26 19:09`、`raw_report` 115,814 字符、
  `testclaw_anomalies` 28 条、`report_protocol_version=v2`。

## 二、两个真 bug（红/绿验证）

### bug1：报告回写把 `init_prompt` 冲成 NULL

`report_ingest.js` 的 UPDATE 写 `init_prompt = ?`，而报告不带 `description`/`source` 时入参为 null
（外部推送、legacy 客户端、手工回放都这样）→ 原提示词被 NULL 覆盖。

修复：`init_prompt = COALESCE(?, init_prompt)`；`env_name = COALESCE(?, env_name)` 同理。

红/绿实测（建临时任务 → 推不带提示词的报告 → 看 init_prompt）：

| | 结果 |
| --- | --- |
| 改动前 | `init_prompt = <NULL>` → **FAIL** |
| 改动后 | `init_prompt = MARKER_KEEP_ME_20261127` → **PASS** |

### bug2：列表过滤 NULL 不安全，记录在列表里隐形

`testclaw.js` 两处（列表、筛选选项）的调试任务过滤：

```sql
AND NOT (t.env_name LIKE 'probe%' OR t.env_name IN ('t','unknown') OR t.init_prompt LIKE 'probe%')
```

`init_prompt IS NULL` 时 `NULL LIKE 'probe%'` 为 NULL → `OR` 链为 NULL → `NOT(NULL)` 仍为 NULL
→ 整行被 WHERE 吞掉。纯 SQL 验证：`NOT (0 OR 0 OR NULL)` 结果为 NULL，加 `COALESCE` 才为 1。

修复：`COALESCE(t.env_name,'')` / `COALESCE(t.init_prompt,'')`。

效果：acg 列表 `total` 由 **4 → 5**，回放后的 6267 正常显示（28 条异常、待确认 11）。

> 这一条很可能是用户最早反馈“执行完成后数据不回写到表格”的另一半原因：
> 任何 `init_prompt` 为空的记录，在列表里都是隐形的。

## 三、B：COP_BASE 注入（根因修复）

技能 `ops-report/scripts/push_to_dfx.py` 的地址只有一处来源：

```python
DFX_API_URL = os.environ.get("COP_BASE", "http://cop.sangfor.com") + "/api/reports/json"
```

执行机上没有 `COP_BASE` → 永远落回生产根地址；脚本也没有 `--url` 参数，AI 无法临时指定。
2026-11-26 21:30 那次只改了“给 AI 的提示词”，等于**信封上写新地址、信里寄到旧地址**。

实现：新增**部署级平台固定变量** `platform_env`，与模板/个人凭据解耦：

- `config/knowledge_inject.yaml`：
  ```yaml
  platform_env:
    COP_BASE: 'http://cop.sangfor.com/test'
  ```
- `knowledge_inject.js`：新增 `platformEnvEntries(c, required)`，在 `inject()` 与 `status()` 解析完
  模板变量后追加；模板已声明的同名变量以模板为准；变量名非法/空值跳过。
  注意追加位置在 `good` 之前 —— 否则“模板凭据一个都没配”时它也不落地。

验证：

| 检查 | 结果 |
| --- | --- |
| 注入结果逐条 | `COP_BASE ok=true = http://cop.sangfor.com/test` |
| 执行机 `/config/.codex/config.toml` | 第 31 行 `COP_BASE = "http://cop.sangfor.com/test"` |
| TOML 解析（`tomli`） | `TOML OK，变量数 = 7` |
| 技能脚本逻辑 | 未设 → `http://cop.sangfor.com/api/reports/json`；设了 → `.../test/api/reports/json` |

⚠️ **生效需要重启 codex 子进程**：`shell_environment_policy` 在 codex 启动时读取，
本次注入用 `restart=false`（不打断用户会话），所以**已有会话仍用旧值**，新会话自动带。
要立刻对现有会话生效：`cs-cloud restart-agent`（会中断正在跑的 AI 会话）—— 未擅自执行。

## 四、单元测试

改动涉及 3 个后端文件，跑相关套件并与“还原备份”的结果对照：

```
改动前  Tests: 18 failed, 75 passed, 93 total
改动后  Tests: 18 failed, 75 passed, 93 total   ← 完全一致
```

18 个失败是既有问题（测试文件被脱敏成 `<REDACTED>`、详情页口径测试的夹具问题），
与本次改动无关。`node --check` 三个文件全部通过。

> 过程记录：第一次写 UPDATE 注释时用了反引号，落在 SQL 模板字符串里把 template literal 截断，
> `node --check` 立即报错并已修正（注释里不再出现反引号）。

## 五、涉及文件

| 文件 | 改动 |
| --- | --- |
| `Service/dfx_platform/report_ingest.js` | `init_prompt` / `env_name` 改 `COALESCE` |
| `Service/dfx_platform/testclaw.js` | 两处调试任务过滤改 `COALESCE`（NULL 安全） |
| `Service/dfx_platform/knowledge_inject.js` | 新增 `platformEnvEntries()` + `DEFAULTS.platform_env` |
| `config/knowledge_inject.yaml` | 新增 `platform_env.COP_BASE` |
| `_ops-refactor/DFX运维平台_环境信息.md` | 新增 5.23（切换检查单）、5.23.1（调度器）、5.24（本组 bug） |

## 六、回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/report-bugs-fix-20261127_1800/files.tar.gz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```

6267 行回滚（恢复成回放前的 failed 状态）：
```bash
mysql dfx_ops_console < /root/backups/report-replay-20261127_1725/row-6267-before.sql
mysql dfx_ops_console -e "DELETE FROM testclaw_anomalies WHERE result_id='task_20261126190534_fbf3ef2a';"
```
执行机侧撤销 COP_BASE：把 `platform_env` 置空后重新注入（会重写托管块）。

## 七、未做 / 待确认

1. **调度器仍关闭**（`OPS_DISABLE_SCHEDULER=1`），自动巡检不会按 cron 执行 —— 等用户确认是否开启，
   开启前需同时关掉 `pipeline_sync`（每天 04:00 会拉真 CRH）。
2. `6263`–`6266` 四次执行机没有产出报告载荷（AI 在出报告前中断），**无法回放**，只能重跑。
3. 该执行机 `COLLECT_TOKEN`、`GITLAB_TOKEN_MQ_CODE_SANGFOR_COM` 仍是 `NO_BINDING`。
4. 测试服根目录存在 2026-11-25 14:46 遗留的 `/Service`、`/Web_UI` 副本（疑似当时 `tar -C /` 误解包），
   与任何服务无关、无 systemd 引用；**未擅自删除**，仅记录。
