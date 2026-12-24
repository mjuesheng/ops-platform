'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

let server;
let base;
const shotDir = path.resolve(__dirname, '../../_work/dashboard-page');

const MONITOR = { total: 56, monitored: 19, collectErrors: ['10.57.3.109'] };
const HEALTH = { total: 56, offlineAlerts: 6, storageAlerts: 2 };
const OPS = { total: 56, inspectEnabled: 1, collectEnabled: 1, anyEnabled: 1, issueCount: 2 };
const SUMMARY = { suite: { total: 210, completed: 200, failed: 3, running: 5, pending: 2, interrupted: 0 } };
const TESTCLAW = {
    stability: { total: 1207, completed: 1207, unconfirmed: 1191 },
    reliability: { total: 1804, completed: 987, unconfirmed: 1652 },
};
const ANOMALIES = {
    data: [
        { level: 'warning', message: 'AI巡检 20 个待确认', env_ip: '200.201.11.19', time: '2026-12-17T19:01:00Z' },
        { level: 'critical', message: '流水线「DFX」失败', env_ip: '10.103.243.105', time: '2026-12-17T18:10:00Z' },
    ],
};
const ENV_STATS = { data: [{ suspected_bug: 1, pending: 0 }, { suspected_bug: 0, pending: 2 }] };
const ALERTS = [
    {
        name: '主机 CPU 使用率过高',
        target: '10.57.3.109:9100',
        severity: 'critical',
        state: 'firing',
        summary: 'CPU 使用率 93%',
        active_at: '2026-12-17T19:10:00Z',
    },
    {
        name: '进程采集不可达',
        target: '10.103.243.105',
        severity: 'warning',
        state: 'pending',
        summary: '',
        active_at: '2026-12-17T19:15:00Z',
    },
];

