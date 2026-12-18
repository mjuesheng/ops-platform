'use strict';
const { test, expect } = require('@playwright/test');

test.describe('资源泄露 - 排除进程配置', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        await page.waitForSelector('.nav-item', { timeout: 10000 });
        await page.click('.nav-item:has-text("监控")');
        await page.waitForSelector('#page-monitor', { timeout: 10000 });
        await page.getByRole('button', { name: '诊断工具', exact: true }).click();
        await page.waitForSelector('.tab-btn:has-text("泄露检测")', { timeout: 15000 });
        await page.click('.tab-btn:has-text("泄露检测")');
        await page.waitForTimeout(2000);
        await page.waitForSelector('#leak-exclude-btn', { timeout: 15000 });
    });

    test('点击排除进程按钮打开弹窗', async ({ page }) => {
        await page.click('#leak-exclude-btn');
        const modal = page.locator('#leak-exclude-modal');
        await expect(modal).toBeVisible();
        await expect(page.locator('#leak-exclude-pattern')).toBeVisible();
        await expect(page.locator('#leak-exclude-list')).toBeVisible();
    });

    test('输入进程名显示下拉选项', async ({ page }) => {
        await page.click('#leak-exclude-btn');
        await page.waitForSelector('#leak-exclude-modal', { state: 'visible' });

        const input = page.locator('#leak-exclude-pattern');
        await input.click();
        await input.type('G2H');
        // 等待 API 返回进程列表并渲染下拉
        await page.waitForSelector('#leak-exclude-suggest .leak-suggest-item', { timeout: 5000 });

        const suggest = page.locator('#leak-exclude-suggest');
        const display = await suggest.evaluate(el => getComputedStyle(el).display);
        expect(display).toBe('block');

        const count = await suggest.locator('.leak-suggest-item').count();
        expect(count).toBeGreaterThan(0);
    });

    test('点击下拉选项填充输入框并关闭下拉', async ({ page }) => {
        await page.click('#leak-exclude-btn');
        await page.waitForSelector('#leak-exclude-modal', { state: 'visible' });

        const input = page.locator('#leak-exclude-pattern');
        await input.click();
        await input.type('G2H');
        await page.waitForSelector('#leak-exclude-suggest .leak-suggest-item', { timeout: 5000 });

        const firstItem = page.locator('#leak-exclude-suggest .leak-suggest-item').first();
        const itemText = await firstItem.textContent();
        await firstItem.click();
        await page.waitForTimeout(500);

        expect(await input.inputValue()).toBe(itemText.trim());

        const suggestDisplay = await page.locator('#leak-exclude-suggest').evaluate(el => getComputedStyle(el).display);
        expect(suggestDisplay).toBe('none');
    });

    test('选中下拉项后添加排除成功', async ({ page }) => {
        await page.click('#leak-exclude-btn');
        await page.waitForSelector('#leak-exclude-modal', { state: 'visible' });

        const input = page.locator('#leak-exclude-pattern');
        await input.click();
        await input.type('G2H');
        await page.waitForSelector('#leak-exclude-suggest .leak-suggest-item', { timeout: 5000 });

        await page.locator('#leak-exclude-suggest .leak-suggest-item').first().click();
        await page.waitForTimeout(500);

        await page.locator('button:has-text("添加排除")').click();
        await page.waitForTimeout(1500);

        expect(await input.inputValue()).toBe('');
        expect(await page.locator('#leak-exclude-list').textContent()).toContain('G2H');
    });
});