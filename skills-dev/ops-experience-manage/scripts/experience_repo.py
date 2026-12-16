#!/usr/bin/env python3
"""经验库本地克隆的 git 操作（clone / pull / commit / push / 冲突处理）。

为什么放在技能里而不是平台：经验库的写入本该是技能自己的事。平台介入会让
"换个平台就用不了"——而技能换到任何宿主上都该能独立完成一次经验写入。
平台在本流程里只是**可选的凭据来源 + 可选的审核界面**。

冲突处理策略（重要）
--------------------
两个人同时改经验库是常态，所以 pull 冲突不是异常，是要处理的情况。
本模块**不因为冲突直接停下**，按以下顺序尝试：

  1. `git pull --rebase` 成功 → 继续；
  2. 有冲突 → 对每个冲突文件尝试「内容合并」：
     - 若冲突只是**索引文件的数字**（索引会重算，无需人工判断）→ 取远端版本，重算；
     - 若两边的改动在文件里**不重叠的段落** → 保留双方（union），再重算索引；
     - 若真正不可合并（同一段落两边都改了正文语义）→ 标记该文件待人工确认，
       把带冲突标记的内容留下并**明确列出**，交给审核会话；
  3. 合并后继续 rebase。

**绝不 force push。** 宁可失败让人处理，也不能覆盖别人的提交。

token 取法（按优先级）
----------------------
1. `--token` 显式传入
2. 环境变量 `OPS_WIKI_TOKEN` / `OPS_EXPERIENCE_GIT_TOKEN`
3. 已有的 `~/.git-credentials`（交给 git 自己处理）

**技能不向平台要凭据。** 凭据属于部署/宿主环境的职责（token 环境变量、
git credential helper、SSH key 都行）。技能只消费已经就位的认证信息，
不自建一条"找平台换 token"的旁路。
"""
import json
import os
import re
import subprocess
import sys

DEFAULT_REPO = "https://git-common-shenma.sangfor.com.cn/t-114c2bf3/wiki-ops-experience.git"
DEFAULT_BRANCH = "release"
DEFAULT_SUBPATH = "experience"
DEFAULT_DIR = os.path.expanduser("~/.ops-experience/wiki")
TOKEN_ENV_CANDIDATES = ("OPS_WIKI_TOKEN", "OPS_EXPERIENCE_GIT_TOKEN")


class GitError(Exception):
    """git 操作失败。message 已脱敏，可直接展示。"""


def redact(text):
    """日志/错误里绝不能出现 token。"""
    return re.sub(r"://[^@/\s]+@", "://***@", str(text or ""))


