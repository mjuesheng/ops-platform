# 修：ACG 升级记录 uncertain 的单子耗时一直涨（112 小时 23 分）

- 时间：2026-12-07 10:20
- 文件：`Service/api_server/modules/platform-upgrade/batches.js`（1 处）+ 1 行数据修复 + 1 个测试
- 备份：`/root/backups/upgrade-uncertain-20261207_1015/`（`batches.js.bak` + md5 + 该行修复前快照）

## 一、现象

用户贴的升级记录：

```
2026/12/2 17:34:12  acg-10.103.243.100  10.103.243.100  ACG3.2.0_P_x86_64(...).bin
升级  uncertain  112 小时 23 分  79816  4b1e1ca
```

状态 `uncertain`（待人工核对），但**耗时显示 112 小时还在涨**。
从 12/2 17:34 到 12/7 10:00 正好 112 小时 —— 说明这个数字是实时算的，不是真跑了这么久。

## 二、查出来的三件事

### 2.1 这次升级其实只跑了 12 分钟就崩了

升级任务的回执目录里有它自己的日志：

```
[步骤 5/6] 点击「开始升级」...   已点击 / 已输入管理员密码 / 升级已开始
[步骤 6/6] 等待升级完成（最长 4 小时）...
控制台操作失败：'ip'
```

回执文件写入时间 = **2026-12-02 17:47:23**，所以真实耗时是 **12 分 49 秒**。

崩溃原因是在等升级完成时抛了 `KeyError('ip')` —— 脚本读了 `cfg["ip"]` 但没这个键。
**这个 bug 已于 12-02 19:16 修好**（现在 `cfg` 里有 `"ip": ip`，注释也写明了原因），
所以不是本次要修的东西。

### 2.2 `uncertain` 没被当成终态 → 结束时间永远不写

回执里是 `ok=false` + `may_have_started=true`（升级已经点过「开始」，
但没等到结果），所以系统标 `uncertain` 让人核对 —— 这个判断是对的，不能谎报成功。

问题在写库这一步：

```js
async function update(id, status, message='', exitCode=null) {
  ... finished_at = IF(?, COALESCE(finished_at, NOW()), finished_at)
  ... 第一个 ? 是 terminal.has(status)
}
const terminal = new Set(['succeeded','failed','cancelled']);   // ← 没有 uncertain
```

于是 `uncertain` 的两个后果：

| | 影响 |
| --- | --- |
| `finished_at` 不写 | 前端把「现在」当结束时间 → 耗时无限增长 |
| `active_ip` 不清 | `reconcile()` 每分钟仍把它当活跃任务扫一遍（今天 09:51 还在被刷新） |

### 2.3 全库只有这 1 条受影响

| 状态 | 总数 | 缺结束时间 |
| --- | --- | --- |
| failed | 16 | 0 |
| succeeded | 3 | 0 |
| **uncertain** | **1** | **1** |

`failed`/`succeeded` 都有结束时间 —— 这正好印证根因就是「uncertain 不在终态集合里」。

## 三、改动

### 3.1 代码（1 行 + 注释）

```diff
- const terminal=new Set(['succeeded','failed','cancelled']);
+ // uncertain 也属于终态：执行进程已经没了（回执恢复 / 起不来），只是结果要人工核对。
+ // 不放进来会导致 finished_at 永远不写 → 前端把「现在」当结束时间，耗时一直涨
+ // （曾出现「112 小时 23 分」这种明显不合理的数字），active_ip 也清不掉，
+ // reconcile() 还会每分钟把它当活跃任务再扫一遍。
+ const terminal=new Set(['succeeded','failed','cancelled','uncertain']);
```

**影响面逐个核对过**（`terminal` 全仓只有 4 处使用）：

| 位置 | 加了 uncertain 之后 |
| --- | --- |
| `update()` 清 `active_ip` + 写 `finished_at` | 正确 —— 任务确实结束了 |
| `cancel()` 里 `terminal.has() continue` | 行为不变 —— 下一行本就有 `if(status==='uncertain')continue` |
| `resolve()` 校验人工输入状态 | 不受影响（校验的是 succeeded/failed/cancelled） |
| 批次状态计算 `batchStatusOf` | 用的是计数不是 terminal，不受影响 |

