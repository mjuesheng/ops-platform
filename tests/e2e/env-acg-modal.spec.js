'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let base;
const rows = [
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
    app.get('/api/envs', (_req, res) => res.json({ success: true, data: rows }));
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

async function openAcgOnboard(page) {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(base + '/app.html?platform_product=acg#/environments');
    await expect(page.locator('#env-data-view-container')).toBeVisible();
    await page.getByRole('button', { name: 'SSH 接入', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'SSH 接入 ACG 环境', exact: true });
    await expect(dialog).toBeVisible();
    return { dialog, pageErrors };
}

function inputStyleReport(dialog) {
    return dialog.evaluate((root) => {
        const field = root.querySelector('#acg-cluster-ip');
        if (!field) return null;
        const wrapper = field.closest('.n-input');
        const border = wrapper.querySelector('.n-input__border');
        const borderStyle = getComputedStyle(border);
        const wrapperStyle = getComputedStyle(wrapper);
        return {
            borderWidth: borderStyle.borderTopWidth,
            borderStyle: borderStyle.borderTopStyle,
            borderColor: borderStyle.borderTopColor,
            backgroundColor: wrapperStyle.backgroundColor,
            theme: document.documentElement.getAttribute('data-theme') || 'dark',
        };
    });
}

test('ACG 接入弹窗三节分组、三列对齐并随宽度自适应', async ({ page }) => {
    const { dialog, pageErrors } = await openAcgOnboard(page);

    const layout = await dialog.evaluate((root) => {
        const sections = [...root.querySelectorAll('.acg-section')];
        return {
            titles: sections.map((section) => section.querySelector('.acg-section-title')?.textContent?.trim()),
            columns: sections.map((section) =>
                getComputedStyle(section.querySelector('.acg-grid')).gridTemplateColumns.split(' ').length),
            sectionLefts: sections.map((section) => Math.round(section.getBoundingClientRect().left)),
            fieldTops: [...sections[0].querySelectorAll('.acg-field')]
                .slice(0, 3)
                .map((el) => Math.round(el.getBoundingClientRect().top)),
            fieldLefts: [...sections[0].querySelectorAll('.acg-field')]
                .slice(0, 3)
                .map((el) => Math.round(el.getBoundingClientRect().left)),
        };
    });

    expect(layout.titles).toEqual(['连接信息', 'XASSOS 平台', '环境信息']);
    expect(layout.columns).toEqual([3, 3, 3]);
    // 三节左边缘对齐；同排三个字段顶部对齐、左边缘递增
    expect(layout.sectionLefts.every((x) => x === layout.sectionLefts[0])).toBe(true);
    expect(layout.fieldTops.every((y) => y === layout.fieldTops[0])).toBe(true);
    expect(layout.fieldLefts[1]).toBeGreaterThan(layout.fieldLefts[0]);
    expect(layout.fieldLefts[2]).toBeGreaterThan(layout.fieldLefts[1]);

    await page.setViewportSize({ width: 600, height: 800 });
    await expect.poll(() => dialog.evaluate((root) =>
        getComputedStyle(root.querySelector('.acg-grid')).gridTemplateColumns.split(' ').length)).toBe(2);

    await page.setViewportSize({ width: 480, height: 800 });
    await expect.poll(() => dialog.evaluate((root) =>
        getComputedStyle(root.querySelector('.acg-grid')).gridTemplateColumns.split(' ').length)).toBe(1);

    expect(pageErrors).toEqual([]);
});

test('暗色与浅色主题下输入框边框可见且与背景可区分', async ({ page }) => {
    const { dialog } = await openAcgOnboard(page);
    await page.setViewportSize({ width: 1280, height: 900 });

    const dark = await inputStyleReport(dialog);
    expect(dark.theme).toBe('dark');
    expect(dark.borderWidth).toBe('1px');
    expect(dark.borderStyle).toBe('solid');
    expect(dark.borderColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(dark.borderColor).not.toBe('transparent');
    expect(dark.borderColor).not.toBe(dark.backgroundColor);
    expect(dark.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');

    // 弹窗打开时背景 inert，先关闭再切主题，再重新打开弹窗测量浅色
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.getByRole('button', { name: 'SSH 接入', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect.poll(async () => (await inputStyleReport(dialog))?.borderColor).not.toBe(dark.borderColor);
    const light = await inputStyleReport(dialog);
    expect(light.theme).toBe('light');
    expect(light.borderWidth).toBe('1px');
    expect(light.borderStyle).toBe('solid');
    expect(light.borderColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(light.borderColor).not.toBe('transparent');
    expect(light.borderColor).not.toBe(light.backgroundColor);
    expect(light.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    // 边框颜色来自主题令牌：暗色与浅色不同
    expect(light.borderColor).not.toBe(dark.borderColor);
});

test('环境详情抽屉关闭按钮图标尺寸正常且可关闭', async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=acg#/environments');
    const container = page.locator('#env-data-view-container');
    await expect(container).toBeVisible();

    await container.getByRole('row').filter({ hasText: '192.0.2.41' }).click();
    const dialog = page.getByRole('dialog', { name: '环境详情', exact: true });
    await expect(dialog).toBeVisible();

    const closeButton = dialog.locator('button.env-drawer-close');
    await expect(closeButton).toBeVisible();
    const buttonBox = await closeButton.boundingBox();
    const iconBox = await closeButton.locator('svg').boundingBox();
    expect(buttonBox?.width).toBe(28);
    expect(buttonBox?.height).toBe(28);
    expect(iconBox?.width).toBe(16);
    expect(iconBox?.height).toBe(16);

    await closeButton.click();
    await expect(dialog).toBeHidden();
});

test('弹窗内环境类型下拉菜单可见且可选中（浮层不被弹窗遮挡）', async ({ page }) => {
    const { dialog, pageErrors } = await openAcgOnboard(page);
    await page.setViewportSize({ width: 1280, height: 900 });

    const field = dialog.locator('.acg-field').filter({ hasText: '环境类型' });
    await field.locator('.n-base-selection').click();

    const menu = page.locator('.n-base-select-menu');
    await expect(menu).toBeVisible();
    const single = menu.locator('.n-base-select-option').filter({ hasText: '单节点' });
    await expect(single).toBeVisible();

    // 命中检测：选项中心元素就在菜单选项内（未被弹窗遮罩或弹窗面板盖住）
    const hit = await single.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(top && (top === el || el.contains(top)));
    });
    expect(hit).toBe(true);

    await single.click();
    await expect(field).toContainText('单节点');
    await expect(menu).toBeHidden();
    await expect(dialog).toBeVisible();
    expect(pageErrors).toEqual([]);
});
