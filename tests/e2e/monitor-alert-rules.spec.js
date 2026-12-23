'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const putBodies = [];
const rules = [
    {
        key: 'node_down', title: '主机采集不可达', category: '主机', description: '节点主机采集器连续 1 分钟不可达',
        enabled: true, threshold: null, threshold_min: null, threshold_max: null, threshold_unit: '',
        severity: 'critical', duration: '1m', default_threshold: null, default_severity: 'critical', default_duration: '1m',
    },
    {
        key: 'node_cpu_high', title: '主机 CPU 使用率过高', category: '主机', description: '主机 CPU 使用率持续超过阈值',
        enabled: true, threshold: 85, threshold_min: 1, threshold_max: 100, threshold_unit: '%',
        severity: 'warning', duration: '5m', default_threshold: 85, default_severity: 'warning', default_duration: '5m',
    },
    {
        key: 'process_down', title: '进程采集不可达', category: '进程', description: '节点进程采集器连续 1 分钟不可达',
        enabled: true, threshold: null, threshold_min: null, threshold_max: null, threshold_unit: '',
        severity: 'warning', duration: '1m', default_threshold: null, default_severity: 'warning', default_duration: '1m',
    },
];
const alerts = [
    { key: 'alert-cpu', name: '主机 CPU 使用率过高', target: '192.0.2.10', severity: 'critical', state: 'firing', summary: '当前 95%', active_at: '2026-12-21T08:00:00Z', acked: false },
    { key: 'alert-mem', name: '主机内存使用率过高', target: '192.0.2.11', severity: 'warning', state: 'pending', summary: '当前 92%', active_at: '', acked: false },
];
const history = [
    { key: 'alert-cpu', name: '主机 CPU 使用率过高', target: '192.0.2.10', severity: 'critical', state: 'resolved', active_at: '2026-12-20T08:00:00Z', resolved_at: '2026-12-20T09:30:00Z', duration_seconds: 5400, acked: true, acked_by: 'qa' },
    { key: 'alert-mem', name: '主机内存使用率过高', target: '192.0.2.11', severity: 'warning', state: 'firing', active_at: '2026-12-21T06:00:00Z', resolved_at: '', duration_seconds: 120, acked: false },
];
const ackBodies = [];
const historyQueries = [];

function rulesView() {
    return {
        rules: rules.map((rule) => ({ ...rule })),
        updated_by: 'admin',
        updated_at: '2026-01-01T00:00:00Z',
        rules_file: '/usr/local/prometheus/rules/ops-platform.yml',
        can_edit: true,
        applied: true,
        apply_error: '',
    };
}

