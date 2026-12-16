#!/usr/bin/env python3
"""
send_mail.py - ReliOps 邮件告警核心模块（合并自 alert_notifier.py）

功能：
  ── 邮件发送层 ──────────────────────────────────────────────
  - 从 config/mail.yaml 自动读取 SMTP 配置
  - 支持纯文本 / HTML 正文
  - 支持多收件人、抄送（CC）、密送（BCC）
  - 支持多附件（自动推断 MIME 类型）
  - 自动重试（可配置次数与间隔）
  - 完整的错误日志输出
  ── 告警 SDK 层（原 alert_notifier.py）──────────────────────
  - 告警等级路由（P0/P1/P2/Info）
  - P0 重复发送 N 次（可配置），确保告警不漏
  - 内存 + 文件双写去重缓存（防刷屏）
  - send() / send_p0() / send_daily_report() 统一接口

用法（CLI）：
  # 发送纯文本邮件
  python send_mail.py --subject "磁盘告警" --body "使用率 92%"

  # 告警模式（--alert，带等级路由与去重）
  python send_mail.py --alert --level P0 --title "DB 宕机" --message "主库连接超时"
  python send_mail.py --alert --level P1 --title "内存告警" --message "内存使用率 85%"

  # 从文件读取正文
  python send_mail.py --subject "每日报告" --body-file /tmp/report.txt

  # 发送 HTML 邮件
  python send_mail.py --subject "告警" --body "<b>P0 紧急告警</b>" --html

  # 带附件
  python send_mail.py --subject "日志附件" --body "详见附件" --attach /tmp/app.log

  # 仅验证配置，不实际发送
  python send_mail.py --dry-run --subject "测试" --body "内容"

依赖：
  pip install pyyaml
  （其余均为 Python 标准库）

作者：ReliOps AI Framework
版本：v2.3（2026-04-01，to_addrs 为空时自动从 hostname 推导收件人）
"""

import os
import sys
import json
import time
import logging
import argparse
import mimetypes
import smtplib
from datetime import datetime
from email import encoders
from email.header import Header
from email.mime.base import MIMEBase
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Dict, List, Optional, Any

import yaml

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CONFIG = os.path.join(SCRIPT_DIR, "..", "config", "mail.yaml")

# ---------------------------------------------------------------------------
# 日志配置
# ---------------------------------------------------------------------------
logging.basicConfig(
    format="%(asctime)s [%(levelname)s] send_mail: %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    level=logging.INFO,
)
logger = logging.getLogger("send_mail")


# ===========================================================================
# 配置读取
# ===========================================================================

def load_config(config_path: str = DEFAULT_CONFIG) -> dict:
    """加载完整的 mail.yaml 配置（返回全量 dict）"""
    if not os.path.exists(config_path):
        raise FileNotFoundError(f"配置文件不存在: {config_path}")
    with open(config_path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f) or {}
    return cfg


def load_email_config(config_path: str = DEFAULT_CONFIG) -> dict:
    """
    从 mail.yaml 读取并校验 email 配置块。

    返回示例：
    {
        "enabled": true,
        "smtp_host": "smtp.company.com",
        "smtp_port": 465,
        "smtp_user": "user17@example.com",
        "smtp_password": "<REDACTED>",
        "from_addr": "user17@example.com",
        "to_addrs": ["user18@example.com"]
    }
    """
    cfg = load_config(config_path)
    email_cfg = cfg.get("email", {})
    if not email_cfg:
        raise ValueError("mail.yaml 中缺少 email 配置块")
    if not email_cfg.get("enabled", False):
        raise ValueError("email.enabled = false，邮件渠道未启用")
    required = ["smtp_host", "smtp_user", "smtp_password"]
    for field in required:
        if not email_cfg.get(field):
            raise ValueError(f"email 配置缺少必填字段: {field}")
    return email_cfg


# ===========================================================================
# 邮件构建
# ===========================================================================

