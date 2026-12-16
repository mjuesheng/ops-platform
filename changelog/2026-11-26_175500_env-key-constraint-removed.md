# 2026-11-26 17:55 移除 ACG 环境接入的 env_key 字符集约束

## 背景

用户接入 ACG 环境时报错「环境标识 env_key 只能包含字母、数字、下划线和短横线，长度 1-64」，
要求去掉这个约束。

## 取证

- 该文案只出现在 `Service/dfx_platform/env.js:822`（`POST /api/environments/acg`），
  是测试环境做 ACG SSH 接入时新增的校验；**生产代码里没有这条**（`grep` 无命中）。
- 既有数据本来就不符合这条规则：`env_info` 里有 **69 条**记录不匹配 `^[a-zA-Z0-9_-]+$`，
  例如 `acg-10.84.48.15`、`cluster-200.201.11.19`（带点），其中 ACG 8 条。
  即：校验与库里已有数据自相矛盾 —— 从参考平台导入的环境保留了原始写法，手工录入同样格式反而被挡。
- 前端 `#acg-env-key` 无 `maxlength`/`pattern`，提交前也无字符校验，约束只在后端。

## 改动

`Service/dfx_platform/env.js`（`POST /api/environments/acg`）：删除该正则校验块（4 行）：

```js
if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(envKey)) {
  return res.status(400).json({ success: false, error: '环境标识 env_key 只能包含字母、数字、下划线和短横线，长度 1-64' });
}
```

保留：
- `cluster_ip` 必须是合法 IP（`net.isIP`）—— 与 env_key 无关，未动；
- 留空时按 `acg-<ip>` 自动生成的兜底；
- env_key / cluster_ip 重复检测（409）；
- 产品归属校验（仅 ACG）。

未改动 `PATCH /api/environments/acg/:envKey`：它本就没有字符校验。

## 验证

服务 active，公网 `/test/` 200，无加载错误。逐个实测（用 TEST-NET 地址 `192.0.2.250/251`，避免碰到真实环境）：

| env_key | 改前 | 改后 |
| --- | --- | --- |
| `acg-10.84.48.15`（带点，库里已有） | 400 格式错误 | 409「已存在」（说明格式已放行，撞到既有键） |
| `acg.test_环境-01`（点 + 中文） | 400 格式错误 | **200 接入成功** |
| `含中文键` | 400 格式错误 | 409「该 IP 已接入」（格式已放行） |

测试数据已清理：`acg.test_环境-01`(id=252, 192.0.2.250) 及其探活记录删除，
`SELECT COUNT(*) WHERE cluster_ip='192.0.2.250'` = 0；产品分布恢复为 hci/56 + scp/14 + acg/9。

## 已知边界（物理限制，非本次新增的校验）

`env_info.env_key` 是 `varchar(64) NOT NULL UNIQUE`，且 `sql_mode` 含 `STRICT_TRANS_TABLES`。
因此 env_key 超过 64 字符时仍会被数据库拒绝，返回 HTTP 500 与原始报错：

```
{"success":false,"error":"Data too long for column 'env_key' at row 1"}
```

这是列宽的物理上限，代码层面无法存储更长的键。若需要更长的键，需扩列（迁移）而不是加校验。
超长时不会落库（实测残留 0 条）。

## 影响面

- 仅测试服 `Service/dfx_platform/env.js` 的一个接口；生产 `ops-platform-old-18080` 未改（其源码本无此校验）。
- 不影响 HCI/SCP 的环境管理（它们走 hardware_db 导入，不经过这个接口）。

## 回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1750-envkey
cd /root/workspace/ops-platform-v2
cp $BK/env.js Service/dfx_platform/env.js
systemctl restart ops-platform-v2-test
```