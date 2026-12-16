# 模型库在 ACG 产品下空白（HCI/SCP 正常）—— 根因与修复

- 时间：2026-11-30 10:00
- 范围：测试环境，只改 `Service/dfx_platform/experience_library.js` 两处路由调用
- 备份：`/root/backups/model-lib-acg-20261130_0955/experience_library.js.bak` + md5
- 生产 `ops-platform-old-18080` **只读对照，未改**

## 一、现象

侧栏「知识与工具 → 模型库」：产品切到 **HCI / SCP 有内容**，切到 **ACG 一片空白**。

## 二、根因：测试环境给模型库多加了一层「按当前产品过滤」，而数据里没有 acg

### 2.1 代码差异（与生产逐行对照）

| 位置 | 生产 | 测试环境（改前） |
| --- | --- | --- |
| 目录路由 | `modelLibrary.buildCatalog()` | `modelLibrary.buildCatalog(req.productCode)` |
| 单条 spec | `modelLibrary.getSpec(req.query.id)` | `modelLibrary.getSpec(req.query.id, req.productCode)` |

`req.productCode` 由平台产品中间件从 `x-platform-product` 请求头取；
而 `common/platform-product.js` 给**所有** `/api` 请求都加了这个头。
于是模型库被"自动"按当前产品过滤了。

### 2.2 数据里根本没有 acg

数据源是 `test-models` 仓库生成的 `/root/workspace/test-models/docs/模型接口文档/_generated.json`
（2.7 MB、240 条 spec）。把所有 `products` 字段统计一遍：

```
{'hci': 166, 'scp': 62, 'ext_storage': 4, 'vm_inner': 16, 'eds': 1}
```

**没有 acg**。而且 `test-models` 仓库（develop/7.0.0 分支）`test_models/models/` 下
`grep -ri acg` 结果为空 —— 不是"生成漏了"，是这批模型定义本身还没有 ACG。

### 2.3 实测对照（同一份数据、同一个函数）

| 调用 | 模型数 | spec 数 |
| --- | --- | --- |
| `buildCatalog('hci')` | 6 | 164 |
| `buildCatalog('scp')` | 5 | 61 |
| **`buildCatalog('acg')`** | **0** | **0** ← 页面空白的原因 |
| `buildCatalog()`（不传产品） | 7 | 240 |

### 2.4 需求口径也支持"不过滤"

`_ops-refactor/DFX运维平台_环境信息.md` 与 `环境隔离需求.md` 都明确写着：

> `知识库/模型库 | 保持现状 | 保持现状 | 本轮不调整产品分类逻辑，不纳入本次改造和验收`
> 「知识库、模型库暂不做产品分类，保持现状。」

也就是说：产品隔离改造**不该**波及模型库。这层过滤属于多做的，且实际把 ACG 弄成了空白。

## 三、改动

只改路由调用两行，**与生产对齐**：

```diff
- res.json({ success: true, data: modelLibrary.buildCatalog(req.productCode) });
+ res.json({ success: true, data: modelLibrary.buildCatalog() });

- const spec = modelLibrary.getSpec(req.query.id, req.productCode);
+ const spec = modelLibrary.getSpec(req.query.id);
```

`model_library.js` 里的 `matchesProduct()` / `buildCatalog(product)` 能力**保留不删**：
它是中性能力，将来 test-models 真的补上 ACG 模型、且需求要求按产品分类时，
把 `req.productCode` 传回去即可（路由里已加注释说明这一点）。

## 四、验证

### 4.1 真实路由 + mock 身份门禁（验证改动本身，不是复制品）

模型库用的是 `identity.requireVerifiedHuman`（IDTrust 身份），用 Playwright 直连拿不到，
所以起了一个本地 express，挂**真的 router**，只把身份门禁 mock 掉，然后用不同产品头请求：

| 请求头 | 模型 | spec |
| --- | --- | --- |
| `x-platform-product: hci` | 7 | 240 |
| `x-platform-product: scp` | 7 | 240 |
| `x-platform-product: acg` | **7** | **240** ← 修复生效 |
| 不带产品头 | 7 | 240 |

`acg` 头下读单条 spec（`deploy/SampleDeploy`）→ **HTTP 200**、`success=true`、接口数 1。
（修复前那个 id 在 acg 头下会 404，因为 `getSpec` 的 `matchesProduct` 会拒。）

### 4.2 修复前后对照

| | hci | scp | acg |
| --- | --- | --- | --- |
| 修复前 | 6 模型 / 164 spec | 5 / 61 | **0 / 0** |
| 修复后 | 7 / 240 | 7 / 240 | **7 / 240** |

### 4.3 服务

`node --check` 通过；重启后服务 `active`，启动期无 ERROR。

## 五、需要你知道的副作用

修复后 **HCI / SCP 下也会看到全部 240 条**（原先分别是 164 / 61）。
这正是生产的行为，也是需求文档"模型库不做产品分类"的口径。
如果你希望"HCI 只看到 HCI 的、但又不能出现 ACG 空白"，那是另一套语义，需要先定义
"某产品没有专属模型时显示什么"，可以再谈 —— 本次按生产对齐。

## 六、回滚

```bash
cd /root/workspace/ops-platform-v2
cp /root/backups/model-lib-acg-20261130_0955/experience_library.js.bak Service/dfx_platform/experience_library.js
systemctl restart ops-platform-v2-test
```

## 七、附带发现（未改）

- 模型库与知识库共用 `identity.requireVerifiedHuman`（IDTrust 身份），**不认平台会话**。
  所以「平台登录了但模型库报 401」时，是 IDTrust 那一侧没登录，不是权限配置问题。
  ACG 升级页那个 401 是另一回事（平台会话），不要混为一谈。
- `MODEL_LIBRARY_DIR` 环境变量未配置，当前使用的是
  `/root/workspace/test-models/docs/模型接口文档`（该目录有 `_generated.json`）；
  首选目录 `/config/workspace_ops/test-models/...` 不存在，已自动回落。
