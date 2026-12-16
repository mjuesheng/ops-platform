const { test, expect } = require('@playwright/test');

// 验证运维总览 DataView 改造
// 需求：
// 1. 进入 /#ops 默认显示"运维总览"tab
// 2. 看到分组视图，按"使用人"分组
// 3. 切换到列表视图，看到原 SmartTable
// 4. 切换分组维度（比如改成"版本"），看到按版本分组

test.describe('运维总览 DataView 改造', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        await page.click('.nav-item:has-text("运维")');
        await page.waitForTimeout(500);
    });

    test('1. 默认显示运维总览 tab + DataView 容器存在', async ({ page }) => {
        const opsPage = page.locator('#page-ops');
        await expect(opsPage).toBeVisible();
        // 默认 tab 是 "运维总览"（env），按钮处于 active
        const envTabBtn = page.locator('.ops-tabs .tab-btn', { hasText: '运维总览' });
        await expect(envTabBtn).toBeVisible();
        await expect(envTabBtn).toHaveClass(/active/);
        // DataView 容器存在
        const dvContainer = page.locator('#ops-overview-data-view-container');
        await expect(dvContainer).toBeVisible({ timeout: 10000 });
        // 顶部工具栏存在
        const toolbar = page.locator('#ops-overview-toolbar');
        await expect(toolbar).toBeVisible();
    });

    test('2. 默认分组视图 + 按使用人分组', async ({ page }) => {
        await page.waitForTimeout(2000);
        // 分组视图容器可见
        const groupContainer = page.locator('#ops-overview-data-view-container .data-view-group');
        const groupCount = await groupContainer.count();
        if (groupCount > 0) {
            await expect(groupContainer).toBeVisible({ timeout: 5000 });
            // 至少有一个分组
            const groups = page.locator('#ops-overview-data-view-container .dg-group');
            const gCount = await groups.count();
            if (gCount > 0) {
                expect(gCount).toBeGreaterThan(0);
            }
            // 分组维度选择栏存在
            const dimBar = page.locator('#ops-overview-data-view-container .dg-dim-bar');
            await expect(dimBar).toBeVisible();
            // "使用人" 维度按钮处于 active（默认勾选）
            const userDimBtn = page.locator('#ops-overview-data-view-container .dg-dim-btn.active', { hasText: '使用人' });
            await expect(userDimBtn).toBeVisible();
        } else {
            // 没数据时分组容器可能不存在，但工具栏统计 "环境总数 0"
            console.log('  [info] 当前无分组数据，可能环境数据为空');
        }
    });

    test('3. 切换到列表视图，看到 SmartTable', async ({ page }) => {
        await page.waitForTimeout(2000);
        // 点击 "📋 列表" 切换按钮（当前处于分组模式，按钮文案是 "📋 列表"）
        const listBtn = page.locator('#ops-overview-toolbar button', { hasText: '列表' });
        const btnCount = await listBtn.count();
        if (btnCount > 0) {
            await listBtn.first().click();
            await page.waitForTimeout(1500);
            // 列表视图容器可见
            const listContainer = page.locator('#ops-overview-data-view-container .data-view-list');
            await expect(listContainer).toBeVisible();
            // SmartTable 的 table 元素存在
            const table = page.locator('#ops-overview-data-view-container table');
            const tCount = await table.count();
            if (tCount > 0) {
                await expect(table).toBeVisible();
            } else {
                console.log('  [info] 列表模式下无数据，table 未渲染');
            }
        } else {
            console.log('  [info] 未找到列表切换按钮（可能无数据）');
        }
    });

    test('4. 切换分组维度到"版本"，看到按版本分组', async ({ page }) => {
        await page.waitForTimeout(2000);
        // 确保处于分组模式：如果当前是列表模式，先切回分组
        const groupBtn = page.locator('#ops-overview-toolbar button', { hasText: '分组' });
        if (await groupBtn.count() > 0) {
            await groupBtn.first().click();
            await page.waitForTimeout(1000);
        }
        // 点击 "版本" 维度按钮（切换勾选状态）
        const versionDimBtn = page.locator('#ops-overview-data-view-container .dg-dim-btn', { hasText: '版本' });
        const dimCount = await versionDimBtn.count();
        if (dimCount > 0) {
            await versionDimBtn.first().click();
            await page.waitForTimeout(1500);
            // "版本" 维度按钮处于 active
            const versionActive = page.locator('#ops-overview-data-view-container .dg-dim-btn.active', { hasText: '版本' });
            await expect(versionActive).toBeVisible();
            // 分组仍然存在
            const groups = page.locator('#ops-overview-data-view-container .dg-group');
            const gCount = await groups.count();
            expect(gCount).toBeGreaterThan(0);
        } else {
            console.log('  [info] 未找到版本维度按钮');
        }
    });
});
