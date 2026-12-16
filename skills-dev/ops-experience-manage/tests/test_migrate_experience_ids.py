#!/usr/bin/env python3
"""历史经验ID迁移脚本的行为测试（纯本地，不联网）。"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(os.path.dirname(HERE), "scripts", "migrate_experience_ids.py")


class MigrateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="expm-")
        self.exp = os.path.join(self.tmp, "experience")
        self.real = os.path.join(self.exp, "00_ops_exp")
        self.cmds = os.path.join(self.exp, "01_ops_cmds")
        os.makedirs(self.real)
        os.makedirs(self.cmds)
        self._write(os.path.join(self.real, "03_告警检查经验库.md"), (
            "# 告警检查经验库\n\n"
            "### 已带ID经验\n\n| 属性 | 值 |\n|------|-----|\n"
            "| **经验ID** | deadbeef |\n| **经验描述** | x |\n\n"
            "### 普通经验\n\n| 属性 | 值 |\n|------|-----|\n"
            "| **经验描述** | y |\n\n"
            "### 自由格式经验\n\n## 适用场景\n\n只有正文，没有属性表\n\n"
            "```markdown\n### 模板示例\n| 属性 | 值 |\n|------|-----|\n| x | y |\n```\n"
        ))
        self._write(os.path.join(self.real, "00_经验库索引.md"),
                    "# 索引\n\n### 不是经验\n")
        self._write(os.path.join(self.cmds, "00_指令-索引.md"),
                    "# 指令\n\n### 也不是经验\n")
        self._write(os.path.join(self.exp, "经验维护.md"),
                    "# 维护\n\n### 经验名称\n")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _write(self, path, text):
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)

    def _run(self, *extra):
        return subprocess.run(
            [sys.executable, SCRIPT, "--dir", self.tmp, *extra],
            capture_output=True, text=True, check=True)

    def _ids(self, text):
        return re.findall(r"(?m)^\|\s*\*\*经验ID\*\*\s*\|\s*([0-9a-f]{8})\s*\|", text)

    def test_dry_run_changes_nothing(self):
        before = open(os.path.join(self.real, "03_告警检查经验库.md"), encoding="utf-8").read()
        out = json.loads(self._run().stdout)
        self.assertTrue(out["dry_run"])
        # 3 条经验里 2 条缺 ID；代码块里的示例不算
        self.assertEqual(out["entries_added"], 2)
        after = open(os.path.join(self.real, "03_告警检查经验库.md"), encoding="utf-8").read()
        self.assertEqual(before, after)

    def test_write_adds_ids_only_to_real_entries(self):
        log = os.path.join(self.tmp, "report.json")
        self._run("--write", "--log", log)
        text = open(os.path.join(self.real, "03_告警检查经验库.md"), encoding="utf-8").read()
        ids = self._ids(text)
        self.assertEqual(len(ids), 3)
        self.assertIn("deadbeef", ids)
        self.assertEqual(len(set(ids)), 3)
        # 自由格式经验补了只含 ID 的最小属性表
        self.assertRegex(text, r"### 自由格式经验\n\| 属性 \| 值 \|\n\|[-|]+\|\n\| \*\*经验ID\*\* \| [0-9a-f]{8} \|")
        # 模板示例保持原样
        self.assertNotRegex(text, r"### 模板示例\n\| 属性 \| 值 \|\n\|[-|]+\|\n\| \*\*经验ID\*\*")
        # 非经验文件不动
        for p in (os.path.join(self.real, "00_经验库索引.md"),
                  os.path.join(self.cmds, "00_指令-索引.md"),
                  os.path.join(self.exp, "经验维护.md")):
            self.assertNotIn("经验ID", open(p, encoding="utf-8").read())
        report = json.load(open(log, encoding="utf-8"))
        self.assertEqual(report["entries_added"], 2)
        self.assertEqual(report["existing_id_duplicates"], [])

    def test_write_is_idempotent(self):
        self._run("--write")
        before = open(os.path.join(self.real, "03_告警检查经验库.md"), encoding="utf-8").read()
        out = json.loads(self._run("--write").stdout)
        after = open(os.path.join(self.real, "03_告警检查经验库.md"), encoding="utf-8").read()
        self.assertEqual(out["entries_added"], 0)
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
