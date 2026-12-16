'use strict';

const { test, expect } = require('@playwright/test');

/**
 * AI 失败分析 tab E2E 测试
 * 验证 tab 切换 + 触发按钮可见 + 接口调用
 * 运行方式：先启动服务 npm start，再 npx playwright test tests/e2e/pipeline-inspection-ai-analysis.spec.js
 */

test.describe('巡检详情页 - AI 分析 tab', () => {
  test.beforeEach(async ({ page }) => {
    // 监听接口请求
    await page.goto('/#pipeline-inspection?id=1764');
    // 等待页面加载
    await page.waitForSelector('#page-pipeline-inspection', { timeout: 10000 });
  });

  test('AI 分析 tab 按钮可见', async ({ page }) => {
    const tabBtn = page.locator('#pipeline-insp-tab-ai');
    await expect(tabBtn).toBeVisible();
    await expect(tabBtn).toContainText('AI 分析');
  });

  test('点击 AI 分析 tab 切换面板', async ({ page }) => {
    const aiTab = page.locator('#pipeline-insp-tab-ai');
    const aiPanel = page.locator('#pipeline-insp-panel-ai');

    // 初始时 AI panel 隐藏
    await expect(aiPanel).toBeHidden();

    await aiTab.click();
    await expect(aiPanel).toBeVisible();

    // 切回失败用例 tab
    const failuresTab = page.locator('#pipeline-insp-tab-failures');
    await failuresTab.click();
    await expect(aiPanel).toBeHidden();
  });

  test('切到 AI tab 触发 GET /ai-analysis', async ({ page }) => {
    let apiCalled = false;
    page.on('request', req => {
      if (req.url().includes('/api/ops/inspections/1764/ai-analysis')) {
        apiCalled = true;
      }
    });

    await page.locator('#pipeline-insp-tab-ai').click();
    // 等待接口调用
    await page.waitForTimeout(1000);
    expect(apiCalled).toBe(true);
  });

  test('AI 分析面板渲染触发按钮', async ({ page }) => {
    await page.locator('#pipeline-insp-tab-ai').click();
    // 等待面板加载完成
    await page.waitForTimeout(1500);

    // 即使没数据，也应该显示触发按钮
    const triggerBtn = page.locator('#pipeline-insp-ai-container button:has-text("AI 分析失败")');
    const count = await triggerBtn.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });
});