test.beforeAll(async () => {
    const app = express();
    const ui = path.resolve(__dirname, '../../Web_UI');
    app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    app.get('/api/platform-products', (_req, res) => res.json({ items: [
        { code: 'hci', name: 'HCI&SCP' }, { code: 'hosted_cloud', name: '托管云' }, { code: 'acg', name: 'ACG' },
    ] }));
    app.get('/api/dashboard/monitor-summary', (_req, res) => res.json(MONITOR));
    app.get('/api/dashboard/health-summary', (_req, res) => res.json(HEALTH));
    app.get('/api/dashboard/ops-summary', (_req, res) => res.json(OPS));
    app.get('/api/dashboard/summary', (_req, res) => res.json(SUMMARY));
    app.get('/api/testclaw/stats', (_req, res) => res.json(TESTCLAW));
    app.get('/api/dashboard/anomalies', (_req, res) => res.json(ANOMALIES));
    app.get('/api/testclaw/env-stats', (_req, res) => res.json(ENV_STATS));
    app.get('/api/platform-monitor/alerts', (_req, res) => res.json(ALERTS));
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

function dashboardMetrics() {
    const root = document.querySelector('#dashboard-root');
    const panorama = document.querySelector('#dashboard-panorama');
    const panoBody = panorama ? panorama.querySelector('.pano-body') : null;
    const compact = panorama ? panorama.querySelector('.pano-compact') : null;
    const rect = (el) => (el ? el.getBoundingClientRect() : null);
    return {
        rootWidth: root ? root.getBoundingClientRect().width : 0,
        rootScrollWidth: root ? root.scrollWidth : 0,
        rootClientWidth: root ? root.clientWidth : 0,
        documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        panoramaVisible: Boolean(rect(panorama)),
        panoBodyDisplay: panoBody ? getComputedStyle(panoBody).display : 'missing',
        compactDisplay: compact ? getComputedStyle(compact).display : 'missing',
        panoOverflow: panoBody ? panoBody.scrollWidth > panoBody.clientWidth + 1 : false,
        timelineSteps: [...document.querySelectorAll('#dashboard-panorama .pano-timeline li')].map((li) => ({
            title: (li.querySelector('strong')?.textContent || '').trim(),
            detail: (li.querySelector('em')?.textContent || '').trim(),
            index: (li.querySelector('.tl-index')?.textContent || '').trim(),
            state: li.className,
        })),
        pnodeNames: [...document.querySelectorAll('#dashboard-panorama .pnode .pnode-name')].map((n) => (n.textContent || '').trim()),
        pnodeNums: [...document.querySelectorAll('#dashboard-panorama .pnode-num')].map((n) => (n.textContent || '').trim()),
        pnodeSubs: [...document.querySelectorAll('#dashboard-panorama .pnode .pnode-sub')].map((n) => (n.textContent || '').trim()),
        arrowCount: document.querySelectorAll('#dashboard-panorama .pano-svg .arrow').length,
        arrowRevCount: document.querySelectorAll('#dashboard-panorama .pano-svg .arrow-rev').length,
        statsBig: (document.querySelector('#dashboard-panorama .ps-big')?.textContent || '').trim(),
        statRows: [...document.querySelectorAll('#dashboard-panorama .ps-rows > div')].map((row) => [
            (row.querySelector('dt')?.textContent || '').trim(),
            (row.querySelector('dd')?.textContent || '').trim(),
            row.querySelector('dd')?.classList.contains('is-danger') || false,
        ]),
        bars: [...document.querySelectorAll('#dashboard-panorama .ps-bars i')].map((i) => i.style.getPropertyValue('--h')),
        kpis: [...document.querySelectorAll('#dashboard-kpi-grid a.metric-link')].map((a) => ({
            href: a.getAttribute('href'),
            text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
            width: a.getBoundingClientRect().width,
        })),
        suiteValCount: document.querySelectorAll('#dashboard-testclaw-summary .ring .val').length,
        healthValCount: document.querySelectorAll('#dashboard-monitor-summary .ring .val').length,
        monitorValCount: document.querySelectorAll('#dashboard-issue-summary .ring .val').length,
        anomTags: [...document.querySelectorAll('.dashboard-attention-list .anom-tag')].map((t) => (t.textContent || '').trim()),
        status: (document.querySelector('#dashboard-status')?.textContent || '').trim(),
        statusType: document.querySelector('#dashboard-status')?.getAttribute('data-status'),
        opsText: (document.querySelector('#dashboard-ops-summary')?.textContent || '').replace(/\s+/g, ' '),
        issueText: (document.querySelector('#dashboard-issue-summary')?.textContent || '').replace(/\s+/g, ' '),
        collectIps: [...document.querySelectorAll('#dashboard-issue-summary .collect-ips a')].map((a) => (a.textContent || '').trim()),
        themes: document.documentElement.getAttribute('data-theme'),
    };
}

test('运维看板按全景观测样式重做，使用真实数据并适配浅/深色与视口', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    fs.mkdirSync(shotDir, { recursive: true });

    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 900 }]) {
        await page.setViewportSize(viewport);
        await page.goto(base + '/app.html?platform_product=hci#/dashboard');
        await expect(page.locator('#dashboard-panorama')).toBeVisible();
        await expect(page.locator('#dashboard-kpi-grid a.metric-link')).toHaveCount(4);

        for (const theme of ['dark', 'light']) {
            const isLight = (await page.locator('html').getAttribute('data-theme')) === 'light';
            if (theme === 'light' && !isLight) {
                await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
                await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
            } else if (theme === 'dark' && isLight) {
                await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
                await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
            }
            const metrics = await page.evaluate(dashboardMetrics);

            // 桌面宽度：链路图显示，窄屏摘要隐藏，无横向溢出
            expect(metrics.panoramaVisible).toBe(true);
            expect(metrics.panoBodyDisplay).not.toBe('none');
            expect(metrics.compactDisplay).toBe('none');
            expect(metrics.panoOverflow).toBe(false);
            expect(metrics.documentOverflow).toBe(false);
            expect(metrics.rootScrollWidth).toBeLessThanOrEqual(metrics.rootClientWidth + 1);

            // 全景观测：当前产品左节点 + 4 个真实数据节点
            expect(metrics.pnodeNames).toEqual(['HCI&SCP 集群', '监控采集', '日志采集', '测试套', '异常告警']);
            expect(metrics.pnodeNums).toEqual(['19', '1', '210', '2']);
            expect(metrics.pnodeSubs[0]).toContain('56 台');
            expect(metrics.pnodeSubs[0]).toContain('6 台离线');
            expect(metrics.pnodeSubs[1]).toBe('采集失败 1 次');
            expect(metrics.pnodeSubs[2]).toBe('共 56 台环境');
            expect(metrics.pnodeSubs[3]).toBe('完成 200 · 失败 3');
            expect(metrics.pnodeSubs[4]).toBe('告警中 1 · 待触发 1');
            // 链路双向箭头：5 条链路各 1 个正向 + 1 个回流
            expect(metrics.arrowCount).toBe(10);
            expect(metrics.arrowRevCount).toBe(5);

            // 统计栏与时间轴：全部为接口真实指标，不含 Demo 示例数字
            expect(metrics.statsBig).toBe('56台');
            expect(metrics.bars).toHaveLength(12);
            expect(metrics.statRows).toEqual([
                ['节点在线', '50 / 56', true],
                ['失败测试套', '3', true],
                ['采集失败', '1', true],
            ]);
            expect(metrics.timelineSteps.map((s) => s.title)).toEqual(['统一纳管', '自动巡检', '智能归因', '监控采集', '全量回归']);
            expect(metrics.timelineSteps.map((s) => s.index)).toEqual(['01', '02', '03', '04', '05']);
            expect(metrics.timelineSteps[0].detail).toBe('56 台环境 · HCI&SCP');
            expect(metrics.timelineSteps[1].detail).toBe('3011 条记录 · 2194 已完成');
            expect(metrics.timelineSteps[2].detail).toBe('2 条异常 · 2843 待确认');
            expect(metrics.timelineSteps[3].detail).toBe('已启用 19/56 · 失败 1');
            expect(metrics.timelineSteps[4].detail).toBe('210 套测试 · 完成 200');

            // 4 张 KPI 卡：真实数字与跳转链接，宽度正常
            expect(metrics.kpis.map((k) => k.href)).toEqual([
                '#/test-suite',
                '#/ops',
                '#/environments',
                '#/monitor',
            ]);
            expect(metrics.kpis[0].text).toContain('95%');
            expect(metrics.kpis[1].text).toContain('运维覆盖 1/56');
            expect(metrics.kpis[2].text).toContain('50/56');
            expect(metrics.kpis[2].text).toContain('离线告警 6 · 存储告警 2');
            expect(metrics.kpis[3].text).toContain('19');
            for (const kpi of metrics.kpis) {
                expect(kpi.width).toBeGreaterThan(150);
            }

            // 三个环形图与图例
            expect(metrics.suiteValCount).toBe(4);
            expect(metrics.healthValCount).toBe(1);
            expect(metrics.monitorValCount).toBe(1);

            // 运维任务 / 近期异常 / 监控覆盖
            expect(metrics.opsText).toContain('巡检记录3011');
            expect(metrics.opsText).toContain('已完成2194');
            expect(metrics.opsText).toContain('待确认2843');
            expect(metrics.opsText).toContain('疑似缺陷环境1');
            expect(metrics.opsText).toContain('启用巡检 1/56');
            expect(metrics.opsText).toContain('日志采集 1/56');
            expect(metrics.opsText).toContain('有待确认结果 1 个环境');
            expect(metrics.anomTags).toEqual(['严重', '警告', '警告', '严重']);
            expect(metrics.status).toBe('监控告警 2 条（告警中 1） · 已列出近 24 小时最近 2 条异常');
            expect(metrics.statusType).toBe('warning');
            expect(metrics.issueText).toContain('19/56');
            expect(metrics.collectIps).toEqual(['10.57.3.109']);

            // 不出现「表格配置未就绪」等无关报错
            await expect(page.locator('.dfx-smart-table__error')).toHaveCount(0);

            if (viewport.width === 1440) {
                await page.screenshot({ path: path.join(shotDir, `${theme}.png`), fullPage: false });
            }
        }
    }

    expect(pageErrors).toEqual([]);
});

