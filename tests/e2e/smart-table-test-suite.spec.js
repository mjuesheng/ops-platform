'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');

/**
 * SmartTable 迁移验证 — 测试套页面三张表
 * 1. 失败用例表格 (失败分析 tab)
 * 2. 环境表格 (执行统计 tab)
 * 3. 流水线配置表格 (环境视图 tab)
 */

const BASE_URL = '/';

// Load sample data for mocking
let failuresData = [];
let envData = [];
let pipelinesData = [];

try {
    const fRaw = fs.readFileSync('/tmp/failures_sample.json', 'utf8');
    failuresData = JSON.parse(fRaw).data || [];
} catch (e) { failuresData = []; }

try {
    const eRaw = fs.readFileSync('/tmp/env_sample.json', 'utf8');
    envData = JSON.parse(eRaw).data || [];
} catch (e) { envData = []; }

try {
    const pRaw = fs.readFileSync('/tmp/pipelines_sample.json', 'utf8');
    pipelinesData = JSON.parse(pRaw).data || [];
} catch (e) { pipelinesData = []; }

test.describe('SmartTable 迁移验证 — 测试套页面', () => {
    test.setTimeout(180000);

    test.beforeEach(async ({ page }) => {
        // Collect console errors
        const consoleErrors = [];
        page.on('console', msg => {
            if (msg.type() === 'error') {
                consoleErrors.push(msg.text());
            }
        });
        page._consoleErrors = consoleErrors;
        page.on('pageerror', err => {
            consoleErrors.push(`PAGE_ERROR: ${err.message}`);
        });

        // Mock auth APIs to prevent IDTrust redirect
        await page.route('**/api/auth/userinfo', route => {
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: true, data: { username: 'e2e-test', name: 'E2E Test User' } })
            });
        });
        await page.route('**/api/auth/login', route => {
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ success: false, authorizeUrl: '' })
            });
        });

        // Mock data APIs (limit=0 returns empty in SQL, so mock with sample data)
        await page.route('**/api/failures/all**', route => {
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ data: failuresData, total: failuresData.length })
            });
        });
        await page.route('**/api/cases/environments**', route => {
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ data: envData, total: envData.length })
            });
        });
        await page.route('**/api/env-pipelines**', route => {
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ data: pipelinesData, total: pipelinesData.length })
            });
        });

        await page.goto(BASE_URL);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(2000);

        // Navigate to test-suite page
        await page.evaluate(() => { if (typeof switchPage === 'function') switchPage('test-suite'); });
        await page.waitForTimeout(2000);
    });

    // ==================== 1. 失败用例表格 ====================

    test.describe('1. 失败用例表格 (失败分析 tab)', () => {
        test.beforeEach(async ({ page }) => {
            await page.getByRole('button', { name: '执行分析', exact: true }).click();
            await page.waitForTimeout(2000);
            await page.waitForSelector('#test-suite-table-container table', { timeout: 10000 });
        });

        test('1.1 表格加载并显示数据', async ({ page }) => {
            const container = page.locator('#test-suite-table-container');
            await expect(container).toBeVisible();

            const table = container.locator('table');
            await expect(table).toBeVisible();

            const rows = table.locator('tbody tr');
            const rowCount = await rows.count();
            console.log(`[失败用例] 表格行数: ${rowCount}`);
            expect(rowCount).toBeGreaterThan(0);

            // Check count indicator
            const countEl = page.locator('#test-suite-count');
            const countText = await countEl.textContent();
            console.log(`[失败用例] 计数: ${countText}`);

            // Verify first row has content
            const firstRowText = await rows.first().textContent();
            console.log(`[失败用例] 第一行: ${firstRowText?.substring(0, 100)}`);
            expect(firstRowText).not.toContain('暂无数据');
        });

        test('1.2 列排序功能', async ({ page }) => {
            const table = page.locator('#test-suite-table-container table');

            // Click on 失败次数 header label to sort (click the span, not the filter icon)
            const failureCountHeader = table.locator('thead th').filter({ hasText: '失败次数' });
            if ((await failureCountHeader.count()) > 0) {
                // Click the header's text span (not the filter icon)
                const headerSpan = failureCountHeader.first().locator('span').first();
                await headerSpan.click();
                await page.waitForTimeout(500);
                const headerText = await failureCountHeader.first().textContent();
                console.log(`[失败用例] 失败次数排序1: ${headerText}`);

                // The failure table has a default sort desc on failure_count.
                // First click: desc -> null (removes sort)
                // Second click: null -> asc (adds ▲)
                // Third click: asc -> desc (adds ▼)

                // Click again to get asc
                await headerSpan.click();
                await page.waitForTimeout(500);
                const headerText2 = await failureCountHeader.first().textContent();
                console.log(`[失败用例] 失败次数排序2: ${headerText2}`);
                expect(headerText2 || '').toMatch(/▲|▼/);

                // Toggle to desc
                await headerSpan.click();
                await page.waitForTimeout(500);
                const headerText3 = await failureCountHeader.first().textContent();
                console.log(`[失败用例] 失败次数排序3: ${headerText3}`);
                expect(headerText3 || '').toMatch(/▼/);

                // Remove sort
                await headerSpan.click();
                await page.waitForTimeout(300);
            }

            // Test 用例名称 sort (no default sort)
            const caseNameHeader = table.locator('thead th').filter({ hasText: '用例名称' });
            if ((await caseNameHeader.count()) > 0) {
                const caseSpan = caseNameHeader.first().locator('span').first();
                await caseSpan.click();
                await page.waitForTimeout(500);
                const text = await caseNameHeader.first().textContent();
                console.log(`[失败用例] 用例名称排序: ${text}`);
                expect(text || '').toMatch(/▲/); // First click -> asc
            }
        });

        test('1.3 列筛选功能', async ({ page }) => {
            const table = page.locator('#test-suite-table-container table');

            const filterIcons = table.locator('thead span[title="筛选"]');
            const filterCount = await filterIcons.count();
            console.log(`[失败用例] 可筛选列数: ${filterCount}`);
            expect(filterCount).toBeGreaterThan(0);

            if (filterCount > 0) {
                await filterIcons.first().click();
                await page.waitForTimeout(500);

                // Check filter popup
                const filterPopup = page.locator('div[class*="filter-popup"]');
                if ((await filterPopup.count()) > 0) {
                    const checkboxes = filterPopup.first().locator('input[type="checkbox"]');
                    console.log(`[失败用例] 筛选选项: ${await checkboxes.count()}`);

                    if ((await checkboxes.count()) > 1) {
                        await checkboxes.nth(1).click();
                        await page.waitForTimeout(500);
                        const rows = table.locator('tbody tr');
                        console.log(`[失败用例] 筛选后行数: ${await rows.count()}`);
                    }

                    // Close
                    await page.keyboard.press('Escape');
                    await page.waitForTimeout(300);
                }
            }
        });

        test('1.4 文本搜索功能', async ({ page }) => {
            const searchInput = page.locator('#test-suite-table-container input[id*="text-search"]');
            if ((await searchInput.count()) > 0) {
                await searchInput.first().fill('虚拟机');
                await page.waitForTimeout(600);
                const rows = page.locator('#test-suite-table-container table tbody tr');
                const filteredCount = await rows.count();
                console.log(`[失败用例] 搜索"虚拟机"后行数: ${filteredCount}`);

                // Clear via button
                const clearBtn = page.locator('#test-suite-table-container button:has-text("清除筛选")');
                if ((await clearBtn.count()) > 0) {
                    await clearBtn.click();
                    await page.waitForTimeout(500);
                    const afterClear = await rows.count();
                    console.log(`[失败用例] 清除后行数: ${afterClear}`);
                }
            }
        });

        test('1.5 分页功能', async ({ page }) => {
            const countEl = page.locator('#test-suite-count');
            console.log(`[失败用例] ${await countEl.textContent()}`);

            const nextBtn = page.locator('#test-suite-table-container button:has-text("下一页")');
            if ((await nextBtn.count()) > 0) {
                const disabled = await nextBtn.first().isDisabled();
                console.log(`[失败用例] 下一页 disabled: ${disabled}`);
                if (!disabled) {
                    await nextBtn.first().click();
                    await page.waitForTimeout(500);
                    const indicator = page.locator('#test-suite-table-container span:has-text("第")');
                    if ((await indicator.count()) > 0) {
                        console.log(`[失败用例] 翻页: ${await indicator.textContent()}`);
                    }
                }
            }
        });

        test('1.6 失败分类彩色标签', async ({ page }) => {
            const table = page.locator('#test-suite-table-container table');
            const tags = table.locator('tbody .tag');
            const tagCount = await tags.count();
            console.log(`[失败用例] 标签数量: ${tagCount}`);

            if (tagCount > 0) {
                const tagClasses = new Set();
                for (let i = 0; i < Math.min(tagCount, 20); i++) {
                    const className = await tags.nth(i).getAttribute('class') || '';
                    className.split(/\s+/).forEach(cls => { if (cls.startsWith('tag-')) tagClasses.add(cls); });
                }
                console.log(`[失败用例] 标签CSS类: ${[...tagClasses].join(', ')}`);

                const firstTag = await tags.first().textContent();
                console.log(`[失败用例] 第一个标签: ${firstTag?.trim()}`);
            }
        });

        test('1.7 操作按钮 (详情/分类/Issue)', async ({ page }) => {
            const table = page.locator('#test-suite-table-container table');
            const detailBtns = table.locator('button:has-text("详情")');
            const classifyBtns = table.locator('button:has-text("分类")');
            const issueBtns = table.locator('button:has-text("Issue")');

            console.log(`[失败用例] 详情: ${await detailBtns.count()}, 分类: ${await classifyBtns.count()}, Issue: ${await issueBtns.count()}`);
            expect(await detailBtns.count()).toBeGreaterThan(0);
            expect(await classifyBtns.count()).toBeGreaterThan(0);
            expect(await issueBtns.count()).toBeGreaterThan(0);

            // Click 详情
            await detailBtns.first().click();
            await page.waitForTimeout(800);
            const detailModal = page.locator('#detail-modal');
            if ((await detailModal.count()) > 0 && await detailModal.isVisible()) {
                console.log('[失败用例] 详情弹窗打开');
                await page.evaluate(() => { if (typeof closeDetailModal === 'function') closeDetailModal(); });
                await page.waitForTimeout(300);
            }

            // Click 分类
            await classifyBtns.first().click();
            await page.waitForTimeout(800);
            const classifyModal = page.locator('#classify-modal.on, #classify-modal.show');
            if ((await classifyModal.count()) > 0 && await classifyModal.isVisible()) {
                console.log('[失败用例] 分类弹窗打开');
                await page.evaluate(() => { if (typeof closeClassifyModal === 'function') closeClassifyModal(); });
                await page.waitForTimeout(300);
            }
        });

        test('1.8 控制台错误检查', async ({ page }) => {
            await page.waitForTimeout(2000);
            const errors = page._consoleErrors.filter(e =>
                !e.includes('favicon') && !e.includes('manifest') && !e.includes('DevTools') &&
                !e.includes('Password field') && !e.includes('marked.js')
            );
            console.log(`[失败用例] 控制台错误数: ${errors.length}`);
            if (errors.length > 0) console.log('[失败用例] 错误:', errors.slice(0, 10));
        });
    });

    // ==================== 2. 环境表格 ====================

    test.describe('2. 环境表格 (执行统计 tab)', () => {
        test.beforeEach(async ({ page }) => {
            await page.getByRole('button', { name: '执行分析', exact: true }).click();
            await page.getByRole('button', { name: '执行统计', exact: true }).click();
            await page.waitForTimeout(2000);
            await page.waitForSelector('#env-fail-table-container table', { timeout: 10000 });
        });

        test('2.1 表格加载并显示数据', async ({ page }) => {
            const container = page.locator('#env-fail-table-container');
            await expect(container).toBeVisible();

            const table = container.locator('table');
            await expect(table).toBeVisible();

            const rows = table.locator('tbody tr');
            const rowCount = await rows.count();
            console.log(`[环境表格] 行数: ${rowCount}`);
            expect(rowCount).toBeGreaterThan(0);

            const countEl = page.locator('#test-suite-env-count');
            console.log(`[环境表格] ${await countEl.textContent()}`);
        });

        test('2.2 列排序功能', async ({ page }) => {
            const table = page.locator('#env-fail-table-container table');

            // Sort by 总执行次数
            const totalRunsHeader = table.locator('thead th').filter({ hasText: '总执行次数' });
            if ((await totalRunsHeader.count()) > 0) {
                await totalRunsHeader.first().click();
                await page.waitForTimeout(500);
                const text = await totalRunsHeader.first().textContent();
                console.log(`[环境表格] 总执行次数排序: ${text}`);
                expect(text || '').toMatch(/▲|▼/);

                await totalRunsHeader.first().click();
                await page.waitForTimeout(300);
            }

            // Sort by 是否有成功
            const hasSuccessHeader = table.locator('thead th').filter({ hasText: '是否有成功' });
            if ((await hasSuccessHeader.count()) > 0) {
                await hasSuccessHeader.first().click();
                await page.waitForTimeout(500);
                const text = await hasSuccessHeader.first().textContent();
                console.log(`[环境表格] 是否有成功排序: ${text}`);
            }
        });

        test('2.3 列筛选功能', async ({ page }) => {
            const table = page.locator('#env-fail-table-container table');
            const filterIcons = table.locator('thead span[title="筛选"]');
            const filterCount = await filterIcons.count();
            console.log(`[环境表格] 可筛选列数: ${filterCount}`);

            if (filterCount > 0) {
                await filterIcons.first().click();
                await page.waitForTimeout(500);
                const popup = page.locator('div[class*="filter-popup"]');
                if ((await popup.count()) > 0) {
                    console.log(`[环境表格] 筛选选项: ${await popup.first().locator('input[type="checkbox"]').count()}`);
                    await page.keyboard.press('Escape');
                    await page.waitForTimeout(300);
                }
            }
        });

        test('2.4 "是否有成功" 列显示', async ({ page }) => {
            const table = page.locator('#env-fail-table-container table');
            const successCells = table.locator('tbody td:has-text("有成功")');
            const failCells = table.locator('tbody td:has-text("无成功")');
            const sCount = await successCells.count();
            const fCount = await failCells.count();
            console.log(`[环境表格] 有成功: ${sCount}, 无成功: ${fCount}`);
            expect(sCount + fCount).toBeGreaterThan(0);

            // Check visual indicators
            const checkmark = table.locator('tbody span:has-text("✓")');
            const cross = table.locator('tbody span:has-text("✗")');
            console.log(`[环境表格] ✓: ${await checkmark.count()}, ✗: ${await cross.count()}`);
        });

        test('2.5 文本搜索功能', async ({ page }) => {
            const searchInput = page.locator('#env-fail-table-container input[id*="text-search"]');
            if ((await searchInput.count()) > 0) {
                await searchInput.first().fill('sar');
                await page.waitForTimeout(600);
                console.log(`[环境表格] 搜索后行数: ${await page.locator('#env-fail-table-container table tbody tr').count()}`);

                const clearBtn = page.locator('#env-fail-table-container button:has-text("清除筛选")');
                if ((await clearBtn.count()) > 0) await clearBtn.click();
                await page.waitForTimeout(300);
            }
        });

        test('2.6 控制台错误检查', async ({ page }) => {
            await page.waitForTimeout(2000);
            const errors = page._consoleErrors.filter(e =>
                !e.includes('favicon') && !e.includes('manifest') && !e.includes('DevTools') &&
                !e.includes('Password field') && !e.includes('marked.js')
            );
            console.log(`[环境表格] 控制台错误数: ${errors.length}`);
            if (errors.length > 0) console.log('[环境表格] 错误:', errors.slice(0, 10));
        });
    });

    // ==================== 3. 流水线配置表格 ====================

    test.describe('3. 流水线配置表格 (环境视图 tab)', () => {
        test.beforeEach(async ({ page }) => {
            await page.locator('#pipeline-overview-details summary').click();
            await page.waitForTimeout(2000);
            await page.waitForSelector('#pipeline-table-container table', { timeout: 10000 });
        });

        test('3.1 表格加载并显示数据', async ({ page }) => {
            const tabContent = page.locator('#test-suite-tab-env-pipeline');
            await expect(tabContent).toBeVisible();

            const countEl = page.locator('#env-pipeline-count');
            console.log(`[流水线] ${await countEl.textContent()}`);

            const table = page.locator('#pipeline-table-container table');
            if ((await table.count()) > 0) {
                const rows = table.locator('tbody tr');
                const rowCount = await rows.count();
                console.log(`[流水线] 行数: ${rowCount}`);
                if (rowCount > 0) {
                    const firstRowText = await rows.first().textContent();
                    console.log(`[流水线] 第一行: ${firstRowText?.substring(0, 80)}`);
                }
            }
        });

        test('3.2 表格/卡片视图切换', async ({ page }) => {
            const toggleBtn = page.locator('button:has-text("切换视图")');
            if ((await toggleBtn.count()) === 0) {
                console.log('[流水线] 切换视图按钮未找到');
                return;
            }

            const tableContainer = page.locator('#pipeline-table-container');
            const cardContainer = page.locator('#env-pipeline-cards-container');

            const tableDisplayBefore = await tableContainer.evaluate(el => el.style.display || '');
            const cardDisplayBefore = await cardContainer.evaluate(el => el.style.display || '');
            console.log(`[流水线] 切换前 - 表格: "${tableDisplayBefore}", 卡片: "${cardDisplayBefore}"`);

            await toggleBtn.click();
            await page.waitForTimeout(1000);

            const tableDisplayAfter = await tableContainer.evaluate(el => el.style.display || '');
            const cardDisplayAfter = await cardContainer.evaluate(el => el.style.display || '');
            console.log(`[流水线] 切换后 - 表格: "${tableDisplayAfter}", 卡片: "${cardDisplayAfter}"`);

            // One should be visible, other hidden
            const switchedToCard = (tableDisplayAfter === 'none' && cardDisplayAfter !== 'none');
            const switchedToTable = (tableDisplayAfter !== 'none' && cardDisplayAfter === 'none');
            expect(switchedToCard || switchedToTable).toBe(true);

            if (switchedToCard) {
                const cards = cardContainer.locator('.env-card');
                const cardCount = await cards.count();
                console.log(`[流水线] 卡片数: ${cardCount}`);
                if (cardCount > 0) {
                    const ip = await cards.first().locator('strong').first().textContent().catch(() => '');
                    console.log(`[流水线] 第一张卡片IP: ${ip}`);
                }
            }

            // Toggle back
            await toggleBtn.click();
            await page.waitForTimeout(1000);
        });

        test('3.3 列排序功能', async ({ page }) => {
            // Ensure table view
            const tableContainer = page.locator('#pipeline-table-container');
            const tableDisplay = await tableContainer.evaluate(el => el.style.display || '');
            if (tableDisplay === 'none') {
                await page.locator('button:has-text("切换视图")').click();
                await page.waitForTimeout(1000);
            }

            const table = tableContainer.locator('table');

            // Sort by 状态 (click the span text, not the filter icon)
            const statusHeader = table.locator('thead th').filter({ hasText: '状态' });
            if ((await statusHeader.count()) > 0) {
                const statusSpan = statusHeader.first().locator('span').first();
                await statusSpan.click();
                await page.waitForTimeout(500);
                const text = await statusHeader.first().textContent();
                console.log(`[流水线] 状态排序: ${text}`);
                expect(text || '').toMatch(/▲|▼/);

                // Toggle to desc
                await statusSpan.click();
                await page.waitForTimeout(500);
            }

            const countHeader = table.locator('thead th').filter({ hasText: '数量' });
            if ((await countHeader.count()) > 0) {
                const countSpan = countHeader.first().locator('span').first();
                await countSpan.click();
                await page.waitForTimeout(500);
                const text = await countHeader.first().textContent();
                console.log(`[流水线] 数量排序: ${text}`);
                expect(text || '').toMatch(/▲|▼/);
            }

            const ipHeader = table.locator('thead th').filter({ hasText: '环境IP' });
            if ((await ipHeader.count()) > 0) {
                const ipSpan = ipHeader.first().locator('span').first();
                await ipSpan.click();
                await page.waitForTimeout(500);
                console.log(`[流水线] 环境IP排序: ${await ipHeader.first().textContent()}`);
            }
        });

        test('3.4 列筛选功能', async ({ page }) => {
            const tableContainer = page.locator('#pipeline-table-container');
            const tableDisplay = await tableContainer.evaluate(el => el.style.display || '');
            if (tableDisplay === 'none') {
                await page.locator('button:has-text("切换视图")').click();
                await page.waitForTimeout(1000);
            }

            const table = tableContainer.locator('table');
            const filterIcons = table.locator('thead span[title="筛选"]');
            console.log(`[流水线] 可筛选列数: ${await filterIcons.count()}`);

            if ((await filterIcons.count()) > 0) {
                await filterIcons.first().click();
                await page.waitForTimeout(500);
                const popup = page.locator('div[class*="filter-popup"]');
                if ((await popup.count()) > 0) {
                    console.log(`[流水线] 筛选选项: ${await popup.first().locator('input[type="checkbox"]').count()}`);
                    await page.keyboard.press('Escape');
                    await page.waitForTimeout(300);
                }
            }

            // Test text search
            const searchInput = tableContainer.locator('input[id*="text-search"]');
            if ((await searchInput.count()) > 0) {
                await searchInput.first().fill('10.');
                await page.waitForTimeout(600);
                console.log(`[流水线] IP搜索后行数: ${await table.locator('tbody tr').count()}`);

                const clearBtn = tableContainer.locator('button:has-text("清除筛选")');
                if ((await clearBtn.count()) > 0) await clearBtn.click();
                await page.waitForTimeout(300);
            }
        });

        test('3.5 批量管理按钮', async ({ page }) => {
            const batchBtn = page.locator('button:has-text("批量管理")');
            const batchCount = await batchBtn.count();
            console.log(`[流水线] 批量管理按钮数: ${batchCount}`);

            if (batchCount > 0) {
                await batchBtn.first().click();
                await page.waitForTimeout(500);
                // Check for modal/panel
                const modal = page.locator('.modal.on, .modal.show, #batch-env-modal');
                const modalVisible = (await modal.count()) > 0 && await modal.isVisible();
                console.log(`[流水线] 批量管理弹窗: ${modalVisible}`);
                if (modalVisible) {
                    await page.keyboard.press('Escape');
                    await page.waitForTimeout(300);
                }
            }
        });

        test('3.6 卡片视图正常工作', async ({ page }) => {
            const toggleBtn = page.locator('button:has-text("切换视图")');
            if ((await toggleBtn.count()) === 0) return;

            // Switch to card view
            const tableContainer = page.locator('#pipeline-table-container');
            const tableDisplay = await tableContainer.evaluate(el => el.style.display || '');
            if (tableDisplay !== 'none') {
                await toggleBtn.click();
                await page.waitForTimeout(1000);
            }

            const cardContainer = page.locator('#env-pipeline-cards-container');
            await expect(cardContainer).toBeVisible();

            const cards = cardContainer.locator('.env-card');
            const cardCount = await cards.count();
            console.log(`[流水线] 卡片数: ${cardCount}`);

            if (cardCount > 0) {
                const firstCard = cards.first();
                const strong = firstCard.locator('strong');
                if ((await strong.count()) > 0) {
                    console.log(`[流水线] 卡片IP: ${await strong.first().textContent()}`);
                }
                const statusDot = firstCard.locator('span:has-text("●")');
                console.log(`[流水线] 状态指示: ${await statusDot.count()}`);
                const detailBtn = firstCard.locator('button:has-text("详情")');
                const addBtn = firstCard.locator('button:has-text("添加")');
                console.log(`[流水线] 详情: ${await detailBtn.count()}, 添加: ${await addBtn.count()}`);
            }

            // Switch back
            await toggleBtn.click();
            await page.waitForTimeout(1000);
        });

        test('3.7 分页功能', async ({ page }) => {
            const tableContainer = page.locator('#pipeline-table-container');
            const tableDisplay = await tableContainer.evaluate(el => el.style.display || '');
            if (tableDisplay === 'none') {
                await page.locator('button:has-text("切换视图")').click();
                await page.waitForTimeout(1000);
            }

            const nextBtn = tableContainer.locator('button:has-text("下一页")');
            if ((await nextBtn.count()) > 0 && !(await nextBtn.first().isDisabled())) {
                await nextBtn.first().click();
                await page.waitForTimeout(500);
                const indicator = tableContainer.locator('span:has-text("第")');
                if ((await indicator.count()) > 0) {
                    console.log(`[流水线] 翻页: ${await indicator.textContent()}`);
                }
            } else {
                console.log('[流水线] 无分页 (数据不足一页)');
            }
        });

        test('3.8 API 错误检查', async ({ page }) => {
            const apiErrors = [];
            page.on('response', response => {
                if (response.url().includes('/api/') && response.status() >= 400 && !response.url().includes('/api/auth')) {
                    apiErrors.push(`${response.status()} ${response.url()}`);
                }
            });

            // Re-switch to tab
            await page.getByRole('button', { name: '按环境', exact: true }).click();
            await page.waitForTimeout(500);
            await page.getByRole('button', { name: '按流水线', exact: true }).click();
            await page.waitForTimeout(3000);

            console.log(`[流水线] API错误数: ${apiErrors.length}`);
            if (apiErrors.length > 0) console.log('[流水线] API错误:', apiErrors);
        });

        test('3.9 控制台错误检查', async ({ page }) => {
            await page.waitForTimeout(2000);
            const errors = page._consoleErrors.filter(e =>
                !e.includes('favicon') && !e.includes('manifest') && !e.includes('DevTools') &&
                !e.includes('Password field') && !e.includes('marked.js')
            );
            console.log(`[流水线] 控制台错误数: ${errors.length}`);
            if (errors.length > 0) console.log('[流水线] 错误:', errors.slice(0, 10));
        });
    });
});
