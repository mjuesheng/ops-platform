const { test, expect } = require('@playwright/test');

const BASE_URL = process.env.BASE_URL || '/';

test.describe('Settings - Schedule Config', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BASE_URL}/#/settings`);
    await page.waitForLoadState('networkidle');
    // Switch to schedule tab
    const scheduleTab = page.locator('.tab-btn[data-tab="schedule"]');
    if (await scheduleTab.isVisible()) {
      await scheduleTab.click();
    }
    await page.waitForTimeout(500);
  });

  test('should display resource_leak card in schedule tab', async ({ page }) => {
    const card = page.locator('text=资源泄露检测');
    await expect(card).toBeVisible();
  });

  test('should have enabled checkbox for resource_leak', async ({ page }) => {
    const checkbox = page.locator('#resource_leak-enabled');
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toBeChecked();
  });

  test('should have time input for resource_leak', async ({ page }) => {
    const timeInput = page.locator('#resource_leak-time');
    await expect(timeInput).toBeVisible();
  });

  test('should have days input for resource_leak', async ({ page }) => {
    const daysInput = page.locator('#resource_leak-days');
    await expect(daysInput).toBeVisible();
    await expect(daysInput).toHaveValue('7');
  });

  test('should allow changing days value', async ({ page }) => {
    const daysInput = page.locator('#resource_leak-days');
    await daysInput.fill('14');
    await expect(daysInput).toHaveValue('14');
  });

  test('should allow toggling resource_leak enabled', async ({ page }) => {
    const checkbox = page.locator('#resource_leak-enabled');
    await checkbox.uncheck();
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
    await expect(checkbox).toBeChecked();
  });
});
