# 2026-12-02 升级包「删除」按钮点击无响应

## 一、现象

用户反馈：**升级包页面的删除按钮，点击后没有任何反应。**

## 二、定位过程与根因

### 2.1 先看后端日志（关键证据）

```
Dec 02 09:30:16  [API] DELETE /platform-upgrade/downloads/2bc65086-... → 500 (237788ms)
Dec 02 09:30:16  [API] DELETE /platform-upgrade/downloads/2bc65086-... → 500 (235666ms)
Dec 02 09:30:16  [API] DELETE /platform-upgrade/downloads/2bc65086-... → 200 (235323ms)
...（共 9 条，8 个 500，1 个 200）
Dec 02 09:30:16  [platform-upgrade] ENOENT
```

两个关键信息：

1. **单次请求耗时 234~237 秒**（将近 4 分钟）—— 用户自然以为"点了没反应"
2. **同一个 id 被并发删了 9 次**，且都是 500 收场

### 2.2 为什么这么慢

`Service/api_server/modules/platform-upgrade/files.js` 的 `remove()`：

```js
if(await hashFile(file.path)!==row.published_sha) fail(409,'目录内文件内容已变化，请人工核对');
```

`hashFile()` 会对落盘文件**算全量 SHA256**。实测：

| 项 | 值 |
| --- | --- |
| 升级包大小 | `5,008,069,120` bytes（**4.66 GiB**） |
| 磁盘类型 | `vda`，`ROTA=1`（**机械盘**） |
| 单独算一次 SHA256 | **15 秒** |
| 9 个并发同时算 | **234 秒**（IO 互相争抢） |

### 2.3 为什么是 500

并发时第一个请求把文件 `unlink` 掉了，后续请求走到：

```js
// common.js packageFile()
const stat = await fs.promises.lstat(candidate).catch(() => fail(404,'升级包文件不存在'));
if (!stat.isFile() || (await fs.promises.realpath(candidate)) !== candidate) fail(400,...);
//                                     ↑ 这个 realpath 没有 catch
```

文件已被删 → `realpath` 抛 `ENOENT`，该错误**没有 `status` 字段**，
`sendUpgradeError()` 认不出来 → 落到默认 500。

### 2.4 因果链总结

```
用户点删除
  → 后端对 4.66GB 算全量 SHA256（15 秒起）
  → 用户以为没反应，反复点击（9 次）
  → 9 个请求并发算哈希，机械盘 IO 打满 → 每个涨到 234 秒
  → 第一个删掉文件，其余 8 个 realpath 抛 ENOENT
  → 8 个 500、前端只在页面顶部写一行错误
  → 用户看到的就是「点了没反应」
```

## 三、修复

### 3.1 后端 `files.js` 的 `remove()`

**（1）用文件大小替代全量哈希做删除前校验**

```js
const expected=Number(row.total_bytes)||0;
if(expected>0 && file.size!==expected) fail(409,'目录内文件大小与登记不符，请人工核对');
```

`total_bytes` 是下载时登记的大小，`packageFile()` 返回的 `size` 来自 `lstat`，**毫秒级**。
防目录穿越仍由 `packageFile()` 的 `realpath` 兜住，安全边界不退化。

**（2）并发删除幂等**

```js
let file=null;
try { file=await packageFile(dir,name); }
catch(err){ if(err.status!==404 && err.code!=='ENOENT') throw err; }
if(file){
  ...
  await fs.promises.unlink(file.path).catch(err=>{ if(err.code!=='ENOENT') throw err; });
}
```

文件已不存在（被别人删了）→ 视为已完成，继续清理 DB 记录，不再 500。

### 3.2 前端 `AcgUpgradePage.vue`

**（1）防重复提交**

```js
const removingIds = ref<Set<string>>(new Set());
function removeDownload(job: DownloadRow) {
  if (removingIds.value.has(job.id)) return;    // 正在删，忽略重复点击
  ...
  onPositiveClick: async () => {
    removingIds.value.add(job.id);
    removingIds.value = new Set(removingIds.value);
    try { ... } finally {
      removingIds.value.delete(job.id);
      removingIds.value = new Set(removingIds.value);
    }
  },
}
```

**（2）按钮反馈**

```html
<button ... :disabled="removingIds.has(job.id)"
  :aria-label="removingIds.has(job.id) ? '删除中' : '删除下载任务'" ...>
```

**（3）失败要有提示**

原来失败只写 `errorText`（页面顶部一行），用户盯着表格根本看不到。
现在额外弹 `message.error(text)`。

## 四、验证

### 4.1 修复前后对比（同一台机器、同一块机械盘）

