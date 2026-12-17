'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/envs', (_req, res) => res.json({ success: true, data: [{
        cluster_ip: '192.0.2.17', env_key: 'cluster-192.0.2.17', env_type: 'CLUSTER', env_name: '稳定性验证',
        product: 'hci', version: '7.0.1', arch: 'x86_64', status: '空闲', monitor_enabled: 0,
    }] }));
    app.get('/api/monitor/capacity', (_req, res) => res.json({ code: 0, data: { used: 0, max: 100, remaining: 100, percent: 0 } }));
    app.get('/api/hardware/floors', (_req, res) => res.json({ data: [3] }));
    app.get('/api/hardware/topology/3', (_req, res) => res.json({ data: [
        { server_id: 17, manage_ip: '192.0.2.17', model: 'Fixture Server', env_name: '稳定性验证', rack_column: 'A', rack_number: 2, node_id: 4, is_healthy: true },
    ] }));
    app.get('/api/hardware/storage-topology/3', (_req, res) => res.json({ data: [] }));
    app.get('/api/hardware/server/17', (_req, res) => res.json({ data: { server: { model: 'Fixture Server', manage_ip: '192.0.2.17' } } }));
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

test('机房位置设备详情关闭按钮为 28×28 图标按钮并保留关闭行为（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/env-room-close');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/environments');
    const env = page.locator('#page-environments');
    await env.getByRole('button', { name: '机房位置', exact: true }).click();
    const device = env.getByRole('button', { name: /192\.0\.2\.17/ });
    await expect(device).toBeVisible();
    await device.click();

    const detail = env.getByRole('dialog', { name: '设备详情' });
    await expect(detail).toBeVisible();
    const closeButton = detail.locator('.room-dialog-close');
    await expect(closeButton).toBeVisible();
    await expect(closeButton).toHaveAttribute('aria-label', '关闭');
    await expect(closeButton).toHaveAttribute('type', 'button');
    await expect(closeButton).toHaveText('');
    await expect(closeButton.locator('svg')).toBeVisible();

    const box = await closeButton.boundingBox();
    expect(box.width).toBe(28);
    expect(box.height).toBe(28);
    const iconSize = await closeButton.locator('svg').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
    });
    expect(iconSize).toEqual({ width: 16, height: 16 });

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.keyboard.press('Escape');
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
            // Escape 关闭后重新打开，确保主题切换不被弹窗遮挡
            await device.click();
            await expect(detail).toBeVisible();
        }
        const styles = await closeButton.evaluate((el) => {
            const style = getComputedStyle(el);
            return { background: style.backgroundColor, color: style.color, border: style.borderStyle };
        });
        expect(styles.background).toBe('rgba(0, 0, 0, 0)');
        expect(styles.color).not.toBe(styles.background);
        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
        if (theme === 'dark') {
            await closeButton.hover();
            await expect.poll(async () => closeButton.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
        }
    }

    await closeButton.click();
    await expect(detail).toBeHidden();
    expect(pageErrors).toEqual([]);
});
