'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let base;
const hciRows = [
    {
        cluster_ip: '192.0.2.31', env_key: 'cluster-192.0.2.31', env_type: 'CLUSTER', env_name: '环境甲',
        product: 'hci', version: '7.0.1', arch: 'x86_64', status: '空闲', user_info: '测试人甲',
        purpose: '回归测试', monitor_enabled: 0,
    },
    {
        cluster_ip: '192.0.2.32', env_key: 'cluster-192.0.2.32', env_type: 'CLUSTER', env_name: '环境乙',
        product: 'hci', version: '7.0.2', arch: 'x86_64', status: '使用中', user_info: '测试人乙',
        purpose: '稳定性', monitor_enabled: 0,
    },
];
const acgRows = [
    {
        cluster_ip: '192.0.2.41', env_key: 'acg-192.0.2.41', env_type: 'CLUSTER', env_name: 'ACG 环境甲',
        product: 'acg', version: '7.0.9', arch: 'x86_64', status: '在线', category: '稳定性',
        monitor_enabled: 0,
    },
];

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/envs', (req, res) => {
        const referer = String(req.headers.referer || '');
        res.json({ success: true, data: referer.includes('platform_product=acg') ? acgRows : hciRows });
    });
    app.get('/api/monitor/capacity', (_req, res) => res.json({
        code: 0, data: { used: 0, max: 100, remaining: 100, percent: 0 },
    }));
    app.use('/api', (_req, res) => res.json({ success: true, data: [], items: [] }));
    app.use(express.static(ui));
    app.get('/', (_req, res) => res.sendFile(path.join(ui, 'app.html')));
    server = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
});

function styleOf(locator) {
    return locator.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
            background: style.backgroundColor,
            color: style.color,
            borderColor: style.borderTopColor,
            transform: style.transform,
            transition: style.transition,
        };
    });
}

async function tokenRgb(page, name) {
    return page.evaluate((token) => {
        const el = document.createElement('div');
        el.style.backgroundColor = `var(${token})`;
        document.body.appendChild(el);
        const rgb = getComputedStyle(el).backgroundColor;
        el.remove();
        return rgb;
    }, name);
}

// 计算颜色表达式（如 color-mix）在页面主题下的实际取值
async function colorValue(page, css) {
    return page.evaluate((value) => {
        const el = document.createElement('div');
        el.style.backgroundColor = value;
        document.body.appendChild(el);
        const rgb = getComputedStyle(el).backgroundColor;
        el.remove();
        return rgb;
    }, css);
}

async function hoverStyle(page, locator) {
    await locator.hover();
    await page.waitForTimeout(250);
    return styleOf(locator);
}

// 按下态：按住鼠标测量后把指针移出再抬起，避免触发 click
async function pressStyle(page, locator, releaseTarget) {
    const box = await locator.boundingBox();
    if (!box) throw new Error('按钮不可见，无法测量按下态');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(250);
    const style = await styleOf(locator);
    // 弹窗内按钮抬起点必须落在面板上（鼠标抬在遮罩会被当成点击关闭弹窗）
    const target = releaseTarget || page.locator('body');
    const targetBox = await target.boundingBox();
    if (targetBox) {
        await page.mouse.move(targetBox.x + 8, targetBox.y + 8);
    } else {
        await page.mouse.move(0, 0);
    }
    await page.mouse.up();
    await page.waitForTimeout(80);
    return style;
}

async function openHciPage(page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    // 预置本地运维任务，渲染运维条（chip 与“清除已完成”按钮）
    await page.addInitScript(() => {
        try {
            const now = Date.now();
            localStorage.setItem('env_ops_tasks_v1', JSON.stringify([
                {
                    id: 'op-running', kind: 'gc', label: '存储垃圾处理', product: 'hci',
                    target: '192.0.2.31', status: 'running', message: '已处理 1/2', done: 1, total: 2,
                    taskId: null, items: null, startedAt: now, finishedAt: null,
                },
                {
                    id: 'op-done', kind: 'log_server', label: '部署日志服务器', product: 'hci',
                    target: '192.0.2.32', status: 'success', message: '2 个节点已启用 vst_log_upload',
                    done: 0, total: 0, taskId: null, items: null, startedAt: now - 5000, finishedAt: now - 1000,
                },
            ]));
        } catch { /* 忽略存储不可用 */ }
    });
    await page.goto(base + '/app.html?platform_product=hci#/environments');
    const container = page.locator('#env-data-view-container');
    await expect(container.getByRole('row').filter({ hasText: '192.0.2.31' })).toBeVisible();
    return container;
}