### 3.2 数据修复（1 行）

```sql
UPDATE platform_upgrade_target
SET finished_at='2026-12-02 17:47:23', active_ip=NULL
WHERE id='5684d6c3-...' AND status='uncertain' AND finished_at IS NULL;
```

结束时间取**回执文件真实写入时间**，不是我估的。
修复前该行完整快照留在备份目录里。

## 四、验证

### 4.1 接口

```
修复前: 10.103.243.100 | uncertain | started 09:34:34Z | finished: None
修复后: 10.103.243.100 | uncertain | started 09:34:34Z | finished 09:47:23Z
```

批次接口的 `MAX(finished_at)` 也跟着有了值。

### 4.2 页面

升级记录页首行耗时：**112 小时 23 分 → 12 分 49 秒**；
状态仍是 `uncertain`（提醒还存在，人工核对入口不受影响）。

### 4.3 测试

新增 `tests/api/upgrade_uncertain_finished_at.test.js`（9 个用例，全过）：

- `terminal` 必须含 `uncertain`
- 正在跑的 `pending/starting/running` 不能算终态
- `succeeded/failed/cancelled` 不能被误删
- `finished_at` 必须由终态判断驱动，不能硬编码状态名
- 终态时同时释放 `active_ip`
- 回执恢复必须走 `update()`（不要写裸 SQL 绕过逻辑）
- 结果不明必须标 `uncertain`，不能谎报成功
- `acgRecords` 必须返回 `started_at` / `finished_at` / `status`

**变异验证**（把修复改回 bug 版本，确认测试会红）：

| 变异 | 结果 |
| --- | --- |
| 把 `uncertain` 从 terminal 去掉 | ✅ 测试失败（抓到） |
| 把 `finished_at` 改成硬编码状态名 | ✅ 测试失败（抓到） |

全量回归：失败 **235**（与加测试前一致，都是环境差异），通过 2708。

### 4.4 服务

重启后 `active`，2 分钟内 0 条 ERROR，`/test/` 200。

## 五、发现但**没有改**的两件事

按仓库规则「发现别处有问题 → 报告，不擅自修改」：

### 5.1 状态列显示英文 `uncertain`，其它行是「失败/成功」

截图里能看到：同一列有的显示中文、有的显示 `uncertain`。
原因：升级记录用的是 `<StatusBadge :state="record.status" />`，
而这个组件的中文映射表里没有 `uncertain`
（打包产物里另有 `uncertain:"待人工核对"` 的映射，是 HCI 升级页在用的另一套）。

**要修必须改 `frontend/src` 并重建 `console-assets`**，
那等于替换整个控制台产物 —— 按仓库红线需要你明确授权，所以先不动。

### 5.2 旧的 HCI 升级记录路径（`upgrade_record`）有同类隐患

`reconcile()` 里还有一条直写 SQL 的路径：

```sql
t.finished_at = IF(r.status IN ('completed','failed'), COALESCE(t.finished_at,NOW()), t.finished_at)
```

`paused`/`interrupted` 会分别变成 `uncertain` / `awaiting_input`，同样不写结束时间。
目前库里没有这两种状态的数据，且它是旧 HCI 升级记录的口径，
「暂停后还能恢复」时提前写结束时间反而会让耗时失真 —— 所以本次没动。

如果以后 HCI 那边出现同样的「耗时一直涨」，从这里查。

## 六、回滚

```bash
cd /root/workspace/ops-platform-v2
cp /root/backups/upgrade-uncertain-20261207_1015/batches.js.bak \
   Service/api_server/modules/platform-upgrade/batches.js
systemctl restart ops-platform-v2-test
```

数据回滚（一般不需要，修复只是补了结束时间）：

```sql
UPDATE platform_upgrade_target
SET finished_at=NULL, active_ip='10.103.243.100'
WHERE id='5684d6c3-e037-422c-aaf2-1dac711d5d1f';
```
