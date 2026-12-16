"""
HCI自动化升级脚本（Playwright 版）
平台: https://198.51.100.43
升级向导步骤:
  1. 检测升级环境
  2. 上传升级文件
  3. 检测升级文件
  4. 升级 HCI 服务
  5. 升级集群系统组件
"""

import asyncio
import os
import sys
from datetime import datetime

import paramiko

from playwright.async_api import async_playwright, TimeoutError as PlaywrightTimeoutError

# ============================================================
# 配置信息
# 环境变量优先，代码配置兜底
# ============================================================
def _get_env(key, default):
    return os.environ.get(key, default)


def _password_suffix():
    """root 口令 = 前台口令 + 产品口令后缀。

    后缀不在脚本内硬编码：优先环境变量 HCI_SSH_PASSWORD_SUFFIX，
    其次读 config/products.yaml 里各产品共用的 password_suffix；
    都取不到时返回空串（宁可显式失败，也不要静默拼出一个错口令）。
    """
    value = os.environ.get("HCI_SSH_PASSWORD_SUFFIX", "").strip()
    if value:
        return value
    products = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "..", "..", "config", "products.yaml")
    try:
        with open(products, encoding="utf-8") as fh:
            for line in fh:
                stripped = line.strip()
                if stripped.startswith("password_suffix:"):
                    return stripped.split(":", 1)[1].split("#", 1)[0].strip().strip("'\"")
    except OSError:
        return ""
    return ""

# 平台URL（从环境变量或代码配置读取）
_platform_url = _get_env("HCI_UPGRADE_URL", "https://198.51.100.43")

CONFIG = {
    "url": _platform_url,
    "username": _get_env("HCI_UPGRADE_USERNAME", "admin"),
    # 平台每次都会注入 HCI_UPGRADE_PASSWORD（见 upgrade.js spawnUpgradeScript），
    # 这里的兜底值不再内置任何口令字面量。
    "password": _get_env("HCI_UPGRADE_PASSWORD", ""),
    "upgrade_file": _get_env("HCI_UPGRADE_FILE", r"\\198.51.100.140\vtt\15-个人目录\00000（勿删）\hci_upgrade_pkg\HCI6.11.3_X86(20260503_B).pkg"),
    "cluster_ip": _get_env("HCI_UPGRADE_CLUSTER_IP", ""),
    "commands": [
        # 跳过升级前置检查
        'container_exec -n asv-con -c "sfd_cluster_cmd.sh e \'touch /sf/etc/update_disable_adeploy_upg_precheck\'"',
        # 跳过二维码正版验证
        "touch /cfs/url_disable_flag",
    ],
    "timeouts": {
        "default":     60_000,       # 60 秒：普通操作
        "navigation":  90_000,       # 90 秒：页面跳转
        "env_check":   900_000,      # 15 分钟：环境检测
        "file_upload": 7_200_000,    #  2 小时：文件上传
        "file_check":  9_000_000,    # 150 分钟：文件校验
        "upgrade":     int(_get_env("HCI_UPGRADE_TIMEOUT", "10800000")),  # 默认3小时
    },
}

def log(msg: str):
    ts = datetime.now().strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)

log(f"[配置] 平台URL: {CONFIG['url']}")
log(f"[配置] 升级文件: {CONFIG['upgrade_file']}")

# 截图存放目录
SCREENSHOT_DIR = "/var/dfx-ops-console/upgrade_pkg/screenshots"
os.makedirs(SCREENSHOT_DIR, exist_ok=True)


# ============================================================
# 工具函数
# ============================================================

