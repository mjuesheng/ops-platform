# 2026-11-26 21:30 修复 AI 巡检报告推错环境（409 TASK_NOT_FOUND / 列表无数据回读）

## 一、现象

用户反馈三连：

1. 邮件发送因 SMTP 连接被重置未获成功回执
2. DFX 平台返回 HTTP 409 TASK_NOT_FOUND，报告未入库
3. DFX 看板链接暂不可用；环境运维列表的数据回读有问题

## 二、根因（已用生产日志 + 双库对照证实）

### 2.1 报告推错了环境（问题 2、3 的根因）

生产服务 `ops-platform-old-18080` 日志（`cop.sangfor.com` 根路径）：

```
20:25:22 [ERROR] [10.103.93.186] POST /reports/json "acg-10.103.243.100 ..." → 409 (17ms)
20:27:27 ... → 409    20:35:35 ... → 409    20:37:05 ... → 409    20:39:10 ... → 409
```

请求来自执行机 `10.103.93.186`（工号 79816 的工作区），推的是**测试环境**创建的任务
`task_20261126190534_fbf3ef2a`。双库对照：

| 库 | 该 task_id |
| --- | --- |
| 生产 `ops_platform` | **0 条** |
| 测试 `dfx_ops_console` | **1 条**（id=6267, acg, failed） |

生产库查不到 → `report_ingest.js` 的 `TASK_NOT_FOUND` 分支返回 409 → 报告没入库 →
测试列表里那条记录停在 pending→failed、无报告内容 → 看板链接不可用。

**为什么推错**：测试环境部署在 `/test` 前缀下，但平台下发的巡检 prompt **完全不包含平台地址**。
实测任务 6267 的 `init_prompt`（174 字符）里：`cop.sangfor.com`、`/test`、`reports/json`、
`PLATFORM_BASE` 全部**未出现**。

而技能的 SKILL.md 用 `{PLATFORM_BASE}` 占位符，**指望平台把地址给它**。平台没给 →
技能落回内置默认值 `http://cop.sangfor.com`（生产根）→ 报告推到生产。

生产环境为什么没这个问题：生产就在根路径，技能默认值恰好正确 —— **巧合工作**。

### 2.2 平台只在审核批次路径给了地址，巡检路径漏了（源码不一致点）

| 路径 | 是否给执行机地址 | 位置 |
| --- | --- | --- |
| 审核批次回执 | ✅ 给了完整 URL | `review_batch.js:buildBatchPrompt` → `${base}/api/testclaw/batches/{id}/receipt` |
| 手动 AI 巡检 | ❌ **没给** | `Web_UI/pages/ops.js:2650` 只拼 `task_id` |
| 定时 AI 巡检 | ❌ **没给** | `Service/dfx_platform/ops.js:4437` 只拼 `task_id` |

`review_batch.js` 的注释已经把这个问题说透了：「执行机照抄即可，不需要理解平台」「不要自己拼，
猜出来的路由不存在」——**但只在审核批次路径修了，两条巡检路径漏了**。

### 2.3 邮件（问题 1）：与平台无关

- 平台侧 `config/mail.yaml` 两环境**完全一致**：`enabled: true`、`smtp_host: smtp.sangfor.com`、
  `port: 465`、`to_addrs: []`（空）。
- 平台**不会默认/定时发邮件**：`send_mail.py` 只在 ①用户手动调 `/api/mail/send`、
  ②周报「生成并发送」、③`daily_report` 显式调用 时执行。`checkScheduledTasks` 的任务清单只有
  `collect / inspect / pipeline_sync / resource_leak / mysql_monitor`，**没有邮件任务**。
- 周报发信前强制校验收件人：`emailCfg.to` 为空直接 400「邮件收件人未配置」；
  生产 `user_config` 也**没有**周报/邮件收件人配置。
- 生产近 7 天日志里**没有任何** `POST /mail/send`，只有 AI 在 grep 邮件代码的痕迹。

结论：**"SMTP 连接被重置"是技能（env-ops）在自己的运维流程里直连 SMTP 发报告邮件时失败**，
不是平台发信失败。平台侧 SMTP 465 从测试服实测**可达**，所以更可能是执行机侧网络/凭据/被服务端限流，
属技能运行环境问题，与本次平台代码无关。

