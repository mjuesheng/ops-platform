#!/usr/bin/env python3
"""给历史经验条目补齐 8 位经验ID。

每条经验的属性表第一行加 `| **经验ID** | xxxxxxxx |`。已有 ID 不动；
生成的 ID 全库唯一。默认 dry-run 只报告，加 --write 才落盘。

用法：
  python3 scripts/migrate_experience_ids.py --dir ~/.ops-experience/wiki
  python3 scripts/migrate_experience_ids.py --dir ~/.ops-experience/wiki --write
"""
import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from experience_write import (  # noqa: E402
    ENTRY_HEAD_RE, ensure_experience_id, find_experience_id,
)

SKIP_FILES = {"经验维护.md"}
# 只有 00_ops_exp 下是真正的经验；01_ops_cmds 是命令库，根目录是说明/查询文档。
REAL_DIR = "experience/00_ops_exp/"


def _inside_fence(text, pos):
    """pos 是否落在 ```/~~~ 代码块里（模板/示例里的 ### 不是经验条目）。"""
    fence = False
    offset = 0
    for line in text.splitlines(keepends=True):
        if offset >= pos:
            return fence
        if re.match(r"^\s*(```|~~~)", line):
            fence = not fence
        offset += len(line)
    return fence


def _is_entry_file(path, store):
    name = os.path.basename(path)
    if not name.endswith(".md") or name in SKIP_FILES or "索引" in name:
        return False
    rel = os.path.relpath(path, store).replace(os.sep, "/")
    return rel.startswith(REAL_DIR)


def _sections(text):
    heads = [m for m in ENTRY_HEAD_RE.finditer(text)
             if not _inside_fence(text, m.start())]
    out = []
    for i, m in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(text)
        out.append((m.start(), end))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=os.path.expanduser("~/.ops-experience/wiki"))
    ap.add_argument("--write", action="store_true", help="真正落盘（默认 dry-run）")
    ap.add_argument("--log", default=None, help="输出 JSON 报告路径")
    args = ap.parse_args()

    store = os.path.abspath(os.path.expanduser(args.dir))
    exp_dir = os.path.join(store, "experience")
    if not os.path.isdir(exp_dir):
        print(json.dumps({"ok": False, "error": f"找不到 {exp_dir}"}, ensure_ascii=False))
        return 2

    files = []
    for root, dirs, names in os.walk(exp_dir):
        dirs[:] = [d for d in dirs if d != ".git"]
        for name in names:
            p = os.path.join(root, name)
            if _is_entry_file(p, store):
                files.append(p)
    files.sort()

    # 先收集已有 ID（含重复），新 ID 避开全集
    used = set()
    duplicates = []
    for p in files:
        with open(p, encoding="utf-8") as f:
            text = f.read()
        for start, end in _sections(text):
            eid = find_experience_id(text[start:end])
            if not eid:
                continue
            if eid in used:
                duplicates.append({"file": os.path.relpath(p, store), "id": eid})
            used.add(eid)

    changed_files = []
    added = []
    for p in files:
        with open(p, encoding="utf-8") as f:
            text = f.read()
        new_text = text
        # 从后往前改，避免前面的插入把后面的偏移推乱
        for start, end in reversed(_sections(text)):
            section = text[start:end]
            if find_experience_id(section):
                continue
            # 没有属性表的自由格式经验也补一个最小属性表（只有经验ID），
            # 保证"每条经验都有 ID"。
            new_section, eid = ensure_experience_id(section)
            while eid in used:
                new_section, eid = ensure_experience_id(section)
            used.add(eid)
            new_text = new_text[:start] + new_section + new_text[end:]
            added.append({
                "file": os.path.relpath(p, store),
                "title": section.splitlines()[0].lstrip("# ").strip(),
                "id": eid,
            })
        if new_text != text:
            if args.write:
                with open(p, "w", encoding="utf-8") as f:
                    f.write(new_text)
            changed_files.append(os.path.relpath(p, store))

    report = {
        "ok": True,
        "dry_run": not args.write,
        "store": store,
        "files_scanned": len(files),
        "entries_added": len(added),
        "files_changed": changed_files,
        "existing_id_duplicates": duplicates,
        "added": added,
    }
    if args.log:
        with open(args.log, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({
        "ok": True, "dry_run": not args.write, "files_scanned": len(files),
        "entries_added": len(added), "files_changed": len(changed_files),
        "existing_id_duplicates": len(duplicates),
        "log": args.log,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
