# 2026-11-30 10:00 死代码清理 + 接入管理远端信息显示修复

## 一、死代码清理（environments.js，净减 819 字节）

| 位置 | 清理内容 | 判定依据 |
| --- | --- | --- |
| `environments.js` 表格渲染 | `if (key === 'monitor_realtime') {...}` 整个分支 | `monitor_realtime` 不在 `ENV_COLUMNS` / `ENV_POOL_COLUMNS` 任何列定义里，全仓仅此一处出现 → 永不执行 |
| `environments.js` 数据加载 | `envDataCache.forEach` 计算 `env.collect_failed` 的整块 | 唯一消费方就是上面那个死分支；`collect_failed` / `alerts.collectFailed` 全仓再无引用 |

## 二、顺手收敛我自己引入的多余导出（无外部引用）

- `env-nodes.js`：`module.exports` 去掉 `ipList`（仅内部用）
- `sync.js`：去掉 `normalizeProducts`、`SYNCABLE_PRODUCTS`
- `configuration.js`：去掉 `SYNC_DEFAULTS`

## 三、「部分数据不显示」的检视与修复

### 已修：接入管理「远端状态 / 采集组件」大量空白

现象：9 台 ACG 环境「采集状态」全部显示已采集，但只有 2 台有远端状态，另外 7 台两列都是「—」。

原因：这两列原来只取**已绑定**的远端（`binding.remote_id → remotes`）。
「已采集」改为看节点后，未走绑定手续的环境就出现了「已采集 + 两列空白」的自相矛盾。

修复（`platform-monitor/service.js`，+120 字节）：展示时若没有绑定但远端清单里能按 IP / `acg-<IP>` 匹配到，就用匹配到的远端显示状态与采集组件。

结果：9 台中 7 台显示 `online` + 采集组件；剩下 2 台（`acg-200.201.11.200`、`acg-200.201.11.235`）监控平台确实没有对应环境，保持「—」（真话）。

### 未修（需产品决策）：环境管理「存储」Tab 永远「暂无存储数据」

`Service/dfx_platform/ops.js:5357`：

```js
const data = req.productCode ? [] : await hardwareDb.getStorageList();
```

新前端每次请求都带产品头，所以这里**恒定返回空数组**。实测：不带产品头 18 行存储数据，带产品头 `{"data":[]}`。

同一写法还有 `Service/dfx_platform/env.js:220`（`storage-topology` 同样被置空）。

这正是 2026-11-26 一致性报告里的 **F-51「选定产品后存储拓扑/存储列表被硬置空」**。
存储属于机房资产、不归属产品线；要不要放开是按产品决策，未擅自改动。

## 四、验证

- `node --check` 5/5 通过；死代码 grep 归零（`monitor_realtime` / `collect_failed` / `collectFailed`）。
- 环境管理（HCI）：无 JS 报错，表格 52 行正常，统计卡「19 已采集」不变。
- 接入管理（ACG）：7/9 显示 online + 采集组件，2/9 保持「—」。
- 其它产品不受影响：HCI 的 `remote_status` 仍为空（这些环境本就不在监控平台清单里），符合原语义。
- 资源版本 `pages/environments.js?v=20261130-st3`（console-assets 未变，无需重建）。

## 五、回滚

```bash
cd /root
tar -xzf /root/backups/mon-status-20261130_092424/files.tar.gz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```
（该备份是死代码清理前的状态；`service.js` 本轮新增的 `shown` 行也在其中回退）