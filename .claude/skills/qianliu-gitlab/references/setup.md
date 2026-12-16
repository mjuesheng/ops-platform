# Token 配置

Token 配置在本地文件中，配置一次永久生效。

## 配置文件路径

| 操作系统      | 路径                                          |
|--------------|----------------------------------------------|
| Windows      | `C:\Users\<用户名>\.qianliu\config.json`      |
| macOS/Linux  | `~/.qianliu/config.json`                     |

## 配置文件内容

每个 GitLab 实例用独立顶层 key 配置，按需填写，不用的可以省略：

```json
{
  "gitlab":     { "token": "<REDACTED>" },
  "mq_gitlab":  { "token": "<REDACTED>" },
  "cs_gitlab":  { "token": "<REDACTED>" },
  "bj_gitlab":  { "token": "<REDACTED>" },
  "git_gitlab": { "token": "<REDACTED>" }
}
```

## 如何获取 Token

打开对应平台 → 右上角头像 → Preferences → Access Tokens → 创建，勾选 `api` 权限（创建 MR 需要写权限），复制生成的 Token。

| 地址 |
|------|
| http://example.internal |
| http://example.internal |
| http://example.internal |
| http://example.internal |
| https://example.internal |

若只需查询功能，勾选 `read_api` 即可。
