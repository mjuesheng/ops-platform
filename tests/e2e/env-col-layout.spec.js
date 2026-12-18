'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const rows = [
    {
        cluster_ip: '10.103.243.221', env_key: 'acg-10.103.243.221', env_type: 'CLUSTER', env_name: null,
        display_name: '10.103.243.221', product: 'acg', version: '3.2.0_P', arch: 'X86', status: '在线',
        node_health: '-', user_info: '许昌胜79816', purpose: '稳定性', category: '', monitor_node_count: 3,
        monitor_enabled: 1,
    },
    {
        cluster_ip: '200.201.11.235', env_key: 'acg-200.201.11.235', env_type: 'SINGLE', env_name: null,
        display_name: '200.201.11.235', product: 'acg', version: '1.3.0_B', arch: 'ARM', status: '离线',
        node_health: '-', user_info: '郭志平w80794', purpose: '性能', category: '', monitor_node_count: 1,
        monitor_enabled: 1,
    },
    {
        cluster_ip: '192.168.1.10', env_key: 'acg-192.168.1.10', env_type: 'SINGLE', env_name: null,
        display_name: '192.168.1.10', product: 'acg', version: '3.0.1_R', arch: 'X86', status: '在线',
        node_health: '-', user_info: '', purpose: '', category: '', monitor_node_count: 0,
        monitor_enabled: 0,
    },
];
const EXPECTED_HEADERS = ['', '环境', '产品', '版本', '架构', '节点状态', '状态', '类型', '使用人', '用途', '监控采集', '操作'];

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

function tableMetrics() {
    const container = document.querySelector('#env-data-view-container');
    const table = container.querySelector('table.n-data-table-table');
    const baseTable = container.querySelector('.n-data-table-base-table');
    const scrollContainers = [...container.querySelectorAll('.n-scrollbar-container, .n-scrollbar')];
    const headers = [...container.querySelectorAll('thead th')];
    const firstRow = container.querySelector('tbody tr.env-row');
    return {
        containerLeft: container.getBoundingClientRect().left,
        containerRight: container.getBoundingClientRect().right,
        containerWidth: container.getBoundingClientRect().width,
        tableWidth: table.getBoundingClientRect().width,
        tableRight: table.getBoundingClientRect().right,
        baseScrollWidth: baseTable ? baseTable.scrollWidth : 0,
        baseClientWidth: baseTable ? baseTable.clientWidth : 0,
        scrollOverflow: scrollContainers.some((el) => el.scrollWidth > el.clientWidth + 1),
        headers: headers.map((th) => {
            const range = document.createRange();
            range.selectNodeContents(th);
            return {
                text: (th.textContent || '').trim(),
                left: th.getBoundingClientRect().left,
                right: th.getBoundingClientRect().right,
                width: th.getBoundingClientRect().width,
                textAlign: getComputedStyle(th).textAlign,
                textLeft: range.getBoundingClientRect().left,
            };
        }),
        cells: firstRow
            ? [...firstRow.querySelectorAll('td')].map((td) => ({
                left: td.getBoundingClientRect().left,
                right: td.getBoundingClientRect().right,
                width: td.getBoundingClientRect().width,
                textAlign: getComputedStyle(td).textAlign,
                text: (td.textContent || '').trim(),
            }))
            : [],
    };
}

