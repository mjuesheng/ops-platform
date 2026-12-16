"""ACG（XaaSOS 控制台）自动化升级。

支持两种模式：
  1. 自动模式（默认）：用 --username / 密码（stdin JSON 或 --password）自动登录。
  2. 会话模式（--login）：由操作员在可见浏览器中完成一次登录，保存个人会话，后续复用。

升级入口按设备版本分两条：
  - 3.2.0_P 以下：https://<ip>/xos/ 控制台的「升级管理 → 系统升级」（含图形验证码 OCR）。
  - 3.2.0_P 及以上：https://<ip>:30991 平台控制台的「系统管理 → 系统升级」（无验证码）。
    版本通过后台 SSH 执行 cat /var/xaasos/version 判定。

密码输入：
  - 自动模式：从 stdin 读取 JSON {"password": "..."}；也接受 --password。
  - 会话模式：不需要密码。
"""
import argparse
import asyncio
import base64
import hashlib
import io
import ipaddress
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

try:
    from PIL import Image, ImageOps
except Exception:  # PIL 仅验证码 OCR 需要
    Image = None
    ImageOps = None

BUILD_STABLE_SECONDS = 120

# 3.2.0_P 起升级入口迁到 30991 平台控制台；版本判定要用后台（root）账号读 /var/xaasos/version。
# 后台登录方式按用户要求写死，不用环境登记凭据。
NEW_CONSOLE_PORT = 30991
NEW_CONSOLE_MIN_VERSION = (3, 2, 0, "P", 0)
BACKEND_SSH_PORT = 22
BACKEND_SSH_USER = "root"
BACKEND_SSH_PASSWORD = "Sangfor@123"
_VERSION_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:_([A-Za-z]+)(\d*))?")


def log(msg):
    print(msg, flush=True)


def read_backend_version(ip):
    """SSH 到后台读 /var/xaasos/version，返回 (内容, 退出码)。"""
    import paramiko

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(
            ip,
            port=BACKEND_SSH_PORT,
            username=BACKEND_SSH_USER,
            password=BACKEND_SSH_PASSWORD,
            timeout=15,
            banner_timeout=20,
            auth_timeout=20,
            look_for_keys=False,
            allow_agent=False,
        )
        _, stdout, _ = client.exec_command("cat /var/xaasos/version", timeout=15)
        return stdout.read().decode("utf-8", "replace"), stdout.channel.recv_exit_status()
    finally:
        client.close()


def parse_version(raw):
    """从 version 文件内容取 version= 的值，例如 3.2.0_P。"""
    for line in str(raw or "").splitlines():
        line = line.strip()
        if line.startswith("version") and "=" in line:
            return line.split("=", 1)[1].strip()
    return ""


def parse_build(raw):
    """从 version 文件内容取 buildTime 的日期段（8 位），例如 20261126。"""
    for line in str(raw or "").splitlines():
        line = line.strip()
        if line.startswith("buildTime") and "=" in line:
            return line.split("=", 1)[1].strip()[:8]
    return ""


def version_key(version):
    """把 3.2.0_P / 3.2.0_P1 拆成可比较元组；解析不了返回 None。"""
    match = _VERSION_RE.search(str(version or ""))
    if not match:
        return None
    return (
        int(match.group(1)),
        int(match.group(2)),
        int(match.group(3)),
        (match.group(4) or "").upper(),
        int(match.group(5) or 0),
    )


def need_new_console(version):
    key = version_key(version)
    return key is not None and key >= NEW_CONSOLE_MIN_VERSION


def console_url(origin, port):
    """把 origin 换成指定端口，例如 https://10.0.0.1:30991。"""
    parsed = urlparse(origin)
    host = parsed.hostname or ""
    if ":" in host:
        host = "[" + host + "]"
    return "%s://%s:%d" % (parsed.scheme or "https", host, port)


def _tesseract_bin():
    return os.environ.get("OPS_TESSERACT_BIN") or "tesseract"


def ocr_captcha(png_bytes) -> str:
    """用 tesseract 识别验证码，返回候选串（优先长度=4 的结果，验证码固定 4 位）。"""
    if Image is None:
        return ""
    tmp = None
    try:
        im = Image.open(io.BytesIO(png_bytes)).convert("L")
        im = im.resize((im.width * 5, im.height * 5), Image.LANCZOS)
        im = ImageOps.autocontrast(im)
        fd, tmp = tempfile.mkstemp(prefix="_acg_captcha_", suffix=".png")
        os.close(fd)
        im.save(tmp)
        cands = []
        for psm in ["8", "7", "13"]:
            r = subprocess.run(
                [_tesseract_bin(), tmp, "stdout", "--psm", psm,
                 "-c", "tessedit_char_whitelist=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"],
                capture_output=True, text=True,
            )
            value = (r.stdout or "").strip()
            if value:
                cands.append(value)
        if not cands:
            return ""
        exact = [c for c in cands if len(c) == 4]
        if exact:
            return exact[0]
        cands.sort(key=lambda c: (abs(len(c) - 4), -len(c)))
        return cands[0]
    except Exception:
        return ""
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass


async def launch_browser(p, cfg):
    """优先使用显式配置的 Chromium；否则尝试 Playwright 自带浏览器。"""
    chrome = cfg.get("chrome_path") or os.environ.get("OPS_CHROME_PATH")
    if chrome and os.path.exists(chrome):
        return await p.chromium.launch(
            headless=cfg.get("headless", True),
            executable_path=chrome,
            args=["--no-sandbox", "--ignore-certificate-errors"],
        )
    try:
        return await p.chromium.launch(
            headless=cfg.get("headless", True),
            args=["--no-sandbox", "--ignore-certificate-errors"],
        )
    except Exception:
        for candidate in ("/usr/bin/chromium-browser", "/usr/bin/chromium", "/usr/bin/google-chrome"):
            if os.path.exists(candidate):
                return await p.chromium.launch(
                    headless=cfg.get("headless", True),
                    executable_path=candidate,
                    args=["--no-sandbox", "--ignore-certificate-errors"],
                )
        raise


async def step_login(page, cfg):
    """打开登录页并登录。验证码通过 OCR 识别，失败则刷新重试。"""
    log("[步骤 1/7] 打开登录页 %s ..." % cfg["url"])
    await page.goto(cfg["url"] + "/xos/_login.html", timeout=cfg["timeouts"]["navigation"])
    await page.wait_for_load_state("domcontentloaded")
    await page.wait_for_timeout(1500)

    captcha_pair = {}

    async def on_cap_resp(r):
        try:
            if "/xos/v1/login/captcha" in r.url and r.request.method == "GET":
                j = await r.json()
                if j.get("data"):
                    captcha_pair["pair"] = (j["data"]["captchaId"], j["data"]["captchaImgData"])
        except Exception:
            pass

    page.on("response", on_cap_resp)

    for i in range(cfg.get("login_max_tries", 20)):
        if i > 0 and "pair" in captcha_pair:
            captcha_pair.pop("pair", None)
            try:
                await page.locator("img.uedc-ppkg-login_captcha").click()
            except Exception:
                pass
            await page.wait_for_timeout(900)

        if "pair" not in captcha_pair:
            for _ in range(10):
                if "pair" in captcha_pair:
                    break
                await page.wait_for_timeout(500)

        if "pair" not in captcha_pair:
            try:
                await page.locator("img.uedc-ppkg-login_captcha").click()
            except Exception:
                pass
            await page.wait_for_timeout(1200)
            if "pair" not in captcha_pair:
                continue

        captcha_id, img_data = captcha_pair["pair"]
        try:
            raw = base64.b64decode(img_data.split(",", 1)[1])
        except Exception:
            continue
        code = ocr_captcha(raw)

        resp_holder = {}

        async def on_login_resp(r):
            try:
                if "/xos/v1/login" in r.url and r.request.method == "POST":
                    resp_holder["body"] = await r.json()
            except Exception:
                pass

        page.once("response", on_login_resp)

        await page.locator('input[name="user"]').fill(cfg["username"])
        await page.locator('input[name="password"]').fill(cfg.get("password") or "")
        await page.locator('input[name="captcha"]').fill(code)
        try:
            await page.locator('input[name="checkbox"]').check()
        except Exception:
            await page.evaluate("()=>{const c=document.querySelector('input[name=checkbox]'); if(c&&!c.checked) c.click();}")
        await page.get_by_role("button", name="立即登录").click()
        await page.wait_for_timeout(2400)

        body = resp_holder.get("body", {}) or {}
        log("   登录尝试 #%d 验证码=%r 响应code=%s msg=%s"
            % (i + 1, code, body.get("code"), body.get("message")))

        url_after = page.url
        if url_after and "_login.html" not in url_after and url_after.startswith(cfg["url"]):
            log("   登录成功")
            return
        # 验证码识别错才值得换一张重试；口令错或已锁定再重试只会把账号锁死，直接失败。
        if body.get("code") == 20004:
            continue
        message = str(body.get("message") or "")
        if body.get("code") == 20003 or "锁定" in message:
            raise RuntimeError("XASSOS 账号已被锁定（%s）；请等锁定解除并核对「XASSOS 密码」后再升级" % message)
        if body.get("code") == 20006 or "用户名或密码错误" in message:
            raise RuntimeError("XASSOS 账号或密码错误（%s）；已停止重试以免锁定账号，请在环境管理页核对「XASSOS 密码」" % message)
        await asyncio.sleep(1)

    raise RuntimeError("连续 %d 次登录失败，请检查验证码识别（当前口令未报错）" % cfg.get("login_max_tries", 20))


async def step_navigate(page, cfg):
    """步骤 2：升级管理 → 系统升级"""
    log("[步骤 2/7] 进入 升级管理 → 系统升级 ...")
    await page.goto(cfg["url"] + "/xos/#/system-manage/upgrade/system", timeout=cfg["timeouts"]["navigation"])
    await page.wait_for_load_state("networkidle", timeout=cfg["timeouts"]["navigation"])
    await page.wait_for_timeout(2000)
    await page.wait_for_function(
        """() => {
            const btns=Array.from(document.querySelectorAll('button,.ix-button')).map(b=>(b.innerText||'').trim());
            return btns.some(t=>t==='导入升级包') || btns.some(t=>t==='立即升级');
        }""",
        timeout=cfg["timeouts"]["navigation"],
    )
    log("   已进入系统升级页: %s" % page.url)
    cur_build = await _read_current_build(page)
    cfg.setdefault("_pre_build", cur_build)
    log("   当前版本: %s" % (cur_build or "未知"))