// 原生下拉按下会弹出系统下拉菜单，用 CDP 强制 :active 后读取按下样式
async function forcedActiveStyle(page, selector) {
    const cdp = await page.context().newCDPSession(page);
    try {
        await cdp.send('DOM.enable');
        await cdp.send('CSS.enable');
        const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        if (!nodeId) throw new Error('未找到元素：' + selector);
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
        // 等过渡（border-color .15s / transform .1s）走完再读取，否则读到起始值
        await page.waitForTimeout(250);
        const style = await page.locator(selector).first().evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
                background: cs.backgroundColor,
                color: cs.color,
                borderColor: cs.borderTopColor,
                transform: cs.transform,
                transition: cs.transition,
            };
        });
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
        return style;
    } finally {
        await cdp.detach();
    }
}

test('列表页按钮具备悬停与按下反馈（暗色）', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const container = await openHciPage(page);
    const hover = await tokenRgb(page, '--hover');
    const pressBg = await colorValue(page, 'color-mix(in srgb, var(--t1) 12%, var(--hover))');
    const nbHover = await colorValue(page, 'color-mix(in srgb, var(--t1) 14%, transparent)');
    const nbPressed = await colorValue(page, 'color-mix(in srgb, var(--t1) 24%, transparent)');
    const activeTabHover = await colorValue(page, 'color-mix(in srgb, var(--accent) 10%, var(--active))');
    const activeTabPressed = await colorValue(page, 'color-mix(in srgb, var(--accent) 20%, var(--active))');
    // 按下底色必须明显区别于悬停底色（暗色下 --active 与 --hover 仅差 3 级，肉眼不可辨）
    expect(pressBg).not.toBe(hover);
    expect(nbPressed).not.toBe(nbHover);

    // 运维动作条：chip 悬停（边框主题色+悬停底色）/按下（--env-press-bg+下沉）；清除已完成按钮文字色与下沉
    const chip = page.locator('.env-ops-chip').first();
    await expect(chip).toBeVisible();
    const chipBase = await styleOf(chip);
    expect(chipBase.transition).toContain('transform');
    const chipHover = await hoverStyle(page, chip);
    expect(chipHover.borderColor).toBe(await tokenRgb(page, '--c'));
    expect(chipHover.background).toBe(hover);
    const chipPressed = await pressStyle(page, chip);
    expect(chipPressed.background).toBe(pressBg);
    expect(chipPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    const opsClear = page.locator('.env-ops-clear');
    await expect(opsClear).toBeVisible();
    const opsClearBase = await styleOf(opsClear);
    expect(opsClearBase.transition).toContain('transform');
    const opsClearHover = await hoverStyle(page, opsClear);
    expect(opsClearHover.color).toBe(await tokenRgb(page, '--t1'));
    const opsClearPressed = await pressStyle(page, opsClear);
    expect(opsClearPressed.color).toBe(await tokenRgb(page, '--c'));
    expect(opsClearPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 未选中页签：悬停出现底色，按下用 --env-press-bg 并下沉 1px
    const idleTab = page.locator('.env-tabs .env-tab-btn:not(.active)').first();
    const tabBase = await styleOf(idleTab);
    expect(tabBase.transition).toContain('background-color');
    expect(tabBase.transition).toContain('transform');
    const tabHover = await hoverStyle(page, idleTab);
    expect(tabHover.background).toBe(hover);
    expect(tabHover.color).not.toBe(tabBase.color);
    const tabPressed = await pressStyle(page, idleTab);
    expect(tabPressed.background).toBe(pressBg);
    expect(tabPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 选中页签：悬停与按下仍各有变化（不再只有静态底色）
    const activeTab = page.locator('.env-tabs .env-tab-btn.active').first();
    const activeBase = await styleOf(activeTab);
    const activeHover = await hoverStyle(page, activeTab);
    expect(activeHover.background).toBe(activeTabHover);
    expect(activeHover.background).not.toBe(activeBase.background);
    const activePressed = await pressStyle(page, activeTab);
    expect(activePressed.background).toBe(activeTabPressed);
    expect(activePressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 数据来源分段控件：未选中按下出现底色；选中悬停/按下都有变化
    const idleSegment = page.locator('.env-segment button:not([aria-pressed="true"])');
    const segBase = await styleOf(idleSegment);
    const segHover = await hoverStyle(page, idleSegment);
    expect(segHover.background).toBe(hover);
    const segPressed = await pressStyle(page, idleSegment);
    expect(segPressed.background).toBe(pressBg);
    expect(segPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    const pressedSegment = page.locator('.env-segment button[aria-pressed="true"]');
    const segActiveBase = await styleOf(pressedSegment);
    const segActiveHover = await hoverStyle(page, pressedSegment);
    expect(segActiveHover.background).toBe(activeTabHover);
    expect(segActiveHover.background).not.toBe(segActiveBase.background);
    const segActivePressed = await pressStyle(page, pressedSegment);
    expect(segActivePressed.background).toBe(activeTabPressed);
    expect(segActivePressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 快捷筛选下拉：悬停边框高亮、按按下沉（CDP 强制 :active，避免弹出系统下拉菜单）
    const quickSelect = page.locator('.env-quick-select').first();
    const selectBase = await styleOf(quickSelect);
    expect(selectBase.transition).toContain('transform');
    const selectHover = await hoverStyle(page, quickSelect);
    expect(selectHover.borderColor).toBe(await tokenRgb(page, '--input-border-hover'));
    expect(selectHover.borderColor).not.toBe(selectBase.borderColor);
    await page.mouse.move(0, 0);
    const selectActive = await forcedActiveStyle(page, '.env-quick-select');
    expect(selectActive.borderColor).toBe(await tokenRgb(page, '--c'));
    expect(selectActive.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 页头次要按钮（NButton secondary）：悬停/按下走统一文字色叠加层，按下更深一档并下沉
    const refreshButton = page.getByRole('button', { name: '刷新', exact: true });
    const refreshBase = await styleOf(refreshButton);
    expect(refreshBase.transition).toContain('transform');
    const refreshHover = await hoverStyle(page, refreshButton);
    expect(refreshHover.background).toBe(nbHover);
    expect(refreshHover.background).not.toBe(refreshBase.background);
    const refreshPressed = await pressStyle(page, refreshButton);
    expect(refreshPressed.background).toBe(nbPressed);
    expect(refreshPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 行操作菜单项：悬停与按下底色分层
    const moreButton = container.locator('.n-data-table-tr').filter({ hasText: '192.0.2.31' })
        .locator('.env-more-button');
    await moreButton.click();
    const menuItem = page.locator('.env-action-menu .env-action-item').first();
    await expect(menuItem).toBeVisible();
    const itemBase = await styleOf(menuItem);
    expect(itemBase.transition).toContain('background-color');
    const itemHover = await hoverStyle(page, menuItem);
    expect(itemHover.background).toBe(await tokenRgb(page, '--hover-bg'));
    const itemPressed = await pressStyle(page, menuItem);
    expect(itemPressed.background).toBe(pressBg);
    expect(itemPressed.background).not.toBe(itemHover.background);
    expect(itemPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');
    await page.keyboard.press('Escape');

    // 批量删除按钮（NButton error）：悬停与按下底色不同，按下下沉
    await container.locator('.n-data-table-tr').filter({ hasText: '192.0.2.31' })
        .locator('.n-checkbox').click();
    await expect(page.locator('#env-batch-bar')).toBeVisible();
    const batchDelete = page.locator('#env-batch-delete-btn');
    const batchBase = await styleOf(batchDelete);
    const batchHover = await hoverStyle(page, batchDelete);
    expect(batchHover.background).not.toBe(batchBase.background);
    const batchPressed = await pressStyle(page, batchDelete);
    expect(batchPressed.background).not.toBe(batchHover.background);
    expect(batchPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    // 取消选择按钮（NButton quaternary，默认类型）：悬停/按下同样走统一文字色叠加层
    const batchClear = page.locator('#env-batch-clear-btn');
    const clearHover = await hoverStyle(page, batchClear);
    expect(clearHover.background).toBe(nbHover);
    const clearPressed = await pressStyle(page, batchClear);
    expect(clearPressed.background).toBe(nbPressed);
    expect(clearPressed.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');

    expect(pageErrors).toEqual([]);
});

test('弹窗关闭按钮图标化并具备悬停与按下反馈（暗色与浅色）', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=acg#/environments');
    await expect(page.locator('#env-data-view-container')).toBeVisible();

    const dialog = page.getByRole('dialog', { name: 'SSH 接入 ACG 环境', exact: true });
    const closeButton = dialog.locator('button.env-dialog-close');
    const measure = async () => {
        const buttonBox = await closeButton.boundingBox();
        const iconBox = await closeButton.locator('svg').boundingBox();
        return { buttonBox, iconBox, text: (await closeButton.innerText()).trim() };
    };

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }
        await page.getByRole('button', { name: 'SSH 接入', exact: true }).click();
        await expect(dialog).toBeVisible();

        const { buttonBox, iconBox, text } = await measure();
        expect(buttonBox?.width).toBe(28);
        expect(buttonBox?.height).toBe(28);
        expect(iconBox?.width).toBe(16);
        expect(iconBox?.height).toBe(16);
        // 关闭按钮改用图标后不再残留 ✕ 文本
        expect(text).toBe('');

        const baseStyle = await styleOf(closeButton);
        expect(baseStyle.transition).toContain('background-color');
        const hoverStyleResult = await hoverStyle(page, closeButton);
        expect(hoverStyleResult.background).toBe(await tokenRgb(page, '--hover-bg'));
        const pressBg = await colorValue(page, 'color-mix(in srgb, var(--t1) 12%, var(--hover))');
        const pressedStyle = await pressStyle(page, closeButton, dialog.locator('.env-dialog-title'));
        expect(pressedStyle.background).toBe(pressBg);
        expect(pressedStyle.transform).toBe('matrix(1, 0, 0, 1, 0, 1)');
        await expect(dialog).toBeVisible();
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
});
