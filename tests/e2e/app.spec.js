'use strict';

const { test, expect } = require('@playwright/test');

/**
 * 基础 E2E 测试 — 验证 app.html 能正常加载和基本交互
 * 运行方式：先启动服务 npm start，再 npx playwright test
 */

test.describe('应用加载与导航', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('app.html 正常加载，标题正确', async ({ page }) => {
    await expect(page).toHaveTitle(/DFX运维平台/);
  });

  test('侧边栏导航存在，所有菜单项可见', async ({ page }) => {
    const navItems = page.locator('.sidebar .nav .nav-item');
    const count = await navItems.count();
    expect(count).toBeGreaterThanOrEqual(7);
  });

  test('默认显示看板页面', async ({ page }) => {
    const dashboardPage = page.locator('#page-dashboard');
    await expect(dashboardPage).toBeVisible();
  });

  test('点击「监控」菜单跳转到监控页面', async ({ page }) => {
    await page.click('.nav-item:has-text("监控")');
    await page.waitForTimeout(300);
    const monitorPage = page.locator('#page-monitor');
    await expect(monitorPage).toBeVisible();
  });

  test('点击「运维」菜单跳转到运维页面', async ({ page }) => {
    await page.click('.nav-item:has-text("运维")');
    await page.waitForTimeout(300);
    const opsPage = page.locator('#page-ops');
    await expect(opsPage).toBeVisible();
  });

  test('点击「环境」菜单跳转到环境页面', async ({ page }) => {
    await page.click('.nav-item:has-text("环境")');
    await page.waitForTimeout(300);
    const envPage = page.locator('#page-environments');
    await expect(envPage).toBeVisible();
  });

  test('点击「AI助手」菜单跳转到 AI 助手页面', async ({ page }) => {
    await page.click('.nav-item:has-text("AI助手")');
    await page.waitForTimeout(300);
    const aiPage = page.locator('#page-ai-assistant');
    await expect(aiPage).toBeVisible();
  });

  test('导航切换后旧页面隐藏，新页面显示', async ({ page }) => {
    await page.click('.nav-item:has-text("监控")');
    await page.waitForTimeout(300);
    await expect(page.locator('#page-dashboard')).not.toBeVisible();
    await expect(page.locator('#page-monitor')).toBeVisible();
  });

  test('页面刷新后保持当前路由（hash 导航）', async ({ page }) => {
    await page.click('.nav-item:has-text("监控")');
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForTimeout(300);
    await expect(page.locator('#page-monitor')).toBeVisible();
  });
});