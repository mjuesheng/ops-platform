#!/usr/bin/env python3
"""经验写入：两阶段（改好待审 → 会话内人工审核 → 提交推送）。

为什么分两阶段
--------------
提交前要人工审核。但这里**没有常驻进程可以阻塞等待**——执行主体是会话：
AI 调一次脚本，脚本跑完就返回。所以第一阶段把改动准备好、输出 diff 并返回；
AI 在**当前会话里**把 diff 展示给用户，用户明确同意后，AI 再调第二阶段
完成 commit + push。审核就在会话里发生，脚本不建会话、不调平台。

    # 第一阶段：同步 + 改文件（由 AI 改正文）+ 重算索引，输出 diff
    python3 experience_write.py prepare --op create --file 00_ops_exp/03_告警检查经验库.md \
        --title "某告警的新处理办法" --body-file /tmp/new_experience.md

    # 第二阶段：用户在本会话中同意后提交并推送
    python3 experience_write.py commit --approved --approved-by <确认人>

铁律
----
- **索引数字只由脚本算**，AI 只写正文；AI 不得手改任何索引文件。
- **用户没有明确同意，AI 不得加 `--approved`**；commit 阶段据此拒绝提交，
  不存在"绕过审核直接推"的路径。
- **永不 force push**。被拒说明远端有新提交，脚本自动重新同步并再推一次。
- 冲突由 `experience_repo.pull_rebase` 尝试自处理；处理不了的列出来，
  由 AI 在会话里把清单交给用户决定。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import experience_repo as repo  # noqa: E402

LIB_DIR = os.path.join(HERE, "lib")
INDEX_CLI = os.path.join(LIB_DIR, "index_cli.js")

# 索引文件：这些文件的冲突由脚本处理（取远端 + 重算），不需要人判断
INDEX_FILES = (
    "00_ops_exp/00_经验库索引.md",
    "00_ops_exp/经验查询.md",
    "00_ops_exp/99_复杂经验库/00_复杂经验索引.md",
    "00_ops_exp/98_临时经验库/00_临时经验索引.md",
)

def die(code, msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(code)


# ---- 经验ID ----
# 每条经验在属性表第一行带一个 8 位小写十六进制 ID，平台回执/去重/引用都用它。
# 新增经验自动生成，更新经验必须保留原 ID，迁移脚本负责给历史条目补齐。
ID_ROW_RE = re.compile(
    r"(?m)^\|\s*\*\*经验ID\*\*\s*\|\s*`?([0-9a-fA-F]{8})`?\s*\|")
ATTR_SEP_RE = re.compile(
    r"(?m)^\|\s*属性\s*\|\s*值\s*\|\s*\r?\n\|\s*[-: ]+\|[-: ]+\|\s*\r?\n")
ENTRY_HEAD_RE = re.compile(r"(?m)^###\s+(.+?)\s*$")


def new_experience_id():
    return uuid.uuid4().hex[:8]


def _norm_id(value):
    """只接受真实的字符串ID；mock/None 一律视为没给。"""
    if not isinstance(value, str):
        return None
    value = value.strip().lower()
    return value if re.fullmatch(r"[0-9a-f]{8}", value) else None


def _fence_ranges(text):
    """返回 ``` / ~~~ 代码块的 [起, 止) 区间（模板示例里的 ### / 属性表不算数）。"""
    text = text or ""
    ranges = []
    fence = False
    start = 0
    offset = 0
    for line in text.splitlines(keepends=True):
        if re.match(r"^\s*(```|~~~)", line):
            if fence:
                ranges.append((start, offset + len(line)))
            fence = not fence
            start = offset
        offset += len(line)
    if fence:
        ranges.append((start, len(text)))
    return ranges


def _in_fence(pos, fences):
    return any(a <= pos < b for a, b in fences)


def find_experience_id(text):
    text = text or ""
    fences = _fence_ranges(text)
    for m in ID_ROW_RE.finditer(text):
        if not _in_fence(m.start(), fences):
            return m.group(1).lower()
    return None