def _build_message(
    from_addr: str,
    to_addrs: List[str],
    subject: str,
    body: str,
    is_html: bool = False,
    cc: Optional[List[str]] = None,
    bcc: Optional[List[str]] = None,
    attachments: Optional[List[str]] = None,
    reply_to: Optional[str] = None,
) -> MIMEMultipart:
    """构建完整的 MIME 邮件对象"""
    msg = MIMEMultipart("mixed")
    msg["From"] = from_addr
    msg["To"] = ", ".join(to_addrs)
    msg["Subject"] = Header(subject, "utf-8")
    msg["Date"] = datetime.now().strftime("%a, %d %b %Y %H:%M:%S +0800")

    if cc:
        msg["Cc"] = ", ".join(cc)
    if reply_to:
        msg["Reply-To"] = reply_to

    # 正文
    subtype = "html" if is_html else "plain"
    msg.attach(MIMEText(body, subtype, "utf-8"))

    # 附件
    if attachments:
        for file_path in attachments:
            file_path = os.path.abspath(file_path)
            if not os.path.isfile(file_path):
                logger.warning(f"附件不存在，跳过: {file_path}")
                continue

            filename = os.path.basename(file_path)
            mime_type, _ = mimetypes.guess_type(file_path)
            if mime_type:
                main_type, sub_type = mime_type.split("/", 1)
            else:
                main_type, sub_type = "application", "octet-stream"

            with open(file_path, "rb") as f:
                mime = MIMEBase(main_type, sub_type)
                mime.set_payload(f.read())

            encoders.encode_base64(mime)
            encoded_name = Header(filename, "utf-8").encode()
            mime.add_header(
                "Content-Disposition",
                "attachment",
                filename=("utf-8", "", filename),
            )
            mime.add_header("Content-Type", f"{main_type}/{sub_type}", name=encoded_name)
            msg.attach(mime)
            logger.info(f"已添加附件: {filename}")

    return msg


# ===========================================================================
# 核心发送函数
# ===========================================================================

