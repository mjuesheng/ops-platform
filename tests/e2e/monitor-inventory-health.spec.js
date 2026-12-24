'use strict';
// 接入清单刷新检查监控健康：异常环境支持重新接入/清除。
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const requests = [];
const envs = [
    {
        id: 1, env_key: 'env-ok', cluster_ip: '192.0.2.10', configured: true, bound: true, monitored: true,
        nodes: ['192.0.2.10'], remote_status: 'node 1/1 · process 1/1', collectors: ['node', 'process'],
        components: ['node', 'process'], health: 'ok', health_detail: '', candidates: [],
    },
    {
        id: 2, env_key: 'env-bad', cluster_ip: '192.0.2.11', configured: true, bound: true, monitored: true,
        nodes: ['192.0.2.11'], remote_status: 'node 1/1 · process 1/1', collectors: ['node', 'process'],
        components: ['node', 'process'], health: 'abnormal', health_detail: '采集目标不可达：192.0.2.11:9256', candidates: [],
    },
    {
        id: 3, env_key: 'env-clear-bad', cluster_ip: '192.0.2.12', configured: true, bound: true, monitored: true,
        nodes: ['192.0.2.12'], remote_status: 'node 0/1 · process 0/1（1 台异常）', collectors: [],
        components: ['node'], health: 'abnormal', health_detail: '采集器安装失败：192.0.2.12；采集目标不可达：192.0.2.12:9100', candidates: [],
    },
    {
        id: 4, env_key: 'env-off', cluster_ip: '192.0.2.13', configured: true, bound: false, monitored: false,
        nodes: [], remote_status: '', collectors: [], components: ['node', 'process'], health: 'unmonitored', health_detail: '', candidates: [],
    },
];
const initialEnvs = JSON.parse(JSON.stringify(envs));

test.beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/platform-monitor', (_req, res) => res.json({
        items: envs.map((env) => ({ ...env })),
        attempts: [],
        can_write: true,
        upstream_available: true,
        connection_error: '',
        console_url: '',
    }));
    app.post('/api/platform-monitor/onboard', (req, res) => {
        requests.push({ action: 'onboard', body: req.body });
        const target = envs.find((env) => env.id === req.body.env_id);
        if (target) {
            Object.assign(target, { bound: true, monitored: true, health: 'ok', health_detail: '' });
        }
        res.status(202).json({ attempt_id: 'attempt-onboard' });
    });
    app.post('/api/platform-monitor/unlink', (req, res) => {
        requests.push({ action: 'unlink', body: req.body });
        const target = envs.find((env) => env.id === req.body.env_id);
        if (target) {
            Object.assign(target, {
                bound: false, monitored: false, nodes: [], collectors: [], remote_status: '',
                health: 'unmonitored', health_detail: '',
            });
        }
        res.status(202).json({ attempt_id: 'attempt-unlink' });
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

test.beforeEach(() => {
    envs.splice(0, envs.length, ...JSON.parse(JSON.stringify(initialEnvs)));
    requests.length = 0;
});

test('接入清单刷新检查监控状态，异常环境可重新接入或清除', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/monitor-inventory-health');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/app.html?platform_product=hci#/monitor');
    const monitor = page.locator('#page-monitor');
    await monitor.getByRole('button', { name: '接入管理', exact: true }).click();

    const inv = monitor.getByRole('region', { name: '平台接入清单' });
    await expect(inv).toBeVisible();
    await expect(inv).toContainText('每次刷新清单会检查各已接入环境的监控采集目标');

    const row = (key) => inv.getByRole('row').filter({ hasText: key });
    await expect(row('env-ok').locator('.inventory-health-tag')).toHaveText('正常');
    await expect(row('env-bad').locator('.inventory-health-tag')).toHaveText('异常');
    await expect(row('env-bad')).toContainText('采集目标不可达：192.0.2.11:9256');
    await expect(row('env-clear-bad').locator('.inventory-health-tag')).toHaveText('异常');
    await expect(row('env-off').locator('.inventory-health-tag')).toHaveText('未接入');
    await expect(row('env-ok').getByRole('button', { name: '查看接入', exact: true })).toBeVisible();
    await expect(row('env-off').getByRole('button', { name: '接入监控', exact: true })).toBeVisible();
    await expect(row('env-bad').getByRole('button', { name: '重新接入', exact: true })).toBeVisible();
    await expect(row('env-bad').getByRole('button', { name: '清除', exact: true })).toBeVisible();

    // 重新接入：确认后沿用原采集组件提交 onboard，清单刷新为正常
    await row('env-bad').getByRole('button', { name: '重新接入', exact: true }).click();
    const reconfirm = page.getByRole('dialog').filter({ hasText: '重新接入监控' });
    await expect(reconfirm).toBeVisible();
    await expect(reconfirm).toContainText('确认重新接入 env-bad（192.0.2.11）的监控采集');
    await reconfirm.getByRole('button', { name: '重新接入', exact: true }).click();
    await expect(page.getByText('已提交重新接入：env-bad')).toBeVisible();
    await expect(row('env-bad').locator('.inventory-health-tag')).toHaveText('正常');
    await expect(row('env-bad').getByRole('button', { name: '重新接入', exact: true })).toHaveCount(0);
    expect(requests.find((item) => item.action === 'onboard').body).toEqual({
        env_id: 2, components: ['node', 'process'],
    });

    // 清除：确认后提交 unlink，清单刷新为未接入
    await row('env-clear-bad').getByRole('button', { name: '清除', exact: true }).click();
    const clearConfirm = page.getByRole('dialog').filter({ hasText: '清除监控接入' });
    await expect(clearConfirm).toBeVisible();
    await expect(clearConfirm).toContainText('设备上的采集器保留');
    await clearConfirm.getByRole('button', { name: '清除', exact: true }).click();
    await expect(page.getByText('已提交清除：env-clear-bad')).toBeVisible();
    await expect(row('env-clear-bad').locator('.inventory-health-tag')).toHaveText('未接入');
    expect(requests.find((item) => item.action === 'unlink').body).toEqual({ env_id: 3 });

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }
        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
    }

    expect(pageErrors).toEqual([]);
});