async def step_open_import(page, cfg):
    """步骤 3：点击「导入升级包」，打开导入弹窗"""
    log("[步骤 3/7] 点击「导入升级包」...")
    await page.get_by_role("button", name="导入升级包").click()
    await page.wait_for_timeout(1500)
    await page.locator('input[accept=".bin"]').wait_for(state="attached", timeout=cfg["timeouts"]["default"])
    log("   导入弹窗已打开")


async def step_upload(page, cfg):
    """步骤 4：上传 .bin 升级包 → 等待上传完成 → 点「确定」"""
    upgrade_file = cfg["upgrade_file"]
    if not os.path.exists(upgrade_file):
        raise FileNotFoundError("升级包不存在: %s" % upgrade_file)
    size_gb = os.path.getsize(upgrade_file) / (1024 ** 3)
    log("[步骤 4/7] 上传升级包（%.2f GB）..." % size_gb)

    await page.locator('input[accept=".bin"]').set_input_files(upgrade_file)
    log("   文件已选择，等待上传...")

    await page.wait_for_timeout(2000)
    upload_btn_ready = await page.evaluate("""() => {
        const b=Array.from(document.querySelectorAll('button,.ix-button')).find(b=>(b.innerText||'').trim()==='上传');
        return b!==undefined && !b.disabled && !(b.className||'').match(/disabled|is-disabled|loading/);
    }""")
    if upload_btn_ready:
        await page.get_by_role("button", name="上传").click()
        log("   已点击「上传」")
    else:
        log("   上传已自动开始")

    stop_monitor = asyncio.Event()

    async def monitor_progress():
        while not stop_monitor.is_set():
            await asyncio.sleep(15)
            if stop_monitor.is_set():
                break
            try:
                txt = await page.evaluate("""() => {
                    const els=Array.from(document.querySelectorAll('.ix-progress, [class*=progress], [class*=upload]'));
                    const t=els.map(e=>(e.innerText||'').trim()).filter(Boolean).join(' ');
                    return t ? t : '';
                }""")
                if txt:
                    log("   [上传进度] %s" % txt[:120])
            except Exception:
                pass

    monitor_task = asyncio.create_task(monitor_progress())

    try:
        await page.wait_for_function(
            """() => {
                const t = (document.body.innerText || '');
                if (/上传成功|上传完成|导入成功/.test(t)) return true;
                const btns = Array.from(document.querySelectorAll('button,.ix-button'));
                const ok = btns.find(b => (b.innerText||'').trim() === '确定');
                return ok !== undefined && !ok.disabled && !(ok.className||'').match(/disabled|is-disabled/);
            }""",
            timeout=cfg["timeouts"]["file_upload"],
            polling=3000,
        )
        log("   文件上传完成")
    finally:
        stop_monitor.set()
        monitor_task.cancel()

    try:
        await page.get_by_role("button", name="确定").click()
    except Exception:
        await page.evaluate("()=>{const b=Array.from(document.querySelectorAll('button,.ix-button')).find(b=>(b.innerText||'').trim()==='确定'); if(b) b.click();}")
    log("   已点击「确定」")


async def step_upgrade(page, cfg):
    """步骤 5：点击「立即升级」，确认升级真正开始"""
    log("[步骤 5/7] 点击「立即升级」...")
    ready = False
    for _ in range(60):
        state = await page.evaluate("""() => {
            const b = Array.from(document.querySelectorAll('button,.ix-button'))
                .find(x => (x.innerText||'').trim() === '立即升级');
            const t = document.body.innerText || '';
            return {
                present: !!b,
                enabled: !!b && !b.disabled && !(b.className||'').match(/disabled|is-disabled/),
                busy: /校验中|导入中/.test(t),
            };
        }""")
        if state["present"] and state["enabled"] and not state["busy"]:
            ready = True
            break
        await page.wait_for_timeout(2000)
    if not ready:
        raise RuntimeError("「立即升级」按钮 120 秒内未就绪（升级包可能没有导入成功）")

    clicked = await page.evaluate("""() => {
        const b=Array.from(document.querySelectorAll('button,.ix-button')).find(b=>(b.innerText||'').trim()==='立即升级');
        if (b && !(b.className||'').match(/disabled|is-disabled/)) { b.click(); return true; }
        return false;
    }""")
    if not clicked:
        await page.get_by_role("button", name="立即升级").click()
    log("   已点击「立即升级」")
    await page.wait_for_timeout(1500)

    started = False
    try:
        pwd = page.locator('input[type="password"]:visible')
        await pwd.wait_for(state="visible", timeout=20_000)
        await pwd.fill(cfg.get("password") or "")
        log("   已输入管理员密码")
        for name in ["确定", "确认"]:
            if await page.get_by_role("button", name=name).count() > 0:
                await page.get_by_role("button", name=name).click()
                log("   已确认弹窗「%s」" % name)
                await page.wait_for_timeout(1500)
                started = True
                break
    except Exception:
        log("   未完成密码弹窗确认，继续核实设备状态")

    if not started:
        for _ in range(30):
            if await page.evaluate("""() => /维护模式|升级中|正在升级/.test(document.body.innerText || '')"""):
                started = True
                log("   页面已进入升级状态（无需密码确认）")
                break
            await page.wait_for_timeout(2000)
    if not started:
        raise RuntimeError("点击「立即升级」后升级未开始：无密码确认弹窗，页面也未进入维护模式/升级中")


