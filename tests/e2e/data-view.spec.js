'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let base;
const rows = [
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

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/envs', (_req, res) => res.json({ success: true, data: rows }));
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

test('环境管理 DataView 固定为列表视图，不再提供分组视图切换', async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=hci#/environments');
    const container = page.locator('#env-data-view-container');
    await expect(container).toBeVisible();
    await expect(container.locator('.data-view-list')).toBeVisible();
    await expect(container.locator('.data-view-group')).toBeHidden();
    await expect(container.locator('.smart-table-scroll')).toBeVisible();

    // 列表数据渲染出来（固定列表视图）
    const row = container.getByRole('row').filter({ hasText: '192.0.2.31' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('环境甲');
    await expect(container.getByRole('row').filter({ hasText: '192.0.2.32' })).toBeVisible();

    // 不再有分组/列表视图切换入口，也没有分组维度栏
    await expect(page.getByRole('button', { name: '分组', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '列表', exact: true })).toHaveCount(0);
    await expect(page.locator('.dg-dim-bar')).toHaveCount(0);
});
