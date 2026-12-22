'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');
const products = require('../../Service/api_server/modules/platform-products');

const ui = path.resolve(__dirname, '../../Web_UI');
const firstIp = '192.0.2.10';
const secondIp = '192.0.2.20';
const pipelines = [
    { id: 11, pipeline_id: 'qa-first', name: '清单流水线 A', env_version: firstIp, version: '1.0' },
    { id: 12, pipeline_id: 'qa-second', name: '清单流水线 B', env_version: secondIp, version: '1.0' },
];
const failure = {
    id: 31, pipeline_id: 'qa-first', pipeline_name: pipelines[0].name,
    case_name: '验收失败用例', failure_reason: 'QA 连接超时',
    failure_count: 3, test_result: 'auto_failed', failure_type: '待确认',
};
const today = new Date().toISOString();
let server;
let base;

test.beforeAll(async () => {
    const app = express();
    // 测试服部署在 /test 前缀下（Web_UI/base-path.js 会把 /api/* 改写成 /test/api/*），
    // 生产则直接在根路径。同一套路由挂到两个前缀，用例在两种部署下都能跑。
    const api = express.Router();
    api.use(products.scope);
    api.get('/platform-products', (_req, res) => res.json({ items: products.catalog() }));
    api.get('/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
    api.get('/env-pipelines', (_req, res) => res.json({
        data: pipelines.map((pipeline, index) => ({
            env_ip: pipeline.env_version, product: 'HCI', status: 'idle', version: '1.0',
            pipelines: [{
                ...pipeline,
                status: index === 0 ? 'fail' : 'success',
                is_active: 1,
                last_execution_time: today,
            }],
        })),
    }));
    api.get('/pipelines', (_req, res) => res.json({ data: pipelines }));
    api.get('/failures/overview', (_req, res) => res.json({
        total: 3, unclassified_count: 1, unclassified_pct: 33,
        top_pipeline: { name: pipelines[0].name, count: 3 },
        top_failure_type: { name: '待确认', count: 1 },
    }));
    api.get('/failures/all', (_req, res) => res.json({ data: [failure], total: 1 }));
    api.get('/failures/grouped-by-reason', (_req, res) => res.json({
        data: [{
            failure_reason: failure.failure_reason, group_signature: 'qa-timeout', fail_count: 3,
            pipeline_count: 1, pipeline_names: [pipelines[0].name], member_reasons: [failure.failure_reason],
        }],
    }));
    api.get('/failures/by-reasons', (_req, res) => res.json({ data: [failure] }));
    api.get('/cases/environments', (_req, res) => res.json({
        data: [{
            case_name: '验收统计用例', pipeline_name: pipelines[0].name,
            env_list: [firstIp, secondIp].join(', '), total_runs: 9, pass_count: 7, has_success: 1,
        }],
    }));
    api.get('/test-scenes', (_req, res) => res.json({
        data: [{ id: 1, name: '验收测试场景', pipelines: [pipelines[0]] }],
    }));
    api.use((_req, res) => res.json({ success: true, data: [], items: [] }));

    app.use('/api', api);
    app.use('/test/api', api);
    app.use(express.static(ui));
    server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = 'http://127.0.0.1:' + server.address().port;
});

test.afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
});

