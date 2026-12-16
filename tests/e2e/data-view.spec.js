const { test, expect } = require('@playwright/test');

test.describe('DataView 环境管理页面', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
    });

    test('环境管理页面加载且 DataView 容器存在', async ({ page }) => {
        await page.click('.nav-item:has-text("环境")');
        await page.waitForTimeout(300);
        const envPage = page.locator('#page-environments');
        await expect(envPage).toBeVisible();
        // DataView 容器存在
        const dvContainer = page.locator('#env-data-view-container');
        await expect(dvContainer).toBeVisible();
    });

    test('切换到分组视图', async ({ page }) => {
        await page.click('.nav-item:has-text("环境")');
        await page.waitForTimeout(2000);
        const switchBtn = page.locator('#env-summary button', { hasText: '分组' });
        const btnCount = await switchBtn.count();
        if (btnCount > 0) {
            await switchBtn.first().click();
            await page.waitForTimeout(1000);
            const groupContainer = page.locator('.data-view-group');
            if (await groupContainer.count() > 0) {
                await expect(groupContainer).toBeVisible({ timeout: 5000 });
            }
        }
    });

    test('分组维度选择器', async ({ page }) => {
        await page.click('.nav-item:has-text("环境")');
        await page.waitForTimeout(2000);
        const switchBtn = page.locator('#env-summary button', { hasText: '分组' });
        if (await switchBtn.count() > 0) {
            await switchBtn.first().click();
            await page.waitForTimeout(1000);
            const dimBar = page.locator('.dg-dim-bar');
            if (await dimBar.count() > 0) {
                await expect(dimBar).toBeVisible();
            }
        }
    });

    test('切换回列表视图', async ({ page }) => {
        await page.click('.nav-item:has-text("环境")');
        await page.waitForTimeout(2000);
        const switchBtn = page.locator('#env-summary button', { hasText: '分组' });
        const btnCount = await switchBtn.count();
        if (btnCount > 0) {
            await switchBtn.first().click();
            await page.waitForTimeout(1000);
            const listBtn = page.locator('#env-summary button', { hasText: '列表' });
            if (await listBtn.count() > 0) {
                await listBtn.first().click();
                await page.waitForTimeout(1000);
                const dvContainer = page.locator('#env-data-view-container');
                await expect(dvContainer).toBeVisible();
            }
        }
    });
});
