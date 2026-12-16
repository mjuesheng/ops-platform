'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let base;
const envs = [
    {
        env_key: 'cluster-192.0.2.41', cluster_ip: '192.0.2.41', env_type: 'CLUSTER', env_name: '运维环境甲',
        product: 'HCI', version: '7.0.1_B build 2026-01-01', arch: 'x86_64', group_info: '稳定性',
        user_info: '使用人甲', status: '空闲', monitor_enabled: 0,
    },
    {
        env_key: 'cluster-192.0.2.42', cluster_ip: '192.0.2.42', env_type: 'CLUSTER', env_name: '运维环境乙',
        product: 'HCI', version: '7.0.2_B build 2026-02-01', arch: 'x86_64', group_info: '性能',
        user_info: '使用人乙', status: '使用中', monitor_enabled: 0,
    },
];

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/ops/environments', (_req, res) => res.json({ data: [] }));
    app.get('/api/ops/overview-stats', (_req, res) => res.json({
        ranges: [{ key: 'today', label: '今日', runs: 0, pass: 0, fail: 0, rate: 0 }],
        summary: { runs: 0, pass: 0, fail: 0, rate: 0, aiRuns: 0, envCount: 0, expectedEnvs: 0,
            inspectedEnvs: 0, uninspectedCount: 0, problemCount: 0, unconfirmedCount: 0 },
        failTops: [], aiRecent: [], recentEvents: [], maintainerCoverage: [],
        uninspectedEnvs: [], problemEnvs: [], unconfirmedEnvs: [],
    }));
    app.get('/api/environments', (_req, res) => res.json(envs));
    app.get('/api/testclaw/env-crons', (_req, res) => res.json({ success: true, defaultCron: '0 3 * * *', data: [] }));
    app.get('/api/testclaw/env-stats', (_req, res) => res.json({ success: true, data: [] }));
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

test('运维配置 DataView 默认列表视图，支持切换分组视图与分组维度', async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=hci#/ops');
    const ops = page.locator('#page-ops');
    await expect(ops).toBeVisible();

    // 默认 tab 是「运维总览」（统计概览），不是 DataView 列表
    const tabs = ops.locator('.ops-tabs .tab-btn');
    await expect(tabs.filter({ hasText: '运维总览' })).toHaveClass(/active/);
    await expect(page.locator('#ops-overview-root')).toBeVisible();

    // 切到「运维配置」：DataView 默认列表视图
    await tabs.filter({ hasText: '运维配置' }).click();
    const container = page.locator('#ops-overview-data-view-container');
    await expect(container).toBeVisible({ timeout: 10000 });
    const toolbar = page.locator('#ops-overview-toolbar');
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toContainText('环境总数');
    await expect(container.locator('.data-view-list')).toBeVisible();
    await expect(container.locator('.data-view-group')).toBeHidden();
    await expect(container.getByRole('row').filter({ hasText: '192.0.2.41' })).toBeVisible();

    // 列表 → 分组：显示分组容器、维度栏与默认「使用人」维度
    const modeBtn = toolbar.getByRole('button', { name: /分组/ });
    await expect(modeBtn).toBeVisible();
    await modeBtn.click();
    await expect(container.locator('.data-view-group')).toBeVisible();
    await expect(container.locator('.data-view-list')).toBeHidden();
    const dimBar = container.locator('.dg-dim-bar');
    await expect(dimBar).toBeVisible();
    await expect(dimBar.getByText('分组依据：')).toBeVisible();
    await expect(dimBar.locator('.dg-dim-btn.active', { hasText: '使用人' })).toBeVisible();
    await expect(container.locator('.dg-group').first()).toBeVisible();

    // 切换分组维度：加选「版本」后维度按钮 active 且仍有分组
    const versionDim = dimBar.locator('.dg-dim-btn', { hasText: '版本' });
    await versionDim.click();
    await expect(dimBar.locator('.dg-dim-btn.active', { hasText: '版本' })).toBeVisible();
    await expect(container.locator('.dg-group').first()).toBeVisible();

    // 分组 → 列表：恢复表格视图
    const listBtn = toolbar.getByRole('button', { name: /列表/ });
    await expect(listBtn).toBeVisible();
    await listBtn.click();
    await expect(container.locator('.data-view-list')).toBeVisible();
    await expect(container.locator('.data-view-group')).toBeHidden();
    await expect(container.locator('table')).toBeVisible();
});
