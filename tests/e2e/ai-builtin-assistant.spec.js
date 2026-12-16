const { test, expect } = require('@playwright/test');

test.describe('内置 AI 助手', () => {
  test('助手选择器含"平台内置助手"选项', async ({ page }) => {
    await page.goto('http://localhost/');
    // 进入 AI 助手页（按实际导航选择器调整）
    await page.click('text=AI助手');
    // 等待助手下拉加载
    await page.waitForSelector('#ai-agent-select', { timeout: 10000 });
    const options = await page.$$eval('#ai-agent-select option',
      els => els.map(e => e.textContent));
    expect(options.some(t => t && t.includes('平台内置助手'))).toBe(true);
  });
});
