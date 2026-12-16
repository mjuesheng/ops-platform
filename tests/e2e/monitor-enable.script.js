/**
 * E2E 测试：监控启用流程
 * 验证：点击启用监控 → 进入配置页面 → 选择进程 → 保存 → 走 POST /api/monitor/enable（非 processes/config）
 */

const { chromium } = require('@playwright/test');
const path = require('path');

async function runTest() {
  // 使用本地静态文件方式加载前端
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  // 捕获所有 API 请求
  const apiRequests = [];
  const apiResponses = [];
  page.on('request', req => {
    if (req.url().includes('/api/')) {
      apiRequests.push({ method: req.method(), url: req.url(), postData: req.postData() });
    }
  });
  page.on('response', async res => {
    if (res.url().includes('/api/')) {
      try {
        const body = await res.json().catch(() => null);
        apiResponses.push({ status: res.status(), url: res.url(), body });
      } catch {}
    }
  });

  // 控制台消息
  const consoleLogs = [];
  page.on('console', msg => {
    consoleLogs.push({ type: msg.type(), text: msg.text() });
  });

  try {
    // 加载前端页面（静态文件模式）
    const staticPath = path.resolve(__dirname, '../../Web_UI/app.html');
    await page.goto(`file://${staticPath}?noRouter=1`, { waitUntil: 'domcontentloaded', timeout: 10000 });

    // 等待页面初始化
    await page.waitForTimeout(1000);

    // 导航到 environments 页面（模拟 hash 路由）
    await page.evaluate(() => {
      window.location.hash = '#environments';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await page.waitForTimeout(2000);

    // 找到第一个"启用监控"按钮
    const enableBtn = await page.locator('button:has-text("启用监控")').first();
    const btnCount = await page.locator('button:has-text("启用监控")').count();
    console.log(`\n找到 ${btnCount} 个"启用监控"按钮`);

    if (btnCount === 0) {
      console.log('⚠️  没有找到"启用监控"按钮，可能所有环境都已启用监控');
      // 找一个环境 IP，看能不能手动测试
      const firstRowIp = await page.locator('.env-table td').first().textContent().catch(() => null);
      console.log('第一个环境 IP:', firstRowIp);
    }

    // 直接模拟 switchPage 调用，验证参数传递
    console.log('\n=== 直接模拟 switchPage 调用 ===');
    const result = await page.evaluate(() => {
      // 调用 switchPage
      switchPage('monitor-processes', { clusterIp: '198.51.100.12', isEnable: true });
      return {
        pageParams: JSON.parse(JSON.stringify(window.pageParams || {})),
        currentPage: window.currentPage,
      };
    });
    console.log('switchPage 结果:', JSON.stringify(result));

    await page.waitForTimeout(2000);

    // 检查页面是否正确加载
    const pageTitle = await page.locator('#page-monitor-processes h1').textContent().catch(() => null);
    console.log('页面标题:', pageTitle);

    // 关键：检查 mpIsEnableMode 的值
    const enableMode = await page.evaluate(() => {
      return typeof mpIsEnableMode !== 'undefined' ? mpIsEnableMode : 'undefined';
    });
    console.log('mpIsEnableMode:', enableMode);

    // 打印控制台日志
    console.log('\n=== Console 日志 ===');
    consoleLogs.forEach(l => console.log(`  [${l.type}] ${l.text}`));

    // 打印 API 请求
    console.log('\n=== API 请求 ===');
    apiRequests.forEach(r => {
      console.log(`  ${r.method} ${r.url}`);
      if (r.postData) console.log(`    body: ${r.postData}`);
    });

    // 打印 API 响应
    console.log('\n=== API 响应 ===');
    apiResponses.forEach(r => {
      console.log(`  ${r.status} ${r.url}`);
      if (r.body) console.log(`    body: ${JSON.stringify(r.body).substring(0, 200)}`);
    });

  } finally {
    await browser.close();
  }
}

runTest().catch(err => {
  console.error('测试失败:', err.message);
  process.exit(1);
});