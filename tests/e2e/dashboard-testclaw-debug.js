const { chromium } = require('@playwright/test');

(async () => {
  console.log('=== Dashboard TestClaw Final Test ===');
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/root/.cache/ms-playwright/chromium/chrome',
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('[Browser Error]', msg.text());
  });

  // Set auth localStorage
  await context.addInitScript(() => {
    localStorage.setItem('ops_auth', 'true');
    localStorage.setItem('ops_user', JSON.stringify({ username: 'test', id: 1 }));
  });

  // Mock dashboard + testclaw API calls using context.route
  await context.route('**/api/dashboard/monitor-summary', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ total: 27, monitored: 1, collectErrors: [] }) });
  });
  await context.route('**/api/dashboard/health-summary', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ total: 27, storageAlerts: 2, offlineAlerts: 0 }) });
  });
  await context.route('**/api/dashboard/ops-summary', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ total: 5, inspectEnabled: 2, collectEnabled: 3, anyEnabled: 4, issueCount: 1 }) });
  });
  await context.route('**/api/dashboard/issue-summary', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ status: { openCount: 3, processingCount: 1, closedCount: 5 }, severity: [] }) });
  });
  await context.route('**/api/dashboard/summary', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ byOwner: [] }) });
  });
  await context.route('**/api/dashboard/recent-activities', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ data: [] }) });
  });
  await context.route('**/api/testclaw/stats', route => {
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ stability: { total: 5, completed: 4, unconfirmed: 2 }, reliability: { total: 3, completed: 2, unconfirmed: 1 } }) });
  });

  // Mock auth
  await context.route('**/api/auth/**', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ success: true, data: { id: 1, username: 'test', name: 'Test User' } })
  }));

  await page.goto('//');
  await page.waitForTimeout(5000);

  const result = await page.evaluate(() => {
    const tcPanel = document.getElementById('dashboard-testclaw-summary');
    const kpiPanel = document.getElementById('dashboard-kpi-grid');
    const monitorPanel = document.getElementById('dashboard-monitor-summary');
    return {
      tcHasContent: tcPanel ? tcPanel.innerHTML.trim().length > 0 : false,
      tcHtml: tcPanel ? tcPanel.innerHTML.substring(0, 300) : 'NOT FOUND',
      kpiHasContent: kpiPanel ? kpiPanel.innerHTML.trim().length > 0 : false,
      monitorHasContent: monitorPanel ? monitorPanel.innerHTML.trim().length > 0 : false,
      dashboardDataTestclaw: window.dashboardData ? JSON.stringify(window.dashboardData.testclaw) : 'NO window.dashboardData',
      ddTestclawValue: window.dashboardData ? window.dashboardData.testclaw : 'undefined',
    };
  });

  console.log('Test Result:', JSON.stringify(result, null, 2));
  await page.screenshot({ path: '/tmp/dashboard-final.png', fullPage: true });
  console.log('Screenshot: /tmp/dashboard-final.png');

  const pass = result.tcHasContent && result.kpiHasContent && result.monitorHasContent;
  console.log(pass ? '✅ TEST PASSED' : '❌ TEST FAILED');

  await browser.close();
  process.exit(pass ? 0 : 1);
})();