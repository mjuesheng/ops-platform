'use strict';

const { test, expect } = require('@playwright/test');

/**
 * 运维页面 E2E 测试
 */

test.describe('运维页面', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.click('.nav-item:has-text("运维")');
    await page.waitForTimeout(1000);
  });

  test('页面标题可见', async ({ page }) => {
    const h1 = page.locator('#page-ops h1');
    await expect(h1).toBeVisible();
  });

  test('页面容器可见', async ({ page }) => {
    await expect(page.locator('#page-ops')).toBeVisible();
  });

  test('按钮组可见（导入环境等）', async ({ page }) => {
    const btns = page.locator('#page-ops .btn');
    await expect(btns.first()).toBeVisible();
  });

  test('刷新按钮可点击不报错', async ({ page }) => {
    await page.click('#page-ops button:has-text("🔄 刷新")');
    await page.waitForTimeout(500);
    await expect(page.locator('#page-ops')).toBeVisible();
  });
});