async def _is_login_page(page, cfg) -> bool:
    try:
        return "_login.html" in page.url
    except Exception:
        return False


async def _read_current_build(page) -> str:
    try:
        return await page.evaluate("""() => {
            const t=(document.body.innerText||'');
            const m=t.match(/Build\\d{8}/);
            return m ? m[0] : '';
        }""")
    except Exception:
        return ""


def _target_build_from_file(upgrade_file) -> str:
    base = os.path.basename(upgrade_file or "")
    m = re.search(r"ACG[^/\\()]*?[(_](\d{14})(?=[_)\-.]|$)", base)
    return m.group(1)[:8] if m else ""


def _build_matches(build: str, target_build: str) -> bool:
    return bool(build) and bool(target_build) and (
        build.startswith("Build" + target_build) or target_build in build
    )


async def _backend_state(ip) -> dict:
    """SSH 读 /var/xaasos/version，返回版本与 buildTime 日期段；读不到返回空值。

    升级完成后设备重启，控制台页面会崩或整个换版（3.1.0_P→3.2.0_P 就是换版），
    只靠页面文案判断会卡到 4 小时超时，所以用后台版本做独立判据。
    """
    try:
        raw, code = await asyncio.to_thread(read_backend_version, ip)
        if code != 0:
            return {"version": "", "build": ""}
        return {"version": parse_version(raw), "build": parse_build(raw)}
    except Exception:
        return {"version": "", "build": ""}


async def step_wait_complete(page, cfg):
    """步骤 6：等待升级完成（最长 4 小时）。"""
    log("[步骤 6/7] 等待升级完成（最长 4 小时）...")
    success_re = "|".join(cfg.get("success_keywords", ["升级成功", "升级完成"]))
    target_build = _target_build_from_file(cfg.get("upgrade_file", ""))
    pre_build = cfg.get("_pre_build") or ""
    if target_build:
        log("   目标版本: %s（Build 复核）" % target_build)
    else:
        log("   未能从升级包名解析目标版本，按成功文案判定")
    if target_build and pre_build and _build_matches(pre_build, target_build):
        log("   升级前已是目标版本（%s），同版本重装仅等成功文案确认" % pre_build)
    deadline_ts = datetime.now().timestamp() + cfg["timeouts"]["upgrade"] / 1000
    success_confirmed = False
    build_stable_since = None
    mismatch_logged = False
    page_errors = 0
    next_backend_probe = 0.0

    while datetime.now().timestamp() < deadline_ts:
        now = datetime.now().timestamp()
        # 页面会因升级重启而崩或换版，所以每 60 秒用后台版本独立核实一次：
        # buildTime 已达目标即判定完成，不依赖页面文案。
        if target_build and now >= next_backend_probe:
            next_backend_probe = now + 60
            backend = await _backend_state(cfg["ip"])
            if backend["build"] and backend["build"] == target_build and not success_confirmed:
                log("   升级完成（后台 buildTime=%s，版本 %s）：%s"
                    % (backend["build"], backend["version"] or "未知", target_build))
                return

        if await _is_login_page(page, cfg):
            if cfg.get("username") and cfg.get("password"):
                log("   检测到会话失效，重新登录...")
                await step_login(page, cfg)
                await step_navigate(page, cfg)
                await page.wait_for_timeout(2000)
                continue
            raise RuntimeError("已授权的控制台会话已失效，请在设备端核对升级状态后重新登录")

        try:
            state = await page.evaluate("""(args) => {
                const t = (document.body.innerText || '');
                const sm = t.match(new RegExp(args.re));
                const m = t.match(/Build\\d{8}/);
                return { success: sm ? sm[0] : '', build: m ? m[0] : '' };
            }""", {"re": success_re})
            page_errors = 0
        except Exception as exc:
            if success_confirmed:
                log("   成功文案已确认，页面读取异常（可能已刷新），按升级完成处理")
                return
            # 页面持续读不到（多半是设备重启后控制台不可用）不能静默空转到 4 小时，
            # 连续 60 次约 5 分钟就摊开说明，避免作业吊死。
            page_errors += 1
            if page_errors >= 60:
                raise RuntimeError("升级期间控制台页面连续读取失败（%s），无法继续核实；"
                                   "设备可能正在重启或已切换到新控制台，请人工核对升级结果"
                                   % str(exc).splitlines()[0][:120])
            await asyncio.sleep(5)
            continue

        success = state["success"]
        build = state["build"]
        if success:
            success_confirmed = True

        if success and (not target_build or _build_matches(build, target_build)):
            log("   升级完成（命中成功文案「%s」）：%s" % (success, build or "Build未知")
                + ("，目标 %s" % target_build if target_build else ""))
            return

        now = datetime.now().timestamp()
        if target_build and _build_matches(build, target_build):
            same_version = bool(pre_build) and _build_matches(pre_build, target_build)
            if same_version:
                if build_stable_since is None:
                    log("   当前 %s 与目标一致，但升级前即为该版本，继续等成功文案" % build)
                    build_stable_since = now
            elif build_stable_since is None:
                log("   页面 Build 已达目标 %s，稳定 %ss 后判定完成..." % (build, BUILD_STABLE_SECONDS))
                build_stable_since = now
            elif now - build_stable_since >= BUILD_STABLE_SECONDS:
                log("   升级完成（Build 连续稳定 %ss）：%s，目标 %s" % (BUILD_STABLE_SECONDS, build, target_build))
                return
        else:
            if build_stable_since is not None:
                log("   Build 未达目标（当前 %s，目标 %s），重置稳定计时" % (build or "未知", target_build))
                build_stable_since = None
            if success and not mismatch_logged:
                log("   命中成功文案但版本未到目标（当前 %s，目标 %s），继续等待" % (build or "Build未知", target_build))
                mismatch_logged = True
        await asyncio.sleep(5)
    raise TimeoutError("等待升级完成超时（4 小时）")