def ensure_experience_id(text, preferred=None):
    """确保属性表里有「**经验ID**」行，返回 (新正文, id)。已有 ID 不覆盖。"""
    found = find_experience_id(text)
    want = _norm_id(preferred)
    if found:
        if want and want != found:
            raise ValueError(
                f"经验ID不一致：条目里是 {found}，期望 {want}；"
                "经验ID 一旦分配不能更换")
        return text, found
    eid = want or new_experience_id()
    row = f"| **经验ID** | {eid} |\n"
    text = text or ""
    fences = _fence_ranges(text)
    m = next((x for x in ATTR_SEP_RE.finditer(text)
              if not _in_fence(x.start(), fences)), None)
    if m:
        return text[:m.end()] + row + text[m.end():], eid
    # --summary 生成的极简草稿没有属性表：在标题下补一个最小属性表，
    # 保证新增经验一定带 ID；后续补全字段即可。
    h = next((x for x in re.finditer(r"(?m)^###\s+.+\n", text)
              if not _in_fence(x.start(), fences)), None)
    if h:
        table = "| 属性 | 值 |\n|------|-----|\n" + row
        return text[:h.end()] + table + text[h.end():], eid
    raise ValueError("经验正文既没有「| 属性 | 值 |」属性表，也没有「### 标题」")


def _section_span(text, title):
    """按 `### 标题` 找到小节起止；标题匹配不到返回 None。"""
    want = (title or "").strip()
    if not want:
        return None
    fences = _fence_ranges(text)
    heads = [m for m in ENTRY_HEAD_RE.finditer(text)
             if not _in_fence(m.start(), fences)]
    for i, m in enumerate(heads):
        if m.group(1).strip() != want:
            continue
        end = heads[i + 1].start() if i + 1 < len(heads) else len(text)
        return m.start(), end
    return None


def find_entry_id_in_file(path, title):
    """只读：取指定文件/小节的现有经验ID。"""
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeDecodeError):
        return None
    span = _section_span(text, title)
    return find_experience_id(text[span[0]:span[1]]) if span else None


def ensure_entry_id_in_file(path, title, preferred=None):
    """在指定文件的指定小节里补/复用经验ID，返回 id；小节不存在返回 None。"""
    if not path or not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        text = f.read()
    span = _section_span(text, title)
    if not span:
        return None
    start, end = span
    section, eid = ensure_experience_id(text[start:end], preferred)
    if section != text[start:end]:
        with open(path, "w", encoding="utf-8") as f:
            f.write(text[:start] + section + text[end:])
    return eid


def find_entry_id_by_title(store_dir, title):
    """跨文件按标题找经验ID；同标题多条目视为冲突，返回 None。"""
    hits = []
    for root, _dirs, files in os.walk(store_dir):
        for name in files:
            if not name.endswith(".md") or name in INDEX_FILES:
                continue
            path = os.path.join(root, name)
            try:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            except (OSError, UnicodeDecodeError):
                continue
            span = _section_span(text, title)
            if span:
                hits.append(find_experience_id(text[span[0]:span[1]]))
    hits = [h for h in hits if h]
    return hits[0] if len(hits) == 1 else None


def run_index(cmd, store_dir, timeout=120):
    """调用共用索引实现（node）。返回解析后的 dict。"""
    node = shutil.which("node")
    if not node:
        raise RuntimeError(
            "找不到 node：索引重算依赖共用的 experience_index.js，"
            "执行机需要安装 Node.js（技能的 agent 环境通常自带）")
    if not os.path.isfile(INDEX_CLI):
        raise RuntimeError(f"缺少索引脚本：{INDEX_CLI}")
    p = subprocess.run(
        [node, INDEX_CLI, "--root", store_dir, cmd],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout)
    raw = (p.stdout or "").strip()
    if not raw:
        raise RuntimeError(f"索引命令无输出：{(p.stderr or '')[:300]}")
    data = json.loads(raw)
    if not data.get("ok"):
        raise RuntimeError(f"索引 {cmd} 失败：{data.get('error')}")
    return data


def review_record_path(store_dir):
    """待审记录放在**库目录之外**。

    以前写在库目录里，而 prepare 的 changed_files 包含未跟踪文件 →
    第一次 prepare 成功之后，第二次就会被自己的产物当成"脏工作区"挡住，
    形成自噬循环。挪到库根目录下的 .ops-experience/，既不在库目录里、
    也不会被 stage 带进提交。
    """
    repo_root = os.path.dirname(os.path.abspath(store_dir))
    return os.path.join(repo_root, ".ops-experience", "pending-review.json")


