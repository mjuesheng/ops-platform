# 配置指南

## 认证方式

通过千流网关统一认证，只需配置一个网关 token 即可访问所有平台（深圳 TD + 长沙 CSTD）。
网关 token 权限申请: https://example.internal/#/ticket/create?service_id=543

## 配置文件

路径：`~/.qianliu/config.json`

```json
{
  "qianliu-gateway": {
    "token": "<REDACTED>"
  }
}
```

创建方式：

**Linux/macOS**：
```bash
mkdir -p ~/.qianliu
cat > ~/.qianliu/config.json << 'EOF'
{
  "qianliu-gateway": {
    "token": "<REDACTED>"
  }
}
EOF
```

**Windows (PowerShell)**：
```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.qianliu"
'{"qianliu-gateway":{"token":"<REDACTED>"}}' | Out-File "$env:USERPROFILE\.qianliu\config.json" -Encoding utf8
```

## 获取网关 Token

1. 访问 https://example.internal/admin → 系统设置 → 个人设置
2. 复制个人千流网关 token
3. 联系千流技术支持开通网关 token 的 TD 资源访问权限
   - 为信息安全，默认仅开通使用本地模型的账号

## 缺陷信息字段

### 查询/更新场景常用字段

| 字段 | 说明 |
|------|------|
| TD号 | 可访问的缺陷编号（如 2026030200164） |
| 标题 | 缺陷简要描述 |
| 状态 | 当前流转状态（缺陷审核 / 缺陷修改 / 缺陷回归 等） |
| 严重程度 | P1 / P2 / P3 / P4 |
| 优先级 | High / Medium 等 |
| 处理人 | 当前负责人 |
| 描述 | 缺陷详细描述内容 |
| 链接 | 直接跳转到 TD 页面的 URL |

### 提单场景必填字段（11 个）

提单时必填的字段及判定表详见 `defect-fields.md`。简要清单：

| 字段 | 默认值 | 说明 |
|------|--------|------|
| 可重现 | 是 | is_reappear |
| 漏测类型 | 非漏测 | custom_field_10002 |
| 发现方式 | 测试执行-自动化 | discovery_way |
| 缺陷质量属性 | 功能 | quality_attribute（8 选项：功能/可靠性/性能/安全性/易用性/可运维性/兼容性/其他） |
| 发现人角色 | 其他人员 | discoverer_role |
| 问题提出人 | 当前用户 | reporter |
| 优先级 | Medium | priority |
| 缺陷类型-新 | 正常引入-预研问题 | custom_field_10371（规范外字段，网关实测必填） |
| 指派人 | 当前用户 | assigner |
| 工作流 | 标准流程（不填走默认） | workflow |
| 严重性 | P3（用 P1-P4 判定表推断） | severity |

完整字段定义、P1-P4 严重性判定表、缺陷类型判定表、发现方式判定表、14 状态流程、修复备注规范、回归&重现规范、DI 值计算公式等知识沉淀详见 `defect-fields.md`。