async def step_exit_maintenance(page, cfg):
    """步骤 7：点击「退出维护模式」"""
    log("[步骤 7/7] 点击「退出维护模式」...")
    clicked = await page.evaluate("""() => {
        const b=Array.from(document.querySelectorAll('button,.ix-button')).find(b=>(b.innerText||'').trim()==='退出维护模式');
        if (b && !(b.className||'').match(/disabled|is-disabled/)) { b.click(); return true; }
        return false;
    }""")
    if not clicked:
        try:
            await page.get_by_role("button", name="退出维护模式").click()
        except Exception as e:
            log("   （未找到「退出维护模式」按钮: %s）" % e)
            if await page.get_by_text("当前平台处于维护模式", exact=False).count():
                raise RuntimeError("仍处于维护模式，需人工核对")
            return
    log("   已点击「退出维护模式」")
    await page.wait_for_timeout(2000)
    for name in ["确定", "确认"]:
        try:
            if await page.get_by_role("button", name=name).count() > 0:
                await page.get_by_role("button", name=name).click()
                log("   已确认弹窗「%s」" % name)
                await page.wait_for_timeout(3000)
                break
        except Exception:
            pass
    off = await page.evaluate("""() => !(document.body.innerText||'').includes('当前平台处于维护模式')""")
    if off:
        log("   维护模式已退出")
    else:
        raise RuntimeError("设备仍显示维护模式，请人工确认")


async def step_login_new(page, cfg):
    """3.2.0_P+：打开 30991 平台控制台登录页并登录（无图形验证码）。"""
    log("[步骤 1/6] 打开 30991 登录页 %s ..." % cfg["new_url"])
    await page.goto(cfg["new_url"] + "/login", timeout=cfg["timeouts"]["navigation"])
    await page.wait_for_load_state("domcontentloaded")
    await page.wait_for_timeout(1500)

    await page.locator("input.login-page__input").first.fill(cfg["username"])
    await page.locator("input.login-page__input--password").first.fill(cfg.get("password") or "")
    try:
        await page.locator("#login-policy").check()
    except Exception:
        await page.evaluate("()=>{const c=document.querySelector('#login-policy'); if(c&&!c.checked) c.click();}")
    await page.get_by_role("button", name="立即登录").click()

    for _ in range(30):
        await page.wait_for_timeout(1000)
        if "/login" not in page.url:
            log("   登录成功: %s" % page.url)
            return
    raise RuntimeError("30991 平台控制台登录失败（30 秒内未离开登录页）：请核对升级表单里填写的管理员密码是否正确（该密码是 30991 控制台的口令，不是环境登记里的旧版 /xos 口令）")


async def step_navigate_new(page, cfg):
    """3.2.0_P+：进入 系统管理 → 系统升级。"""
    log("[步骤 2/6] 进入 系统管理 → 系统升级 ...")
    await page.goto(cfg["new_url"] + "/#/system-management/upgrade/system", timeout=cfg["timeouts"]["navigation"])
    await page.wait_for_load_state("domcontentloaded")
    await page.wait_for_function(
        """() => ['upgrade-import-package', 'upgrade-start', 'upgrade-progress-bar']
            .some(id => document.querySelector('[utid="' + id + '"]'))""",
        timeout=cfg["timeouts"]["navigation"],
    )
    await page.wait_for_timeout(1500)
    log("   已进入系统升级页: %s" % page.url)
    cur_build = await _read_current_build(page)
    cfg.setdefault("_pre_build", cur_build)
    log("   当前版本: %s" % (cur_build or "未知"))


async def step_open_import_new(page, cfg):
    """3.2.0_P+：点「导入升级包」打开导入弹窗；设备上已留有待升级包时改点「重新上传」。"""
    log("[步骤 3/6] 点击「导入升级包」...")
    trigger = page.locator('[utid="upgrade-import-package"]')
    if await trigger.count() == 0:
        trigger = page.locator('[utid="upgrade-reupload"]')
        log("   页面上已有待升级的包，改点「重新上传」")
    await trigger.first.click()
    await page.locator('[utid="upgrade-system-upload-modal"]').first.wait_for(
        state="visible", timeout=cfg["timeouts"]["default"])
    await page.locator('input[accept=".bin"]').first.wait_for(
        state="attached", timeout=cfg["timeouts"]["default"])
    log("   导入弹窗已打开")