test('流水线管理保留列表、总览、环境矩阵和原有管理动作', async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=hci#/test-suite');
    const workspace = page.locator('#page-test-suite');
    const list = workspace.locator('#ts-suite-table-container');
    const overview = workspace.locator('#env-pipeline-overview');
    const summary = workspace.locator('#env-pipeline-summary');
    const matrix = workspace.locator('#env-pipeline-matrix-container');
    await expect(workspace.getByRole('button', { name: '流水线管理', exact: true })).toBeVisible();
    await expect(workspace.getByRole('button', { name: '执行分析', exact: true })).toBeVisible();
    await expect(list.getByText(pipelines[0].name, { exact: true })).toBeVisible();
    await expect(list.getByText(pipelines[1].name, { exact: true })).toBeVisible();
    await list.locator('.n-data-table-expand-trigger').first().click();
    await expect(list.locator('.suite-expand-group-title').first()).toHaveText('基本信息');
    await expect(list.locator('.suite-expand-group-title')).toHaveCount(3);
    await expect(list.locator('.suite-expand').first()).toContainText('流水线ID');
    await expect(list.locator('.suite-expand').first()).toContainText('运行配置');
    await list.getByRole('button', { name: '详情' }).first().click();
    const detailPanel = page.locator('#detail-modal');
    await expect(detailPanel).toBeVisible();
    await expect(detailPanel.locator('.detail-grid')).toBeVisible();
    const detailWidth = await detailPanel.evaluate((el) => {
      const card = el.closest('.n-card') || el.closest('.n-modal');
      return card ? card.getBoundingClientRect().width : 0;
    });
    const viewport = page.viewportSize();
    expect(detailWidth).toBeGreaterThan(0);
    expect(detailWidth).toBeLessThanOrEqual(920);
    expect(detailWidth).toBeLessThan(viewport.width - 40);
    await expect(detailPanel.locator('#detail-modal-body')).toHaveCSS('overflow-y', 'auto');
    await page.evaluate(() => closeDetailModal());
    await expect(detailPanel).toBeHidden();
    await expect(workspace.locator('#ts-sync-pipelines-btn')).toBeVisible();
    await expect(workspace.locator('#ts-sync-builds-btn')).toBeVisible();
    await workspace.getByRole('button', { name: '默认配置', exact: true }).click();
    await expect(page.locator('#config-modal')).toBeVisible();
    await page.evaluate(() => closeConfigModal());

    await expect(overview).toBeHidden();
    await workspace.getByText('运行总览', { exact: true }).click();
    await expect(overview).toContainText('通过率');
    await expect(workspace.locator('#env-pipeline-timeline')).toBeVisible();
    await summary.getByText(firstIp, { exact: true }).click();
    await expect(list.getByText(pipelines[0].name, { exact: true })).toBeVisible();
    await expect(list.getByText(pipelines[1].name, { exact: true })).toBeHidden();

    await list.getByRole('button', { name: /批量编辑/ }).click();
    await list.locator('.batch-row-cb').check();
    await list.getByRole('button', { name: '批量操作', exact: true }).click();
    await expect(page.locator('#batch-edit-modal')).toBeVisible();
    await page.evaluate(() => closeBatchEditModal());

    // 批量改环境是唯一入口（原「批量管理环境」写的是废弃的 env_ips 列，已合并到这里）。
    // 它挂在「按流水线」的筛选栏里，切到「按环境」后就看不到了，所以在切 tab 之前验证。
    await workspace.getByRole('button', { name: /批量改环境/ }).click();
    await expect(page.locator('#detail-modal')).toContainText('批量改环境');
    await page.evaluate(() => closeDetailModal());
    await page.evaluate(() => exitBatchMode());

    await workspace.getByRole('button', { name: '按环境', exact: true }).click();
    await expect(matrix.getByText(firstIp, { exact: true })).toBeVisible();
    await expect(matrix.getByText(pipelines[0].name, { exact: true })).toBeVisible();
    await expect(list).toBeHidden();
    await workspace.locator('#env-matrix-btn-yesterday').click();
    await expect(matrix).toContainText('昨天');

    await page.getByRole('link', { name: '环境管理', exact: true }).click();
    await expect(page.locator('#page-environments')).toBeVisible();
    // 按环境过滤复用表格「环境」列筛选，不再有独立的环境下拉。
    // 先切回流水线页，再走「运行总览/环境跳转」同一个入口。
    await page.evaluate(() => switchPage('test-suite'));
    await expect(workspace).toBeVisible();
    await page.evaluate(envIp => jumpToSuiteListByEnv(envIp), secondIp);
    await expect(list.getByText(pipelines[1].name, { exact: true })).toBeVisible();
    await expect(list.getByText(pipelines[0].name, { exact: true })).toBeHidden();
});

test('执行分析保留失败列表、相似原因、日期、执行统计和测试场景', async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=hci#/test-suite?tab=failure');
    const workspace = page.locator('#page-test-suite');
    const failureList = workspace.locator('#test-suite-table-container');
    const stats = workspace.locator('#env-fail-table-container');
    await expect(workspace.locator('#fail-overview-cards')).toContainText('失败总数');
    await expect(failureList.getByText(failure.case_name, { exact: true })).toBeVisible();
    await expect(failureList.getByRole('button', { name: /批量分类/ })).toBeVisible();

    await workspace.getByRole('button', { name: /按相似原因/ }).click();
    const reason = workspace.locator('#fail-similar-list').getByText(failure.failure_reason, { exact: true });
    await expect(reason).toBeVisible();
    const dateRequest = page.waitForRequest(request => {
        const url = new URL(request.url());
        // 测试服 /test 前缀会把 /api 改写成 /test/api，用 endsWith 兼容两种部署
        return url.pathname.endsWith('/api/failures/grouped-by-reason') && url.searchParams.get('date_range') === 'yesterday';
    });
    await workspace.locator('#fail-date-range').selectOption('yesterday');
    await dateRequest;
    await reason.click();
    await expect(workspace.locator('#fail-similar-detail')).toContainText(failure.case_name);

    await workspace.getByRole('button', { name: '执行统计', exact: true }).click();
    const statsRow = stats.getByRole('row').filter({ hasText: '验收统计用例' });
    await expect(statsRow.getByRole('cell', { name: '9', exact: true })).toBeVisible();
    await expect(statsRow.getByRole('cell', { name: '7', exact: true })).toBeVisible();
    await expect(failureList).toBeHidden();
    const refreshRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/api/cases/environments'));
    await workspace.getByRole('button', { name: '刷新', exact: true }).click();
    await refreshRequest;

    await workspace.getByRole('button', { name: '测试场景', exact: true }).click();
    await expect(workspace.locator('#scene-container')).toContainText('验收测试场景');
    await expect(workspace.getByRole('button', { name: /创建场景/ })).toBeVisible();
});