def write_body(store_dir, rel_file, body, op):
    """把正文写进目标文件。

    create → 追加到文件末尾；update → 由 AI 先把整段内容处理好，
    这里按 title 定位替换；delete → 由 AI 传入要删的条目标题。
    只做确定性文件操作，正文内容由 AI 负责。
    """
    full = os.path.join(store_dir, rel_file)
    if op == "create":
        os.makedirs(os.path.dirname(full) or ".", exist_ok=True)
        existing = ""
        if os.path.isfile(full):
            with open(full, "r", encoding="utf-8") as f:
                existing = f.read()
        sep = "" if existing.endswith("\n\n") or not existing else ("\n" if existing.endswith("\n") else "\n\n")
        with open(full, "w", encoding="utf-8") as f:
            f.write(existing + sep + body.rstrip() + "\n")
        return full
    if op in ("update", "delete"):
        # 这两种需要精确的段落定位，交给 AI 用编辑器改文件；
        # 本脚本只负责随后的索引重算与校验，避免用脆弱的字符串替换去猜结构。
        raise RuntimeError(
            f"{op} 操作请由 AI 直接编辑目标文件后，用 --skip-write 调用本脚本")
    raise RuntimeError(f"不支持的 op：{op}")


def commit_message(op, title, who, author=None, email=None):
    """
    提交信息。`by:` 是审核人（会话里点同意的人），`author:` 是实际署名的人。

    身份来源也要留痕：
      - `author:<名>` 来自环境变量（平台按 aTrust 登录态注入）
      - `author:<名>(gitconfig)` 环境变量没有，用的是执行机 git config
        —— 这种情况必须写进提交信息，否则事后无从判断"这条到底是谁推的"。
    """
    verb = {"create": "新增", "update": "更新", "delete": "删除"}.get(op, op)
    msg = f"经验({verb}): {title}"
    tags = []
    if who:
        tags.append(f"by:{who}")
    if author:
        tags.append(f"author:{author}")
    elif email:
        tags.append(f"author-email:{email}")
    if tags:
        msg += " [" + " ".join(tags) + "]"
    return msg


# ---------------- 第一阶段 ----------------