def run_git(args, cwd=None, timeout=180, env=None):
    """跑一条 git 命令，返回 (code, stdout, stderr)。"""
    full_env = dict(os.environ)
    full_env["GIT_TERMINAL_PROMPT"] = "0"   # 绝不卡在交互式密码提示上
    if env:
        full_env.update(env)
    try:
        p = subprocess.run(
            ["git"] + args, cwd=cwd, timeout=timeout, env=full_env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except subprocess.TimeoutExpired:
        return 124, "", f"git {' '.join(args)} 超时（{timeout}s）"
    except FileNotFoundError:
        return 127, "", "找不到 git 命令"


def token_from_env():
    for name in TOKEN_ENV_CANDIDATES:
        v = os.environ.get(name)
        if v and v.strip():
            return v.strip(), f"env:{name}"
    return None, None


def resolve_token(repo, explicit=None):
    """按优先级取 token；返回 (token|None, 来源说明)。"""
    if explicit:
        return explicit, "--token"
    tok, src = token_from_env()
    if tok:
        return tok, src
    return None, "未提供 token（--token / 环境变量），将尝试 git 已有凭据"


def auth_url(repo, token):
    """把 token 注入 URL。git 服务端用 oauth2 用户名走 HTTP Basic。"""
    if not token or "://" not in repo:
        return repo
    scheme, rest = repo.split("://", 1)
    if "@" in rest.split("/")[0]:
        # URL 里已带凭据 → 先剥掉，避免出现两段 userinfo
        rest = rest.split("@", 1)[1]
    return f"{scheme}://oauth2:{token}@{rest}"


def is_repo(path):
    if not os.path.isdir(os.path.join(path, ".git")):
        return False
    code, _, _ = run_git(["rev-parse", "--git-dir"], cwd=path, timeout=30)
    return code == 0


def head_sha(path):
    code, out, _ = run_git(["rev-parse", "HEAD"], cwd=path, timeout=30)
    return out if code == 0 and out else None


def current_branch(path):
    code, out, _ = run_git(["rev-parse", "--abbrev-ref", "HEAD"], cwd=path, timeout=30)
    return out if code == 0 else None


def ahead_commits(path, branch):
    """本地领先远端目标分支的提交（sha 列表）。用于发现上次没推成功的残留。"""
    code, out, _ = run_git(["rev-list", f"origin/{branch}..HEAD"], cwd=path, timeout=30)
    if code != 0:
        return []
    return [x for x in (out or "").splitlines() if x.strip()]


# 本技能自己维护的产物目录（仓库根下的 .ops-experience/）。
# 待审记录放在这里，不算"别人弄脏了库"；如果不排除，第一次 prepare 成功之后
# 第二次就会被自己的产物挡住，形成自噬循环。
SELF_OWNED_DIRS = (".ops-experience/",)

# 库之外的常见临时产物：产品知识索引流程会留下 .last-sync / manifest.json 等。
# 它们与经验写入无关，不能拿来阻断经验写入。
IGNORABLE_EXTRA = (".last-sync", ".DS_Store", "Thumbs.db")


def dirty_entries(path, store_subpath=None):
    """列出工作区改动，并区分"本次必须处理"和"可以忽略"。

    返回 (blocking, ignorable)，都是相对路径列表。

    判据是**会不会被本次提交带走**：经验写入只暂存库目录（store_subpath），
    所以库目录之外的改动一律不阻塞——产品索引流程改的 manifest.json、
    仓库根的 .last-sync 都属于这一类。

    库目录内：
      阻塞   = 已暂存的、已跟踪文件被改的、新增的未跟踪文件
      可忽略 = 本技能自己的产物（.ops-experience/）
    """
    entries = []
    for args, kind in ((["diff", "--cached", "--name-only", "-z"], "staged"),
                       (["diff", "--name-only", "-z"], "modified"),
                       (["ls-files", "--others", "--exclude-standard", "-z"], "untracked")):
        code, out, _ = run_git(["-c", "core.quotepath=false"] + args,
                               cwd=path, timeout=60)
        if code == 0:
            entries.extend((x, kind) for x in (out or "").split("\0") if x.strip())

    def _is_self_owned(rel):
        return any(rel == d.rstrip("/") or rel.startswith(d) for d in SELF_OWNED_DIRS)

    def _in_store(rel):
        if not store_subpath:
            return True          # 未指定范围 → 全仓库都算
        p = store_subpath.rstrip("/") + "/"
        return rel == store_subpath.rstrip("/") or rel.startswith(p)

    blocking, ignorable = [], []
    for f, kind in entries:
        name = os.path.basename(f)
        if _is_self_owned(f) or name in IGNORABLE_EXTRA or not _in_store(f):
            ignorable.append(f)
        else:
            blocking.append(f)
    return sorted(set(blocking)), sorted(set(ignorable))


def is_dirty(path):
    """有未提交改动（含未跟踪文件）。只看是否完全干净时用它。"""
    code, out, _ = run_git(["status", "--porcelain"], cwd=path, timeout=30)
    return code == 0 and bool((out or "").strip())


def has_remote(directory):
    """本地克隆是否配置了远端。没有远端的仓库只能本地提交，不能同步/推送。"""
    code, out, _ = run_git(["remote"], cwd=directory, timeout=30)
    return code == 0 and bool((out or "").strip())


def ensure_clone(repo, directory, branch, token=None, depth=50, timeout=180):
    """确保本地有一份可用克隆；已存在则只校验 remote 指向。"""
    url = auth_url(repo, token)
    if not is_repo(directory):
        parent = os.path.dirname(directory) or "."
        os.makedirs(parent, exist_ok=True)
        code, out, err = run_git(
            ["clone", "--branch", branch, "--depth", str(depth), url, directory],
            timeout=timeout)
        if code != 0:
            raise GitError(f"clone 失败：{redact(err or out)}")
        return True
    code, cur, _ = run_git(["remote", "get-url", "origin"], cwd=directory, timeout=30)
    if code == 0 and redact(cur) != redact(url):
        run_git(["remote", "set-url", "origin", url], cwd=directory, timeout=30)
    return False


# ---------- 冲突处理 ----------

CONFLICT_RE = re.compile(r"^<{7} |^={7}$|^>{7} ", re.M)


def conflicted_files(directory):
    # -z + 关闭 quotepath：中文文件名不能被输出成带引号的八进制转义
    # （"experience/03_\345\221\212..."），否则后续按该路径打开文件全部失败。
    code, out, _ = run_git(
        ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=U", "-z"],
        cwd=directory, timeout=60)
    if code != 0:
        return []
    return [f for f in (out or "").split("\0") if f.strip()]


def _read(path):
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def _write(path, text):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def conflict_report(directory, index_files=None, max_chars=40000):
    """
    把冲突**原样**整理出来交给 AI，脚本一个字节都不改。

    为什么不自动合并：冲突意味着两边改了同一处，正确结果取决于这两段
    内容到底在说什么——两条经验是否重复、结论是否矛盾、索引数字该是多少。
    这些只有读懂上下文才能判断。脚本能做的顶多是"两段都留下"，而那种
    合并会把互相矛盾的结论同时写进经验库，比冲突本身更危险。

    索引文件也一样交出去：索引里的数字由 recompute 重算没错，但冲突可能
    说明"两边都新增了条目"，那不是取谁的数字的问题，而是两边的内容都得在。
    """
    files = conflicted_files(directory)
    report = {"files": [], "index_files": sorted(set(index_files or []))}
    for path in files:
        full = os.path.join(directory, path)
        entry = {"file": path, "exists": os.path.isfile(full)}
        if entry["exists"]:
            text = _read(full)
            entry["has_markers"] = bool(CONFLICT_RE.search(text))
            entry["content"] = text[:max_chars]
            if len(text) > max_chars:
                entry["content"] += f"\n... （已截断至 {max_chars} 字符，完整内容请读该文件）"
            # ours / theirs 原版：AI 想看清各自完整版本时读这两个
            entry["ours_ref"] = f":2:{path}"
            entry["theirs_ref"] = f":3:{path}"
        report["files"].append(entry)
    return report


def resolve_conflict_file(path, directory):
    """
    AI 改完冲突文件后调用：清掉冲突标记并 `git add`。

    这里仍然**不做任何内容合并**——内容已经是 AI 写好的，脚本只负责
    确认"没有残留冲突标记"再暂存。残留标记会被提交上去，必须挡住。
    """
    full = os.path.join(directory, path)
    if not os.path.isfile(full):
        return False, "文件不存在"
    text = _read(full)
    if CONFLICT_RE.search(text):
        return False, "文件里仍有冲突标记（<<<<<<< / ======= / >>>>>>>），请先改干净"
    code, _, err = run_git(["add", "--", path], cwd=directory, timeout=60)
    if code != 0:
        return False, f"git add 失败：{redact(err)}"
    return True, "已确认无冲突标记并暂存"


STASH_MSG = "ops-exp: 无关改动暂存"


def restore_unrelated_stash(directory):
    """把 pull_rebase 期间为让 rebase 通过而暂存的无关改动放回来。

    只认自己打的那条 stash（按消息匹配），不碰用户自己的。
    """
    code, out, _ = run_git(["stash", "list", "--format=%gd %s"], cwd=directory,
                           timeout=30)
    if code != 0:
        return False
    target = None
    for line in (out or "").splitlines():
        if STASH_MSG in line:
            target = line.split()[0]
            break
    if not target:
        return False
    code, _o, err = run_git(["stash", "pop", target], cwd=directory, timeout=120)
    if code != 0:
        # 恢复失败不阻断主流程（改动仍在 stash 里，可人工 pop），但要让调用方知道
        return False
    return True


def pull_rebase(repo, directory, branch, token=None, timeout=180,
                index_files=None, abort_on_conflict=False, store_subpath=None):
    """
    拉取最新并 rebase 到远端分支。

    冲突时**不自动合并**：把 rebase 停在原地，返回冲突清单，由 AI 读上下文
    后自己改。调用方处理完（AI 改文件 + `git add`）后调 `continue_rebase`。

    返回 dict：
      ok=True   → 已 rebase 成功（无冲突）
      ok=False  → conflict=True 时需要 AI 处理；否则是网络/认证/脏工作区错误
    """
    # 脏检查必须在 fetch **之前**：脏着根本 rebase 不了，先跑一次网络同步纯属白费。
    # 而且只拦"会被提交带走的改动"——库根目录的 .last-sync、本技能的待审记录
    # 这类无关产物不能阻断经验写入（它们根本不进 rebase 的范围）。
    blocking, ignorable = dirty_entries(directory, store_subpath)
    if blocking:
        hint = ("上一轮 prepare 的内容还停在待审核状态，请先走 commit 提交它"
                if store_subpath and all(
                    f.startswith(store_subpath.rstrip('/') + '/') for f in blocking)
                else "请先提交到本地再同步远端")
        raise GitError(
            "工作区有未提交的改动，不能 rebase："
            + ", ".join(blocking[:10]) + (" 等" if len(blocking) > 10 else "")
            + "。" + hint
            + "（这不是可以忽略的警告：不提交就 rebase，同步根本不会发生）")

    url = auth_url(repo, token)
    run_git(["remote", "set-url", "origin", url], cwd=directory, timeout=30)
    code, out, err = run_git(["fetch", "origin", branch], cwd=directory,
                             timeout=timeout)
    if code != 0:
        raise GitError(f"fetch 失败：{redact(err or out)}")

    # git rebase 要求**整个工作区**干净，不只是本次要提交的文件。
    # 无关改动（产品索引写的 manifest、仓库根的 .last-sync）虽然不会进经验提交，
    # 但它们一样会让 rebase 直接失败。所以先把它们收进 stash，
    # rebase 完原样 pop 回来——对调用方完全透明。
    stashed = False
    if ignorable:
        code, _o, e = run_git(
            ["stash", "push", "--include-untracked", "-m", STASH_MSG],
            cwd=directory, timeout=120)
        if code != 0:
            raise GitError(f"暂存无关改动失败：{redact(e)}")
        stashed = True

    code, out, err = run_git(["rebase", f"origin/{branch}"], cwd=directory,
                             timeout=timeout)

    def restore():
        """rebase 成功/中止后把 stash 放回来。

        冲突时不 pop：rebase 停在半途，工作区里全是冲突标记，
        再叠一份 stash 只会更难收拾。留给 continue_rebase 或人工处理。
        """
        if stashed:
            restore_unrelated_stash(directory)

    if code == 0:
        restore()
        return {"ok": True, "fetched": True, "conflict": False, "manual": [],
                "stashed_restored": bool(stashed)}

    report = conflict_report(directory, index_files)
    if abort_on_conflict or not report["files"]:
        run_git(["rebase", "--abort"], cwd=directory, timeout=60)
        restore()
        return {"ok": False, "fetched": True, "conflict": bool(report["files"]),
                "aborted": True, "manual": report["files"],
                "error": "存在冲突，已中止 rebase"}

    # 保留 rebase 在冲突点，等 AI 处理。**不 abort、不合并、不清标记。**
    # 注意：stash 尚未 pop，无关改动仍在 stash 里，等 rebase 结束后再恢复。
    return {"ok": False, "fetched": True, "conflict": True, "aborted": False,
            "manual": report["files"], "index_files": report["index_files"],
            "stash_pending": bool(stashed),
            "error": "存在冲突，需由 AI 根据实际内容处理后继续 rebase"}


def continue_rebase(directory, branch, timeout=180, index_files=None):
    """
    在冲突已被解决（文件改好并 git add）后继续 rebase。

    可能一次 continue 之后又冒出新的冲突（rebase 逐个提交回放），
    所以循环处理：每次冲突都原样返回给 AI，直到 rebase 走完。
    """
    for _ in range(50):
        code, out, err = run_git(["rebase", "--continue"], cwd=directory,
                                 timeout=timeout, env={"GIT_EDITOR": "true"})
        if code == 0:
            # rebase 走完 → 把之前因 rebase 暂存的无关改动放回来
            restore_unrelated_stash(directory)
            return {"ok": True, "conflict": False, "manual": []}
        report = conflict_report(directory, index_files)
        if report["files"]:
            return {"ok": False, "conflict": True, "manual": report["files"],
                    "index_files": report["index_files"]}
        run_git(["rebase", "--abort"], cwd=directory, timeout=60)
        raise GitError(f"rebase 继续失败：{redact(err or out)}")
    raise GitError("rebase 连续冲突次数过多，已停止，请人工检查")


def stage_all(directory, store_subpath=None):
    """暂存改动。

    给了 store_subpath 就只暂存库目录——库根目录的 .last-sync、产品索引
    之类的无关产物不会被 `git add -A` 顺手带进提交。
    不给则维持原行为（整仓库暂存），供纯本地演练等场景用。
    """
    args = ["add", "-A"] + ([store_subpath] if store_subpath else [])
    code, out, err = run_git(args, cwd=directory, timeout=120)
    if code != 0:
        raise GitError(f"git add 失败：{redact(err or out)}")


def changed_files(directory, staged_only=False):
    """改动文件（相对路径，中文名不做转义）。

    staged_only=True 只返回**已暂存**的——这才是本次提交会真正带走的内容。
    经验写入只 stage 库目录，若这里把工作区里所有改动都算进来，
    用户审核时就会看到产品索引写的 manifest、.last-sync 这类根本没被提交的文件，
    审核的东西和实际提交的东西对不上。
    """
    files = set()
    cmds = [["diff", "--cached", "--name-only", "-z"]]
    if not staged_only:
        cmds += [["diff", "--name-only", "-z"],
                 ["ls-files", "--others", "--exclude-standard", "-z"]]
    for args in cmds:
        code, out, _ = run_git(["-c", "core.quotepath=false"] + args,
                               cwd=directory, timeout=60)
        if code == 0:
            files.update(x for x in (out or "").split("\0") if x.strip())
    return sorted(files)


def diff_text(directory, max_chars=200000):
    """给人看的 diff（含未跟踪文件的内容摘要）。"""
    # quotepath=false：diff 头里的中文路径要给人看，不能是 "a/experience/03_\345..."
    code, out, _ = run_git(["-c", "core.quotepath=false", "diff", "--cached",
                            "--unified=3"], cwd=directory, timeout=120)
    text = out if code == 0 else ""
    if len(text) > max_chars:
        text = text[:max_chars] + f"\n... （diff 过长，已截断至 {max_chars} 字符）"
    return text


def commit(directory, message, user_name=None, user_email=None):
    """
    落一次提交。

    身份规则：**姓名和邮箱必须成对**。只给其中一个时 git 会把缺的那个补成
    机器默认值，产出 `郝伟59032 <ops-platform@sangfor.com>` 这类"半人半机"的
    署名——正是要避免的。所以只有两者都有才注入，否则整组不设，回落到
    执行机 git config（此时调用方应已在提交信息里写明身份来源）。

    author 和 committer **强制同值**：committer 单独变化只会在 rebase 后出现
    （git rebase 保留 author、重写 committer），那会让溯源断在 committer 上。
    """
    args = ["commit", "-m", message]
    env = {}
    if user_name and user_email:
        env["GIT_AUTHOR_NAME"] = user_name
        env["GIT_COMMITTER_NAME"] = user_name
        env["GIT_AUTHOR_EMAIL"] = user_email
        env["GIT_COMMITTER_EMAIL"] = user_email
    code, out, err = run_git(args, cwd=directory, timeout=120, env=env or None)
    if code != 0:
        raise GitError(f"commit 失败：{redact(err or out)}")
    return head_sha(directory)


def push(directory, branch, token=None, repo=None, timeout=180):
    """
    推送当前分支。**永不 force**：被拒绝就说明远端有新提交，
    应该重新 pull 再走一遍审核，而不是覆盖别人的工作。
    """
    url = auth_url(repo, token) if repo else None
    if url:
        run_git(["remote", "set-url", "origin", url], cwd=directory, timeout=30)
    code, out, err = run_git(["push", "origin", f"HEAD:{branch}"],
                             cwd=directory, timeout=timeout)
    if code != 0:
        msg = redact(err or out)
        rejected = bool(re.search(r"non-fast-forward|rejected|fetch first", msg, re.I))
        hint = "（远端有新提交，需重新同步后再次审核）" if rejected else ""
        err_obj = GitError(f"push 失败{hint}：{msg}")
        # 结构化标记：调用方据此决定"重新同步再推一次"，
        # 不去匹配错误消息里的措辞（措辞一改判断就失效）
        err_obj.non_fast_forward = rejected
        raise err_obj
    code, out, _ = run_git(["rev-parse", "HEAD"], cwd=directory, timeout=30)
    return out if code == 0 else None


if __name__ == "__main__":  # 供手工排障
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    d = os.environ.get("EXP_DIR", DEFAULT_DIR)
    if cmd == "status":
        print(json.dumps({
            "dir": d, "is_repo": is_repo(d), "head": head_sha(d),
            "branch": current_branch(d),
        }, ensure_ascii=False, indent=2))
    else:
        print(f"未知命令 {cmd}", file=sys.stderr)
        sys.exit(2)
