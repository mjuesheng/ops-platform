'use strict';
/**
 * 人员管理页修复验证（2026-12-18）：
 *  1. 人员列去掉筛选按钮（所有列不再有 .st-filter）；
 *  2. 维护环境列关联运维总览 maintainerCoverage（张三 2、王五 1、李四无数据 → -）；
 *  3. 接口挂起超过 SmartTable 8 秒等待期也不出现「表格配置未就绪」，数据到达后正常渲染。
 */
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;

const SUITES = [
    { name: '套A', tester: '张三', status: '执行中', progress: 3 },
    { name: '套B', tester: '张三,李四', status: '已完成', progress: 5 },
    { name: '套C', tester: '李四', status: '执行中', progress: 2 },
    { name: '套D', tester: '王五', status: '已完成', progress: 1 },
];

const OVERVIEW = {
    maintainerCoverage: [
        { maintainer: '张三', expected: 2, inspected: 1, problem: 0, unconfirmed: 0, envs: [] },
        { maintainer: '王五', expected: 1, inspected: 1, problem: 0, unconfirmed: 0, envs: [] },
    ],
};

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/pipelines', (_req, res) => res.json({ success: true, data: SUITES }));
    app.get('/api/ops/overview-stats', (_req, res) => res.json(OVERVIEW));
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

test('人员列无筛选，维护环境列显示运维数据，暗色与浅色正常', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/personnel-fixes');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/personnel');
    const container = page.locator('#detail-owner-table-container');
    await expect(container.locator('table')).toBeVisible();
    await expect(container.getByRole('row').filter({ hasText: '张三' })).toBeVisible();

    // 1) 不再有筛选按钮：人员列及所有列表头都无 .st-filter；排序按钮仍在
    await expect(container.locator('thead .st-filter')).toHaveCount(0);
    const nameTh = container.locator('thead th').filter({ hasText: '人员' }).first();
    await expect(nameTh.locator('.st-sort')).toHaveCount(1);
    await expect(nameTh.locator('.st-filter')).toHaveCount(0);

    // 2) 维护环境列：张三 2、王五 1、李四无数据 → -
    const envCellText = async (name) => {
        const row = container.locator('tbody tr').filter({ hasText: name }).first();
        return (await row.locator('td').nth(1).innerText()).trim();
    };
    await expect.poll(() => envCellText('张三')).toBe('2');
    await expect.poll(() => envCellText('王五')).toBe('1');
    await expect.poll(() => envCellText('李四')).toBe('-');

    // 无「表格配置未就绪」报错
    await expect(page.getByText('表格配置未就绪')).toHaveCount(0);

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }
        await expect(container.locator('table')).toBeVisible();
        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
    }
    expect(pageErrors).toEqual([]);
});

test('接口挂起超过 8 秒时列定义已就绪，不出现「表格配置未就绪」', async ({ page }) => {
    // 用独立 express 延迟 pipelines 8.8 秒（超过 SmartTable 的 8 秒等待期）
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [{ code: 'hci', name: 'HCI' }] }));
    app.get('/api/pipelines', (_req, res) => {
        setTimeout(() => res.json({ success: true, data: SUITES }), 8800);
    });
    app.get('/api/ops/overview-stats', (_req, res) => res.json(OVERVIEW));
    app.use('/api', (_req, res) => res.json({ success: true, data: [], items: [] }));
    app.use(express.static(ui));
    app.get('/', (_req, res) => res.sendFile(path.join(ui, 'app.html')));
    const slow = await new Promise((resolve) => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const slowBase = 'http://127.0.0.1:' + slow.address().port;
    try {
        await page.setViewportSize({ width: 1280, height: 900 });
        const pageErrors = [];
        page.on('pageerror', (error) => pageErrors.push(String(error)));
        await page.goto(slowBase + '/app.html?platform_product=hci#/personnel');
        // 挂载后立刻应有列配置（表头已渲染），即便数据还没到
        const container = page.locator('#detail-owner-table-container');
        await expect(container.locator('table')).toBeVisible({ timeout: 3000 });
        await expect(container.locator('thead th')).toHaveCount(7);
        // 等过 8 秒 SmartTable 等待期，不能出现配置未就绪报错
        await page.waitForTimeout(8600);
        await expect(page.getByText('表格配置未就绪')).toHaveCount(0);
        // 数据到达后渲染出人员
        await expect(container.getByRole('row').filter({ hasText: '张三' })).toBeVisible({ timeout: 5000 });
        await expect.poll(() => container.locator('tbody tr').count()).toBe(3);
        await expect(page.getByText('表格配置未就绪')).toHaveCount(0);
        expect(pageErrors).toEqual([]);
    } finally {
        await new Promise((resolve) => slow.close(resolve));
    }
});