def send_email(
    subject: str,
    body: str,
    config_path: str = DEFAULT_CONFIG,
    to_addrs: Optional[List[str]] = None,
    is_html: bool = False,
    cc: Optional[List[str]] = None,
    bcc: Optional[List[str]] = None,
    attachments: Optional[List[str]] = None,
    reply_to: Optional[str] = None,
    retry: int = 2,
    retry_interval: int = 5,
    timeout: int = 30,
    dry_run: bool = False,
) -> dict:
    """
    发送邮件（主函数）。

    参数：
        subject        — 邮件主题
        body           — 邮件正文
        config_path    — mail.yaml 路径（默认从 config/ 读取）
        to_addrs       — 额外收件人（叠加配置中的 to_addrs）
        is_html        — 正文是否为 HTML 格式
        cc             — 抄送列表
        bcc            — 密送列表
        attachments    — 附件路径列表
        reply_to       — 回复地址
        retry          — 失败重试次数（默认2次）
        retry_interval — 重试间隔秒数（默认5s）
        timeout        — SMTP 连接超时（秒）
        dry_run        — 仅打印，不真正发送

    返回：
        {"status": "success"|"error"|"dry_run"|"skipped", "detail": "..."}
    """
    # 1. 加载配置
    try:
        cfg = load_email_config(config_path)
    except ValueError as e:
        # enabled=false 视为 skipped，而非 error
        if "未启用" in str(e):
            return {"status": "skipped", "detail": str(e)}
        logger.error(f"配置加载失败: {e}")
        return {"status": "error", "detail": str(e)}
    except Exception as e:
        logger.error(f"配置加载失败: {e}")
        return {"status": "error", "detail": str(e)}

    smtp_host = cfg["smtp_host"]
    smtp_port = int(cfg.get("smtp_port", 465))
    smtp_ssl = cfg.get("smtp_ssl", smtp_port == 465)
    smtp_user = cfg["smtp_user"]
    smtp_password = cfg["smtp_password"]
    from_addr = cfg.get("from_addr", smtp_user)

    # 合并收件人：配置文件 + 调用时传入
    all_to = list(cfg.get("to_addrs", []))
    if to_addrs:
        for addr in to_addrs:
            if addr not in all_to:
                all_to.append(addr)

    # 若收件人仍为空，自动从 hostname 推导：
    #   hostname | awk -F- '{print $2}'  → 取第二段作为用户名
    #   例如：ops-123456-prod → user19@example.com
    if not all_to:
        try:
            import subprocess
            hostname = subprocess.check_output(
                ["hostname"], stderr=subprocess.DEVNULL
            ).decode().strip()
            parts = hostname.split("-")
            username = parts[1] if len(parts) >= 2 else hostname
            domain = cfg.get("smtp_user", "@company.com").split("@")[-1]
            fallback_addr = f"{username}@{domain}"
            all_to = [fallback_addr]
            logger.info(
                f"to_addrs 未配置，自动推导收件人: {fallback_addr}"
                f"（hostname={hostname!r}）"
            )
        except Exception as e:
            logger.warning(f"自动推导收件人失败: {e}")

    if not all_to:
        return {"status": "error", "detail": "未配置收件人（to_addrs），且自动推导失败"}

    # 2. 构建邮件
    msg = _build_message(
        from_addr=from_addr,
        to_addrs=all_to,
        subject=subject,
        body=body,
        is_html=is_html,
        cc=cc,
        bcc=bcc,
        attachments=attachments,
        reply_to=reply_to,
    )

    # 3. dry-run 模式
    if dry_run:
        info = {
            "status": "dry_run",
            "smtp": f"{smtp_host}:{smtp_port}",
            "from": from_addr,
            "to": all_to,
            "cc": cc or [],
            "bcc": bcc or [],
            "subject": subject,
            "body_length": len(body),
            "is_html": is_html,
            "attachments": attachments or [],
        }
        logger.info(f"[dry-run] {json.dumps(info, ensure_ascii=False)}")
        return info

    # 4. 发送（含重试）
    all_recipients = all_to + (cc or []) + (bcc or [])
    last_error = ""

    for attempt in range(1, retry + 2):  # retry=2 → 最多尝试 3 次
        server = None
        try:
            logger.info(
                f"正在发送邮件（第{attempt}次）: 主题={subject!r}, "
                f"收件人={all_to}, SMTP={smtp_host}:{smtp_port}"
            )

            if smtp_ssl:
                server = smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=timeout)
            else:
                server = smtplib.SMTP(smtp_host, smtp_port, timeout=timeout)
                server.ehlo()
                server.starttls()
                server.ehlo()

            server.login(smtp_user, smtp_password)
            server.sendmail(from_addr, all_recipients, msg.as_string())
            server.quit()

            logger.info(f"邮件发送成功: {subject!r} → {all_to}")
            return {"status": "success", "detail": f"邮件已发送至 {', '.join(all_to)}"}

        except smtplib.SMTPAuthenticationError as e:
            last_error = f"认证失败（请检查 smtp_user/smtp_password）: {e}"
            logger.error(last_error)
            break  # 认证失败无需重试

        except smtplib.SMTPRecipientsRefused as e:
            last_error = f"收件人被拒绝: {e}"
            logger.error(last_error)
            break  # 地址错误无需重试

        except smtplib.SMTPException as e:
            last_error = f"SMTP 错误（第{attempt}次）: {e}"
            logger.warning(last_error)

        except OSError as e:
            last_error = f"网络连接失败（第{attempt}次）: {e}"
            logger.warning(last_error)

        except Exception as e:
            last_error = f"未知错误（第{attempt}次）: {e}"
            logger.warning(last_error)

        finally:
            if server is not None:
                try:
                    server.quit()
                except Exception:
                    pass

        if attempt <= retry:
            logger.info(f"将在 {retry_interval}s 后重试...")
            time.sleep(retry_interval)

    logger.error(f"邮件发送最终失败: {last_error}")
    return {"status": "error", "detail": last_error}


# ===========================================================================
# 便捷函数（供外部模块 import 调用）
# ===========================================================================

