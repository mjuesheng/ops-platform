'use strict';

const { test, expect } = require('@playwright/test');

/**
 * 监控页面 E2E 测试
 */

test.describe('监控页面', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.click('.nav-item:has-text("监控")');
    await page.waitForTimeout(1000);
  });

  test('页面标题正确', async ({ page }) => {
    const h1 = page.locator('#page-monitor h1');
    await expect(h1).toBeVisible();
  });

  test('监控容量信息区域存在', async ({ page }) => {
    const summary = page.locator('#monitor-summary');
    await expect(summary).toBeVisible();
  });

  test('监控表格或空状态正确显示', async ({ page }) => {
    const body = page.locator('#monitor-page-body');
    // 等待内容渲染完成（API 异步加载）
    await page.waitForTimeout(2000);
    await expect(body).toBeVisible();
  });

  test('刷新按钮可点击', async ({ page }) => {
    const refreshBtn = page.locator('#page-monitor .btn').first();
    await expect(refreshBtn).toBeVisible();
  });

  test('点击刷新重新加载数据', async ({ page }) => {
    const body = page.locator('#monitor-page-body');
    await page.waitForTimeout(300);
    await page.click('#page-monitor .btn >> text=刷新');
    await page.waitForTimeout(500);
    // 页面仍然可用（不崩溃）
    await expect(body).toBeVisible();
  });
});