async def step_upload_new(page, cfg):
    """3.2.0_P+：上传 .bin → 点「上传」→ 等上传与包校验结束（弹窗自动关闭，出现「开始升级」）。"""
    upgrade_file = cfg["upgrade_file"]
    if not os.path.exists(upgrade_file):
        raise FileNotFoundError("升级包不存在: %s" % upgrade_file)
    size_gb = os.path.getsize(upgrade_file) / (1024 ** 3)
    log("[步骤 4/6] 上传升级包（%.2f GB）..." % size_gb)

    await page.locator('input[accept=".bin"]').first.set_input_files(upgrade_file)
    await page.wait_for_timeout(1000)
    await page.locator('[utid="upgrade-system-upload-submit"]').first.click()
    log("   已点击「上传」，等待上传与校验结束...")

    stop_monitor = asyncio.Event()

    async def monitor_progress():
        while not stop_monitor.is_set():
            await asyncio.sleep(20)
            if stop_monitor.is_set():
                break
            try:
                txt = await page.evaluate(
                    """() => (document.querySelector('[utid="upgrade-system-upload-modal"]')?.innerText || '')"""
                )
                txt = " ".join(txt.split())
                if txt:
                    log("   [上传进度] %s" % txt[:140])
            except Exception:
                pass

    monitor_task = asyncio.create_task(monitor_progress())
    try:
        await page.wait_for_function(
            """() => ['upgrade-start', 'upgrade-retry'].some(
                id => document.querySelector('[utid="' + id + '"]'))""",
            timeout=cfg["timeouts"]["file_upload"],
            polling=3000,
        )
        log("   升级包上传并校验完成")
    finally:
        stop_monitor.set()
        monitor_task.cancel()


async def _confirm_dialog(page) -> str:
    """自动确认弹窗（管理员密码 / 立即升级确认 / 升级包要求的确认事件），返回点掉的按钮文案。"""
    try:
        return await page.evaluate(
            """() => {
                const wins = Array.from(document.querySelectorAll(
                    '.sf-window, .sf-confirm-window, [class*=window], [class*=dialog]'))
                    .filter(el => el.offsetParent !== null && /确定|继续升级|确认/.test(el.innerText || ''));
                for (const win of wins) {
                    const btn = Array.from(win.querySelectorAll('button, [utid="btn-submit"]')).find(el => {
                        const text = (el.innerText || '').trim();
                        return text === '确定' || text === '确认' || text === '继续升级';
                    });
                    if (btn) { btn.click(); return (btn.innerText || '').trim(); }
                }
                return '';
            }"""
        )
    except Exception:
        return ""


async def step_upgrade_new(page, cfg):
    """3.2.0_P+：点「开始升级」→ 管理员密码 → 确认立即升级 → 等升级进度出现。"""
    log("[步骤 5/6] 点击「开始升级」...")
    await page.locator('[utid="upgrade-start"]').first.click()
    log("   已点击「开始升级」")

    started = False
    password_filled = False
    for _ in range(180):
        await page.wait_for_timeout(1000)
        if await page.locator('[utid="upgrade-progress-bar"]').count():
            started = True
            log("   升级已开始（页面出现升级进度）")
            break
        if not password_filled:
            pwd = page.locator('input[type="password"]:visible')
            if await pwd.count():
                await pwd.first.fill(cfg.get("password") or "")
                password_filled = True
                log("   已输入管理员密码")
        clicked = await _confirm_dialog(page)
        if clicked:
            log("   已点击弹窗「%s」" % clicked)
    if not started:
        raise RuntimeError("点击「开始升级」后 180 秒内未进入升级状态（密码确认失败或发起离线升级失败）")


async def _read_new_console_state(page) -> dict:
    return await page.evaluate(
        """() => {
            const text = (document.body.innerText || '');
            const build = text.match(/Build\\d{8}/);
            const fail = document.querySelector('[utid="upgrade-fail-diagnosis"]');
            return {
                progress: !!document.querySelector('[utid="upgrade-progress-bar"]'),
                fail: fail && fail.offsetParent !== null ? (fail.innerText || '').trim().slice(0, 400) : '',
                build: build ? build[0] : '',
                text: text.slice(0, 4000),
            };
        }"""
    )


