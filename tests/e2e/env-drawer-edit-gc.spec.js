'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let base;
const acgRows = [
    {
        cluster_ip: '192.0.2.41', env_key: 'acg-192.0.2.41', env_type: 'CLUSTER', env_name: 'ACG 环境甲',
        product: 'acg', version: '7.0.9', arch: 'x86_64', status: '在线', category: '稳定性',
        monitor_enabled: 0,
    },
];
const hciRows = [
    {
        cluster_ip: '192.0.2.31', env_key: 'cluster-192.0.2.31', env_type: 'CLUSTER', env_name: '环境甲',
        product: 'hci', version: '7.0.1', arch: 'x86_64', status: '空闲', user_info: '测试人甲',
        purpose: '回归测试', monitor_enabled: 0,
    },
];
const scanBodies = [];
let statusRequests = 0;

test.beforeAll(async () => {
    const app = express();
    app.use(express.json());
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
    app.get('/api/gc/list/:clusterIp', (_req, res) => res.json({
        code: 0,
        data: [
            { storage_id: 's1', name: '存储池 A', type: 'ceph' },
            { storage_id: 's2', name: '存储池 B', type: 'local' },
        ],
    }));
    app.post('/api/gc/scan', (req, res) => {
        scanBodies.push(req.body);
        res.json({ code: 0, data: { taskId: 'gc-task-e2e' } });
    });
    app.get('/api/gc/status/:taskId', (_req, res) => {
        statusRequests += 1;
        res.json({
            code: 0,
            data: {
                total: 2,
                done: false,
                items: [
                    { id: 's1', name: '存储池 A', status: 'done', cleaned: 3, freedMB: 12 },
                    { id: 's2', name: '存储池 B', status: 'running' },
                ],
            },
        });
    });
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

async function openEnvPage(page, product) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + `/app.html?platform_product=${product}#/environments`);
    const container = page.locator('#env-data-view-container');
    await expect(container).toBeVisible();
    return container;
}

test('环境详情点「编辑环境」先收起抽屉再弹出编辑弹窗', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const container = await openEnvPage(page, 'acg');
    const row = container.getByRole('row').filter({ hasText: '192.0.2.41' });
    await expect(row).toBeVisible();
    await row.click();

    const drawer = page.getByRole('dialog', { name: '环境详情', exact: true });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '编辑环境', exact: true }).click();

    const editDialog = page.getByRole('dialog', { name: '编辑 ACG 环境', exact: true });
    await expect(editDialog).toBeVisible();
    await expect(drawer).toBeHidden();
    await expect(editDialog.locator('#acg-cluster-ip')).toHaveValue('192.0.2.41');
    expect(pageErrors).toEqual([]);
});

test('HCI 存储垃圾处理后台挂起后操作列持续显示状态并可回看进度', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const container = await openEnvPage(page, 'hci');
    const row = container.getByRole('row').filter({ hasText: '192.0.2.31' });
    await expect(row).toBeVisible();

    await row.locator('.env-more-button').click();
    const menu = page.locator('.env-action-menu');
    await menu.getByRole('menuitem', { name: '存储垃圾处理', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: '存储垃圾处理', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.gc-row')).toHaveCount(2);
    await dialog.getByRole('button', { name: '开始扫描', exact: true }).click();

    await expect(dialog.locator('#gc-suspend-btn')).toBeVisible();
    expect(scanBodies[scanBodies.length - 1]).toMatchObject({
        clusterIp: '192.0.2.31',
        storageIds: ['s1', 's2'],
    });
    await expect(dialog.locator('.gc-progress-row')).toHaveCount(2);
    const statusButton = row.locator('.env-gc-status-btn');
    await expect(statusButton).toBeVisible();
    await expect(statusButton).toContainText('处理中 1/2');

    await dialog.locator('#gc-suspend-btn').click();
    await expect(dialog).toBeHidden();
    await expect(statusButton).toBeVisible();

    const before = statusRequests;
    await expect.poll(() => statusRequests).toBeGreaterThan(before);

    await statusButton.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#gc-suspend-btn')).toBeVisible();
    await expect(dialog.locator('.gc-progress-row')).toHaveCount(2);
    expect(pageErrors).toEqual([]);
});
