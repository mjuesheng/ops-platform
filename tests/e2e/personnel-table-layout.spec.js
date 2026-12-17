'use strict';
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

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/pipelines', (_req, res) => res.json({ success: true, data: SUITES }));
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

test('人员管理表格固定列宽并按列居中（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/personnel-table');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/personnel');
    const container = page.locator('#detail-owner-table-container');
    await expect(container.locator('table')).toBeVisible();
    await expect(container.getByRole('row').filter({ hasText: '张三' })).toBeVisible();

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }

        const metrics = await container.evaluate((el) => {
            const table = el.querySelector('table');
            const ths = [...el.querySelectorAll('thead th')];
            const rows = [...el.querySelectorAll('tbody tr')];
            const rect = (node) => node.getBoundingClientRect();
            return {
                tableLayout: getComputedStyle(table).tableLayout,
                tableWidth: rect(table).width,
                headers: ths.map((th) => {
                    const label = th.querySelector('.st-column-label');
                    const r = rect(th);
                    const lr = label ? rect(label) : null;
                    return {
                        key: th.dataset.col,
                        width: r.width,
                        textAlign: getComputedStyle(th).textAlign,
                        labelCenterOffset: lr ? Math.round(((lr.left + lr.width / 2) - (r.left + r.width / 2)) * 10) / 10 : null,
                    };
                }),
                cells: rows.map((tr) => [...tr.children].map((td) => {
                    const r = rect(td);
                    const center = r.left + r.width / 2;
                    const strong = td.querySelector('strong');
                    const buttons = [...td.querySelectorAll('.action-btn')];
                    const contentCenter = strong
                        ? rect(strong).left + rect(strong).width / 2
                        : buttons.length
                            ? (rect(buttons[0]).left + rect(buttons[buttons.length - 1]).right) / 2
                            : null;
                    return {
                        textAlign: getComputedStyle(td).textAlign,
                        contentCenterOffset: contentCenter === null ? null : Math.round((contentCenter - center) * 10) / 10,
                    };
                })),
            };
        });

        expect(metrics.tableLayout).toBe('fixed');
        expect(metrics.headers.map((h) => h.key)).toEqual([
            'name', 'envCount', 'suiteCount', 'runningCount', 'pendingIssues', 'completedRounds', 'actions',
        ]);
        const pct = { name: 18, envCount: 12, suiteCount: 14, runningCount: 12, pendingIssues: 15, completedRounds: 14, actions: 15 };
        for (const header of metrics.headers) {
            expect(header.textAlign, `${header.key} 表头居中`).toBe('center');
            expect(header.labelCenterOffset, `${header.key} 表头内容居中`).toBeGreaterThanOrEqual(-1);
            expect(header.labelCenterOffset, `${header.key} 表头内容居中`).toBeLessThanOrEqual(1);
            expect(Math.abs(header.width - metrics.tableWidth * pct[header.key] / 100), `${header.key} 列宽比例`)
                .toBeLessThanOrEqual(1);
        }
        for (const row of metrics.cells) {
            for (const cell of row) {
                const td = cell;
                expect(td.textAlign).toBe('center');
                if (td.contentCenterOffset !== null) expect(Math.abs(td.contentCenterOffset)).toBeLessThanOrEqual(1);
            }
        }

        await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
    }

    expect(pageErrors).toEqual([]);
});
