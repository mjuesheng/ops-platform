# 2026-11-30 10:10 存储页放开产品过滤（按用户要求）

## 一、改动

| 文件 | 改动 |
| --- | --- |
| `Service/dfx_platform/ops.js` | `/api/ops/storage`：`req.productCode ? [] : await hardwareDb.getStorageList()` → 直接查 |
| `Service/dfx_platform/env.js` | `/api/hardware/storage-topology/:floor`：同样去掉 `req.productCode ? [] :` |

理由：存储是机房资产，不归属任何产品线。原写法让带产品头的请求恒定返回空数组——
新前端每次请求都带产品头，所以「存储」Tab 永远显示「暂无存储数据」。

这同时修掉了 2026-11-26 一致性报告的 **F-51「选定产品后存储拓扑/存储列表被硬置空」**。

## 二、验证

| 接口 | 无产品头 | hci | acg |
| --- | --- | --- | --- |
| `/api/ops/storage` | 18 条 | **18 条** | **18 条** |
| `/api/hardware/storage-topology/24` | — | 9 条 | — |
| `/api/hardware/storage-topology/25` | — | 8 条 | — |

- 楼层 22 / 26 返回 0 条是真实情况（那两层没有存储设备，只有节点）。
- UI 实测：环境管理 → 存储 Tab 正常渲染 18 行 EDS 设备（类型/管理IP/资产所有者/资源组/位置/状态/备注/资产编号）。
- `node --check` 通过；服务 active；公网 `/test/` 200。

## 三、回滚

```bash
cp /root/backups/mon-storage-20261130_094227/ops.js /root/workspace/ops-platform-v2/Service/dfx_platform/
cp /root/backups/mon-storage-20261130_094227/env.js /root/workspace/ops-platform-v2/Service/dfx_platform/
systemctl restart ops-platform-v2-test
```