def cmd_prepare(args):
    token, token_from = repo.resolve_token(args.repo, args.token)
    branch = args.branch

    if not repo.is_repo(args.dir):
        repo.ensure_clone(args.repo, args.dir, branch, token=token, timeout=args.timeout)

    # 没有远端（纯本地演练）→ 无从"同步"，跳过所有 fetch/rebase，
    # 只做本地改动 + 索引重算，交给本地审核。
    pull = {"resolved": [], "manual": []}
    if repo.has_remote(args.dir):
        # 上一轮若提交了但没推成功（比如被拒后冲突），本地会留着一条领先远端的提交。
        # 这时如果再改文件，本次改动就会和那条残留提交混在一起，审核看到的东西
        # 与实际会被推上去的东西不一致。所以先把它 rebase 上去（能解决就解决），
        # 解决不了就让人先处理，不在脏分支上继续叠。
        leftover = repo.ahead_commits(args.dir, branch)
        if leftover:
            r = repo.pull_rebase(args.repo, args.dir, branch, token=token,
                                 timeout=args.timeout, index_files=INDEX_FILES,
                                 store_subpath=args.subpath)
            if r.get("conflict"):
                return conflict_pause(args, r, stage="leftover",
                                      token_from=token_from)
            if not r.get("ok"):
                die(9, "本地残留提交同步失败：" + str(r.get("error") or ""))
            still = repo.ahead_commits(args.dir, branch)
            if still:
                die(9, f"本地有 {len(still)} 条未推送的提交尚未处理干净，"
                       "请先完成或丢弃它们再新增改动")

        pull = repo.pull_rebase(args.repo, args.dir, branch, token=token,
                                timeout=args.timeout, index_files=INDEX_FILES,
                                store_subpath=args.subpath)
        if pull.get("conflict"):
            # 拉取就冲突 → 原样交给 AI，不在半同步状态上继续改文件
            return conflict_pause(args, pull, stage="prepare",
                                  token_from=token_from)
        if not pull.get("ok"):
            die(8, "同步远端失败：" + str(pull.get("error") or ""))
    store_dir = os.path.join(args.dir, args.subpath)
    if not os.path.isdir(store_dir):
        die(4, f"仓库里没有库目录 {args.subpath}（{args.dir}）")

    # 改正文（AI 已按 --body-file 给出内容；update/delete 由 AI 直接编辑后 --skip-write）
    if not args.skip_write:
        if not args.body_file:
            die(2, "create 需要 --body-file（正文内容）")
        with open(args.body_file, "r", encoding="utf-8") as f:
            body = f.read()
        if args.op == "create":
            try:
                body, _ = ensure_experience_id(body, getattr(args, "expected_id", None))
            except ValueError as e:
                die(2, str(e))
        write_body(store_dir, args.file, body, args.op)

    # 经验ID：新增自动生成；更新只能沿用原值——缺失说明是无ID历史条目，
    # 直接拒绝而不是悄悄发一个新身份（历史条目由迁移脚本补齐）。
    eid = None
    entry_path = os.path.join(store_dir, args.file)
    want_id = _norm_id(getattr(args, "expected_id", None))
    if args.op == "update":
        eid = find_entry_id_in_file(entry_path, args.title)
        if not eid:
            die(6, "经验条目缺少「**经验ID**」（属性表第一行），拒绝准备；"
                   "历史条目请先运行 scripts/migrate_experience_ids.py 补齐")
        if want_id and want_id != eid:
            die(2, f"经验ID不一致：条目里是 {eid}，期望 {want_id}；"
                   "经验ID 一旦分配不能更换")
    elif args.op == "create":
        try:
            eid = ensure_entry_id_in_file(entry_path, args.title, want_id)
        except ValueError as e:
            die(2, str(e))
        if not eid:
            die(6, "经验条目缺少「**经验ID**」（属性表第一行），拒绝准备")

    # 索引重算（确定性，AI 不参与）
    sync = run_index("sync", store_dir)
    verify = run_index("verify", store_dir)

    repo.stage_all(args.dir, args.subpath)
    # 只认已暂存的：这才是本次提交会带走的内容。用全量 changed_files 会把
    # 工作区里无关的改动（产品索引的 manifest、.last-sync）也列给用户审核，
    # 审核看到的东西和实际提交的对不上。
    changed = repo.changed_files(args.dir, staged_only=True)
    diff = repo.diff_text(args.dir)

    if not changed:
        die(5, "没有产生任何改动（正文与索引都与现状一致）")

    if not verify.get("ok"):
        die(6, f"索引校验未通过：{json.dumps(verify.get('mismatches'), ensure_ascii=False)}")

    payload = {
        "op": args.op,
        "title": args.title,
        "file": args.file,
        "experience_id": eid,
        "changed_files": changed,
        "diff": diff,
        "index_recomputed": sync.get("changed", []),
        "conflicts_resolved": pull.get("resolved", []),
        "conflicts_manual": pull.get("manual", []),
        "repo_head": repo.head_sha(args.dir),
        "branch": branch,
        "token_from": token_from,
    }

    # 审核就在**当前这个 AI 会话里**完成：脚本把改动固化到待审记录，
    # 由 AI 把 diff 摆给用户看、等用户一句话确认。技能不建会话、不调平台。
    rec = review_record_path(store_dir)
    os.makedirs(os.path.dirname(rec) or ".", exist_ok=True)
    with open(rec, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    out = {
        "ok": True,
        "stage": "awaiting_review",
        "review_file": rec,
        "experience_id": eid,
        "changed_files": changed,
        "index_recomputed": sync.get("changed", []),
        "conflicts": {"resolved": pull.get("resolved", []),
                      "manual": pull.get("manual", [])},
        "diff": diff,
        "next": ("把上面的 diff 展示给用户，等用户明确同意后，"
                 "再调用 experience_write.py commit --approved"),
    }
    return emit(args, out, 0)


# ---------------- 草稿模式（纯本地） ----------------

def cmd_draft(args):
    """生成一条经验草稿，供诊断结论一并呈给用户审核。

    这里**只做**：按模板拼出草稿正文，输出到 stdout（或 --out）。
    **不**克隆、**不** fetch、**不**管工作区、**不**重算索引、**不**写待审记录、
    **不**碰任何 git 状态。

    为什么单开一个命令：草稿阶段还没审核，走 prepare 会把整个仓库同步 +
    三处索引重算 + 待审落盘全跑一遍，既慢又会因无关的脏文件失败。
    审核通过后再用 prepare + commit 走正式写入。

    输出字段与 prepare 的 issue/经验草稿契约对齐（title / body_md / 适用场景等），
    上层可以直接塞进诊断结果，不需要第二套解析。
    """
    title = (args.title or "").strip()
    if not title:
        die(2, "草稿必须给 --title")

    body = ""
    if args.body_file:
        if not os.path.isfile(args.body_file):
            die(2, f"正文文件不存在：{args.body_file}")
        with open(args.body_file, "r", encoding="utf-8") as f:
            body = f.read()
    elif args.summary:
        body = args.summary
    if not body.strip():
        die(2, "草稿正文为空：需要 --body-file 或 --summary")

    # 经验ID：新条目在这里就分配好并写进正文，后续 prepare/commit 原样沿用；
    # 更新条目必须保留原 ID（正文里没有就拒绝，避免改一条经验等于换一个身份）。
    eid = find_experience_id(body)
    if args.op == "update" and not eid:
        die(2, "更新经验必须在正文属性表里保留原「**经验ID**」；请先读原条目再改")
    if not eid:
        try:
            body, eid = ensure_experience_id(body)
        except ValueError:
            # 碎片正文（只有 ## 小节、没有 ### 标题/属性表）也能出草稿：
            # 先分配 ID 随输出返回，prepare 时用 --expected-id 写进正式条目。
            eid = new_experience_id()

    draft = {
        "kind": "experience_draft",
        "experience_id": eid,
        "title": title,
        "body_md": body.strip() + "\n",
        "file": args.file or None,
        "labels": [x for x in (args.labels or "").split(",") if x.strip()],
        "applicable_scenario": args.applicable_scenario or None,
        "trigger_condition": args.trigger_condition or None,
        "status": "draft",
        "note": "草稿仅供审核，尚未写入经验库。用户确认后再走 prepare + commit。",
    }
    return emit(args, draft, 0)


# ---------------- 第二阶段 ----------------

def cmd_commit(args):
    store_dir = os.path.join(args.dir, args.subpath)
    if not repo.is_repo(args.dir):
        die(4, f"{args.dir} 不是 git 仓库")
    if not os.path.isdir(store_dir):
        die(4, f"库目录不存在：{store_dir}")

    # 同理只看暂存：prepare 已经把要提交的内容 stage 好了，
    # 工作区里别的改动不属于这次提交，不能拿它判断"有没有东西要提交"。
    changed = repo.changed_files(args.dir, staged_only=True)
    if not changed:
        die(5, "没有待提交的改动（可能已提交过）")

    # 先校验索引仍然一致（第一阶段之后 AI 可能又动过文件）
    verify = run_index("verify", store_dir)
    if not verify.get("ok"):
        die(6, f"索引校验未通过，拒绝提交：{json.dumps(verify.get('mismatches'), ensure_ascii=False)}")

    decision, note, who = check_approval(args, store_dir)
    if decision != "approve":
        die(7, f"未通过审核（decision={decision}）"
               + (f"：{note}" if note else "") + "，拒绝提交")

    # 经验必须真正入库。没有远端就推不出去，绝不能只做本地提交然后报成功。
    if not repo.has_remote(args.dir):
        return emit(args, {
            "ok": False, "stage": "not_pushed",
            "error": "本地仓库没有配置远端，无法推送；经验未上库，不能按提交成功处理。"
                     "请先配置 origin（或使用带远端的库）后重试",
        }, 13)

    # 经验ID 只读查询，供回执/平台记录用；查不到不阻断提交（prepare 已强制）。
    eid = None
    if getattr(args, "op", "create") != "delete":
        f = getattr(args, "file", None)
        if isinstance(f, str) and f:
            eid = find_entry_id_in_file(os.path.join(store_dir, f), args.title)
        if not eid:
            eid = find_entry_id_by_title(store_dir, args.title)

    token, token_from = repo.resolve_token(args.repo, args.token)

    # 署名身份只认 args.user / args.email（默认取平台注入的
    # OPS_USER_NAME / OPS_USER_EMAIL，来源是 aTrust 登录态）。
    # **不能**用 who（审核人）兜底当提交人——那会把 author 写成另外一个人；
    # 审核人另有 by: 标签记录。两者都缺时回落执行机 git config，并在
    # 提交信息里标明"非平台注入"，供事后追溯。
    author = (args.user or "").strip() or None
    email = (args.email or "").strip() or None
    author_from = "platform" if author else ("gitconfig" if email else "unknown")
    msg = args.message or commit_message(
        args.op, args.title, who, author=author, email=email)

    # 顺序很重要：**先提交到本地**，再 pull/rebase，最后 push。
    # rebase 要求工作区干净，如果先 rebase 再提交，脏工作区会让 rebase 直接失败
    # （"不能变基：您有未暂存的变更"）——那样"推前先 pull"就成了形同虚设的一句。
    repo.stage_all(args.dir, args.subpath)
    sha = repo.commit(args.dir, msg, user_name=author, user_email=email)

    # 提交后、推送前，必须把本地回放（rebase）到远端目标分支最新。
    # 冲突**不自动合并**：把冲突原样交给 AI，由它读上下文后改文件。
    sync = sync_before_push(args, token, store_dir, stage="commit")
    if sync.get("conflict"):
        return conflict_pause(args, sync, stage="commit", token_from=token_from)
    if not sync.get("ok"):
        die(8, "推送前同步失败：" + str(sync.get("error") or ""))
    if sync.get("dropped"):
        # rebase 把本地提交完全消化掉了（远端已有同样改动）→ 无需推送
        return emit(args, {
            "ok": True, "stage": "noop", "reason": "rebase 后无差异（远端已包含同样改动）",
            "token_from": token_from, "experience_id": eid,
        }, 0)

    pushed_sha = push_with_one_retry(args, token, store_dir)
    if isinstance(pushed_sha, dict) and pushed_sha.get("conflict"):
        return conflict_pause(args, pushed_sha, stage="retry",
                              token_from=token_from)
    sha = pushed_sha or repo.head_sha(args.dir)

    return emit(args, {
        "ok": True, "stage": "pushed", "commit": sha, "message": msg,
        "token_from": token_from, "experience_id": eid,
        "author": author, "author_email": email, "author_from": author_from,
    }, 0)


def conflict_pause(args, sync, stage, token_from=None):
    """
    有冲突 → 把 rebase 留在冲突点，输出冲突原文，等 AI 处理。

    这里不做任何合并、不 abort、不猜。AI 拿到每个文件的完整冲突内容
    （以及 ours/theirs 的 git 引用），读上下文后自己改文件，然后调
    `resolve` 让脚本确认标记已清并 continue。
    """
    return emit(args, {
        "ok": True,
        "stage": "conflict",
        "conflict_stage": stage,
        "rebase_in_progress": True,
        "conflict_files": sync.get("manual", []),
        "index_files": sync.get("index_files", []),
        "next": (
            "rebase 已停在冲突点。请逐个文件读完整上下文（含 ours/theirs 原版）"
            "后自行改写，确保不留 <<<<<<< / ======= / >>>>>>> 标记，"
            "索引数字不要手改（由脚本重算），然后运行："
            "experience_write.py resolve --path <文件>（可多次）后 "
            "experience_write.py proceed"
        ),
        "token_from": token_from,
    }, 0)


def sync_before_push(args, token, store_dir, stage):
    """把本地提交 rebase 到远端目标分支。返回 pull_rebase 的结果 + dropped 标记。"""
    before = repo.head_sha(args.dir)
    r = repo.pull_rebase(args.repo, args.dir, args.branch, token=token,
                         timeout=args.timeout, index_files=INDEX_FILES,
                         store_subpath=args.subpath)
    if not r.get("ok"):
        return r
    after = repo.head_sha(args.dir)
    # "本地提交被 rebase 消化掉"的判据：HEAD 变了（rebase 确实回放过）
    # 但已经追平远端（不再领先）= 远端本来就有同样改动。
    # 不能用"工作区有差异"判断——提交之后工作区本来就是干净的，那样会
    # 把一次正常的提交误报成 noop（明明提交成功了，却告诉用户什么都没发生）。
    r["dropped"] = bool(before and after and before != after
                        and not repo.ahead_commits(args.dir, args.branch))
    return r


def push_with_one_retry(args, token, store_dir):
    """
    推送。被拒（远端又有人推了）就**重新 rebase 一次再推**，仍失败则报错。

    只重试一次是有意的：非快进被拒说明有并发写入，重试一次能覆盖绝大多数情况；
    无限重试会在真冲突时变成死循环。重试时的冲突同样交给 AI（返回 conflict）。
    """
    try:
        return repo.push(args.dir, args.branch, token=token, repo=args.repo,
                         timeout=args.timeout)
    except repo.GitError as e:
        if not getattr(e, "non_fast_forward", False):
            raise
        sync = sync_before_push(args, token, store_dir, stage="retry")
        if sync.get("conflict") or not sync.get("ok"):
            return sync
        return repo.push(args.dir, args.branch, token=token, repo=args.repo,
                         timeout=args.timeout)


def cmd_resolve(args):
    """AI 改好一个冲突文件后调用：确认没有残留标记，然后暂存。"""
    ok, why = repo.resolve_conflict_file(args.path, args.dir)
    if not ok:
        return emit(args, {"ok": False, "error": why, "path": args.path}, 10)
    return emit(args, {"ok": True, "stage": "resolved", "path": args.path,
                       "note": why}, 0)


def cmd_proceed(args):
    """冲突都处理完了：继续 rebase（可能还有新冲突）→ 重算索引 → 推送。"""
    token, token_from = repo.resolve_token(args.repo, args.token)

    # 还有没解的冲突文件就继续，等于让 git 拿半成品往下走
    pending = repo.conflicted_files(args.dir)
    if pending:
        return emit(args, {
            "ok": False, "stage": "conflict",
            "error": "仍有冲突文件未处理：" + "、".join(pending),
            "unresolved": pending,
        }, 12)

    store_dir = os.path.join(args.dir, args.subpath)

    # 索引必须在冲突解决后重算：两边都新增条目时，数字只有重算才对
    sync_res = run_index("sync", store_dir)
    if sync_res.get("changed"):
        repo.stage_all(args.dir, args.subpath)

    r = repo.continue_rebase(args.dir, args.branch, timeout=args.timeout,
                             index_files=INDEX_FILES)
    if r.get("conflict"):
        # rebase 逐个提交回放，可能又冒出冲突 → 仍交给 AI
        return conflict_pause(args, r, stage="proceed", token_from=token_from)
    if not r.get("ok"):
        die(11, "继续 rebase 失败")

    verify = run_index("verify", store_dir)
    if not verify.get("ok"):
        die(6, f"冲突处理完成后索引校验未通过："
               f"{json.dumps(verify.get('mismatches'), ensure_ascii=False)}")

    who = getattr(args, "approved_by", None) or args.user
    pushed = push_with_one_retry(args, token, store_dir)
    if isinstance(pushed, dict) and pushed.get("conflict"):
        return conflict_pause(args, pushed, stage="push-retry",
                              token_from=token_from)
    sha = pushed or repo.head_sha(args.dir)
    return emit(args, {"ok": True, "stage": "pushed", "commit": sha,
                       "token_from": token_from, "approved_by": who,
                       "index_recomputed": sync_res.get("changed", [])}, 0)


def check_approval(args, store_dir):
    """
    确认"人已经在这个会话里看过并同意"。

    审核发生在 AI 会话中——用户看过 prepare 输出的 diff 后明确表示同意，
    AI 才会带 --approved 调 commit。脚本能做的校验只有两件事：
      1. 确实存在 prepare 阶段留下的待审记录（不是凭空提交）；
      2. 调用方显式声明已获同意（--approved）。

    这条门是**流程约束**，不是密码学保证：AI 不能替用户点通过，也不该
    在用户没说同意时加 --approved。真正的兜底是人的那一声确认。
    """
    rec = review_record_path(store_dir)
    if not os.path.isfile(rec):
        return "unknown", "找不到待审记录（未先执行 prepare？）", None
    if not getattr(args, "approved", False):
        return "pending", "尚未确认：需用户在当前会话中明确同意后加 --approved", None
    return "approve", "会话内人工确认", getattr(args, "approved_by", None)


def emit(args, payload, code):
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)) or ".", exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
    print(json.dumps(payload, ensure_ascii=False))
    return code


