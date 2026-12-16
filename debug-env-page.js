const playwright = require('playwright');

(async () => {
  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  
  // Capture console messages
  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(`[ERROR] ${msg.text()}`);
    }
  });
  
  // Capture network errors
  const failedRequests = [];
  page.on('requestfailed', req => {
    const resp = req.response();
    failedRequests.push({ url: req.url(), status: resp ? resp.status : 'unknown', method: req.method() });
  });
  
  console.log('Navigating to http://localhost/#/environments ...');
  await page.goto('http://localhost/#/environments', { waitUntil: 'networkidle', timeout: 15000 });
  await page.waitForTimeout(3000);
  
  // Screenshot
  await page.screenshot({ path: '/tmp/env-page-screenshot.png', fullPage: true });
  console.log('Screenshot saved to /tmp/env-page-screenshot.png');
  
  // Get page title and content
  const title = await page.title();
  console.log(`\n=== Page Title: ${title} ===`);
  
  // Get full HTML of the page body
  const bodyHTML = await page.evaluate(() => {
    const pageContainer = document.getElementById('page-environments');
    if (pageContainer) {
      return {
        exists: true,
        innerHTML: pageContainer.innerHTML.substring(0, 3000),
        textContent: pageContainer.textContent.substring(0, 1000),
        className: pageContainer.className,
        childElementCount: pageContainer.children.length,
      };
    }
    return { exists: false, allPages: document.querySelectorAll('[id^="page-"]').length };
  });
  
  console.log('\n=== DOM Analysis of #page-environments ===');
  console.log(JSON.stringify(bodyHTML, null, 2));
  
  // Check for loading indicators
  const loadingCheck = await page.evaluate(() => {
    const loadingElements = document.querySelectorAll('[class*="loading"], [class*="Loading"], [data-loading]');
    const allText = document.body ? document.body.innerText.substring(0, 2000) : '';
    return {
      loadingElementCount: loadingElements.length,
      loadingClasses: Array.from(loadingElements).map(el => ({
        tag: el.tagName,
        className: el.className,
        textContent: el.textContent?.substring(0, 100),
      })),
      bodyTextSample: allText,
    };
  });
  
  console.log('\n=== Loading Indicator Check ===');
  console.log(JSON.stringify(loadingCheck, null, 2));
  
  // Check for error messages in DOM
  const errorCheck = await page.evaluate(() => {
    const errorTexts = [];
    const allElements = document.querySelectorAll('*');
    for (const el of allElements) {
      const text = el.textContent || '';
      if ((text.includes('error') || text.includes('Error') || text.includes('错误') || text.includes('失败')) && text.length < 200 && text.length > 3) {
        errorTexts.push({ tag: el.tagName, className: el.className, text: text.trim().substring(0, 200) });
      }
    }
    return errorTexts.slice(0, 20);
  });
  
  console.log('\n=== Error Messages in DOM ===');
  console.log(JSON.stringify(errorCheck, null, 2));
  
  // Console errors
  console.log('\n=== Console Errors ===');
  if (consoleErrors.length === 0) {
    console.log('No console errors captured');
  } else {
    consoleErrors.forEach(e => console.log(e));
  }
  
  // Failed requests
  console.log('\n=== Failed Network Requests ===');
  if (failedRequests.length === 0) {
    console.log('No failed requests');
  } else {
    failedRequests.forEach(r => console.log(`${r.method} ${r.url} -> ${r.status}`));
  }
  
  // Also check the API directly
  console.log('\n=== Direct API Check ===');
  try {
    const resp = await page.evaluate(async () => {
      try {
        const r = await fetch('/api/envs');
        const data = await r.json();
        return { status: r.status, ok: r.ok, data: JSON.stringify(data).substring(0, 500) };
      } catch(e) { return { error: e.message }; }
    });
    console.log(JSON.stringify(resp, null, 2));
  } catch(e) {
    console.log(`API check failed: ${e.message}`);
  }
  
  await browser.close();
  console.log('\nDone.');
})();