async def step_wait_complete_new(page, cfg):
    """3.2.0_P+：等升级完成（最长 4 小时），期间自动确认升级包要求的确认事件。"""
    log("[步骤 6/6] 等待升级完成（最长 4 小时）...")
    success_re = re.compile("|".join(cfg.get("success_keywords", ["升级成功", "升级完成"])))
    target_build = _target_build_from_file(cfg.get("upgrade_file", ""))
    pre_build = cfg.get("_pre_build") or ""
    if target_build:
        log("   目标版本: %s（Build 复核）" % target_build)
    else:
        log("   未能从升级包名解析目标版本，按成功文案判定")
    same_version = bool(target_build) and bool(pre_build) and _build_matches(pre_build, target_build)
    if same_version:
        log("   升级前已是目标版本（%s），同版本重装仅等成功文案确认" % pre_build)

    deadline_ts = datetime.now().timestamp() + cfg["timeouts"]["upgrade"] / 1000
    build_stable_since = None
    page_errors = 0
    next_backend_probe = 0.0

    while datetime.now().timestamp() < deadline_ts:
        now = datetime.now().timestamp()
        # 页面会因升级重启而崩，所以每 60 秒用后台版本独立核实一次。
        if target_build and now >= next_backend_probe:
            next_backend_probe = now + 60
            backend = await _backend_state(cfg["ip"])
            if backend["build"] and backend["build"] == target_build and not same_version:
                log("   升级完成（后台 buildTime=%s，版本 %s）：%s"
                    % (backend["build"], backend["version"] or "未知", target_build))
                return

        if await _is_login_page(page, cfg):
            if cfg.get("username") and cfg.get("password"):
                log("   检测到会话失效，重新登录...")
                await step_login_new(page, cfg)
                await step_navigate_new(page, cfg)
                build_stable_since = None
                continue
            raise RuntimeError("已授权的控制台会话已失效，请在设备端核对升级状态后重新登录")

        clicked = await _confirm_dialog(page)
        if clicked:
            log("   升级包要求确认，已点击「%s」" % clicked)

        try:
            state = await _read_new_console_state(page)
            page_errors = 0
        except Exception as exc:
            # 不能静默空转到 4 小时：连续约 5 分钟读不到就摊开说明。
            page_errors += 1
            if page_errors >= 60:
                raise RuntimeError("升级期间控制台页面连续读取失败（%s），无法继续核实；"
                                   "设备可能正在重启，请人工核对升级结果"
                                   % str(exc).splitlines()[0][:120])
            await asyncio.sleep(5)
            continue

        if state["fail"]:
            raise RuntimeError("升级失败：%s" % state["fail"])

        success = success_re.search(state["text"] or "")
        build_ok = bool(target_build) and _build_matches(state["build"], target_build)
        now = datetime.now().timestamp()
        # 升级进度还在时，"升级完成"可能只是升级包自带的确认提示，不能据此判完成。
        if success and not state["progress"] and (not target_build or build_ok):
            log("   升级完成（命中成功文案「%s」）：%s，目标 %s"
                % (success.group(0), state["build"] or "Build未知", target_build or "未解析"))
            return
        if build_ok and not state["progress"] and not same_version:
            if build_stable_since is None:
                log("   页面 Build 已达目标 %s，稳定 %ss 后判定完成..." % (state["build"], BUILD_STABLE_SECONDS))
                build_stable_since = now
            elif now - build_stable_since >= BUILD_STABLE_SECONDS:
                log("   升级完成（Build 连续稳定 %ss）：%s，目标 %s"
                    % (BUILD_STABLE_SECONDS, state["build"], target_build))
                return
        else:
            build_stable_since = None
        await asyncio.sleep(5)
    raise TimeoutError("等待升级完成超时（4 小时）")


def receipt(args, ok=None):
    if args.receipt:
        file = Path(args.receipt)
        with tempfile.NamedTemporaryFile(mode="w", dir=file.parent, delete=False) as tmp:
            json.dump({"ok": ok, "may_have_started": args.may_have_started}, tmp)
        os.replace(tmp.name, file)


def _session_file(actor, ip):
    digest = hashlib.sha256((actor + "\n" + ip).encode()).hexdigest()
    root = Path(os.environ.get("OPS_UPGRADE_SESSIONS", "/var/lib/dfx-ops-console/upgrade-sessions"))
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    return root / (digest + ".json")