## 三、改动

### 3.1 `config/shenma.yaml`

```diff
-dfx_ops_console_base_url: "http://cop.sangfor.com"
+dfx_ops_console_base_url: "http://cop.sangfor.com/test"
```

理由：该键是「执行机回调/回推平台的地址前缀」，测试环境部署在 `/test` 下，
缺前缀会让所有回推落到生产。生产 `ops_platform_base_url` 保持根地址（生产就在根，值正确）。

### 3.2 `Web_UI/pages/ops.js`（手动 AI 巡检下发）

在原有 `task_id` 注入处一并注入报告上报地址，地址用 `location.origin + API_BASE`，
**自动带上部署前缀（/test）**，不硬编码：

```js
const reportBase = `${location.origin}${API_BASE || ''}`.replace(/\/+$/, '');
const reportHint = reportBase
    ? `\n\n【报告上报】报告写完后 POST ${reportBase}/api/reports/json（body 带 task_id 与 content），不要推给其它环境。`
    : '';
const text = task_id ? `${prompt}${reportHint}\n\ntask_id: ${task_id}` : `${prompt}${reportHint}`;
```

### 3.3 `Service/dfx_platform/ops.js`（定时 AI 巡检下发）

同一口径，地址取配置：

```js
const reportBase = String((config.loadShenmaConfig() || {}).dfx_ops_console_base_url || '').replace(/\/+$/, '');
const reportHint = reportBase ? `\n\n【报告上报】… POST ${reportBase}/api/reports/json …` : '';
const text = `${basePrompt}${reportHint}\n\ntask_id: ${taskId}`;
```

`Web_UI/app.html`：`pages/ops.js?v=20261126-aiops1` → `v=20261126-reporturl1`。

## 四、验证

- `node --check`：`Web_UI/pages/ops.js`、`Service/dfx_platform/ops.js` 通过；服务 active；公网 `/test/` 200，
  HTML 返回 `pages/ops.js?v=20261126-reporturl1`。
- 地址拼接（浏览器实测，`API_BASE=/test`）：`location.origin + '/test'` → `.../test/api/reports/json` ✓
- **端到端入库验证**（建独立测试任务 → 推真实报告，非 validate-only）：
  - 推到 `/test/api/reports/json`：**200 `{"success":true,"updated":true,"item_count":1}`** ✓ 入库成功
  - 对照：同一 task_id 推到根路径（生产）在生产日志中是 **409**（生产库无记录）
- 测试数据已清理：`task_20261126211854_ea55c778` 及其 anomalies 删除，残留 0，
  `acg-10.103.243.100` 记录数恢复。
- 说明：`validate-only` 模式在 task_id 校验**之前**返回，用它测不出 409，所以本验证用的是真实入库 + 事后清理。

## 五、影响面与注意事项

- 仅测试服。生产 `ops-platform-old-18080` 及其配置未改（生产的地址本来就正确）。
- 改动只影响「下发给执行机的提示词」多一段说明，不影响平台接口与数据结构。
- **已生成的旧记录不会自动恢复**：6267 的报告已在执行机生成（`/config/data/ops/results/acg-10.103.243.100/20261126_190853/report.md`），
  但从未入测试库；需要重新发起一次 AI 巡检才能验证新链路。
- 若今后测试环境改为根路径部署，本配置需同步去掉 `/test`（前端那处用 `API_BASE` 自动跟随，无需改）。

## 六、涉及文件

- `config/shenma.yaml`
- `Web_UI/pages/ops.js`
- `Web_UI/app.html`（静态资源版本号）
- `Service/dfx_platform/ops.js`

## 七、回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-2130-reporturl
cd /root/workspace/ops-platform-v2
cp $BK/ops.js Web_UI/pages/ops.js
cp $BK/ops-service.js Service/dfx_platform/ops.js
# 配置回滚
sed -i 's|^dfx_ops_console_base_url: "http://cop.sangfor.com/test"$|dfx_ops_console_base_url: "http://cop.sangfor.com"|' config/shenma.yaml
systemctl restart ops-platform-v2-test
```