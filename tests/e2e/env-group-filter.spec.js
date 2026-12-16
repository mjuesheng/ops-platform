/**
 * 环境管理页面 - 分组筛选功能调试脚本
 */
const { test, expect } = require('@playwright/test');

test.describe('环境分组筛选', () => {
    test('分组维度按钮与筛选交互', async ({ page }) => {
        // 访问环境管理页面
        await page.goto('//app.html#environments');
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(2000);

        // 切换到分组视图（列表模式下按钮显示"🗂️ 分组"）
        const groupToggle = page.locator('text=分组');
        if (await groupToggle.isVisible()) {
            await groupToggle.click();
            await page.waitForTimeout(1000);
        }

        // 截图：分组视图初始状态
        await page.screenshot({ path: 'test-results/env-group-01-initial.png', fullPage: false });

        // 验证分组依据按钮存在
        const dimBar = page.locator('text=分组依据');
        await expect(dimBar).toBeVisible();

        // 验证已激活的维度（产品、版本）有▾箭头
        const productBtn = page.locator('#env-group-dim-btn-product button');
        await expect(productBtn).toBeVisible();

        // 截图：维度按钮状态
        await page.screenshot({ path: 'test-results/env-group-02-buttons.png', fullPage: false });

        // 点击产品的▾箭头，应该弹出筛选下拉
        const productArrow = productBtn.locator('span');
        if (await productArrow.count() > 0) {
            await productArrow.first().click();
            await page.waitForTimeout(500);

            // 截图：筛选弹窗打开
            await page.screenshot({ path: 'test-results/env-group-03-popup.png', fullPage: false });

            // 点击页面空白处关闭弹窗
            await page.click('body', { position: { x: 10, y: 10 } });
            await page.waitForTimeout(300);
        }

        // 点击类型按钮激活分组
        const typeBtn = page.locator('#env-group-dim-btn-group_info button');
        await typeBtn.click();
        await page.waitForTimeout(1000);

        // 截图：添加类型维度后
        await page.screenshot({ path: 'test-results/env-group-04-with-type.png', fullPage: false });

        // 点击产品的文字部分取消分组
        await productBtn.click();
        await page.waitForTimeout(1000);

        // 截图：取消产品分组后
        await page.screenshot({ path: 'test-results/env-group-05-no-product.png', fullPage: false });
    });
});