def send_alert_email(
    subject: str,
    body: str,
    config_path: str = DEFAULT_CONFIG,
    **kwargs,
) -> dict:
    """便捷入口：自动加 [ReliOps] 前缀，供其他模块直接调用"""
    if not subject.startswith("[ReliOps]"):
        subject = f"[ReliOps] {subject}"
    return send_email(subject=subject, body=body, config_path=config_path, **kwargs)


# ===========================================================================
# 告警去重缓存（原 alert_notifier.DedupCache）
# ===========================================================================

class DedupCache:
    """告警去重缓存（内存 + 文件双写，防止重复告警刷屏）"""

    def __init__(
        self,
        cache_file: str = "/tmp/reliops-alert-dedup.json",
        window_minutes: int = 30,
    ):
        self.cache_file = cache_file
        self.window_seconds = window_minutes * 60
        self._cache: Dict[str, float] = {}
        self._load()

    def _load(self):
        try:
            if os.path.exists(self.cache_file):
                with open(self.cache_file, "r") as f:
                    raw = json.load(f)
                    cutoff = time.time() - self.window_seconds
                    self._cache = {k: v for k, v in raw.items() if v > cutoff}
        except Exception:
            self._cache = {}

    def _save(self):
        try:
            with open(self.cache_file, "w") as f:
                json.dump(self._cache, f)
        except Exception:
            pass

    def is_duplicate(self, dedup_id: str) -> bool:
        """判断是否在去重窗口内已发送"""
        if dedup_id in self._cache:
            return time.time() - self._cache[dedup_id] < self.window_seconds
        return False

    def mark(self, dedup_id: str):
        """标记已发送"""
        self._cache[dedup_id] = time.time()
        self._save()


# ===========================================================================
# 告警通知器（原 alert_notifier.AlertNotifier）
# ===========================================================================

class AlertNotifier:
    """
    统一告警通知器（邮件渠道）。

    特性：
      - 告警等级 P0/P1/P2/Info 路由
      - P0 重复发送（默认3次，间隔60s）确保告警必达
      - 内存+文件双写去重，默认30分钟窗口
    """

    # 等级图标
    LEVEL_ICON = {"P0": "🔴", "P1": "🟠", "P2": "🟡", "Info": "🔵"}

    def __init__(self, config_path: Optional[str] = None):
        self.config_path = config_path or DEFAULT_CONFIG
        self.config = self._load_config()
        self.dedup = DedupCache(
            window_minutes=self.config.get("dedup", {}).get("window_minutes", 30)
        )

    def _load_config(self) -> dict:
        if not os.path.exists(self.config_path):
            return {"email": {"enabled": False}}
        with open(self.config_path, "r", encoding="utf-8") as f:
            cfg = yaml.safe_load(f)
        return cfg or {}

    # ------------------------------------------------------------------
    # 公开 API
    # ------------------------------------------------------------------

    def send(
        self,
        level: str = "P2",
        title: str = "",
        message: str = "",
        hosts: Optional[List[str]] = None,
        tags: Optional[List[str]] = None,
        deduplication_id: Optional[str] = None,
        silent: bool = False,
    ) -> dict:
        """
        发送告警邮件。

        返回: {"status": "sent"|"deduped"|"skipped"|"error", "channels": {...}, ...}
        """
        hosts = hosts or []
        tags = tags or []

        # 去重检查
        if deduplication_id and self.dedup.is_duplicate(deduplication_id):
            return {
                "status": "deduped",
                "dedup_id": deduplication_id,
                "message": "相同告警已在去重窗口内发送，跳过",
            }

        # 构建消息
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        icon = self.LEVEL_ICON.get(level, "⚪")
        subject = f"[{level}] {title}"
        body = (
            f"{icon} {level} - {title}\n\n"
            f"{message}\n\n"
            f"发送时间: {now}\n"
            f"主机/集群: {', '.join(hosts) if hosts else 'N/A'}\n"
            f"标签: {', '.join(tags) if tags else 'N/A'}\n"
        )

        # P0 重试机制（routing 配置）
        routing_cfg = self.config.get("routing", {}).get(level, {})
        repeat_count = routing_cfg.get("retry", 3) if level == "P0" else 1
        repeat_interval = routing_cfg.get("retry_interval_sec", 60)

        results: Dict[str, Any] = {}
        any_success = False

        for attempt in range(repeat_count):
            key = f"email_attempt_{attempt + 1}"
            results[key] = send_alert_email(
                subject=subject,
                body=body,
                config_path=self.config_path,
            )
            if results[key].get("status") == "success":
                any_success = True
            # P0 每次之间都需等待（即使成功也发够 repeat_count 次）
            if level == "P0" and attempt + 1 < repeat_count:
                time.sleep(repeat_interval)

        # 标记去重
        if deduplication_id and any_success:
            self.dedup.mark(deduplication_id)

        return {
            "status": "sent" if any_success else "error",
            "level": level,
            "title": title,
            "channels": {"email": results},
            "sent_at": now,
            "dedup_id": deduplication_id,
        }

    def send_p0(
        self,
        title: str,
        message: str,
        hosts: Optional[List[str]] = None,
    ) -> dict:
        """发送 P0 紧急告警（重复发送 N 次）"""
        return self.send(level="P0", title=title, message=message, hosts=hosts or [])

    def send_daily_report(self, report_text: str) -> dict:
        """发送每日状态报告"""
        return self.send(level="Info", title="每日环境状态报告", message=report_text)