test.beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/platform-monitor', (_req, res) => res.json({ items: [], attempts: [], can_write: true }));
    app.get('/api/platform-monitor/alerts', (_req, res) => res.json(alerts));
    app.get('/api/platform-monitor/alerts/history', (req, res) => {
        historyQueries.push(req.query);
        res.json(history);
    });
    app.post('/api/platform-monitor/alerts/ack', (req, res) => {
        ackBodies.push(req.body);
        const target = alerts.find((item) => item.key === req.body.key);
        if (!target) return res.status(404).json({ success: false, error: '告警已恢复，无法确认' });
        target.acked = true;
        res.json({ key: target.key, acked: true, acked_by: 'qa', acked_at: '2026-12-21T22:00:00Z' });
    });
    app.get('/api/platform-monitor/alert-rules', (_req, res) => res.json(rulesView()));
    app.put('/api/platform-monitor/alert-rules', (req, res) => {
        putBodies.push(req.body);
        for (const item of req.body.rules || []) {
            const target = rules.find((rule) => rule.key === item.key);
            if (target) Object.assign(target, item);
        }
        res.json(rulesView());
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

test('告警中心排版、告警状态与规则页面配置（暗色与浅色）', async ({ page }) => {
    const shotDir = path.resolve(__dirname, '../../_work/monitor-alert-rules');
    fs.mkdirSync(shotDir, { recursive: true });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/app.html?platform_product=hci#/monitor');
    const monitor = page.locator('#page-monitor');
    await monitor.getByRole('button', { name: '告警中心', exact: true }).click();

    // 统计卡
    const stats = monitor.locator('.monitor-alert-stats');
    await expect(stats.locator('.monitor-stat-card--danger')).toContainText('告警中');
    await expect(stats.locator('.monitor-stat-card--danger')).toContainText('1');
    await expect(stats.locator('.monitor-stat-card--warn')).toContainText('待触发');
    await expect(stats.locator('.monitor-stat-card--warn')).toContainText('1');
    await expect(stats).toContainText('已启用告警规则');
    await expect(stats).toContainText('3 / 3');

    // 三个维度：实时告警（默认）、历史告警、告警配置
    await expect(monitor.getByRole('tab', { name: '实时告警' })).toHaveAttribute('aria-selected', 'true');
    await expect(monitor.getByRole('tab', { name: '历史告警' })).toHaveAttribute('aria-selected', 'false');
    await expect(monitor.getByRole('tab', { name: '告警配置' })).toHaveAttribute('aria-selected', 'false');

    // 维度切换在工具条，状态过滤在实时告警卡片内，不占用独立筛选行
    await expect(monitor.locator('.monitor-center-toolbar .alert-dimensions')).toBeVisible();
    await expect(monitor.locator('.monitor-center-toolbar .monitor-center-filters')).toHaveCount(0);
    const alertCard = monitor.locator('.monitor-alert-card');
    await expect(alertCard.locator('.monitor-live-controls')).toBeVisible();

    // 当前告警状态与级别标签
    await expect(alertCard).toContainText('当前告警');
    await expect(alertCard).toContainText('共 2 条');
    const firingRow = alertCard.getByRole('row').filter({ hasText: '主机 CPU 使用率过高' });
    await expect(firingRow.locator('.alert-severity-tag')).toHaveText('严重');
    await expect(firingRow.locator('.alert-state-tag')).toHaveText('告警中');
    const pendingRow = alertCard.getByRole('row').filter({ hasText: '主机内存使用率过高' });
    await expect(pendingRow.locator('.alert-severity-tag')).toHaveText('警告');
    await expect(pendingRow.locator('.alert-state-tag')).toHaveText('待触发');
    const firingColor = await firingRow.locator('.alert-severity-tag').evaluate((el) => getComputedStyle(el).color);
    const warningColor = await pendingRow.locator('.alert-severity-tag').evaluate((el) => getComputedStyle(el).color);
    expect(firingColor).not.toBe(warningColor);
    const firingStateColor = await firingRow.locator('.alert-state-tag').evaluate((el) => getComputedStyle(el).color);
    const pendingStateColor = await pendingRow.locator('.alert-state-tag').evaluate((el) => getComputedStyle(el).color);
    expect(firingStateColor).not.toBe(pendingStateColor);

    // 状态过滤：只看告警中，再切回全部
    const stateSelect = alertCard.locator('.monitor-live-controls .n-base-selection');
    await stateSelect.click();
    const stateMenu = page.locator('.n-base-select-menu');
    await expect(stateMenu).toBeVisible();
    await stateMenu.locator('.n-base-select-option').filter({ hasText: '告警中' }).click();
    await expect(alertCard).toContainText('共 1 条');
    await expect(alertCard).not.toContainText('主机内存使用率过高');
    await stateSelect.click();
    await stateMenu.locator('.n-base-select-option').filter({ hasText: '全部告警状态' }).click();
    await expect(alertCard).toContainText('共 2 条');

    // 实时告警可确认：确认后移出实时告警并归入历史告警
    await firingRow.getByRole('button', { name: '确认' }).click();
    await expect(alertCard).not.toContainText('主机 CPU 使用率过高');
    await expect(alertCard).toContainText('共 1 条');
    await expect(page.locator('.n-message').filter({ hasText: '告警已确认' })).toBeVisible();
    expect(ackBodies).toEqual([{ key: 'alert-cpu' }]);

    for (const theme of ['dark', 'light']) {
        if (theme === 'light') {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        }
        await page.screenshot({ path: path.join(shotDir, `live-${theme}.png`), fullPage: false });
    }

    // 历史告警：按时间范围展示触发记录与恢复状态（不再展示确认列）
    await monitor.getByRole('tab', { name: '历史告警' }).click();
    const historyCard = monitor.locator('.monitor-history-card');
    await expect(historyCard).toBeVisible();
    await expect(historyCard).toContainText('历史告警');
    await expect(historyCard).toContainText('共 2 条');
    await expect(historyCard.locator('thead th').filter({ hasText: '确认' })).toHaveCount(0);
    await expect(historyCard.locator('.alert-history-ack-tag')).toHaveCount(0);
    const resolvedRow = historyCard.getByRole('row').filter({ hasText: '主机 CPU 使用率过高' });
    await expect(resolvedRow.locator('.alert-history-state-tag')).toHaveText('已恢复');
    await expect(resolvedRow).toContainText('1 小时 30 分钟');
    const activeRow = historyCard.getByRole('row').filter({ hasText: '主机内存使用率过高' });
    await expect(activeRow.locator('.alert-history-state-tag')).toHaveText('告警中');
    await expect(activeRow).toContainText('2 分钟');
    expect(Number(historyQueries[0].end) - Number(historyQueries[0].start)).toBe(7 * 86400);

    const beforeRange = historyQueries.length;
    await historyCard.locator('.monitor-history-controls .n-base-selection').click();
    const rangeMenu = page.locator('.n-base-select-menu').filter({ hasText: '近 24 小时' });
    await expect(rangeMenu).toBeVisible();
    await rangeMenu.locator('.n-base-select-option').filter({ hasText: '近 24 小时' }).click();
    await expect.poll(() => historyQueries.length).toBe(beforeRange + 1);
    // 切到浅色后截图历史维度
    await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({ path: path.join(shotDir, 'history-dark.png'), fullPage: false });
    await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({ path: path.join(shotDir, 'history-light.png'), fullPage: false });

    // 告警规则面板
    await monitor.getByRole('tab', { name: '告警配置' }).click();
    const panel = monitor.getByRole('region', { name: '告警规则配置' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('已启用 3 / 共 3 条');
    const cpuRow = panel.locator('tbody tr').filter({ hasText: '主机 CPU 使用率过高' });
    await expect(cpuRow).toBeVisible();
    const saveButton = panel.getByRole('button', { name: '保存配置' });
    await expect(saveButton).toBeDisabled();

    // 按钮状态反馈：刷新按钮有过渡且悬停背景变化
    const refreshButton = panel.getByRole('button', { name: '刷新' });
    await expect(refreshButton).toHaveCSS('transition-property', /background-color/);
    const baseBg = await refreshButton.evaluate((el) => getComputedStyle(el).backgroundColor);
    await refreshButton.hover();
    await page.waitForTimeout(250);
    const hoverBg = await refreshButton.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(hoverBg).not.toBe(baseBg);

    // 修改阈值与开关后保存
    const thresholdInput = cpuRow.locator('input');
    await thresholdInput.fill('90');
    await thresholdInput.blur();
    const processRow = panel.locator('tbody tr').filter({ hasText: '进程采集不可达' });
    await processRow.getByRole('switch').click();
    await expect(processRow).toHaveClass(/alert-rule-row--off/);
    await expect(panel).toContainText('已启用 2 / 共 3 条');
    await expect(saveButton).toBeEnabled();
    await saveButton.click();
    await expect(panel).toContainText('已保存并生效');
    await expect(saveButton).toBeDisabled();

    expect(putBodies).toHaveLength(1);
    const cpuPayload = putBodies[0].rules.find((item) => item.key === 'node_cpu_high');
    const processPayload = putBodies[0].rules.find((item) => item.key === 'process_down');
    expect(cpuPayload).toEqual({ key: 'node_cpu_high', enabled: true, threshold: 90, severity: 'warning', duration: '5m' });
    expect(processPayload).toEqual({ key: 'process_down', enabled: false, threshold: null, severity: 'warning', duration: '1m' });

    // 恢复默认后可以重新保存默认配置
    await panel.getByRole('button', { name: '恢复默认' }).click();
    await expect(panel).toContainText('已启用 3 / 共 3 条');
    await expect(saveButton).toBeEnabled();

    // 页面按钮点击反馈样式存在（transition 生效）
    const tabButton = monitor.getByRole('button', { name: '告警中心', exact: true });
    await expect(tabButton).toHaveCSS('transition-property', /color/);

    expect(pageErrors).toEqual([]);
});

test('历史告警分页每页 20 条，切到告警配置再切回不重复请求', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    const bigHistory = Array.from({ length: 45 }, (_, index) => ({
        key: `hist-${index + 1}`,
        name: `历史告警 ${index + 1}`,
        target: `192.0.2.${index + 1}`,
        severity: index % 3 === 0 ? 'critical' : 'warning',
        state: index % 5 === 0 ? 'firing' : 'resolved',
        active_at: `2026-12-${String(21 - (index % 10)).padStart(2, '0')}T08:00:00Z`,
        resolved_at: index % 5 === 0 ? '' : `2026-12-${String(21 - (index % 10)).padStart(2, '0')}T09:00:00Z`,
        duration_seconds: 3600,
        acked: index % 2 === 0,
        acked_by: index % 2 === 0 ? 'qa' : '',
    }));
    let historyRequests = 0;
    await page.route(
        (url) => url.pathname === '/api/platform-monitor/alerts/history',
        (route) => {
            historyRequests += 1;
            return route.fulfill({ json: bigHistory });
        },
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/app.html?platform_product=hci#/monitor');
    const monitor = page.locator('#page-monitor');
    await monitor.getByRole('button', { name: '告警中心', exact: true }).click();

    await monitor.getByRole('tab', { name: '历史告警' }).click();
    const historyCard = monitor.locator('.monitor-history-card');
    await expect(historyCard).toContainText('历史告警');
    await expect(historyCard).toContainText('共 45 条');
    await expect(historyCard.locator('tbody tr')).toHaveCount(20);
    expect(historyRequests).toBe(1);

    // 翻页：第二页 20 条，第三页 5 条
    const nextButton = historyCard.locator('.n-pagination-item--button').last();
    await nextButton.click();
    await expect(historyCard.locator('tbody tr').first()).toContainText('历史告警 21');
    await expect(historyCard.locator('tbody tr')).toHaveCount(20);
    await nextButton.click();
    await expect(historyCard.locator('tbody tr')).toHaveCount(5);
    await expect(historyCard.locator('tbody tr').last()).toContainText('历史告警 45');

    // 切到告警配置再切回历史告警：不重新请求，页码保留在第三页
    const startedAt = Date.now();
    await monitor.getByRole('tab', { name: '告警配置' }).click();
    await expect(monitor.getByRole('region', { name: '告警规则配置' })).toBeVisible();
    await monitor.getByRole('tab', { name: '历史告警' }).click();
    await expect(historyCard.locator('tbody tr')).toHaveCount(5);
    expect(historyRequests).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1500);

    // 维度切换在工具条固定位置，不产生额外筛选行
    await expect(monitor.locator('.monitor-center-toolbar .alert-dimensions')).toBeVisible();
    await expect(monitor.locator('.monitor-center-toolbar .monitor-center-filters')).toHaveCount(0);

    expect(pageErrors).toEqual([]);
});
