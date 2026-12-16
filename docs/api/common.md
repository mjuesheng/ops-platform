# 通用说明

本文档记录跨模块的通用规则和注意事项。

---

## 一、字符集问题

某些表（如 `test_scene_pipeline`、`pipeline_info`）的 `pipeline_id` 字段使用了 `utf8mb4_0900_ai_ci` 排序规则，JOIN 时需指定：

```sql
JOIN pipeline_info p ON sp.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci
```

---

## 二、环境区分

- **Debug 环境端口**：8099
- **生产环境端口**：80

调用 API 时需注意使用正确的端口。CLAUDE.md 中未指定环境时，**默认操作 Debug 环境**。

---

## 三、认证信息

HCI/SCP 环境的 SSH 密码需要加上 `<REDACTED>` 后缀：

```javascript
const sshPassword = password.includes('<REDACTED>')
  ? password
  : `${password}<REDACTED>`;
```

---

## 四、日志规范

- 错误日志：`log.error()`
- 操作日志：`log.info()`
- 调试日志：`log.debug()`

---

## 五、SSH 连接产品类型配置

不同产品的 SSH 连接参数：

| 产品 | SSH 用户 | SSH 端口 | 节点表 |
|------|----------|----------|--------|
| hci | root | 22 | node |
| scp | sysadm | 22345 | vnode |
| hci_sec | sysadmin | 22 | node |

---

更新时间：2026-05-04