'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const LONG_NAME = '超长环境名称验证环境列文字截断并显示省略号不覆盖产品列（集群生产华东一区业务二部）';
const rows = [
    {
        cluster_ip: '192.0.2.31', env_key: 'cluster-192.0.2.31', env_type: 'CLUSTER', env_name: LONG_NAME,
        product: 'hci', version: '7.0.1', arch: 'x86_64', status: '空闲', user_info: '测试人甲',
        purpose: '回归测试', monitor_enabled: 0,
    },
    {
        cluster_ip: '192.0.2.32', env_key: 'cluster-192.0.2.32', env_type: 'CLUSTER', env_name: '环境乙',
        product: 'hci', version: '7.0.2', arch: 'x86_64', status: '使用中', user_info: '测试人乙',
        purpose: '稳定性', monitor_enabled: 0,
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

test('环境列超长文字截断为省略号，不溢出覆盖产品列（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/env-identity');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/environments');
    const container = page.locator('#env-data-view-container');
    const row = container.getByRole('row').filter({ hasText: '192.0.2.31' });
    await expect(row).toBeVisible();

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }
        const name = row.locator('.env-list-name');
        const address = row.locator('.env-list-address');
        const identityCell = row.locator('td.env-col-cluster_ip');
        const productCell = row.locator('td.env-col-product');

        // 主标题：省略号截断样式 + 确实超出并被裁剪（scrollWidth > clientWidth）
        const nameStyle = await name.evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
                overflow: cs.overflow, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace,
                scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, text: el.textContent,
            };
        });
        expect(nameStyle.overflow).toBe('hidden');
        expect(nameStyle.textOverflow).toBe('ellipsis');
        expect(nameStyle.whiteSpace).toBe('nowrap');
        expect(nameStyle.text).toBe(LONG_NAME);
        expect(nameStyle.scrollWidth).toBeGreaterThan(nameStyle.clientWidth);

        // 主标题完整名称与地址均通过 title 提供悬停提示
        await expect(name).toHaveAttribute('title', LONG_NAME);
        await expect(address).toHaveAttribute('title', '192.0.2.31');
        const addressStyle = await address.evaluate((el) => {
            const cs = getComputedStyle(el);
            return { overflow: cs.overflow, textOverflow: cs.textOverflow, whiteSpace: cs.whiteSpace };
        });
        expect(addressStyle.overflow).toBe('hidden');
        expect(addressStyle.textOverflow).toBe('ellipsis');
        expect(addressStyle.whiteSpace).toBe('nowrap');

        // 几何校验：名称/地址右边界不越过环境列单元格右边界，也不覆盖产品列
        const [nameBox, addressBox, cellBox, productBox] = await Promise.all([
            name.boundingBox(), address.boundingBox(), identityCell.boundingBox(), productCell.boundingBox(),
        ]);
        expect(nameBox).not.toBeNull();
        expect(cellBox).not.toBeNull();
        expect(productBox).not.toBeNull();
        expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(cellBox.x + cellBox.width + 1);
        expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(productBox.x + 1);
        expect(addressBox.x + addressBox.width).toBeLessThanOrEqual(productBox.x + 1);

        // 产品列自身可见且未被环境列文字盖住：产品列中心的命中元素属于产品列
        const productText = productCell.locator('.env-list-product');
        await expect(productText).toBeVisible();
        const hit = await page.evaluate(({ x, y }) => {
            const el = document.elementFromPoint(x, y);
            return el ? Boolean(el.closest('td.env-col-product')) : false;
        }, { x: productBox.x + productBox.width / 2, y: productBox.y + productBox.height / 2 });
        expect(hit).toBe(true);

        const cellStyle = await identityCell.evaluate((el) => {
            const cs = getComputedStyle(el);
            return { overflow: cs.overflow, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
        });
        expect(cellStyle.scrollWidth).toBeLessThanOrEqual(cellStyle.clientWidth + 1);

        // 环境列：内容左对齐、名称/地址左边界一致、行间不漂移，图标固定贴左；表头「环境」保持居中
        const headerInfo = await page.evaluate(() => {
            const th = [...document.querySelectorAll('#env-data-view-container thead th')]
                .find((el) => (el.textContent || '').trim() === '环境');
            if (!th) return null;
            const range = document.createRange();
            range.selectNodeContents(th);
            const thRect = th.getBoundingClientRect();
            const rangeRect = range.getBoundingClientRect();
            return {
                textCenterOffset: rangeRect.left + rangeRect.width / 2 - (thRect.left + thRect.width / 2),
                textAlign: getComputedStyle(th).textAlign,
                cellTextAlign: getComputedStyle(
                    document.querySelector('#env-data-view-container tbody tr.env-row td.env-col-cluster_ip'),
                ).textAlign,
            };
        });
        expect(headerInfo).not.toBeNull();
        expect(headerInfo.textAlign).toBe('center');
        expect(Math.abs(headerInfo.textCenterOffset)).toBeLessThanOrEqual(1.5);
        expect(headerInfo.cellTextAlign).toBe('left');
        const alignMetrics = await page.evaluate(() => {
            return [...document.querySelectorAll('#env-data-view-container tbody tr.env-row')].map((tr) => {
                const td = tr.querySelector('td.env-col-cluster_ip');
                const tdRect = td.getBoundingClientRect();
                const icon = td.querySelector('.env-list-icon').getBoundingClientRect();
                const pick = (sel) => {
                    const el = td.querySelector(sel);
                    if (!el) return null;
                    return el.getBoundingClientRect().left - tdRect.left;
                };
                return {
                    cellWidth: tdRect.width,
                    nameLeftOffset: pick('.env-list-name'),
                    addressLeftOffset: pick('.env-list-address'),
                    iconLeftOffset: icon.left - tdRect.left,
                };
            });
        });
        expect(alignMetrics.length).toBe(rows.length);
        const firstIconOffset = alignMetrics[0].iconLeftOffset;
        for (const rowMetrics of alignMetrics) {
            // 环境列加宽到 260px（旧 170px），名称可用文字宽度随之扩大
            expect(rowMetrics.cellWidth).toBeGreaterThanOrEqual(250);
            // 名称/地址左边界一致（td 左内边距 8 + 图标位 38 = 46px），左对齐不随文字长度漂移
            expect(Math.abs(rowMetrics.nameLeftOffset - 46)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(rowMetrics.addressLeftOffset - 46)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(rowMetrics.nameLeftOffset - rowMetrics.addressLeftOffset)).toBeLessThanOrEqual(1);
            expect(Math.abs(rowMetrics.iconLeftOffset - firstIconOffset)).toBeLessThanOrEqual(1);
        }

        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
    }

    expect(pageErrors).toEqual([]);
});