test('ACG 环境列表全部列完整展示、环境列内容左对齐、表头及产品列居中（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/env-col-layout');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    for (const viewport of [{ width: 1280, height: 900 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        await page.goto(base + '/app.html?platform_product=acg#/environments');
        await expect(page.locator('#env-data-view-container')).toBeVisible();
        const row = page.locator('#env-data-view-container tbody tr.env-row').first();
        await expect(row).toBeVisible();

        for (const theme of ['dark', 'light']) {
            // 主题跨视口持久化，按当前状态切换到目标主题
            const isLight = (await page.locator('html').getAttribute('data-theme')) === 'light';
            if (theme === 'light' && !isLight) {
                await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
                await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
            } else if (theme === 'dark' && isLight) {
                await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
                await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
            }
            const metrics = await page.evaluate(tableMetrics);

            // 全部 12 列（含勾选与操作列）表头与数据单元格都在容器内，且没有横向滚动
            expect(metrics.headers.map((h) => h.text)).toEqual(EXPECTED_HEADERS);
            expect(metrics.cells).toHaveLength(EXPECTED_HEADERS.length);
            for (const header of metrics.headers) {
                expect(header.left).toBeGreaterThanOrEqual(metrics.containerLeft - 1);
                expect(header.right).toBeLessThanOrEqual(metrics.containerRight + 1);
                expect(header.width).toBeGreaterThanOrEqual(36);
            }
            for (const cell of metrics.cells) {
                expect(cell.left).toBeGreaterThanOrEqual(metrics.containerLeft - 1);
                expect(cell.right).toBeLessThanOrEqual(metrics.containerRight + 1);
            }
            expect(metrics.tableWidth).toBeLessThanOrEqual(metrics.containerWidth + 1);
            expect(metrics.scrollOverflow).toBe(false);
            expect(metrics.baseScrollWidth).toBeLessThanOrEqual(metrics.baseClientWidth + 1);

            // 监控采集列完整可见，不被右侧固定操作列覆盖：其中央命中元素属于监控列
            const monitorIndex = EXPECTED_HEADERS.indexOf('监控采集');
            const actionsIndex = EXPECTED_HEADERS.indexOf('操作');
            expect(metrics.headers[monitorIndex].right).toBeLessThanOrEqual(metrics.headers[actionsIndex].left + 1);
            const monitorHit = await page.evaluate(({ index }) => {
                const container = document.querySelector('#env-data-view-container');
                const td = container.querySelectorAll('tbody tr.env-row')[0].querySelectorAll('td')[index];
                const rect = td.getBoundingClientRect();
                const el = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                return el ? Boolean(el.closest('td.env-col-monitor')) : false;
            }, { index: monitorIndex });
            expect(monitorHit).toBe(true);
            const monitorCellText = await page.locator('#env-data-view-container tbody tr.env-row').first()
                .locator('td.env-col-monitor').textContent();
            expect(monitorCellText || '').toContain('已采集');
            expect(monitorCellText || '').toContain('(3节点)');

            // 环境列完整展示 IP：主标题不出现裁剪省略，且内容宽度完整容纳在单元格内
            const envCell = row.locator('td.env-col-cluster_ip');
            const envName = row.locator('.env-list-name');
            await expect(envName).toHaveText('10.103.243.221');
            const envMetrics = await page.evaluate(({ cell }) => {
                const td = document.querySelector(cell);
                const name = td.querySelector('.env-list-name');
                const address = td.querySelector('.env-list-address');
                const main = td.querySelector('.env-list-main');
                const icon = td.querySelector('.env-list-icon');
                const identity = td.querySelector('.env-list-identity');
                const tdRect = td.getBoundingClientRect();
                const nameRect = name.getBoundingClientRect();
                const addressRect = address ? address.getBoundingClientRect() : nameRect;
                const iconRect = icon.getBoundingClientRect();
                const mainRect = main.getBoundingClientRect();
                return {
                    nameScrollWidth: name.scrollWidth,
                    nameClientWidth: name.clientWidth,
                    cellWidth: tdRect.width,
                    nameLeft: nameRect.left,
                    addressLeft: addressRect.left,
                    nameRight: nameRect.right,
                    iconLeft: iconRect.left,
                    iconRight: iconRect.right,
                    mainLeft: mainRect.left,
                    mainLeftOffset: mainRect.left - tdRect.left,
                    iconLeftOffset: iconRect.left - tdRect.left,
                    nameLeftOffset: nameRect.left - tdRect.left,
                    addressLeftOffset: addressRect.left - tdRect.left,
                    tdLeft: tdRect.left,
                    tdRight: tdRect.right,
                    identityJustify: getComputedStyle(identity).justifyContent,
                    identityPosition: getComputedStyle(identity).position,
                    iconPosition: getComputedStyle(icon).position,
                    mainAlign: getComputedStyle(main).alignItems,
                };
            }, { cell: 'td.env-col-cluster_ip' });
            expect(envMetrics.nameScrollWidth).toBeLessThanOrEqual(envMetrics.nameClientWidth + 1);
            // 环境列加宽到 220px（旧 170px），名称/地址可用文字宽度随之扩大
            expect(envMetrics.cellWidth).toBeGreaterThanOrEqual(210);
            expect(envMetrics.nameLeft).toBeGreaterThanOrEqual(envMetrics.tdLeft - 1);
            expect(envMetrics.nameRight).toBeLessThanOrEqual(envMetrics.tdRight + 1);
            expect(envMetrics.identityJustify).toBe('flex-start');
            expect(envMetrics.identityPosition).toBe('relative');
            expect(envMetrics.iconPosition).toBe('absolute');
            expect(envMetrics.mainAlign).toBe('flex-start');
            // 环境列左对齐：名称/地址左边界一致（td 左内边距 8 + 图标位 38 = 46px），图标固定贴左不遮挡文字
            expect(Math.abs(envMetrics.nameLeftOffset - 46)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(envMetrics.addressLeftOffset - 46)).toBeLessThanOrEqual(1.5);
            expect(Math.abs(envMetrics.iconLeftOffset - 8)).toBeLessThanOrEqual(1.5);
            expect(envMetrics.iconRight).toBeLessThanOrEqual(envMetrics.mainLeft + 1);

            // 所有列表头居中（含环境列表头）；环境列单元格左对齐，其余列单元格居中
            const envHeaderIndex = EXPECTED_HEADERS.indexOf('环境');
            for (let i = 0; i < metrics.headers.length; i += 1) {
                expect(metrics.headers[i].textAlign).toBe('center');
            }
            for (let i = 0; i < metrics.cells.length; i += 1) {
                expect(metrics.cells[i].textAlign).toBe(i === envHeaderIndex ? 'left' : 'center');
            }

            // 产品列：产品名称中心与单元格中心对齐（告警槽位绝对定位，不参与居中计算）
            const productCenters = await page.evaluate(() => {
                return [...document.querySelectorAll('#env-data-view-container tbody tr.env-row')].map((tr) => {
                    const td = tr.querySelector('td.env-col-product');
                    const label = tr.querySelector('.env-list-product');
                    const tdRect = td.getBoundingClientRect();
                    const labelRect = label.getBoundingClientRect();
                    return {
                        labelCenter: labelRect.left + labelRect.width / 2,
                        cellCenter: tdRect.left + tdRect.width / 2,
                    };
                });
            });
            expect(productCenters.length).toBeGreaterThan(0);
            for (const m of productCenters) {
                expect(Math.abs(m.labelCenter - m.cellCenter)).toBeLessThanOrEqual(1.5);
            }

            // 环境列每行：名称/地址左边界、图标位置行间一致（左侧对齐不漂移）
            const envLefts = await page.evaluate(() => {
                return [...document.querySelectorAll('#env-data-view-container tbody tr.env-row')].map((tr) => {
                    const td = tr.querySelector('td.env-col-cluster_ip');
                    const rect = td.getBoundingClientRect();
                    const icon = td.querySelector('.env-list-icon').getBoundingClientRect();
                    const name = td.querySelector('.env-list-name').getBoundingClientRect();
                    const addressEl = td.querySelector('.env-list-address');
                    const address = addressEl ? addressEl.getBoundingClientRect() : name;
                    const main = td.querySelector('.env-list-main').getBoundingClientRect();
                    return {
                        nameLeftOffset: name.left - rect.left,
                        addressLeftOffset: address.left - rect.left,
                        mainLeftOffset: main.left - rect.left,
                        iconLeftOffset: icon.left - rect.left,
                    };
                });
            });
            for (const rowMetrics of envLefts) {
                expect(Math.abs(rowMetrics.nameLeftOffset - envMetrics.nameLeftOffset)).toBeLessThanOrEqual(1);
                expect(Math.abs(rowMetrics.addressLeftOffset - envMetrics.addressLeftOffset)).toBeLessThanOrEqual(1);
                expect(Math.abs(rowMetrics.mainLeftOffset - envMetrics.mainLeftOffset)).toBeLessThanOrEqual(1);
                expect(Math.abs(rowMetrics.iconLeftOffset - envMetrics.iconLeftOffset)).toBeLessThanOrEqual(1);
            }
            await expect(envCell).toBeVisible();

            if (viewport.width === 1280) {
                await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
            }
        }
    }

    expect(pageErrors).toEqual([]);
});