test('接入清单支持按关键字、监控状态与健康状态过滤', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/monitor-inventory-health');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/app.html?platform_product=hci#/monitor');
    const monitor = page.locator('#page-monitor');
    await monitor.getByRole('button', { name: '接入管理', exact: true }).click();

    const inv = monitor.getByRole('region', { name: '平台接入清单' });
    await expect(inv).toBeVisible();
    const rows = inv.locator('tbody tr');
    const count = inv.locator('.inventory-filter-count');
    const visibleMenu = page.locator('.n-base-select-menu:visible');
    const borderColors = await inv.evaluate((root) => {
        const borderColor = (selector) => {
            const el = root.querySelector(selector);
            return el ? getComputedStyle(el).borderTopColor : 'missing';
        };
        return {
            input: borderColor('.inventory-filter-input .n-input__border'),
            select: borderColor('.inventory-filter-select .n-base-selection__border'),
        };
    });
    for (const color of Object.values(borderColors)) {
        expect(color).toMatch(/^rgb\(/);
    }
    const pick = async (index, optionText) => {
        await inv.locator('.inventory-filter-select').nth(index).locator('.n-base-selection').click();
        await expect(visibleMenu).toBeVisible();
        await visibleMenu.locator('.n-base-select-option').filter({ hasText: optionText }).click();
        await expect(visibleMenu).toBeHidden();
    };

    await expect(rows).toHaveCount(4);
    await expect(count).toHaveText('筛选后 4 / 4 条');
    await expect(inv.locator('.inventory-filter-select').nth(0)).toContainText('全部监控状态');
    await expect(inv.locator('.inventory-filter-select').nth(1)).toContainText('全部健康状态');

    await pick(0, '已监控');
    await expect(rows).toHaveCount(3);
    await expect(count).toHaveText('筛选后 3 / 4 条');

    await pick(1, '不正常');
    await expect(rows).toHaveCount(2);
    await expect(count).toHaveText('筛选后 2 / 4 条');
    await expect(inv.locator('tbody')).not.toContainText('env-ok');
    await page.screenshot({ path: path.join(shotDir, 'filtered.png'), fullPage: false });

    await inv.getByRole('button', { name: '清除筛选', exact: true }).click();
    await expect(rows).toHaveCount(4);
    await expect(count).toHaveText('筛选后 4 / 4 条');

    await pick(0, '未监控');
    await expect(rows).toHaveCount(1);
    await expect(inv.locator('tbody')).toContainText('env-off');

    await inv.getByRole('button', { name: '清除筛选', exact: true }).click();
    await inv.getByPlaceholder('搜索环境名称 / 集群 IP').fill('192.0.2.12');
    await expect(rows).toHaveCount(1);
    await expect(count).toHaveText('筛选后 1 / 4 条');
    await inv.getByPlaceholder('搜索环境名称 / 集群 IP').fill('zzz-no-such');
    await expect(inv.locator('tbody tr')).toHaveCount(0);
    await expect(inv).toContainText('没有符合筛选条件的环境');

    await inv.getByRole('button', { name: '清除筛选', exact: true }).click();
    await expect(rows).toHaveCount(4);
    await expect(inv.getByPlaceholder('搜索环境名称 / 集群 IP')).toHaveValue('');

    expect(pageErrors).toEqual([]);
});
