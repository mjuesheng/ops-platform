#!/usr/bin/env node
/**
 * 修复挂起状态的虚拟机
 * 通过 Playwright 登录 HCI 平台，然后调用 vapi 接口关闭挂起 VM
 *
 * 用法:
 *   node fix_suspended_vm.js <cluster_ip>
 *
 * 认证从 hardware_db.node 表读取 manage_pwd 作为 HCI 平台密码
 * CSRF token 从 sessionStorage['CSRFPreventionToken/'] 获取
 */

const { chromium } = require('playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CLUSTER_IP = process.argv[2] || process.env.HCI_UPGRADE_CLUSTER_IP || '198.51.100.21';
const HCI_USER   = process.env.HCI_UPGRADE_USERNAME || 'admin';
const HCI_PASS   = process.env.HCI_UPGRADE_PASSWORD || '';
const HCI_URL    = `https://${CLUSTER_IP}`;
const HWDB_HOST  = process.env.HWDB_HOST  || '198.51.100.38';
const HWDB_USER  = process.env.HWDB_USER  || 'test';
const HWDB_PASS  = process.env.HWDB_PASS  || 'test';
const HWDB_NAME  = process.env.HWDB_NAME  || 'hardware_db';

// 日志文件路径
const LOG_DIR = process.env.UPGRADE_LOG_DIR || '/var/log/dfx-ops-console/upgrade/';
const LOG_FILE = path.join(LOG_DIR, `${CLUSTER_IP}.log`);
let logStream = null;

try {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
  logStream = fs.createWriteStream(LOG_FILE, { flags: 'a', encoding: 'utf8' });
} catch (e) {
  console.warn('[日志] 无法创建日志文件流:', e.message);
}

function log(msg) {
  const ts = new Date().toLocaleTimeString('zh-CN');
  const line = `[${ts}] ${msg}`;
  console.log(line);
  if (logStream) logStream.write(line + '\n');
}

function getNodePassword(clusterIp) {
  try {
    const out = execSync(
      `mysql -h ${HWDB_HOST} -u ${HWDB_USER} -p${HWDB_PASS} -D ${HWDB_NAME} -N -e \
       "SELECT manage_pwd FROM node WHERE cluster_ip='${clusterIp}' LIMIT 1;" 2>/dev/null`,
      { encoding: 'utf8' }
    );
    return out.trim();
  } catch (e) {
    return null;
  }
}

async function loginAndGetSession(browser, HCI_URL, HCI_USER, HCI_PASS) {
  const context = await browser.newContext({
    ignore_https_errors: true,
    viewport: { width: 1920, height: 1080 }
  });
  const page = await context.newPage();

  await page.goto(HCI_URL + '/login', { timeout: 30000, waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  await page.evaluate(() => {
    const cb = document.querySelector('input[name="checkbox"]');
    if (cb && !cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change', {bubbles:true})); }
  });

  const loginBtn = page.getByRole('button', { name: '立即登录' });
  const loginForm = page.locator('td').filter({ has: loginBtn });
  await loginForm.locator('input[name="user"]').fill(HCI_USER);
  await loginForm.locator('input[name="password"]').fill(HCI_PASS);
  await loginBtn.click();

  await page.waitForTimeout(5000);

  // 等待跳转到主界面
  try {
    await page.waitForFunction(() => !window.location.href.includes('/login'), { timeout: 30000, polling: 2000 });
    log('已跳转到主界面');
  } catch (e) {
    log('未检测到跳转，等待额外 5 秒...');
    await page.waitForTimeout(5000);
  }
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});

  // 检查验证码
  if (await page.locator('input[name="captcha"]').count() > 0) {
    log('需要验证码，关闭当前浏览器，请手动在浏览器中完成登录后重启脚本');
    await page.screenshot({ path: '/tmp/hci_captcha.png' });
    await browser.close();
    process.exit(1);
  }

  if (page.url().includes('login')) {
    log('仍在登录页，登录失败');
    await page.screenshot({ path: '/tmp/hci_login_failed.png' });
    await browser.close();
    process.exit(1);
  }
  log('登录成功');

  // 获取 cookies
  const cookies = await context.cookies();
  const loginCookie = cookies.find(c => c.name === 'LoginAuthCookie');
  if (!loginCookie) {
    log('未找到 LoginAuthCookie');
    await browser.close();
    process.exit(1);
  }

  // 从 sessionStorage 获取 CSRF token（HCI 将其存在 sessionStorage['CSRFPreventionToken/'] 中）
  const csrf = await page.evaluate(() => window.sessionStorage?.getItem('CSRFPreventionToken/') || '') || '';
  const ck = cookies.map(c => `${c.name}=${c.value}`).join('; ');

  log(`Session: LoginCookie=${loginCookie.value.slice(0,30)}..., CSRF=${csrf.slice(0,30)}...`);

  return { context, page, cookies, ck, csrf };
}

async function main() {
  const HCI_PASS = process.env.HCI_UPGRADE_PASSWORD || getNodePassword(CLUSTER_IP);
  if (!HCI_PASS) {
    log(`无法获取 ${CLUSTER_IP} 的密码（环境变量HCI_UPGRADE_PASSWORD未设置或hardware_db无记录）`);
    process.exit(1);
  }
  log(`目标平台: ${HCI_URL}，密码: ${HCI_PASS.slice(0,4)}***`);

  const browser = await chromium.launch({
    executablePath: '/root/.cache/ms-playwright/chromium/chrome',
    headless: true,
    args: ['--ignore-certificate-errors', '--disable-dev-shm-usage', '--no-sandbox']
  });

  let page;

  try {
    const session = await loginAndGetSession(browser, HCI_URL, HCI_USER, HCI_PASS);
    page = session.page;
    const { context, cookies, ck, csrf } = session;

    // 搜索挂起 VM
    log('搜索挂起状态虚拟机...');
    const vmsResp = await page.evaluate(async (opts) => {
      const r = await fetch(
        `${opts.HCI_URL}/vapi/extjs/cluster/vms?group_type=group&scene=resources_used&stype=all&sstatus=suspend&cbt_status=all&sgroupid=all&sdirectly_under=0`,
        { headers: { 'Cookie': opts.ck, 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' } }
      );
      return r.json();
    }, { HCI_URL, ck });

    log(`搜索结果: success=${vmsResp.success}`);

    const suspendedVms = [];
    function findVms(list) {
      for (const item of (list || [])) {
        if (item.vmid) suspendedVms.push({ vmid: String(item.vmid), name: item.name || '(未知)' });
        if (item.data && Array.isArray(item.data)) findVms(item.data);
      }
    }
    findVms(vmsResp.data);

    if (suspendedVms.length === 0) {
      log('未发现挂起 VM');
    } else {
      log(`发现 ${suspendedVms.length} 个挂起 VM:`);
      suspendedVms.forEach((vm, i) => log(`  [${i+1}] ${vm.name} (vmid=${vm.vmid})`));

      for (const vm of suspendedVms) {
        log(`关闭 VM: ${vm.name} (${vm.vmid})...`);
        const stopResp = await page.evaluate(async (opts) => {
          const params = new URLSearchParams();
          params.append('vms', opts.vmid);
          const r = await fetch(`${opts.HCI_URL}/vapi/extjs/cluster/vm/stop_vms`, {
            method: 'POST',
            headers: {
              'Cookie': opts.ck,
              'CSRFPreventionToken': opts.csrf,
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'X-Requested-With': 'XMLHttpRequest',
              'Accept': 'application/json',
              'Referer': `${opts.HCI_URL}/`
            },
            body: params.toString()
          });
          return r.json();
        }, { HCI_URL, vmid: vm.vmid, ck, csrf });

        if (stopResp.success === 1) {
          log(`  ✓ 关闭成功: ${stopResp.data}`);
        } else {
          log(`  ✗ 关闭失败: ${JSON.stringify(stopResp)}`);
        }
      }

      log('验证关闭结果（等待 10 秒）...');
      await page.waitForTimeout(10000);

      let remainingAttempts = 3;
      let verifyResp;
      const remaining = [];

      while (remainingAttempts > 0) {
        verifyResp = await page.evaluate(async (opts) => {
          const r = await fetch(
            `${opts.HCI_URL}/vapi/extjs/cluster/vms?group_type=group&scene=resources_used&stype=all&sstatus=suspend&cbt_status=all&sgroupid=all&sdirectly_under=0`,
            { headers: { 'Cookie': opts.ck, 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' } }
          );
          return r.json();
        }, { HCI_URL, ck });

        remaining.length = 0;
        function findRemaining(list) {
          for (const item of (list || [])) {
            if (item.vmid) remaining.push({ vmid: String(item.vmid), name: item.name || '(未知)' });
            if (item.data && Array.isArray(item.data)) findRemaining(item.data);
          }
        }
        findRemaining(verifyResp.data);

        if (remaining.length === 0) {
          log('✓ 所有挂起 VM 已关闭');
          break;
        }
        log(`仍有 ${remaining.length} 个 VM，等待 10 秒后重试（剩余 ${remainingAttempts - 1} 次）...`);
        await page.waitForTimeout(10000);
        remainingAttempts--;
      }

      if (remaining.length > 0) {
        log(`✗ 仍有 ${remaining.length} 个 VM 未关闭: ${JSON.stringify(remaining)}`);
      }
    }

    log('处理完成');
    await page.screenshot({ path: '/tmp/hci_fix_result.png', fullPage: true }).catch(() => {});

  } catch (err) {
    log(`异常: ${err.message}`);
    if (page) await page.screenshot({ path: '/tmp/hci_error.png' }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
  }
}

main().catch(err => { console.error('[错误]', err.message); process.exit(1); });

// 退出时关闭日志流
process.on('exit', () => { if (logStream) logStream.end(); });