def ssh_exec(host, port, username, password, commands: list[str], use_pty=False) -> list[tuple[str, str]]:
    """
    SSH 连接到远程主机并执行命令列表。

    Args:
        host: 目标主机 IP
        port: SSH 端口
        username: 用户名
        password: 密码
        commands: 要执行的命令列表
        use_pty: 是否分配伪终端（某些交互命令需要）

    Returns:
        命令执行结果列表，每个元素为 (command, output) 元组
    """
    results = []
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())

    try:
        log(f"[SSH] 连接 {username}@{host}:{port}...")
        client.connect(host, port=port, username=username, password=password, timeout=30)

        for cmd in commands:
            log(f"[SSH] 执行: {cmd}")
            stdin, stdout, stderr = client.exec_command(cmd, get_pty=use_pty)
            output = stdout.read().decode("utf-8", errors="replace")
            error = stderr.read().decode("utf-8", errors="replace")
            result = output if output else error
            log(f"[SSH] 结果: {result.strip()}")
            results.append((cmd, result))

    except Exception as e:
        log(f"[SSH] 错误: {e}")
        results.append(("", f"连接失败: {e}"))

    finally:
        client.close()
        log("[SSH] 连接已关闭")

    return results


async def step_ssh_command():
    """执行前置命令，跳过非必要检查"""
    host = CONFIG["url"].replace("https://", "").replace("http://", "").split("/")[0]
    password = CONFIG["password"] + _password_suffix()
    log("[SSH] 开始执行前置命令...")
    results = ssh_exec(
        host=host,
        port=22,
        username="root",
        password=password,
        commands=CONFIG["commands"],
        use_pty=True  # container_exec 需要伪终端
    )
    for cmd, output in results:
        if output.startswith("连接失败"):
            raise RuntimeError(f"SSH 连接失败，无法执行前置命令: {output}")
    log("[SSH] 前置命令执行完成")


async def wait_step_next_enabled(page, timeout: int):
    """等待「下一步」按钮从禁用变为可点击，然后点击"""
    # 先尝试等按钮进入禁用状态（确认步骤已开始），超时则跳过（某些步骤初始即可用）
    try:
        await page.wait_for_function(
            """() => {
                const btn = document.querySelector('button[class*="cover-window_next-step"]');
                return btn !== null && btn.classList.contains('is-disabled');
            }""",
            timeout=60_000,
            polling=500,
        )
        log("   等待下一步按钮激活...")
    except Exception:
        log("   （按钮未进入禁用状态，直接等待激活）")

    await page.wait_for_function(
        """() => {
            const btn = document.querySelector('button[class*="cover-window_next-step"]');
            return btn !== null && !btn.classList.contains('is-disabled');
        }""",
        timeout=timeout,
        polling=3_000,
    )
    await page.locator('button[class*="cover-window_next-step"]').click()
    log("   已点击下一步")


# ============================================================
# 各步骤实现
# ============================================================
async def step_login(page):
    """步骤 1：打开平台并登录"""
    log("[步骤 1] 打开登录页...")
    await page.goto(CONFIG["url"], timeout=CONFIG["timeouts"]["navigation"])
    await page.wait_for_load_state("domcontentloaded")

    # 勾选用户协议（用 JS 直接操作，跳过可见性检查）
    await page.evaluate("""
        const cb = document.querySelectorAll('input[name="checkbox"]')[0];
        if (cb && !cb.checked) {
            cb.checked = true;
            cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
    """)

    # 用"立即登录"按钮作为锚点，将作用域限定在登录表单容器内，避免匹配到注册表单
    login_btn = page.get_by_role("button", name="立即登录")
    login_form = page.locator('td').filter(has=login_btn)
    await login_form.locator('input[name="user"]').fill(CONFIG["username"])
    await login_form.locator('input[name="password"]').fill(CONFIG["password"])

    # 点击登录
    await login_btn.click()

    # 等待主界面侧边栏出现（真正登录成功的标志）
    await page.wait_for_selector(
        'li.hd-nav-item',
        state='attached',
        timeout=CONFIG["timeouts"]["navigation"],
    )
    # 等待页面完全稳定后再判断登录成功
    await page.wait_for_load_state("networkidle", timeout=CONFIG["timeouts"]["navigation"])
    log("   登录成功")


