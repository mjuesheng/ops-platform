#!/usr/bin/env python3
"""experience_repo / experience_write 的行为测试（不联网）。

git 全部换成假的或本地真实小仓库，重点验证控制流：
  - 冲突能自处理的自动处理、不能的重启 rebase 并报给人；
  - **未审核通过绝不提交**；
  - token 不泄漏；
  - 索引不一致时拒绝提交；
  - 永不 force push。
"""
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(os.path.dirname(HERE), "scripts")
sys.path.insert(0, SCRIPTS)

import experience_repo as R  # noqa: E402


def load_write():
    spec = importlib.util.spec_from_file_location(
        "experience_write", os.path.join(SCRIPTS, "experience_write.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FakeGit:
    def __init__(self, responses=None):
        self.calls = []
        self.responses = responses or {}

    def __call__(self, args, cwd=None, timeout=180, env=None):
        self.calls.append({"args": args, "cwd": cwd})
        joined = _strip_globals(args)
        for key, res in self.responses.items():
            if joined.startswith(key):
                return res
        return (0, "", "")

    def called(self, prefix):
        return [c for c in self.calls if _strip_globals(c["args"]).startswith(prefix)]


def _strip_globals(args):
    """去掉 `-c k=v` 这类前置全局选项，让响应键按真正的子命令匹配。"""
    i = 0
    while i < len(args):
        if args[i] == "-c":
            i += 2
        else:
            break
    return " ".join(args[i:])


class TokenTest(unittest.TestCase):
    def test_env_token(self):
        with mock.patch.dict(os.environ, {"OPS_WIKI_TOKEN": "tk"}, clear=True):
            tok, src = R.resolve_token("https://g.com/a.git")
        self.assertEqual((tok, src), ("tk", "env:OPS_WIKI_TOKEN"))

    def test_explicit_wins(self):
        with mock.patch.dict(os.environ, {"OPS_WIKI_TOKEN": "env"}, clear=True):
            tok, src = R.resolve_token("https://g.com/a.git", explicit="cli")
        self.assertEqual((tok, src), ("cli", "--token"))

    def test_no_platform_no_token(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            tok, src = R.resolve_token("https://g.com/a.git")
        self.assertIsNone(tok)
        self.assertIn("未提供", src)

    def test_auth_url_strips_existing_userinfo(self):
        # 原 URL 带凭据时不能变成两段 userinfo
        out = R.auth_url("https://oauth2:old@g.com/a.git", "new")
        self.assertEqual(out, "https://oauth2:new@g.com/a.git")
        self.assertEqual(out.count("@"), 1)

    def test_redact(self):
        self.assertNotIn("secret", R.redact("https://oauth2:secret@g.com/a.git"))


class ConflictReportTest(unittest.TestCase):
    """冲突交给 AI：脚本只如实报告，绝不自动合并。"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="expc-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _write(self, rel, text):
        p = os.path.join(self.tmp, rel)
        os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)
        return p

    def test_report_preserves_both_sides_untouched(self):
        """报告里的内容是**原始**冲突文本，脚本不改一个字节。"""
        raw = ("头\n### 甲\nfoo\n<<<<<<< HEAD\n### 甲\nfoo\n"
               "=======\n### 乙\nbar\n>>>>>>> origin/release\n")
        p = self._write("03_告警检查经验库.md", raw)
        fake = FakeGit({"diff --name-only --diff-filter=U":
                        (0, "03_告警检查经验库.md\0", "")})
        with mock.patch.object(R, "run_git", fake):
            report = R.conflict_report(self.tmp)
        self.assertEqual(len(report["files"]), 1)
        entry = report["files"][0]
        self.assertTrue(entry["has_markers"])
        self.assertEqual(entry["content"], raw)
        self.assertEqual(entry["ours_ref"], ":2:03_告警检查经验库.md")
        self.assertEqual(entry["theirs_ref"], ":3:03_告警检查经验库.md")
        # 文件本身必须原样保留（脚本不许动它）
        with open(p, encoding="utf-8") as f:
            self.assertEqual(f.read(), raw)

    def test_report_includes_oversized_file_hint(self):
        p = self._write("big.md", "x" * 100)
        fake = FakeGit({"diff --name-only --diff-filter=U": (0, "big.md\0", "")})
        with mock.patch.object(R, "run_git", fake):
            report = R.conflict_report(self.tmp, max_chars=10)
        self.assertIn("已截断", report["files"][0]["content"])

    def test_conflicted_files_parsed(self):
        fake = FakeGit({"diff --name-only --diff-filter=U": (0, "a.md\0b.md\0", "")})
        with mock.patch.object(R, "run_git", fake):
            self.assertEqual(R.conflicted_files(self.tmp), ["a.md", "b.md"])

    def test_resolve_file_rejects_remaining_markers(self):
        """AI 没改干净就登记 → 拒绝，不能把冲突标记提交上去。"""
        self._write("a.md", "<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b\n")
        fake = FakeGit()
        with mock.patch.object(R, "run_git", fake):
            ok, why = R.resolve_conflict_file("a.md", self.tmp)
        self.assertFalse(ok)
        self.assertIn("冲突标记", why)
        self.assertFalse(any("add" in " ".join(c["args"]) for c in fake.calls))

    def test_resolve_file_accepts_clean_content(self):
        self._write("a.md", "### 甲乙合并后的内容\n")
        fake = FakeGit()
        with mock.patch.object(R, "run_git", fake):
            ok, _ = R.resolve_conflict_file("a.md", self.tmp)
        self.assertTrue(ok)
        self.assertTrue(any("add" in " ".join(c["args"]) for c in fake.calls))


class RealGitTest(unittest.TestCase):
    """真实 git 仓库（中文文件名）。mock 掉 git 看不见 quotepath 这类问题。"""

    def setUp(self):
        if not shutil.which("git"):
            self.skipTest("无 git")
        self.tmp = tempfile.mkdtemp(prefix="rg-")
        self.work = os.path.join(self.tmp, "w")
        os.makedirs(os.path.join(self.work, "experience"))
        self.git("init")
        self.git("config", "user.email", "a@a")
        self.git("config", "user.name", "a")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def git(self, *args):
        p = subprocess.run(["git"] + list(args), cwd=self.work,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def test_chinese_paths_not_escaped(self):
        rel = "experience/03_告警检查经验库.md"
        with open(os.path.join(self.work, rel), "w", encoding="utf-8") as f:
            f.write("### 甲\n")
        R.stage_all(self.work)
        self.assertEqual(R.changed_files(self.work), [rel])
        self.assertIn(rel, R.diff_text(self.work))

    def test_conflict_is_reported_not_merged(self):
        """真实仓库冲突：脚本必须原样报告，绝不自动合并。"""
        rel = "experience/03_告警检查经验库.md"
        with open(os.path.join(self.work, rel), "w", encoding="utf-8") as f:
            f.write("### 甲\n甲内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "init")
        self.git("branch", "-M", "release")
        self.git("checkout", "-qb", "other")
        with open(os.path.join(self.work, rel), "a", encoding="utf-8") as f:
            f.write("\n### 乙\n乙内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "乙")
        self.git("checkout", "-q", "release")
        with open(os.path.join(self.work, rel), "a", encoding="utf-8") as f:
            f.write("\n### 丙\n丙内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "丙")

        p = subprocess.run(["git", "rebase", "other"], cwd=self.work,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertNotEqual(p.returncode, 0)

        self.assertEqual(R.conflicted_files(self.work), [rel])
        report = R.conflict_report(self.work)
        self.assertEqual(len(report["files"]), 1)
        entry = report["files"][0]
        # 冲突双方都必须出现在报告里，供 AI 判断
        self.assertIn("丙内容", entry["content"])
        self.assertIn("乙内容", entry["content"])
        self.assertIn("<<<<<<<", entry["content"])
        # 文件未被脚本改动
        with open(os.path.join(self.work, rel), encoding="utf-8") as f:
            on_disk = f.read()
        self.assertEqual(on_disk, entry["content"])

        # 未改干净时登记 → 拒绝
        ok, why = R.resolve_conflict_file(rel, self.work)
        self.assertFalse(ok)
        self.assertIn("冲突标记", why)

    def test_ai_resolution_then_continue(self):
        """AI 改好文件 → 登记 → continue rebase 成功。"""
        rel = "experience/03_告警检查经验库.md"
        with open(os.path.join(self.work, rel), "w", encoding="utf-8") as f:
            f.write("### 甲\n甲内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "init")
        self.git("branch", "-M", "release")
        self.git("checkout", "-qb", "other")
        with open(os.path.join(self.work, rel), "a", encoding="utf-8") as f:
            f.write("\n### 乙\n乙内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "乙")
        self.git("checkout", "-q", "release")
        with open(os.path.join(self.work, rel), "a", encoding="utf-8") as f:
            f.write("\n### 丙\n丙内容\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "丙")
        subprocess.run(["git", "rebase", "other"], cwd=self.work,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        # 模拟 AI 读完两侧上下文后写出的合并结果
        with open(os.path.join(self.work, rel), "w", encoding="utf-8") as f:
            f.write("### 甲\n甲内容\n\n### 乙\n乙内容\n\n### 丙\n丙内容\n")
        ok, _ = R.resolve_conflict_file(rel, self.work)
        self.assertTrue(ok)
        r = R.continue_rebase(self.work, "other")
        self.assertTrue(r["ok"])
        # 线性历史，两侧内容都在
        log = self.git("log", "--oneline")
        self.assertIn("乙", log)
        with open(os.path.join(self.work, rel), encoding="utf-8") as f:
            text = f.read()
        for piece in ("甲内容", "乙内容", "丙内容"):
            self.assertIn(piece, text)


class PullRebaseTest(unittest.TestCase):
    def test_clean_rebase_returns_ok(self):
        fake = FakeGit({"rebase origin/release": (0, "", "")})
        with mock.patch.object(R, "run_git", fake):
            r = R.pull_rebase("https://g.com/a.git", "/tmp/x", "release")
        self.assertTrue(r["ok"])
        self.assertFalse(r["conflict"])

    def test_conflict_keeps_rebase_and_reports(self):
        """冲突时不 abort、不合并，把 rebase 留在原地交给 AI。"""
        d = tempfile.mkdtemp(prefix="pr-")
        try:
            with open(os.path.join(d, "a.md"), "w", encoding="utf-8") as f:
                f.write("<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b\n")
            fake = FakeGit({
                "rebase origin/release": (1, "", "CONFLICT"),
                "diff --name-only --diff-filter=U": (0, "a.md\0", ""),
            })
            with mock.patch.object(R, "run_git", fake):
                r = R.pull_rebase("https://g.com/a.git", d, "release")
            self.assertFalse(r["ok"])
            self.assertTrue(r["conflict"])
            self.assertEqual(len(r["manual"]), 1)
            # 绝不 abort（abort 会丢掉 AI 要看的冲突现场）
            self.assertFalse(any("rebase --abort" in " ".join(c["args"])
                                 for c in fake.calls))
            self.assertFalse(any("rebase --continue" in " ".join(c["args"])
                                 for c in fake.calls))
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_abort_on_conflict_when_asked(self):
        d = tempfile.mkdtemp(prefix="pr-")
        try:
            with open(os.path.join(d, "a.md"), "w", encoding="utf-8") as f:
                f.write("<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> b\n")
            fake = FakeGit({
                "rebase origin/release": (1, "", "CONFLICT"),
                "diff --name-only --diff-filter=U": (0, "a.md\0", ""),
            })
            with mock.patch.object(R, "run_git", fake):
                r = R.pull_rebase("https://g.com/a.git", d, "release",
                                  abort_on_conflict=True)
            self.assertFalse(r["ok"])
            self.assertTrue(r["aborted"])
            self.assertTrue(any("rebase --abort" in " ".join(c["args"])
                                for c in fake.calls))
        finally:
            shutil.rmtree(d, ignore_errors=True)


class PushTest(unittest.TestCase):
    def test_push_never_forces(self):
        fake = FakeGit()
        with mock.patch.object(R, "run_git", fake):
            R.push("/tmp/x", "release", token="t", repo="https://g.com/a.git")
        for c in fake.calls:
            joined = " ".join(c["args"])
            self.assertNotIn("--force", joined)
            self.assertNotIn("-f ", joined + " ")

    def test_rejection_message_mentions_resync(self):
        fake = FakeGit({"push": (1, "", "! [rejected] non-fast-forward")})
        with mock.patch.object(R, "run_git", fake):
            with self.assertRaises(R.GitError) as ctx:
                R.push("/tmp/x", "release", repo="https://g.com/a.git")
        self.assertIn("重新同步", str(ctx.exception))


class ApprovalGateTest(unittest.TestCase):
    """未获用户确认绝不能提交——这是流程的安全底线。

    审核发生在 AI 会话里：用户看过 prepare 输出的 diff 后明确同意，AI 才加
    --approved。脚本能校验的是"确有待审记录"和"调用方声明已获同意"。
    """

    def setUp(self):
        self.mod = load_write()
        self.tmp = tempfile.mkdtemp(prefix="expw-")
        self.store = os.path.join(self.tmp, "experience")
        os.makedirs(self.store, exist_ok=True)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _args(self, **kw):
        base = dict(dir=self.tmp, subpath="experience", repo="https://g.com/a.git",
                    branch="release", token="t", timeout=10, out=None,
                    approved=False, approved_by=None, user="某甲", email=None,
                    op="create", title="测试", message=None)
        base.update(kw)
        return mock.Mock(**base)

    def _write_record(self):
        rec = self.mod.review_record_path(self.store)
        os.makedirs(os.path.dirname(rec), exist_ok=True)
        with open(rec, "w", encoding="utf-8") as f:
            json.dump({"op": "create"}, f)

    def test_no_record_blocks_commit(self):
        """没走过 prepare 就提交 → 拒绝。"""
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = True
            mrepo.changed_files.return_value = ["experience/a.md"]
            mrepo.GitError = R.GitError
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_commit(self._args(approved=True))
            self.assertEqual(ctx.exception.code, 7)
            mrepo.commit.assert_not_called()

    def test_record_but_not_approved_blocks_commit(self):
        """有待审记录、但用户还没同意（没加 --approved）→ 拒绝。"""
        self._write_record()
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = True
            mrepo.changed_files.return_value = ["experience/a.md"]
            mrepo.GitError = R.GitError
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_commit(self._args(approved=False))
            self.assertEqual(ctx.exception.code, 7)
            mrepo.commit.assert_not_called()

    def test_approved_commits_and_pushes(self):
        self._write_record()
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = True
            mrepo.changed_files.side_effect = [["experience/a.md"], ["experience/a.md"]]
            mrepo.resolve_token.return_value = ("t", "--token")
            mrepo.pull_rebase.return_value = {"ok": True, "resolved": [], "manual": []}
            mrepo.head_sha.side_effect = ["sha-before", "sha-after"]
            mrepo.ahead_commits.return_value = ["c1"]
            mrepo.commit.return_value = "abc123"
            mrepo.push.return_value = "abc123"
            mrepo.GitError = R.GitError
            out = io.StringIO()
            with redirect_stdout(out):
                self.mod.cmd_commit(self._args(approved=True))
            payload = json.loads(out.getvalue())
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["stage"], "pushed")
            self.assertEqual(payload["commit"], "abc123")
            mrepo.commit.assert_called_once()
            mrepo.push.assert_called_once()

    def test_index_mismatch_blocks_before_git(self):
        self._write_record()
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": False, "mismatches": [{"k": 1}]}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = True
            mrepo.changed_files.return_value = ["experience/a.md"]
            mrepo.GitError = R.GitError
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_commit(self._args(approved=True))
            self.assertEqual(ctx.exception.code, 6)
            mrepo.commit.assert_not_called()

    def test_conflict_pauses_and_hands_to_ai(self):
        """冲突 → 输出 stage=conflict 与冲突原文，等 AI 处理；不推送。"""
        self._write_record()
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = True
            mrepo.changed_files.return_value = ["experience/a.md"]
            mrepo.resolve_token.return_value = ("t", "--token")
            mrepo.pull_rebase.return_value = {
                "ok": False, "conflict": True, "aborted": False,
                "index_files": [],
                "manual": [{"file": "x.md", "content": "<<<<<<< HEAD\nA\n=======\nB\n>>>>>>>",
                            "has_markers": True, "exists": True,
                            "ours_ref": ":2:x.md", "theirs_ref": ":3:x.md"}],
            }
            mrepo.commit.return_value = "abc123"
            mrepo.GitError = R.GitError
            out = io.StringIO()
            with redirect_stdout(out):
                self.mod.cmd_commit(self._args(approved=True))
            payload = json.loads(out.getvalue())
        self.assertEqual(payload["stage"], "conflict")
        self.assertIn("<<<<<<<", payload["conflict_files"][0]["content"])
        self.assertIn("resolve", payload["next"])
        # 本地提交已发生，但冲突未处理 → **绝不能推送**
        mrepo.commit.assert_called_once()
        mrepo.push.assert_not_called()

    def test_no_remote_reports_failure(self):
        """没有远端就推不出去 → 明确失败，不能只做本地提交还报成功。"""
        self._write_record()
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo.is_repo.return_value = True
            mrepo.has_remote.return_value = False
            mrepo.changed_files.return_value = ["experience/a.md"]
            mrepo.resolve_token.return_value = ("t", "--token")
            mrepo.GitError = R.GitError
            out = io.StringIO()
            with redirect_stdout(out):
                code = self.mod.cmd_commit(self._args(approved=True))
            payload = json.loads(out.getvalue())
        self.assertEqual(code, 13)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["stage"], "not_pushed")
        self.assertIn("无法推送", payload["error"])
        # 连本地提交都不做，避免留下一个"看起来已入库"的提交
        mrepo.commit.assert_not_called()
        mrepo.pull_rebase.assert_not_called()
        mrepo.push.assert_not_called()

    def test_push_retry_after_non_fast_forward(self):
        """被拒 → 重新同步 → 再推一次。判据是结构化标记，不是错误消息措辞。"""
        calls = {"push": 0, "sync": 0}
        err = R.GitError("push 失败（远端有新提交，需重新同步后再次审核）：rejected")
        err.non_fast_forward = True

        def fake_push(_dir, _br, token=None, repo=None, timeout=180):
            calls["push"] += 1
            if calls["push"] == 1:
                raise err
            return "deadbeef"

        def fake_sync(*a, **k):
            calls["sync"] += 1
            return {"ok": True, "resolved": [], "manual": []}

        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(mrepo, "push", side_effect=fake_push), \
             mock.patch.object(self.mod, "sync_before_push", side_effect=fake_sync):
            mrepo.GitError = R.GitError
            self.assertEqual(self.mod.push_with_one_retry(self._args(), "t", self.tmp),
                             "deadbeef")
        self.assertEqual(calls["push"], 2)
        self.assertEqual(calls["sync"], 1)

    def test_push_retry_returns_conflict_to_ai(self):
        """重试时的同步冲突也要交给 AI，不能直接抛错或强推。"""
        err = R.GitError("push 失败：rejected")
        err.non_fast_forward = True
        sync_res = {"ok": False, "conflict": True, "aborted": False,
                    "manual": [{"file": "x.md"}], "index_files": []}
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(mrepo, "push", side_effect=err), \
             mock.patch.object(self.mod, "sync_before_push", return_value=sync_res):
            mrepo.GitError = R.GitError
            r = self.mod.push_with_one_retry(self._args(), "t", self.tmp)
        self.assertEqual(r["stage"] if isinstance(r, dict) and "stage" in r else None,
                         None)
        self.assertTrue(r.get("conflict"))

    def test_push_retry_not_triggered_for_other_errors(self):
        err = R.GitError("push 失败：authentication failed")
        err.non_fast_forward = False
        with mock.patch.object(self.mod, "repo") as mrepo, \
             mock.patch.object(mrepo, "push", side_effect=err):
            mrepo.GitError = R.GitError
            with self.assertRaises(R.GitError):
                self.mod.push_with_one_retry(self._args(), "t", self.tmp)


class DraftIdTest(unittest.TestCase):
    """新增自动分配 8 位经验ID；更新必须保留原ID。"""

    def setUp(self):
        self.mod = load_write()
        self.tmp = tempfile.mkdtemp(prefix="expd-")
        self.body = os.path.join(self.tmp, "body.md")
        self._write_body("| **经验描述** | x |")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _write_body(self, row):
        with open(self.body, "w", encoding="utf-8") as f:
            f.write(f"### 新经验\n| 属性 | 值 |\n|------|-----|\n{row}\n内容\n")

    def _args(self, **kw):
        base = dict(dir=self.tmp, subpath="experience", title="新经验",
                    body_file=self.body, summary=None,
                    file="00_ops_exp/03_经验库.md", labels="", out=None,
                    applicable_scenario="", trigger_condition="", op="create")
        base.update(kw)
        return mock.Mock(**base)

    def test_create_draft_assigns_8char_id(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = self.mod.cmd_draft(self._args())
        payload = json.loads(out.getvalue())
        self.assertEqual(code, 0)
        self.assertRegex(payload["experience_id"], r"^[0-9a-f]{8}$")
        self.assertIn(f"| **经验ID** | {payload['experience_id']} |", payload["body_md"])

    def test_update_draft_preserves_existing_id(self):
        self._write_body("| **经验ID** | deadbeef |\n| **经验描述** | x |")
        out = io.StringIO()
        with redirect_stdout(out):
            self.mod.cmd_draft(self._args(op="update"))
        payload = json.loads(out.getvalue())
        self.assertEqual(payload["experience_id"], "deadbeef")
        self.assertIn("| **经验ID** | deadbeef |", payload["body_md"])

    def test_update_draft_without_id_is_rejected(self):
        with self.assertRaises(SystemExit) as ctx:
            with redirect_stdout(io.StringIO()):
                self.mod.cmd_draft(self._args(op="update"))
        self.assertEqual(ctx.exception.code, 2)


class SectionIdTest(unittest.TestCase):
    """按标题定位条目时必须跳过代码块里的模板示例。"""

    def setUp(self):
        self.mod = load_write()
        self.tmp = tempfile.mkdtemp(prefix="exps-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_section_span_skips_fenced_example(self):
        text = (
            "### 真经验\n\n| 属性 | 值 |\n|------|-----|\n"
            "| **经验描述** | x |\n\n"
            "```markdown\n### 经验名称\n| **经验描述** | 模板 |\n```\n"
        )
        span = self.mod._section_span(text, "经验名称")
        self.assertIsNone(span)

    def test_ensure_entry_id_skips_fenced_example(self):
        path = os.path.join(self.tmp, "库.md")
        with open(path, "w", encoding="utf-8") as f:
            f.write(
                "```markdown\n### 经验名称\n| 属性 | 值 |\n|------|-----|\n"
                "| **经验描述** | 模板 |\n```\n\n"
                "### 经验名称\n\n| 属性 | 值 |\n|------|-----|\n"
                "| **经验描述** | 真条目 |\n"
            )
        eid = self.mod.ensure_entry_id_in_file(path, "经验名称")
        self.assertRegex(eid, r"^[0-9a-f]{8}$")
        with open(path, encoding="utf-8") as f:
            text = f.read()
        self.assertNotIn(f"| **经验ID** | {eid} |\n| **经验描述** | 模板 |", text)
        self.assertIn(f"| **经验ID** | {eid} |\n| **经验描述** | 真条目 |", text)


class PrepareTest(unittest.TestCase):
    def setUp(self):
        self.mod = load_write()
        self.tmp = tempfile.mkdtemp(prefix="expp-")
        self.store = os.path.join(self.tmp, "experience")
        os.makedirs(self.store, exist_ok=True)
        self.body = os.path.join(self.tmp, "body.md")
        with open(self.body, "w", encoding="utf-8") as f:
            f.write("### 新经验\n| 属性 | 值 |\n|------|-----|\n| **经验描述** | x |\n内容\n")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _args(self, **kw):
        base = dict(dir=self.tmp, subpath="experience", repo="https://g.com/a.git",
                    branch="release", token="t", timeout=10, out=None,
                    op="create", file="00_ops_exp/03_告警检查经验库.md",
                    title="新经验", body_file=self.body, skip_write=False,
                    user="某甲", email=None)
        base.update(kw)
        return mock.Mock(**base)

    def _repo_mock(self):
        mrepo = mock.Mock()
        mrepo.is_repo.return_value = True
        mrepo.has_remote.return_value = True
        mrepo.resolve_token.return_value = ("t", "--token")
        mrepo.ahead_commits.return_value = []
        mrepo.is_dirty.return_value = False
        mrepo.pull_rebase.return_value = {"ok": True, "resolved": [], "manual": []}
        mrepo.changed_files.return_value = ["experience/00_ops_exp/03.md"]
        mrepo.diff_text.return_value = "+### 新经验"
        mrepo.head_sha.return_value = "abc"
        mrepo.GitError = R.GitError
        return mrepo

    def test_prepare_returns_diff_and_writes_record(self):
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": True, "changed": ["idx"]}):
            out = io.StringIO()
            with redirect_stdout(out):
                code = self.mod.cmd_prepare(self._args())
            payload = json.loads(out.getvalue())
        self.assertEqual(code, 0)
        self.assertEqual(payload["stage"], "awaiting_review")
        self.assertRegex(payload["experience_id"], r"^[0-9a-f]{8}$")
        # diff 是审核的唯一依据，必须完整返回给 AI 展示
        self.assertIn("+### 新经验", payload["diff"])
        self.assertTrue(os.path.isfile(payload["review_file"]))
        self.assertIn("--approved", payload["next"])
        # 不再有任何平台会话概念
        self.assertNotIn("session_id", json.dumps(payload))

    def test_prepare_without_remote_skips_sync(self):
        mrepo = self._repo_mock()
        mrepo.has_remote.return_value = False
        with mock.patch.object(self.mod, "repo", mrepo), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": True, "changed": []}):
            out = io.StringIO()
            with redirect_stdout(out):
                self.mod.cmd_prepare(self._args())
            payload = json.loads(out.getvalue())
        self.assertEqual(payload["stage"], "awaiting_review")
        self.assertTrue(os.path.isfile(payload["review_file"]))
        mrepo.pull_rebase.assert_not_called()

    def test_prepare_fails_when_no_change(self):
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index", return_value={"ok": True}):
            mrepo = self.mod.repo
            mrepo.changed_files.return_value = []
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_prepare(self._args())
            self.assertEqual(ctx.exception.code, 5)

    def _write_entry(self, id_row):
        d = os.path.join(self.store, "00_ops_exp")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "03_告警检查经验库.md")
        with open(path, "w", encoding="utf-8") as f:
            f.write("### 新经验\n\n| 属性 | 值 |\n|------|-----|\n"
                    f"{id_row}| **经验描述** | x |\n")
        return path

    def _update_args(self, **kw):
        return self._args(op="update", skip_write=True, **kw)

    def test_update_prepare_keeps_id(self):
        self._write_entry("| **经验ID** | deadbeef |\n")
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": True, "changed": []}):
            out = io.StringIO()
            with redirect_stdout(out):
                code = self.mod.cmd_prepare(self._update_args())
            payload = json.loads(out.getvalue())
        self.assertEqual(code, 0)
        self.assertEqual(payload["experience_id"], "deadbeef")

    def test_update_prepare_rejects_missing_id(self):
        self._write_entry("")
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": True, "changed": []}):
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_prepare(self._update_args())
        self.assertEqual(ctx.exception.code, 6)

    def test_update_prepare_rejects_id_change(self):
        self._write_entry("| **经验ID** | deadbeef |\n")
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": True, "changed": []}):
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_prepare(self._update_args(expected_id="cafebabe"))
        self.assertEqual(ctx.exception.code, 2)

    def test_prepare_fails_when_index_unverified(self):
        with mock.patch.object(self.mod, "repo", self._repo_mock()), \
             mock.patch.object(self.mod, "run_index",
                               return_value={"ok": False, "mismatches": [{"x": 1}]}):
            with self.assertRaises(SystemExit) as ctx:
                with redirect_stdout(io.StringIO()):
                    self.mod.cmd_prepare(self._args())
            self.assertEqual(ctx.exception.code, 6)


class IndexCliTest(unittest.TestCase):
    """共用的索引实现必须真的能跑（技能与平台共用同一份）。"""

    def test_cli_verify_on_real_wiki(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("无 node")
        wiki = "/config/workspace_ops/wiki-ops-experience/experience"
        if not os.path.isdir(wiki):
            self.skipTest("无 wiki 克隆")
        cli = os.path.join(SCRIPTS, "lib", "index_cli.js")
        p = subprocess.run([node, cli, "--root", wiki, "verify"],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        data = json.loads(p.stdout)
        self.assertTrue(data["ok"], data)

    def test_cli_reports_missing_root(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("无 node")
        cli = os.path.join(SCRIPTS, "lib", "index_cli.js")
        p = subprocess.run([node, cli, "--root", "/nope/nope", "verify"],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 2)


class CommitIdentityTest(unittest.TestCase):
    """
    提交人溯源：author 必须是平台注入的真人（aTrust 登录态），
    不能是执行机的机器账号，也不能被审核人顶替。
    """

    def setUp(self):
        if not shutil.which("git"):
            self.skipTest("无 git")
        self.tmp = tempfile.mkdtemp(prefix="ident-")
        self.work = os.path.join(self.tmp, "w")
        os.makedirs(self.work)
        self._git("init")
        # 机器身份故意设成平台账号：如果脚本没显式注入，author 就会是这个
        self._git("config", "user.email", "user8@example.com")
        self._git("config", "user.name", "dfx-ops-console")
        with open(os.path.join(self.work, "f.txt"), "w", encoding="utf-8") as f:
            f.write("x\n")
        R.stage_all(self.work)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _git(self, *args):
        p = subprocess.run(["git"] + list(args), cwd=self.work,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def _ident(self, rev="HEAD"):
        return self._git("log", "-1", "--format=%an|%ae|%cn|%ce", rev).strip()

    def test_name_and_email_together_become_author_and_committer(self):
        R.commit(self.work, "msg", user_name="郝伟", user_email="user6@example.com")
        self.assertEqual(self._ident(), "郝伟|user6@example.com|郝伟|user6@example.com")

    def test_name_only_does_not_produce_half_human_signature(self):
        """只给姓名不给邮箱时，绝不能变成 `郝伟 <dfx-ops-console@...>`。"""
        R.commit(self.work, "msg", user_name="郝伟")
        self.assertEqual(self._ident(), "dfx-ops-console|user8@example.com|"
                                        "dfx-ops-console|user8@example.com")

    def test_email_only_falls_back_entirely(self):
        R.commit(self.work, "msg", user_email="user6@example.com")
        self.assertEqual(self._ident(), "dfx-ops-console|user8@example.com|"
                                        "dfx-ops-console|user8@example.com")

    def test_author_equals_committer(self):
        R.commit(self.work, "msg", user_name="郝伟", user_email="user6@example.com")
        an, ae, cn, ce = self._ident().split("|")
        self.assertEqual((an, ae), (cn, ce))


class CommitMessageTest(unittest.TestCase):
    """提交信息里要能看出：谁审的、谁署的名、身份从哪来。"""

    def setUp(self):
        self.W = load_write()

    def test_reviewer_and_author_both_recorded(self):
        m = self.W.commit_message("create", "某经验", "59032",
                                  author="郝伟", email="user6@example.com")
        self.assertIn("经验(新增): 某经验", m)
        self.assertIn("by:59032", m)
        self.assertIn("author:郝伟", m)

    def test_author_only_no_reviewer(self):
        m = self.W.commit_message("update", "t", None, author="郝伟")
        self.assertIn("author:郝伟", m)
        self.assertNotIn("by:", m)

    def test_email_only_recorded_as_author_email(self):
        m = self.W.commit_message("create", "t", "59032", email="user6@example.com")
        self.assertIn("author-email:user6@example.com", m)

    def test_no_identity_no_tags(self):
        self.assertEqual(self.W.commit_message("create", "t", None), "经验(新增): t")


class AuthorResolutionTest(unittest.TestCase):
    """
    端到端：环境变量（平台注入的 aTrust 身份）→ 真实提交署名。
    同时验证审核人不会顶替提交人。
    """

    def setUp(self):
        if not shutil.which("git"):
            self.skipTest("无 git")
        self.tmp = tempfile.mkdtemp(prefix="author-")
        self.work = os.path.join(self.tmp, "w")
        os.makedirs(os.path.join(self.work, "experience"))
        self.approvals = os.path.join(self.tmp, "approvals")
        self.W = load_write()

        self._git("init")
        self._git("config", "user.email", "user8@example.com")
        self._git("config", "user.name", "dfx-ops-console")
        with open(os.path.join(self.work, "experience", "a.md"), "w", encoding="utf-8") as f:
            f.write("### 甲\n")
        self._git("add", "-A")
        self._git("commit", "-qm", "init")
        # 经验必须真正推到远端才算成功，这里给测试仓配一个本地裸远端
        self.remote = os.path.join(self.tmp, "remote.git")
        subprocess.run(["git", "init", "--bare", self.remote],
                       check=True, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        self._git("remote", "add", "origin", self.remote)
        self._git("push", "origin", "HEAD:master")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _git(self, *args):
        p = subprocess.run(["git"] + list(args), cwd=self.work,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def _run_commit(self, env_extra, extra_args=()):
        """
        直接调 experience_write 的 commit 子命令。
        check_approval 需要待审记录，这里 mock 掉它，只验证身份这一段。
        """
        with open(os.path.join(self.work, "experience", "a.md"), "a", encoding="utf-8") as f:
            f.write("\n### 乙\n")
        R.stage_all(self.work)

        # store_dir = --dir + --subpath，指向仓库自己的 experience 目录
        argv = ["experience_write.py", "commit",
                "--dir", self.work, "--subpath", "experience",
                "--repo", self.work, "--branch", "master", "--approved",
                "--op", "update", "--title", "甲"] + list(extra_args)
        env = dict(os.environ)
        env.pop("OPS_USER_NAME", None)
        env.pop("OPS_USER_EMAIL", None)
        env.update(env_extra)
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(self.W, "check_approval",
                                  return_value=("approve", "", "59032")), \
                mock.patch.object(self.W, "run_index",
                                  return_value={"ok": True}), \
                mock.patch.object(sys, "argv", argv), \
                redirect_stdout(io.StringIO()) as out:
            rc = 0
            try:
                self.W.main()
            except SystemExit as e:
                rc = e.code or 0
        ident = self._git("log", "-1", "--format=%an|%ae|%cn|%ce|%s").strip()
        return rc, ident, out.getvalue()

    def test_env_identity_becomes_author(self):
        rc, ident, _ = self._run_commit({
            "OPS_USER_NAME": "郝伟", "OPS_USER_EMAIL": "user6@example.com",
        })
        self.assertEqual(rc, 0)
        an, ae, cn, ce, subj = ident.split("|", 4)
        self.assertEqual(an, "郝伟")
        self.assertEqual(ae, "user6@example.com")
        self.assertEqual((an, ae), (cn, ce))
        self.assertIn("author:郝伟", subj)

    def test_reviewer_does_not_replace_author(self):
        """审核人是 59032，但没注入身份 → author 不能变成审核人名。"""
        rc, ident, _ = self._run_commit({})
        self.assertEqual(rc, 0)
        an, ae, _, _, subj = ident.split("|", 4)
        self.assertEqual(an, "dfx-ops-console")   # 回落 git config，不是 who
        self.assertIn("by:59032", subj)         # 审核人仍留痕

    def test_half_identity_not_used(self):
        """只注入了姓名 → 不产生 `郝伟 <dfx-ops-console@...>` 这种半人半机署名。"""
        rc, ident, _ = self._run_commit({"OPS_USER_NAME": "郝伟"})
        self.assertEqual(rc, 0)
        an, ae, _, _, _ = ident.split("|", 4)
        self.assertEqual(an, "dfx-ops-console")
        self.assertEqual(ae, "user8@example.com")


class DirtyScopeTest(unittest.TestCase):
    """脏工作区的判定范围：无关产物不能阻断经验写入。"""

    def setUp(self):
        if not shutil.which("git"):
            self.skipTest("无 git")
        self.tmp = tempfile.mkdtemp(prefix="ds-")
        self.work = os.path.join(self.tmp, "w")
        os.makedirs(os.path.join(self.work, "experience", "00_ops_exp"))
        self._git("init")
        self._git("config", "user.email", "a@a")
        self._git("config", "user.name", "a")
        with open(os.path.join(self.work, "experience", "00_ops_exp", "a.md"), "w",
                  encoding="utf-8") as f:
            f.write("# a\n")
        self._git("add", "-A")
        self._git("commit", "-qm", "init")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _git(self, *args):
        p = subprocess.run(["git"] + list(args), cwd=self.work,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def _touch(self, rel):
        full = os.path.join(self.work, rel)
        os.makedirs(os.path.dirname(full) or ".", exist_ok=True)
        with open(full, "w", encoding="utf-8") as f:
            f.write("x")

    def test_clean_repo_has_no_blocking(self):
        blocking, ignorable = R.dirty_entries(self.work)
        self.assertEqual(blocking, [])
        self.assertEqual(ignorable, [])

    def test_unrelated_last_sync_is_ignorable(self):
        """产品索引流程留下的 .last-sync 不能阻断经验写入。"""
        self._touch(".last-sync")
        blocking, ignorable = R.dirty_entries(self.work)
        self.assertEqual(blocking, [])
        self.assertEqual(ignorable, [".last-sync"])

    def test_pending_review_record_is_ignorable(self):
        """本技能自己的待审记录不能把自己堵死（自噬循环）。"""
        self._touch(".ops-experience/pending-review.json")
        blocking, ignorable = R.dirty_entries(self.work)
        self.assertEqual(blocking, [])
        self.assertEqual(ignorable, [".ops-experience/pending-review.json"])

    def test_modified_tracked_file_is_blocking(self):
        with open(os.path.join(self.work, "experience", "00_ops_exp", "a.md"), "a",
                  encoding="utf-8") as f:
            f.write("改动\n")
        blocking, _ = R.dirty_entries(self.work)
        self.assertEqual(blocking, ["experience/00_ops_exp/a.md"])

    def test_untracked_file_in_store_is_blocking(self):
        """库目录里冒出来的新文件会被提交带走 → 必须拦。"""
        self._touch("experience/00_ops_exp/新经验.md")
        blocking, ignorable = R.dirty_entries(self.work)
        self.assertEqual(blocking, ["experience/00_ops_exp/新经验.md"])
        self.assertEqual(ignorable, [])

    def test_pull_rebase_fails_fast_on_blocking_dirt(self):
        """阻塞性脏：rebase 直接拒绝，且不说废话。"""
        with open(os.path.join(self.work, "experience", "00_ops_exp", "a.md"), "a",
                  encoding="utf-8") as f:
            f.write("改动\n")
        self._git("remote", "add", "origin", self.work)
        self._git("branch", "-M", "release")
        with self.assertRaises(R.GitError) as ctx:
            R.pull_rebase("origin", self.work, "release")
        self.assertIn("不能 rebase", str(ctx.exception))
        self.assertIn("a.md", str(ctx.exception))   # 明确指出是哪个文件

    def test_stage_all_scoped_to_store(self):
        """限定库目录后，仓库根的无关文件不会被带进提交。"""
        self._touch(".last-sync")
        self._touch("experience/00_ops_exp/新经验.md")
        R.stage_all(self.work, "experience")
        staged = self._git("-c", "core.quotepath=false", "diff", "--cached", "--name-only")
        self.assertIn("experience/00_ops_exp/新经验.md", staged)
        self.assertNotIn(".last-sync", staged)

    def test_stage_all_unscoped_keeps_old_behavior(self):
        self._touch("experience/00_ops_exp/新经验.md")
        R.stage_all(self.work)
        self.assertIn("experience/00_ops_exp/新经验.md",
                      self._git("-c", "core.quotepath=false",
                                "diff", "--cached", "--name-only"))

    def test_changed_files_staged_only_excludes_unrelated(self):
        """只暂存库目录时，审核清单里不能出现无关改动。"""
        self._touch(".last-sync")
        self._touch("product/manifest.json")
        self._touch("experience/00_ops_exp/新经验.md")
        R.stage_all(self.work, "experience")

        staged = R.changed_files(self.work, staged_only=True)
        self.assertEqual(staged, ["experience/00_ops_exp/新经验.md"])

        everything = R.changed_files(self.work)
        self.assertIn(".last-sync", everything)      # 全量口径仍在，供别处用
        self.assertIn("product/manifest.json", everything)

    def test_pull_rebase_stashes_unrelated_and_restores(self):
        """无关改动挡住 rebase 时先收进 stash，rebase 后原样放回。"""
        bare = os.path.join(self.tmp, "bare.git")
        self._git("init", "--bare", bare)
        self._git("remote", "add", "origin", bare)
        self._git("push", "-q", "origin", "HEAD:release")
        # 远端前进一步 → 本地落后，pull_rebase 才会真的 rebase
        other = os.path.join(self.tmp, "other")
        self._git("clone", "-q", bare, other)
        subprocess.run(["git", "-C", other, "config", "user.email", "a@a"], check=True)
        subprocess.run(["git", "-C", other, "config", "user.name", "a"], check=True)
        subprocess.run(["git", "-C", other, "checkout", "-q", "release"], check=True)
        with open(os.path.join(other, "experience", "00_ops_exp", "a.md"), "a",
                  encoding="utf-8") as f:
            f.write("远端新增\n")
        subprocess.run(["git", "-C", other, "commit", "-qam", "remote"], check=True)
        subprocess.run(["git", "-C", other, "push", "-q", "origin", "release"], check=True)

        # 本地：已跟踪文件被改（会让 rebase 失败）+ 无关未跟踪文件
        with open(os.path.join(self.work, "experience", "00_ops_exp", "a.md"), "a",
                  encoding="utf-8") as f:
            f.write("本地改动\n")
        self._touch(".last-sync")

        # 库目录内的改动是阻塞性的 → 应该拒绝
        with self.assertRaises(R.GitError):
            R.pull_rebase(bare, self.work, "release", store_subpath="experience")

        # 只留无关改动 → 应该被 stash 后放行
        self._git("checkout", "--", "experience/00_ops_exp/a.md")
        r = R.pull_rebase(bare, self.work, "release", store_subpath="experience")
        self.assertTrue(r["ok"])
        # stash 已恢复：无关文件还在工作区
        self.assertIn(".last-sync", self._git("status", "--porcelain"))
        # 且没有残留 stash
        self.assertNotIn("ops-exp", self._git("stash", "list"))


class DraftModeTest(unittest.TestCase):
    """draft 是纯本地产出：不碰 git、不碰索引、不写待审记录。"""

    def setUp(self):
        self.mod = load_write()
        self.tmp = tempfile.mkdtemp(prefix="dm-")
        self.body = os.path.join(self.tmp, "body.md")
        with open(self.body, "w", encoding="utf-8") as f:
            f.write("## 现象\n磁盘满了\n\n## 处置\n清理日志\n")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, argv):
        buf = io.StringIO()
        old = sys.argv
        sys.argv = ["experience_write.py"] + argv
        try:
            with redirect_stdout(buf):
                self.mod.main()
        finally:
            sys.argv = old
        return json.loads(buf.getvalue())

    def test_draft_needs_no_repo_at_all(self):
        """给一个完全不存在、也不是 git 仓库的目录也能出草稿。"""
        out = self._run(["draft", "--title", "磁盘满",
                         "--body-file", self.body,
                         "--dir", os.path.join(self.tmp, "不存在的仓库")])
        self.assertEqual(out["kind"], "experience_draft")
        self.assertEqual(out["title"], "磁盘满")
        self.assertIn("磁盘满了", out["body_md"])
        self.assertEqual(out["status"], "draft")

    def test_draft_does_not_write_anything(self):
        repo_dir = os.path.join(self.tmp, "repo")
        os.makedirs(os.path.join(repo_dir, "experience"))
        before = sorted(os.listdir(repo_dir))
        self._run(["draft", "--title", "t", "--body-file", self.body, "--dir", repo_dir])
        self.assertEqual(sorted(os.listdir(repo_dir)), before)
        # 不产生待审记录
        self.assertFalse(os.path.exists(
            self.mod.review_record_path(os.path.join(repo_dir, "experience"))))

    def test_draft_carries_optional_meta(self):
        out = self._run(["draft", "--title", "t", "--body-file", self.body,
                         "--labels", "磁盘,日志",
                         "--applicable-scenario", "节点磁盘告警",
                         "--trigger-condition", "使用率>90%"])
        self.assertEqual(out["labels"], ["磁盘", "日志"])
        self.assertEqual(out["applicable_scenario"], "节点磁盘告警")
        self.assertEqual(out["trigger_condition"], "使用率>90%")

    def test_draft_rejects_empty_body(self):
        empty = os.path.join(self.tmp, "empty.md")
        open(empty, "w").close()
        with self.assertRaises(SystemExit) as ctx:
            with redirect_stdout(io.StringIO()):
                old = sys.argv
                sys.argv = ["experience_write.py", "draft", "--title", "t",
                            "--body-file", empty]
                try:
                    self.mod.main()
                finally:
                    sys.argv = old
        self.assertEqual(ctx.exception.code, 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
