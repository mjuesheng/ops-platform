'use strict';

const { test, expect } = require('@playwright/test');

test.describe('报告页面', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    // Navigate to report page
    await page.click('.nav-item:has-text("报告")');
    await page.waitForTimeout(500);
  });

  test('报告页面正常加载，显示 Tab 栏', async ({ page }) => {
    const reportPage = page.locator('#page-report');
    await expect(reportPage).toBeVisible();

    // Check tab bar has the three tabs
    const tabTexts = ['周报', '测试报告', 'TD分析'];
    for (const text of tabTexts) {
      await expect(page.locator(`#page-report .report-tab:has-text("${text}")`)).toBeVisible();
    }
  });

  test('左右分栏布局可见', async ({ page }) => {
    // Left panel: generation history label
    await expect(page.locator('#page-report:has-text("生成记录")')).toBeVisible();

    // Right panel: preview area (placeholder or content)
    const rightArea = page.locator('#page-report');
    await expect(rightArea).toBeVisible();
  });

  test('操作按钮可见', async ({ page }) => {
    // Configure button
    await expect(page.locator('#page-report button:has-text("配置模板")')).toBeVisible();

    // Generate button
    await expect(page.locator('#page-report button:has-text("生成周报")')).toBeVisible();
  });

  test('配置模板弹窗可打开', async ({ page }) => {
    await page.click('#page-report button:has-text("配置模板")');
    await page.waitForTimeout(500);

    // Modal should be visible (uses id=report-config-modal)
    const modal = page.locator('#report-config-modal');
    await expect(modal).toBeVisible();

    // Should have version list content
    await expect(page.locator('#report-config-modal:has-text("版本列表")')).toBeVisible();

    // Close modal by clicking close button or escape
    const closeBtn = page.locator('#report-config-modal button:has-text("关闭")');
    if (await closeBtn.isVisible()) {
      await closeBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await page.waitForTimeout(300);
  });

  test('生成周报弹窗可打开', async ({ page }) => {
    await page.click('#page-report button:has-text("生成周报")');
    await page.waitForTimeout(500);

    // Modal should be visible (uses id=report-generate-modal)
    const modal = page.locator('#report-generate-modal');
    await expect(modal).toBeVisible();

    // Close modal
    const closeBtn = page.locator('#report-generate-modal button:has-text("关闭")');
    if (await closeBtn.isVisible()) {
      await closeBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
    await page.waitForTimeout(300);
  });

  test('无关键 JavaScript 控制台错误', async ({ page }) => {
    const errors = [];
    page.on('console', msg => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });

    // Navigate and interact
    await page.goto('/');
    await page.click('.nav-item:has-text("报告")');
    await page.waitForTimeout(1000);

    // Filter out known benign errors unrelated to report page
    const realErrors = errors.filter(e =>
      !e.includes('favicon') &&
      !e.includes('net::ERR') &&
      !e.includes('404') &&
      !e.includes('marked.js') &&
      !e.includes('[AI]')
    );
    expect(realErrors).toHaveLength(0);
  });
});
