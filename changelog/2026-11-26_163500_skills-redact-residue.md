# 2026-11-26 16:35 修复 11-26 脱敏事故在技能源码中的残留

## 背景

`2026-11-26 12:50` 那条 changelog 记录的脱敏事故（`/root/backups/masked-addr-20261126-111435/`）不只影响
`scripts/*.sh`、`config/index.js`、`platform-product.js`，`skills-dev/ops-experience-manage/` 也被波及：

- `scripts/experience_repo.py:39`：`DEFAULT_REPO` 的域名被替换成 `example.internal`（不存在的主机）；
- `tests/test_experience_write.py`：脱敏把**测试的期望值**也一起替换了，导致 2 个用例必然失败。

对照物：生产目录 `/root/workspace/ops-platform/skills-dev/ops-experience-manage/` 保存着未脱敏版本。
注意两边是**不同版本**（生产 11-25 / 测试 11-24，生产多了 `change_points` 相关用例），
因此只做逐处还原，**不整份覆盖**。

## 改动（仅还原脱敏，不动其它）

### 1. `scripts/experience_repo.py`

| 行 | 改前 | 改后 |
| --- | --- | --- |
| 39 | `DEFAULT_REPO = "https://example.internal/t-114c2bf3/wiki-ops-experience.git"` | `"https://git-common-shenma.sangfor.com.cn/t-114c2bf3/wiki-ops-experience.git"` |
| 463（docstring） | 产出 `郝伟59032 <user7@example.com>` | 产出 `郝伟59032 <ops-platform@sangfor.com>` |

`DEFAULT_REPO` 是 `experience_write.py:720` 的 `--repo` 默认值；正常路径会由配置传入真实 URL，
但一旦走到默认值就会指向不存在的主机。

### 2. `tests/test_experience_write.py`（修复 2 个失败用例 + 恢复 1 个空断言）

| 行 | 问题 | 处理 |
| --- | --- | --- |
| 68 | `test_env_token` 设 `OPS_WIKI_TOKEN="<REDACTED>"` 却断言结果为 `"tk"` → **必然失败** | 还原为 `"tk"` |
| 73 | `test_explicit_wins` 同处被替换（该用例靠 explicit 覆盖，恰好没失败） | 还原为 `"env"` |
| 85-86 | `test_auth_url_strips_existing_userinfo` 输入 `user20`、期望 `user21`，语义丢失且 **必然失败** | 还原为 `old@g.com` / `new@g.com` |
| 90 | `test_redact` 的 token 被换成 `user22`，`assertNotIn("secret", ...)` 变成空断言（假通过） | 还原为 `secret@g.com`，恢复真实校验 |
| 322/354/636 | `token="<REDACTED>"` 只是 mock 值，不影响结果 | 统一还原为 `"t"`，去掉脱敏痕迹 |

未改动：`user6@example.com` / `user8@example.com` / `dfx-ops-console` 等测试夹具
（setUp 与断言内部自洽、用例全通过，属测试数据而非凭据；改动面大且无收益）。

## 验证

- `python3 -c "import ast; ast.parse(...)"`：两个文件语法 OK。
- `python3 -m pytest tests/test_experience_write.py -k TokenTest`：**5 passed**（修复前 2 failed）。
- `python3 -m pytest tests/test_experience_write.py`：**64 passed, 2 skipped**（修复前 2 failed）。
- 残留复查：`example.internal` = 0；测试文件内 `<REDACTED>` = 0。
- `diff` 复查：改动**仅**上述 9 行，无其他变更。

## 影响面

- 仅测试服 `skills-dev/`（技能的开发副本）。执行机实际通过 cs-cloud skillhub 安装技能，
  所以本改动**需要技能重新发布后才到执行机**，不影响当前运行。
- 生产 `ops-platform-old-18080` 及其 `skills-dev/` 未改（生产本来就是干净版本）。
- 无需重启服务（平台运行时不加载 skills-dev）。

## 回滚

```bash
BK=/root/backups/ops-platform-v2-20261126-1635-skills-redact
cd /root/workspace/ops-platform-v2/skills-dev/ops-experience-manage
cp $BK/experience_repo.py scripts/experience_repo.py
cp $BK/test_experience_write.py tests/test_experience_write.py
```