# ===========================================================================
# CLI 入口（统一 --alert 子模式 + 原邮件发送模式）
# ===========================================================================

def _parse_args():
    parser = argparse.ArgumentParser(
        description="ReliOps 邮件 / 告警发送工具",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例（邮件发送模式）：
  python send_mail.py --subject "磁盘告警" --body "使用率 92%"
  python send_mail.py --subject "每日报告" --body-file /tmp/report.txt
  python send_mail.py --subject "告警" --body "<b>P0</b>" --html
  python send_mail.py --subject "日志" --body "详见附件" --attach /tmp/app.log
  python send_mail.py --dry-run --subject "测试" --body "内容"

示例（告警 SDK 模式，带等级路由与去重）：
  python send_mail.py --alert --level P0 --title "DB 宕机" --message "主库连接超时"
  python send_mail.py --alert --level P1 --title "内存告警" --message "使用率 85%" --hosts h1,h2
  python send_mail.py --alert --level P2 --title "磁盘预警" --message "使用率 75%" --dedup-id disk-75
        """,
    )

    # ── 告警 SDK 模式 ──────────────────────────────────────────────────────
    parser.add_argument("--alert", action="store_true",
                        help="启用告警 SDK 模式（等级路由 + 去重 + P0 重试）")
    parser.add_argument("--level", "-l", default="P2",
                        choices=["P0", "P1", "P2", "Info"], help="告警等级（默认 P2）")
    parser.add_argument("--title", "-t", help="告警标题（--alert 模式必填）")
    parser.add_argument("--message", "-m", help="告警内容（--alert 模式必填）")
    parser.add_argument("--hosts", help="受影响主机，逗号分隔")
    parser.add_argument("--tags", help="标签，逗号分隔")
    parser.add_argument("--dedup-id", help="去重 ID（相同 ID 在窗口内仅发一次）")
    parser.add_argument("--urgent", action="store_true", help="强制 P0 紧急模式")

    # ── 普通邮件发送模式 ────────────────────────────────────────────────────
    parser.add_argument("--subject", "-s", help="邮件主题（非 --alert 模式必填）")
    body_group = parser.add_mutually_exclusive_group()
    body_group.add_argument("--body", "-b", help="邮件正文（字符串）")
    body_group.add_argument("--body-file", "-f", help="从文件读取正文")

    # ── 通用可选参数 ────────────────────────────────────────────────────────
    parser.add_argument("--html", action="store_true", help="正文使用 HTML 格式")
    parser.add_argument("--to", action="append", dest="to_addrs", metavar="EMAIL",
                        help="额外收件人（可重复）")
    parser.add_argument("--cc", action="append", metavar="EMAIL", help="抄送（可重复）")
    parser.add_argument("--bcc", action="append", metavar="EMAIL", help="密送（可重复）")
    parser.add_argument("--attach", action="append", dest="attachments", metavar="FILE",
                        help="附件路径（可重复）")
    parser.add_argument("--reply-to", help="回复地址")
    parser.add_argument("--retry", type=int, default=2, help="失败重试次数（默认2）")
    parser.add_argument("--retry-interval", type=int, default=5,
                        help="重试间隔秒数（默认5）")
    parser.add_argument("--timeout", type=int, default=30,
                        help="SMTP 连接超时秒数（默认30）")
    parser.add_argument("--config", "-c", default=DEFAULT_CONFIG,
                        help="mail.yaml 路径")
    parser.add_argument("--dry-run", action="store_true",
                        help="仅打印邮件信息，不真正发送")
    parser.add_argument("--json", action="store_true", dest="output_json",
                        help="以 JSON 格式输出结果")

    return parser.parse_args()


def main():
    args = _parse_args()

    # ── 告警 SDK 模式 ────────────────────────────────────────────────────────
    if args.alert:
        if not args.title:
            print("[ERROR] --alert 模式需要 --title 参数", file=sys.stderr)
            sys.exit(1)
        if not args.message:
            print("[ERROR] --alert 模式需要 --message 参数", file=sys.stderr)
            sys.exit(1)

        notifier = AlertNotifier(config_path=args.config)
        hosts = args.hosts.split(",") if args.hosts else []
        tags = args.tags.split(",") if args.tags else []

        if args.urgent or args.level == "P0":
            result = notifier.send_p0(args.title, args.message, hosts)
        else:
            result = notifier.send(
                level=args.level,
                title=args.title,
                message=args.message,
                hosts=hosts,
                tags=tags,
                deduplication_id=args.dedup_id,
            )

        if args.output_json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            status = result["status"]
            if status == "sent":
                print(f"[OK] 告警已发送: [{result['level']}] {result['title']}")
            elif status == "deduped":
                print(f"[SKIP] 去重跳过: {result.get('message', '')}")
            elif status == "skipped":
                print(f"[SKIP] {result.get('detail', '邮件渠道未启用')}")
            else:
                channels = result.get("channels", {})
                email_results = channels.get("email", {})
                last = list(email_results.values())[-1] if email_results else {}
                print(f"[FAIL] 告警发送失败: {last.get('detail', '')}", file=sys.stderr)

        sys.exit(0 if result["status"] in ("sent", "deduped", "skipped") else 1)

    # ── 普通邮件发送模式 ──────────────────────────────────────────────────────
    if not args.subject:
        print("[ERROR] 非 --alert 模式需要 --subject 参数", file=sys.stderr)
        sys.exit(1)
    if not args.body and not args.body_file:
        print("[ERROR] 需要 --body 或 --body-file 参数", file=sys.stderr)
        sys.exit(1)

    if args.body:
        body = args.body
    else:
        body_path = os.path.abspath(args.body_file)
        if not os.path.isfile(body_path):
            logger.error(f"正文文件不存在: {body_path}")
            sys.exit(1)
        with open(body_path, "r", encoding="utf-8") as f:
            body = f.read()

    result = send_email(
        subject=args.subject,
        body=body,
        config_path=args.config,
        to_addrs=args.to_addrs,
        is_html=args.html,
        cc=args.cc,
        bcc=args.bcc,
        attachments=args.attachments,
        reply_to=args.reply_to,
        retry=args.retry,
        retry_interval=args.retry_interval,
        timeout=args.timeout,
        dry_run=args.dry_run,
    )

    if args.output_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        status = result["status"]
        detail = result.get("detail", "")
        if status == "success":
            print(f"[OK] {detail}")
        elif status == "dry_run":
            print(f"[DRY-RUN] SMTP={result['smtp']}  收件人={result['to']}")
        elif status == "skipped":
            print(f"[SKIP] {detail}")
        else:
            print(f"[FAIL] {detail}", file=sys.stderr)

    sys.exit(0 if result["status"] in ("success", "dry_run", "skipped") else 1)


if __name__ == "__main__":
    main()
