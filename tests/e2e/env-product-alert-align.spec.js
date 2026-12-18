'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const rows = [
    {
        cluster_ip: '192.0.2.31', env_key: 'cluster-192.0.2.31', env_type: 'CLUSTER', env_name: '环境甲',
        product: 'hci', version: '7.0.1', arch: 'x86_64', status: '空闲', user_info: '测试人甲',
        purpose: '回归测试', monitor_enabled: 0,
        alerts: { offlineNodes: ['节点一'], storageAlerts: [] },
    },
    {
        cluster_ip: '192.0.2.32', env_key: 'cluster-192.0.2.32', env_type: 'CLUSTER', env_name: '环境乙',
        product: 'hci', version: '7.0.2', arch: 'x86_64', status: '使用中', user_info: '测试人乙',
        purpose: '稳定性', monitor_enabled: 0,
    },
    {
        cluster_ip: '192.0.2.33', env_key: 'cluster-192.0.2.33', env_type: 'CLUSTER', env_name: '环境丙',
        product: 'acg', version: '7.0.3', arch: 'x86_64', status: '空闲', user_info: '测试人丙',
        purpose: '功能', monitor_enabled: 0,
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

test('产品列出现感叹号时，产品名称与其他行对齐且居中（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/env-product-alert');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/environments');
    const container = page.locator('#env-data-view-container');
    await expect(container.getByRole('row').filter({ hasText: '192.0.2.31' })).toBeVisible();

    const alertRow = container.getByRole('row').filter({ hasText: '192.0.2.31' });
    const plainRow = container.getByRole('row').filter({ hasText: '192.0.2.32' });
    const acgRow = container.getByRole('row').filter({ hasText: '192.0.2.33' });

    // 告警行应展示感叹号图标，普通行以同宽空槽位占位
    await expect(alertRow.locator('.env-list-alert svg')).toBeVisible();
    await expect(plainRow.locator('.env-list-alert-slot')).toBeVisible();
    await expect(acgRow.locator('.env-list-alert-slot')).toBeVisible();
    await expect(plainRow.locator('.env-list-alert')).toHaveCount(0);

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }

        const metrics = await page.evaluate(() => {
            const pick = (row) => {
                const product = row.querySelector('.env-list-product');
                const cell = row.querySelector('td.env-col-product');
                const alert = row.querySelector('.env-list-alert');
                const slot = row.querySelector('.env-list-alert-slot');
                const rect = (el) => (el ? el.getBoundingClientRect() : null);
                const p = rect(product);
                const c = rect(cell);
                const s = rect(slot);
                const a = rect(alert);
                const th = document.querySelector('#env-data-view-container thead th.env-col-product');
                const thRect = rect(th);
                return {
                    productLeft: p.left,
                    productRight: p.right,
                    productCenter: p.left + p.width / 2,
                    cellLeft: c.left,
                    cellRight: c.right,
                    cellCenter: c.left + c.width / 2,
                    headerCenter: thRect ? thRect.left + thRect.width / 2 : 0,
                    alertLeft: a ? a.left : null,
                    alertWidth: alert ? a.width : 0,
                    slotLeft: s ? s.left : null,
                    slotWidth: slot ? s.width : 0,
                };
            };
            const rowsEl = [...document.querySelectorAll('#env-data-view-container tbody tr.env-row')];
            return rowsEl.map((row) => pick(row));
        });

        // 同为 HCI 的两行（有/无感叹号）产品名称严格对齐；ACG 行独立存在但占位一致
        expect(metrics).toHaveLength(3);
        expect(metrics[0].productLeft).toBeCloseTo(metrics[1].productLeft, 0);
        expect(metrics[0].productRight).toBeCloseTo(metrics[1].productRight, 0);
        expect(metrics[0].productCenter).toBeCloseTo(metrics[1].productCenter, 0);
        for (const metric of metrics) {
            expect(metric.productRight).toBeGreaterThan(metric.productLeft);
            // 产品名称中心与单元格中心、表头中心对齐（告警槽位绝对定位不参与居中）
            expect(Math.abs(metric.productCenter - metric.cellCenter)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(metric.productCenter - metric.headerCenter)).toBeLessThanOrEqual(1.5);
        }
        // 告警图标/空槽位在产品名称右侧且位于单元格内，宽度一致（14px）
        expect(metrics[0].alertWidth).toBeCloseTo(14, 1);
        expect(metrics[1].slotWidth).toBeCloseTo(14, 1);
        expect(metrics[2].slotWidth).toBeCloseTo(14, 1);
        expect(metrics[0].alertLeft).toBeGreaterThan(metrics[0].productRight);
        expect(metrics[1].slotLeft).toBeGreaterThan(metrics[1].productRight);
        expect(metrics[0].alertLeft + metrics[0].alertWidth).toBeLessThanOrEqual(metrics[0].cellRight + 1);
        expect(metrics[1].slotLeft + metrics[1].slotWidth).toBeLessThanOrEqual(metrics[1].cellRight + 1);

        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
    }

    expect(pageErrors).toEqual([]);
});
