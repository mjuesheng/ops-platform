# 配置说明

## Token 配置

wiki 通过千流网关 (qianliu-gateway) 统一认证，Token 以 URL 查询参数方式传递。

### 配置文件路径

| 操作系统 | 路径 |
|----------|------|
| Windows | `C:\Users\<用户名>\.qianliu\config.json` |
| macOS / Linux | `~/.qianliu/config.json` |

### 配置文件内容

```json
{
  "qianliu-gateway": {
    "token": "<REDACTED>"
  }
}
```

### Token 配置

wiki 需要两个不同的 Token：

**1. Gateway Token**（网关通行证）

从 [千流网关管理后台](https://example.internal/admin) 获取。拿到后直接告诉 AI，AI 会自动写入 `~/.qianliu/config.json`（已有其他 Token 则合并，不会覆盖）。

**2. Wiki 访问令牌**（wiki 权限凭证）

1. 打开 [Wiki 个人访问令牌](https://example.internal/plugins/personalaccesstokens/usertokens.action) 创建令牌
2. 通过 [ITSM 权限申请](https://example.internal/#/ticket/create?service_id=543) 提交申请，将令牌填入申请单，**所有权限全部勾选**
3. 审批通过后即可正常访问 wiki API

也可咨询千流管理员协助处理。