def main():
    ap = argparse.ArgumentParser(
        description="经验写入（两阶段：准备待审 → 审核通过后提交推送）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--repo", default=repo.DEFAULT_REPO, help="仓库地址")
        p.add_argument("--branch", default=repo.DEFAULT_BRANCH, help="分支")
        p.add_argument("--dir", default=repo.DEFAULT_DIR, help="本地克隆目录")
        p.add_argument("--subpath", default=repo.DEFAULT_SUBPATH, help="库在仓库里的子目录")
        p.add_argument("--token", default=None, help="访问 token（优先级最高）")
        p.add_argument("--timeout", type=int, default=180, help="单条 git 命令超时")
        p.add_argument("--out", default=None, help="结果 JSON 写到该路径")
        p.add_argument("--user", default=os.environ.get("OPS_USER_NAME"),
                       help="提交人显示名（缺省取环境变量 OPS_USER_NAME，由平台按 aTrust 登录态注入）")
        p.add_argument("--email", default=os.environ.get("OPS_USER_EMAIL"),
                       help="提交邮箱（缺省取环境变量 OPS_USER_EMAIL，由平台注入）")

    p1 = sub.add_parser("prepare", help="第一阶段：同步并准备待审")
    common(p1)
    p1.add_argument("--op", required=True, choices=["create", "update", "delete"])
    p1.add_argument("--file", required=True, help="目标经验文件（仓库内相对 experience/ 的路径）")
    p1.add_argument("--title", required=True, help="经验标题（用于提交信息与会话标题）")
    p1.add_argument("--body-file", default=None, help="create 的正文文件")
    p1.add_argument("--skip-write", action="store_true",
                    help="AI 已直接编辑过文件，脚本不再写正文（update/delete 用）")
    p1.add_argument("--expected-id", default=None,
                    help="draft 已分配的经验ID；与条目里的不一致会拒绝")

    p2 = sub.add_parser("commit", help="第二阶段：用户在会话中确认后提交推送")
    common(p2)
    p2.add_argument("--approved", action="store_true",
                    help="用户已在当前会话中明确同意本次改动（不加即拒绝提交）")
    p2.add_argument("--approved-by", default=None, help="确认人的显示名（记入提交信息）")
    p2.add_argument("--op", default="create", help="操作类型（仅用于提交信息）")
    p2.add_argument("--title", default="经验更新", help="标题（仅用于提交信息/查经验ID）")
    p2.add_argument("--file", default=None, help="条目所在文件（用于查经验ID，可选）")
    p2.add_argument("--message", default=None, help="自定义提交信息")

    # 冲突介入：AI 改完文件后登记 → 全部处理完后继续 rebase
    p3 = sub.add_parser("resolve", help="AI 已改好某个冲突文件，确认无标记并暂存")
    common(p3)
    p3.add_argument("--path", required=True, help="冲突文件路径（仓库内相对路径）")

    p_draft = sub.add_parser(
        "draft", help="生成草稿（纯本地，不碰 git/索引/待审记录）")
    p_draft.add_argument("--op", default="create", choices=["create", "update"],
                         help="新增在草稿里分配经验ID；更新必须保留原ID")
    p_draft.add_argument("--title", required=True, help="草稿标题")
    p_draft.add_argument("--body-file", default=None, help="草稿正文文件")
    p_draft.add_argument("--summary", default=None, help="草稿正文（与 --body-file 二选一）")
    p_draft.add_argument("--file", default=None, help="拟写入的经验文件（仅记录意图，不写盘）")
    p_draft.add_argument("--labels", default=None, help="标签，逗号分隔")
    p_draft.add_argument("--applicable-scenario", default=None, help="适用场景")
    p_draft.add_argument("--trigger-condition", default=None, help="触发条件")
    p_draft.add_argument("--out", default=None, help="结果 JSON 写到该路径")
    # 接受但**不使用**：为了让调用方可以拿同一套参数模板调 draft 和 prepare，
    # 不必为草稿分支换参数集。draft 全程不碰仓库。
    p_draft.add_argument("--dir", default=None, help="（草稿模式不使用）")

    p4 = sub.add_parser("proceed", help="所有冲突文件已处理，继续 rebase 并推送")
    common(p4)
    p4.add_argument("--approved", action="store_true",
                    help="用户已在当前会话中确认最终结果")
    p4.add_argument("--approved-by", default=None, help="确认人显示名")
    p4.add_argument("--op", default="create", help="操作类型（仅用于提交信息）")
    p4.add_argument("--title", default="经验更新", help="标题（仅用于提交信息）")
    p4.add_argument("--message", default=None, help="自定义提交信息")

    args = ap.parse_args()
    try:
        if args.cmd == "draft":
            return cmd_draft(args)
        if args.cmd == "prepare":
            return cmd_prepare(args)
        if args.cmd == "resolve":
            return cmd_resolve(args)
        if args.cmd == "proceed":
            return cmd_proceed(args)
        return cmd_commit(args)
    except repo.GitError as e:
        return emit(args, {"ok": False, "error": str(e)}, 3)
    except RuntimeError as e:
        return emit(args, {"ok": False, "error": str(e)}, 4)


if __name__ == "__main__":
    sys.exit(main())
