// 调试资源池加载失败问题
// 用法：node tests/e2e/debug-resource-pool.js
// 监听 /api/resource-pool/* 请求和响应，捕获错误，截图保存

const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  // 收集所有 resource-pool 请求和响应
  const requests = [];
  const responses = [];

  page.on('request', req => {
    if (req.url().includes('/api/resource-pool')) {
      requests.push({ url: req.url(), method: req.method() });
      console.log(`[REQ] ${req.method()} ${req.url()}`);
    }
  });

  page.on('response', async resp => {
    if (resp.url().includes('/api/resource-pool')) {
      const status = resp.status();
      const contentType = resp.headers()['content-type'] || '';
      let bodyPreview = '';
      try {
        if (contentType.includes('application/json')) {
          const text = await resp.text();
          bodyPreview = text.substring(0, 200);
        } else {
          bodyPreview = `[非JSON] content-type=${contentType} ` + (await resp.text()).substring(0, 200);
        }
      } catch (e) {
        bodyPreview = `[body 读取失败: ${e.message}]`;
      }
      responses.push({ url: resp.url(), status, contentType, bodyPreview });
      console.log(`[RESP ${status}] ${resp.url()} | ${contentType} | ${bodyPreview.substring(0, 100)}`);
    }
  });

  // 监听 console
  page.on('console', msg => {
    const type = msg.type();
    if (type === 'error' || type === 'warning') {
      console.log(`[CONSOLE ${type.toUpperCase()}] ${msg.text()}`);
    }
  });

  page.on('pageerror', err => {
    console.log(`[PAGE ERROR] ${err.message}`);
  });

  console.log('==== 1. 访问环境管理页面 ====');
  await page.goto('http://127.0.0.1/#page-environments', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(2000);

  console.log('\n==== 2. 当前页面 URL ====');
  console.log('URL:', page.url());

  console.log('\n==== 3. 检查"资源池"切换按钮是否存在 ====');
  // summary-row 中的数据源切换按钮
  const dsBtn = page.locator('button:has-text("资源池"), button:has-text("本地环境")').first();
  const btnCount = await dsBtn.count();
  console.log('找到切换按钮数:', btnCount);
  if (btnCount > 0) {
    const btnText = await dsBtn.textContent();
    console.log('按钮文案:', btnText);
  }

  console.log('\n==== 4. 点击切换到"资源池" ====');
  try {
    // 点击资源池切换按钮
    await page.locator('button:has-text("资源池")').first().click({ timeout: 5000 });
    console.log('已点击资源池切换');
  } catch (e) {
    console.log('点击失败:', e.message);
  }

  // 等待资源池加载
  await page.waitForTimeout(3000);

  console.log('\n==== 5. 检查资源池容器是否显示 ====');
  const poolContainerVisible = await page.locator('#env-pool-view-container').isVisible().catch(() => 'unknown');
  const poolContainerDisplay = await page.locator('#env-pool-view-container').evaluate(el => getComputedStyle(el).display).catch(() => 'unknown');
  console.log('资源池容器可见:', poolContainerVisible, 'display:', poolContainerDisplay);

  console.log('\n==== 6. 截图保存 ====');
  await page.screenshot({ path: '/tmp/resource-pool-debug.png', fullPage: true });
  console.log('截图: /tmp/resource-pool-debug.png');

  console.log('\n==== 7. 资源池容器内容 ====');
  const poolHtml = await page.locator('#env-pool-view-container').innerHTML().catch(() => 'unknown');
  console.log('容器HTML前200字:', poolHtml.substring(0, 200));

  console.log('\n==== 8. 汇总请求/响应 ====');
  console.log('总请求数:', requests.length);
  console.log('总响应数:', responses.length);
  console.log('\n响应详情:');
  responses.forEach((r, i) => {
    console.log(`  ${i + 1}. [${r.status}] ${r.url}`);
    console.log(`     content-type: ${r.contentType}`);
    console.log(`     body: ${r.bodyPreview}`);
  });

  await browser.close();
})().catch(e => {
  console.error('调试脚本异常:', e);
  process.exit(1);
});