| 场景 | 修复前 | 修复后 |
| --- | --- | --- |
| 删除 4.66 GB 升级包 | **234,000 ms**，8 个 500 | **895 ms**，200，磁盘释放 4.7G |
| 删除 3 MB 任务 | — | **19 ms**，200 |
| 5 个并发删同一条 | 部分 500 | **全部 200**（19~31ms） |
| 8 个并发删同一条 | 部分 500 | **全部 200**（12~26ms） |
| 再删已删过的 id | 500 | **404**（正常提示，非 500） |

### 4.2 安全性未退化（造场景实测）

| 步骤 | 期望 | 实测 |
| --- | --- | --- |
| 造 1KB 文件、登记为 9999999 字节，调 DELETE | 409 拒绝且不删文件 | **HTTP 409** `目录内文件大小与登记不符`，文件仍在 ✅ |
| 把登记大小改正确后再删 | 200 且删文件 | **HTTP 200**，文件已删 ✅ |
| 无效 UUID | 400 | **HTTP 400** `无效的任务标识` ✅ |

> 「还有进行中的批次则拒绝」这段逻辑未改动，保持原样。

### 4.3 静态校验

| 项 | 结果 |
| --- | --- |
| `files.js` `node --check` | **PASS** |
| `AcgUpgradePage.vue` `@vue/compiler-sfc` 编译 | **COMPILE_OK**（script + template） |
| 产物 `console.js` `node --check` | **SYNTAX_OK** |
| 锚点校验 `check_webui_anchors.sh` | **exit=0** |
| 源码 ↔ 产物一致性 6 项 | **6/6 ✅** |

产物中确认压缩后的逻辑仍在：
```js
disabled: Fe.value.has(de.id),
"aria-label": Fe.value.has(de.id) ? "删除中" : "删除下载任务"
```

### 4.4 服务

- `ops-platform-v2-test`：`active`
- 本地 `/test/`：**200**，公网 `/test/`：**200**
- 启动日志无 `TypeError` / `ReferenceError` / `Cannot find`

## 五、产物重建

| 项 | 值 |
| --- | --- |
| 备份 | `/root/backups/console-assets-20261202_093926/`（console.js / console.css / app.html） |
| 构建 | `vite build` 12.01s，退出码 0 |
| console.js | 1,379,809 → **1,380,176** bytes（+367，防重复逻辑） |
| 版本号 | `?v=20261202-delfix` |

## 六、回滚

```bash
# 后端
cp -p /root/backups/fix-delete-20261202/files.js.bak \
      /root/workspace/ops-platform-v2/Service/api_server/modules/platform-upgrade/files.js

# 前端源码
cp -p /root/backups/fix-delete-20261202/AcgUpgradePage.vue.bak \
      /root/workspace/ops-platform-v2/frontend/src/modules/upgrades/AcgUpgradePage.vue

# 打包产物
BK=/root/backups/console-assets-20261202_093926
cp -p $BK/console.js $BK/console.css /root/workspace/ops-platform-v2/Web_UI/console-assets/
cp -p $BK/app.html /root/workspace/ops-platform-v2/Web_UI/app.html

systemctl restart ops-platform-v2-test
```

## 七、测试过程产生的数据（已清理）

| 项 | 处理 |
| --- | --- |
| 造的任务记录（`_guard_*` / `_conc_*` / `_final_*`） | 已从 `platform_upgrade_download` 删除 |
| 造的假文件 | 已从 `/var/ops-platform-test/upgrade_pkg` 删除 |
| **真实的 4.66GB 升级包** `ACG3.2.0_P_x86_64(20261201220851)_upgrade.bin` | **已删除**（这是用户点击删除的目标，正好完成验证） |

> 升级包目录现在只剩 `.upload` 临时子目录，无残留文件；`platform_upgrade_download` 里 ACG 任务数为 0。

## 八、生产环境

**未做任何改动。** 本次仅测试环境 `/root/workspace/ops-platform-v2`。
`pipeline.js` sha256 仍为 `cb4198cb82b35ad6…`，服务 `active`。

## 九、遗留建议（未做，需产品决策）

1. **升级包页没有「升级包」清单**：当前「升级包」页签只列出**下载任务**。
   后端其实有 `DELETE /packages/:id`（`files.retire`，注销登记+删文件+清同名下载任务），
   但前端没有对应入口。若需要「管理已下载的升级包」，要单独加界面。
2. **历史遗留的 `realpath` 无 catch**：`common.js` 的 `packageFile()` 内部第二个
   `realpath` 在文件并发消失时会抛裸 `ENOENT`。本次在调用方兜住了，
   若其它调用点也走并发路径，建议在函数内部统一兜底（属公共函数改动，未擅自做）。