test('全景观测动态效果可暂停与恢复（CSS 与 SMIL 粒子同时冻结）', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/dashboard');
    await expect(page.locator('#dashboard-panorama')).toBeVisible();
    const panorama = page.locator('#dashboard-panorama');
    const btn = panorama.getByRole('button', { name: '暂停全景观测动态效果' });
    await expect(btn).toHaveText('暂停');

    const motion = () => page.evaluate(() => {
        const conn = document.querySelector('#dashboard-panorama .pano-svg .conn');
        const bar = document.querySelector('#dashboard-panorama .ps-bars i');
        const svg = document.querySelector('#dashboard-panorama svg.pano-svg');
        const comet = document.querySelector('#dashboard-panorama .pano-svg .comet-layer circle');
        return {
            connPlayState: conn ? getComputedStyle(conn).animationPlayState : 'missing',
            barPlayState: bar ? getComputedStyle(bar).animationPlayState : 'missing',
            svgPaused: svg && typeof svg.animationsPaused === 'function' ? svg.animationsPaused() : null,
            cometX: comet ? comet.getBoundingClientRect().x : null,
        };
    });

    const running = await motion();
    expect(running.connPlayState).toBe('running');
    expect(running.barPlayState).toBe('running');
    expect(running.svgPaused).toBe(false);

    // 暂停：CSS 动画停住、SMIL 粒子不再移动
    await btn.click();
    await expect(panorama).toHaveClass(/is-pano-paused/);
    await expect(panorama.getByRole('button', { name: '继续全景观测动态效果' })).toHaveText('继续');
    const paused = await motion();
    expect(paused.connPlayState).toBe('paused');
    expect(paused.barPlayState).toBe('paused');
    expect(paused.svgPaused).toBe(true);
    await page.waitForTimeout(400);
    const pausedLater = await motion();
    expect(Math.abs(pausedLater.cometX - paused.cometX)).toBeLessThan(1);
    fs.mkdirSync(shotDir, { recursive: true });
    const pausedTheme = (await page.locator('html').getAttribute('data-theme')) || 'dark';
    await page.screenshot({ path: path.join(shotDir, `pano-paused-${pausedTheme}.png`), fullPage: false });

    // 恢复：动画继续运行
    await panorama.getByRole('button', { name: '继续全景观测动态效果' }).click();
    await expect(panorama).not.toHaveClass(/is-pano-paused/);
    await expect(panorama.getByRole('button', { name: '暂停全景观测动态效果' })).toHaveText('暂停');
    const resumed = await motion();
    expect(resumed.connPlayState).toBe('running');
    expect(resumed.barPlayState).toBe('running');
    expect(resumed.svgPaused).toBe(false);
});