async def step_navigate(page):
    """步骤 2-3：导航到「HCI升级」页面"""
    log("[步骤 2] 展开系统设置导航栏...")
    await page.locator('li[utid="manage"]').click()
    await page.wait_for_timeout(500)  # 等待展开动画

    log("[步骤 3] 点击「设备升级」...")

    # 检测是否有已打开的升级弹窗，先关闭它
    try:
        close_btn = page.locator('.cover-window .window-title-bar-close, '
                                 '.sf-dialog .window-close, '
                                 '[class*="cover-window"] [class*="close"]').first
        modal = page.locator('.cover-window, .sf-dialog, [class*="upgrade-modal"]').first
        if await modal.is_visible(timeout=2000):
            log("   检测到已有升级弹窗，尝试关闭...")
            await close_btn.click()
            await page.wait_for_timeout(1000)
            # 重新展开导航
            await page.locator('li[utid="manage"]').click()
            await page.wait_for_timeout(500)
    except Exception:
        pass  # 没有已打开的弹窗，正常流程继续

    await page.locator('a[utid="manage-device-upgrade"]').click()
    await page.wait_for_load_state("networkidle", timeout=CONFIG["timeouts"]["navigation"])


async def step_start_wizard(page):
    """步骤 4：点击开始升级 """
    log("[步骤 4] 点击「开始升级」...")
    upgrade_btn = page.locator('button[utid="start-rollback"]')
    await upgrade_btn.wait_for(state='attached', timeout=CONFIG["timeouts"]["default"])
    await upgrade_btn.click()


async def wizard_step1_env_check(page):
    """向导第 1 步：检测升级环境"""
    log("[向导 1/5] 检测升级环境，等待完成（最长 5 分钟）...")
    await wait_step_next_enabled(page, CONFIG["timeouts"]["env_check"])
    log("   环境检测通过")


async def wizard_step2_upload(page):
    """向导第 2 步：上传升级文件"""
    upgrade_file = CONFIG["upgrade_file"]

    if not os.path.exists(upgrade_file):
        raise FileNotFoundError(f"升级文件不存在，请检查路径:\n  {upgrade_file}")

    file_size_gb = os.path.getsize(upgrade_file) / (1024 ** 3)
    log(f"[向导 2/5] 上传升级文件（{file_size_gb:.2f} GB）...")

    # Playwright set_input_files 直接支持 UNC 路径
    # hci的input元素，id为随机生成，使用其他固定字段定位
    await page.locator('input[accept=".pkg"]').set_input_files(upgrade_file)
    log("   文件已选择，等待上传完成（最长 2 小时）...")

    # 后台每 30 秒轮询一次上传进度并打印
    stop_monitor = asyncio.Event()

    async def monitor_upload():
        while not stop_monitor.is_set():
            await asyncio.sleep(30)
            if stop_monitor.is_set():
                break
            try:
                progress = ""
                for frame in page.frames:
                    try:
                        result = await frame.evaluate("""() => {
                            const el = document.querySelector('.sf-progress__text div[title]');
                            if (el) {
                                return el.getAttribute('title');  // 返回 "49%"
                            }
                            return '';
                        }""")
                        if result and result.strip():
                            progress = result.strip()
                            break
                    except Exception:
                        continue
                if progress:
                    log(f"   [上传进度] {progress}")
                    if progress == "100%":
                        log(f"   [上传进度] {progress}，等待文件校验完成...")
                        stop_monitor.set()
                else:
                    log("   [上传进度] 上传中（未获取到进度信息）...")
            except Exception:
                pass

    monitor_task = asyncio.create_task(monitor_upload())

    try:
        await page.wait_for_function(
            """() => {
                const el = document.querySelector('.upload-file__upload-done-content');
                if (!el || !el.innerText.includes('已上传成功')) return false;
                const btn = document.querySelector('button[class*="cover-window_next-step"]');
                return btn !== null && !btn.classList.contains('is-disabled');
            }""",
            timeout=CONFIG["timeouts"]["file_upload"],
        )
        log("   文件上传成功，点击下一步...")
    finally:
        stop_monitor.set()
        monitor_task.cancel()

    await wait_step_next_enabled(page, CONFIG["timeouts"]["default"])


