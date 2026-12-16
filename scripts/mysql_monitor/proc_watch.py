#!/usr/bin/env python3
"""mysql 进程持续监控工具（本机巡检用）。

把本脚本拷到目标环境上直接运行即可，每 1 秒检测一次本机是否出现 mysql 进程；
一旦出现，就把「时间戳 + 完整输出」追加写入日志；没有则静默。
默认后台运行，不占用前台终端。

检测方式（刻意不用 `ps aux | grep mysql`）：

``ps aux | grep mysql | grep -v grep`` 有两个坑——它会把**监控脚本自身**的进程
（命令行里含 "proc_watch.py"）也算成命中；且匹配的是整行文本，无关进程只要参数
里出现 "mysql" 就会误报。故本工具改为直接读 /proc，按**可执行文件名**（comm /
exe / cmdline argv[0]）判断是否为 mysql 进程，从根上排除自身与 grep。

    - 不依赖 ps / grep 命令是否存在，装了 Python 就能跑
    - 只认「可执行文件名精确等于 mysql」的进程，不看普通参数里是否含 mysql 字符串
    - comm 精确匹配 mysql，避免 "notmysql" / "mysqld_fake" 这类名字误报

用法::

    # 后台启动
    python3 proc_watch.py start

    # 查看运行状态 / 累计命中次数
    python3 proc_watch.py status

    # 停止后台监控
    python3 proc_watch.py stop

可选参数：

    --interval N       轮询间隔秒（默认 1）
    --log-dir DIR      日志目录（默认 ./report/log）

日志文件（相对 --log-dir）：

    proc_watch.jsonl  每行一条「命中」记录（时间戳 + ps 输出）
    proc_watch.log    人类可读的命中文本
    proc_watch.out    监控进程 stdout/stderr（启动、报错）
    proc_watch.pid    后台进程 pid
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
DEFAULT_LOG_DIR = PROJECT_ROOT / "report" / "log"

# 只盯 mysql：可执行文件名（comm）精确等于 "mysql" 才算命中
# （不看 mysqld_safe / mariadb 等；也不看命令行里是否含 mysql 字符串）
MYSQL_PROC_NAMES = {"mysql"}

DEFAULT_INTERVAL = 1.0


# --------------------------------------------------------------------------- #
# 子命令
# --------------------------------------------------------------------------- #
def cmd_run(args) -> int:
    """实际执行监控循环（前台；一般由 start 以脱离终端方式调用）。"""
    log_dir = Path(args.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)
    jsonl_log = log_dir / "proc_watch.jsonl"
    text_log = log_dir / "proc_watch.log"

    def out(text: str) -> None:
        # 只写 stdout：start 已把 stdout 重定向进 out_log，
        # 前台直接 run 时由调用方自行重定向，避免同一行写两次
        print(text, flush=True)

    stop_flag = {"stop": False}

    def _on_sig(*_):
        stop_flag["stop"] = True

    signal.signal(signal.SIGTERM, _on_sig)
    signal.signal(signal.SIGINT, _on_sig)

    out(f"[{_ts()}] 开始监控本机 mysql 进程（间隔 {args.interval}s）")

    while not stop_flag["stop"]:
        lines = scan_mysql_procs()

        if lines:
            ts = _ts()
            with open(jsonl_log, "a", encoding="utf-8") as f:
                f.write(json.dumps(
                    {"ts": ts, "match_count": len(lines), "output": lines},
                    ensure_ascii=False,
                ) + "\n")
            with open(text_log, "a", encoding="utf-8") as f:
                f.write(f"===== {ts}  命中 mysql 进程 {len(lines)} 条 =====\n")
                f.write("\n".join(lines) + "\n\n")
            out(f"[{ts}] 命中 mysql 进程 {len(lines)} 条")

        time.sleep(args.interval)

    out(f"[{_ts()}] 监控结束")
    return 0


def cmd_start(args) -> int:
    """后台启动监控（脱离终端），不占用前台。"""
    log_dir = Path(args.log_dir)
    log_dir.mkdir(parents=True, exist_ok=True)
    pid_file = log_dir / "proc_watch.pid"
    out_log = log_dir / "proc_watch.out"

    if _pid_alive(pid_file):
        print(f"监控已在运行（pid={_read_pid(pid_file)}），先 stop 或直接看 status。")
        return 1

    child = [
        sys.executable, str(Path(__file__).resolve()), "run",
        "--interval", str(args.interval),
        "--log-dir", str(log_dir),
    ]
    logf = open(out_log, "a", encoding="utf-8")
    proc = subprocess.Popen(
        child,
        stdout=logf,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        start_new_session=True,  # 脱离当前终端会话，终端关闭也不受影响
        cwd=str(PROJECT_ROOT),
    )
    pid_file.write_text(str(proc.pid), encoding="utf-8")
    print(f"已在后台启动监控，pid={proc.pid}")
    print(f"  输出：{out_log}")
    print(f"  命中记录：{log_dir / 'proc_watch.jsonl'}")
    print(f"  查看状态：{sys.executable} {Path(__file__).name} status --log-dir {log_dir}")
    print(f"  停止：    {sys.executable} {Path(__file__).name} stop --log-dir {log_dir}")
    return 0


def cmd_stop(args) -> int:
    log_dir = Path(args.log_dir)
    pid_file = log_dir / "proc_watch.pid"
    pid = _read_pid(pid_file)
    if not pid:
        print("没有记录到运行中的监控进程（pid 文件不存在）。")
        return 0
    if not _pid_alive(pid_file):
        print(f"监控进程 pid={pid} 已不在运行，清理 pid 文件。")
        pid_file.unlink(missing_ok=True)
        return 0
    if not _is_our_run_process(pid):
        print(f"pid={pid} 不是监控脚本进程（pid 文件过期或被复用），仅清理 pid 文件，不杀进程。")
        pid_file.unlink(missing_ok=True)
        return 0
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    for _ in range(20):
        if not _pid_alive(pid_file):
            break
        time.sleep(0.25)
    else:
        os.kill(pid, signal.SIGKILL)
    pid_file.unlink(missing_ok=True)
    print(f"已停止监控进程 pid={pid}")
    return 0


def cmd_status(args) -> int:
    log_dir = Path(args.log_dir)
    pid_file = log_dir / "proc_watch.pid"
    jsonl_log = log_dir / "proc_watch.jsonl"
    text_log = log_dir / "proc_watch.log"

    pid = _read_pid(pid_file)
    if pid and _pid_alive(pid_file):
        print(f"运行中：pid={pid}")
    elif pid:
        print(f"未运行（pid 文件记录的 {pid} 已不存在）")
    else:
        print("未运行（无 pid 文件）")

    if jsonl_log.is_file():
        n = sum(1 for _ in open(jsonl_log, encoding="utf-8"))
        print(f"累计命中记录：{n} 条（{jsonl_log}）")
        tail = text_log.read_text(encoding="utf-8", errors="replace").splitlines()[-20:] \
            if text_log.is_file() else []
        if tail:
            print("最近命中文本（末 20 行）：")
            print("\n".join(tail))
    else:
        print("尚无命中记录（监控期间未观察到 mysql 进程）。")
    return 0


# --------------------------------------------------------------------------- #
# 工具函数
# --------------------------------------------------------------------------- #
def scan_mysql_procs() -> list[str]:
    """扫描本机 /proc，返回可执行文件名为 mysql 的进程描述行；无则返回空列表。

    以可执行文件名（comm）为准，不看整行文本里是否含 "mysql" 字符串——
    这样监控脚本自身、grep、以及参数里含 "mysql" 的无关进程都不会误报。
    """
    hits: list[str] = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pid = entry
        try:
            with open(f"/proc/{pid}/comm", encoding="utf-8", errors="replace") as f:
                comm = f.read().strip()
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        if comm in MYSQL_PROC_NAMES:
            hits.append(f"pid={pid} comm={comm} {_proc_cmdline(pid)}")
    return hits


def _proc_cmdline(pid: str) -> str:
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            raw = f.read()
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return ""
    args = [a.decode("utf-8", "replace") for a in raw.split(b"\x00") if a]
    return " ".join(args)


def _is_our_run_process(pid: int) -> bool:
    """确认 pid 真的是本脚本的 run 子进程，避免 pid 文件过期/复用后误杀无关进程。"""
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            raw = f.read()
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return False
    args = [a.decode("utf-8", "replace") for a in raw.split(b"\x00") if a]
    if not any(Path(a).name == Path(__file__).name for a in args):
        return False
    return "run" in args


def _read_pid(pid_file: Path):
    if not pid_file.is_file():
        return None
    try:
        return int(pid_file.read_text(encoding="utf-8").strip())
    except ValueError:
        return None


def _pid_alive(pid_file: Path) -> bool:
    pid = _read_pid(pid_file)
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except (ProcessLookupError, PermissionError):
        return False
    return True


def _ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="mysql 进程持续监控工具（本机巡检、后台运行）")
    sub = p.add_subparsers(dest="cmd", required=True)

    def add_common(sp):
        sp.add_argument("--interval", type=float, default=DEFAULT_INTERVAL,
                        help="轮询间隔秒，默认 1")
        sp.add_argument("--log-dir", default=str(DEFAULT_LOG_DIR),
                        help=f"日志目录，默认 {DEFAULT_LOG_DIR}")

    add_common(sub.add_parser("start", help="后台启动监控"))
    add_common(sub.add_parser("run", help="前台运行监控（供调试用）"))
    add_common(sub.add_parser("stop", help="停止后台监控"))
    add_common(sub.add_parser("status", help="查看运行状态与命中记录"))
    return p


def main() -> int:
    args = build_parser().parse_args()
    return {
        "start": cmd_start,
        "run": cmd_run,
        "stop": cmd_stop,
        "status": cmd_status,
    }[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