test('运维看板告警卡片固定约 5 行高度，最多展示 20 条并可下滑查看', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    const manyAlerts = Array.from({ length: 25 }, (_, i) => ({
        name: `主机 CPU 使用率过高 ${i + 1}`,
        target: `192.0.2.${100 + i}:9100`,
        severity: i < 20 ? 'critical' : 'warning',
        state: i < 20 ? 'firing' : 'pending',
        summary: '',
        active_at: '2026-12-17T19:10:00Z',
    }));
    await page.route('**/api/platform-monitor/alerts', (route) => route.fulfill({ json: manyAlerts }));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + '/app.html?platform_product=hci#/dashboard');
    await expect(page.locator('#dashboard-panorama')).toBeVisible();

    const metrics = await page.evaluate(() => {
        const list = document.querySelector('.dashboard-attention-list');
        const items = [...document.querySelectorAll('.dashboard-attention-list .anom-item')];
        const listRect = list.getBoundingClientRect();
        const visibleFromTop = items.filter((li) => {
            const r = li.getBoundingClientRect();
            return r.top >= listRect.top - 1 && r.bottom <= listRect.bottom + 1;
        });
        list.scrollTop = list.scrollHeight;
        const visibleAtBottom = items.filter((li) => {
            const r = li.getBoundingClientRect();
            return r.bottom <= listRect.bottom + 1 && r.bottom > listRect.top;
        });
        return {
            total: items.length,
            clientHeight: list.clientHeight,
            scrollHeight: list.scrollHeight,
            overflowY: getComputedStyle(list).overflowY,
            visibleFromTop: visibleFromTop.length,
            visibleAtBottom: visibleAtBottom.length,
            firstTitle: (items[0]?.querySelector('strong')?.textContent || '').trim(),
            lastTitle: (items[items.length - 1]?.textContent || '').trim(),
            status: (document.querySelector('#dashboard-status')?.textContent || '').trim(),
        };
    });

    // 最多 20 条：18 条告警 + 2 条异常
    expect(metrics.total).toBe(20);
    expect(metrics.overflowY).toBe('auto');
    expect(metrics.clientHeight).toBeLessThanOrEqual(310);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 100);
    // 初始可见约 5 行，下滑后可见底部条目
    expect(metrics.visibleFromTop).toBeGreaterThanOrEqual(4);
    expect(metrics.visibleFromTop).toBeLessThanOrEqual(6);
    expect(metrics.visibleAtBottom).toBeGreaterThanOrEqual(4);
    expect(metrics.firstTitle).toBe('主机 CPU 使用率过高 1');
    expect(metrics.lastTitle).toContain('流水线「DFX」失败');
    expect(metrics.status).toBe('监控告警 25 条（告警中 20） · 已列出近 24 小时最近 2 条异常');
    fs.mkdirSync(shotDir, { recursive: true });
    for (const theme of ['dark', 'light']) {
        const isLight = (await page.locator('html').getAttribute('data-theme')) === 'light';
        if (theme === 'light' && !isLight) {
            await page.getByRole('button', { name: '切换浅色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        } else if (theme === 'dark' && isLight) {
            await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        }
        await page.locator('.row-anoms').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(shotDir, `alerts-scroll-${theme}.png`), fullPage: false });
    }
    expect(pageErrors).toEqual([]);
});