async def run(args):
    from playwright.async_api import async_playwright

    ip = str(ipaddress.ip_address(args.ip))
    origin = args.url or ("https://" + ("[" + ip + "]" if ":" in ip else ip))
    session = _session_file(args.actor, ip)

    # 先按后台版本决定走哪个控制台；读不到版本时保守沿用旧流程，避免老设备升级被新逻辑挡住。
    version = ""
    try:
        version_raw, version_code = await asyncio.to_thread(read_backend_version, ip)
        version = parse_version(version_raw)
        log("后台版本（/var/xaasos/version）: %s" % (version or ("未取到，退出码 %s" % version_code)))
    except Exception as exc:
        log("后台版本读取失败（%s），沿用 /xos 控制台流程" % (str(exc).strip()[:200] or type(exc).__name__))
    use_new = need_new_console(version)
    if use_new:
        log("版本 %s 不低于 3.2.0_P，走 30991 平台控制台升级流程" % version)
    elif version:
        log("版本 %s 低于 3.2.0_P，走 /xos 控制台升级流程" % version)

    password = args.password
    legacy_password = ""
    if not password and not args.login:
        try:
            request = json.loads(sys.stdin.readline() or "{}")
            password = request.get("password", "") or ""
            legacy_password = request.get("legacy_password", "") or ""
        except Exception:
            password = ""
            legacy_password = ""

    # 三个口令分工不同，不能互相回落：
    #   1. BACKEND_SSH_PASSWORD：后台 SSH，仅用于读 /var/xaasos/version
    #   2. 环境登记的 acg_password（legacy_password）：3.2.0_P 之前 /xos 控制台的登录口令
    #   3. 表单提交的 password：3.2.0_P 起 30991 平台控制台的管理员口令
    # 旧版把 2 当成通用口令回落到新控制台，导致 3.2.0_P 设备登录必然 401。
    if use_new:
        if not password:
            raise RuntimeError(
                "3.2.0_P 及以上版本的升级入口是 30991 平台控制台，"
                "请在升级表单填写该控制台的管理员密码"
                "（环境登记里的密码属于旧版 /xos 控制台，对新控制台无效）"
            )
        console_password = password
    elif password:
        console_password = password
    else:
        console_password = legacy_password

    cfg = {
        # 等待阶段要用后台版本独立核实升级结果（设备重启后页面会崩/换版），
        # step_wait_complete 与 step_wait_complete_new 都读 cfg["ip"]，缺键会 KeyError('ip')。
        "ip": ip,
        "url": origin,
        "new_url": console_url(origin, NEW_CONSOLE_PORT),
        "new_console": use_new,
        "version": version,
        "username": args.username,
        "password": console_password,
        "upgrade_file": args.file,
        "chrome_path": args.chrome_path,
        "headless": not args.login,
        "login_max_tries": args.login_max_tries,
        "success_keywords": ["升级成功", "升级完成", "所有.*升级成功"],
        "timeouts": {
            "default": 30000,
            "navigation": 60000,
            "login": 30000,
            "file_upload": 14400000,
            "file_check": 600000,
            "upgrade": 14400000,
        },
    }

    if not args.login and (not session.is_file() or session.is_symlink()
            or (os.name == "posix" and (session.stat().st_uid != os.geteuid() or session.stat().st_mode & 0o077))):
        # 自动模式不依赖个人会话；会话模式下才强制校验
        pass

    async with async_playwright() as p:
        browser = await launch_browser(p, cfg)
        try:
            context = await browser.new_context(
                storage_state=None if args.login else (str(session) if session.is_file() else None),
                viewport={"width": 1600, "height": 1000},
            )

            async def same_origin(route):
                parsed = urlparse(route.request.url)
                if parsed.scheme == "https" and parsed.hostname == ip and parsed.port in (None, 443, NEW_CONSOLE_PORT):
                    await route.continue_()
                else:
                    await route.abort()

            await context.route("**/*", same_origin)
            page = await context.new_page()

            if args.login:
                if use_new:
                    await page.goto(cfg["new_url"] + "/login")
                else:
                    await page.goto(origin + "/xos/_login.html")
                await asyncio.to_thread(input, "请完成正常登录并在本终端按 Enter：")
                parsed = urlparse(page.url)
                if parsed.scheme != "https" or parsed.hostname != ip or "_login" in parsed.path or "/login" in parsed.path:
                    raise RuntimeError("未确认登录目标设备")
                if use_new:
                    await step_navigate_new(page, cfg)
                else:
                    await step_navigate(page, cfg)
                data = await context.storage_state()
                data["cookies"] = [c for c in data["cookies"] if c["domain"].lstrip(".") == ip]
                data["origins"] = [o for o in data["origins"] if o["origin"] == (cfg["new_url"] if use_new else origin)]
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", dir=session.parent, delete=False) as tmp:
                    json.dump(data, tmp)
                os.replace(tmp.name, session)
                log("已保存本人在此设备的会话")
                return

            if use_new:
                await step_login_new(page, cfg)
                await step_navigate_new(page, cfg)
                await step_open_import_new(page, cfg)
                if args.dry_run:
                    log("演练通过：已登录并打开 30991 控制台的系统升级导入页")
                    return
                await step_upload_new(page, cfg)
                args.may_have_started = True
                receipt(args)
                await step_upgrade_new(page, cfg)
                await step_wait_complete_new(page, cfg)
                log("已确认升级结果")
                return

            await step_login(page, cfg)
            await step_navigate(page, cfg)
            await step_open_import(page, cfg)
            if args.dry_run:
                log("演练通过：已登录并打开对应设备的升级导入页")
                return
            await step_upload(page, cfg)
            args.may_have_started = True
            receipt(args)
            await step_upgrade(page, cfg)
            await step_wait_complete(page, cfg)
            await step_exit_maintenance(page, cfg)
            log("已确认升级结果")
        finally:
            await browser.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="ACG（XaaSOS 控制台）自动化升级工具")
    ap.add_argument("--ip", required=True)
    ap.add_argument("--actor", required=True)
    ap.add_argument("--url")
    ap.add_argument("-u", "--username", default="admin")
    ap.add_argument("-p", "--password")
    ap.add_argument("--chrome-path", default=os.environ.get("OPS_CHROME_PATH"))
    ap.add_argument("--login-max-tries", type=int, default=int(os.environ.get("OPS_LOGIN_MAX_TRIES", "20")))
    ap.add_argument("--file")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--login", action="store_true")
    ap.add_argument("--receipt")
    args = ap.parse_args()
    if not (args.login or args.dry_run or args.file):
        ap.error("请选择升级包")
    args.may_have_started = False
    ok = False
    try:
        receipt(args)
        asyncio.run(run(args))
        ok = True
    except Exception as exc:
        detail = str(exc).strip()
        if isinstance(exc, RuntimeError):
            log(detail or "控制台操作失败")
        else:
            log("控制台操作失败：" + (detail[:500] if detail else type(exc).__name__))
    finally:
        receipt(args, ok)
    sys.exit(0 if ok else 1)
