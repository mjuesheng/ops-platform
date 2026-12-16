# 修：「能力使用场景」里出现平台不存在的产品标签 scg / scc

- 时间：2026-12-07 10:52
- 改动：**只改数据库一行数据**（`ops_workspace_agent.items_json`），未改任何代码
- 备份：`/root/backups/scope-tags-20261207_1052/agent-before.tsv`

## 一、现象

设置 → 能力部署 → 「能力使用场景」那一排芯片里，有一个叫 `scg` 的。
用户问「scg 是什么」。

## 二、它是什么

「能力使用场景」是给每个能力（技能/插件）打的标签，**说明这个东西适用于哪些产品**。
勾上哪个产品，就只在那个产品下同步/调试这套能力；一个都不勾 = 全部适用。

页面上这一排芯片不是写死的，是从**技能模板里各条目的 tags 汇总**出来的
（`waAllTags()` 遍历 `w.items[].tags` 去重）。

## 三、`scg` 从哪来的

模板 `dfx_env_ops`（id=1）里，插件条目的配置是：

```json
{"cloud-dfx-ops": {"type": "plugin", "tags": ["hci", "scp", "scg", "scc"]}}
```

四个标签里，**只有 hci、scp 是平台真实产品**：

| 标签 | 平台里有吗 | 依据 |
| --- | --- | --- |
| `hci` | ✅ | `products.yaml` / `product-codes.js` |
| `scp` | ✅ | 同上 |
| `acg` | ✅ | 同上 |
| **`scg`** | ❌ 查无此产品 | 全仓 grep 0 结果 |
| **`scc`** | ❌ 查无此产品 | 同上（`scc` 是另一套产品分类里的叫法） |

平台产品库接口实际只返回三项：

```json
{"items":[{"code":"hci"},{"code":"scp"},{"code":"acg"}]}
```

所以 `scg` 基本可以断定是**笔误**（和 `acg` 只差一个字母），`scc` 属多写的。

### 影响

- 勾 `scg` 匹配不到任何能力，等于白勾
- 更要紧的是：真正的 `acg` **没被勾上**，按 acg 筛选时这个插件不会出现

## 四、改法

只动那一行的 `tags`，其余字段（type、其它属性）原样不动：

```diff
- {"cloud-dfx-ops":{"type":"plugin","tags":["hci","scp","scg","scc"]}}
+ {"cloud-dfx-ops":{"type":"plugin","tags":["hci","scp","acg"]}}
```

用脚本按 JSON 处理的（不是字符串替换），改完做了 JSON 合法性校验。

## 五、验证

| 检查 | 结果 |
| --- | --- |
| 数据库 | `{"cloud-dfx-ops":{"type":"plugin","tags":["hci","scp","acg"]}}` ✅ |
| JSON 可解析 | ✅ |
| 接口 `/api/workspace-agents` | `"tags":["hci","scp","acg"]` ✅ |
| 页面全文含 `scg` / `scc` | 0 处 ✅ |

> 说明：当前登录的测试账号（工号 99999）在 `ops_workspace_agent_runtime`
> 里没有记录，「能力部署」整块（含「能力使用场景」）**需要先在本人执行机上初始化才显示**，
> 所以用测试账号在页面上看不到这一排芯片。
> 库里其他 7 个用户（init_status 都是 ok）打开就能看到 hci / scp / acg 三个芯片。
> 他们的 `scope_tags_json` 都是 NULL 或 `[]`（= 未选 = 全部），不引用旧标签，所以这次改标签不影响任何人的既有选择。

## 六、发现但**没有改**（需要你决定）

### 6.1 `normalizeTags` 不校验产品名

`Service/dfx_platform/workspace_agent.js:87`：

```js
function normalizeTags(tags) {
    // 只做了：去控制字符 / trim / 截断长度 / 去重 / 限个数
    // 没有和平台产品清单比对
}
```

这就是 `scg`、`scc` 能被存进去的原因 —— 前端随便填什么都收。
要不要加一道护栏（填了平台不存在的产品名就在页面上标红提示 / 后端拒收）？
你之前没选这个，所以我没动。

### 6.2 历史备份里还有一份没修的脚本

全盘搜索时发现 `/root/tmp/v2-branch/scripts/upgrade/acg_console_upgrade.py`
是旧的 ACG 升级脚本副本（缺 `cfg["ip"]`，即 12-02 那次崩溃的版本）。
不影响运行（服务跑的是 `/root/workspace/ops-platform-v2` 下的），
但留着容易被人误用。要不要清理由你定。

## 七、回滚

```sql
UPDATE ops_workspace_agent
SET items_json='{"cloud-dfx-ops":{"type":"plugin","tags":["hci","scp","scg","scc"]}}'
WHERE id=1;
```

改前完整内容也在 `/root/backups/scope-tags-20261207_1052/agent-before.tsv`。