async def wizard_step3_check_file(page):
    """向导第 3 步：检测升级文件"""
    log("[向导 3/5] 检测升级文件，等待完成（最长 90 分钟）...")
    await wait_step_next_enabled(page, CONFIG["timeouts"]["file_check"])
    log("   文件检测通过")


async def wizard_step4_select_upgrade_methods (page):
    """向导第 4 步：确认信息"""
    log("[向导 4/5] 确认升级信息，选择升级方式（默认 [热升级]滚动升级）...")
    await wait_step_next_enabled(page, CONFIG["timeouts"]["navigation"])
    log("   滚动升级开始")
    

async def wizard_step5_upgrade_cluster(page):
    """向导第 5 步：等待 HCI 升级完成，最终点击「完成升级」"""
    log("[向导 5/5] 等待 HCI 集群系统组件升级完成（最长 150 分钟）...")

    # 双重校验：1) 出现"所有集群系统组件升级成功"  2) 「完成升级」按钮可点击
    log("   等待双重校验通过（成功提示 + 按钮激活）...")
    await page.wait_for_function(
        """() => {
            // 校验 1：页面出现"所有集群系统组件升级成功"
            const allText = document.body.innerText || '';
            if (!allText.includes('所有物理主机已升级')) return false;

            // 校验 2：「完成升级」按钮不含 is-disabled
            const btn = document.querySelector('button[class*="cover-window_submit-button"]');
            return btn !== null && !btn.classList.contains('is-disabled');
        }""",
        timeout=CONFIG["timeouts"]["file_check"],
        polling=5_000,
    )
    log("   校验通过：HCI 集群升级成功 + 「完成升级」按钮已激活，点击完成升级...")

    # 点击「完成升级」按钮
    await page.locator('button[class*="cover-window_submit-button"]').click()
    log("   已点击「完成升级」")

    # 等待向导关闭
    log("   等待向导退出...")
    try:
        await page.wait_for_selector('button[utid="start-rollback"]', state='attached', timeout=60_000)
        log("   向导已退出，升级完成")
    except Exception:
        log("   （未检测到向导退出信号，升级可能已完成）")

    
# ============================================================
# 主流程
# ============================================================
async def main():
    log("=" * 50)
    log("HCI自动化升级开始")
    log("=" * 50)

    async with async_playwright() as p:
        # 使用 Playwright 自带的 Chromium，通过 executablePath 指定路径
        browser = await p.chromium.launch(
            executable_path="/root/.cache/ms-playwright/chromium/chrome",
            headless=True,
            args=["--ignore-certificate-errors", "--disable-dev-shm-usage", "--no-sandbox"],
        )
        context = await browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1920, "height": 1080},
        )
        page = await context.new_page()

        try:
            await step_ssh_command()
            await step_login(page)
            await step_navigate(page)
            await step_start_wizard(page)
            await wizard_step1_env_check(page)
            await wizard_step2_upload(page)
            await wizard_step3_check_file(page)
            await wizard_step4_select_upgrade_methods(page)
            await wizard_step5_upgrade_cluster(page)

            log("=" * 50)
            log("升级全部完成！")
            log("=" * 50)

        except FileNotFoundError as e:
            log(f"[错误] {e}")
            sys.exit(1)

        except PlaywrightTimeoutError as e:
            log(f"[超时] 某步骤超出等待时间: {e}")
            screenshot = os.path.join(SCREENSHOT_DIR, f"timeout_{datetime.now().strftime('%Y%m%d_%H%M%S')}.png")
            await page.screenshot(path=screenshot)
            log(f"   已保存截图: {screenshot}")
            sys.exit(1)

        except Exception as e:
            log(f"[异常] {e}")
            screenshot = os.path.join(SCREENSHOT_DIR, f"error_{datetime.now().strftime('%Y%m%d_%H%M%S')}.png")
            await page.screenshot(path=screenshot)
            log(f"   已保存截图: {screenshot}")
            raise

        finally:
            # 无论成功失败，确保浏览器关闭
            await asyncio.sleep(3)
            await browser.close()
            log("浏览器已关闭")


if __name__ == "__main__":
    asyncio.run(main())
