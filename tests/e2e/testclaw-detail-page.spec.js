'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');
const products = require('../../Service/api_server/modules/platform-products');

/**
 * AI 运维详情页 E2E 测试（P4：testclaw-detail.js → Vue）
 * 自包含 fixture：静态托管 Web_UI + 桩接口，不依赖真实数据库。
 */

let server;
let base;
let detailRequests = 0;

const DETAIL_ROW = {
  id: 101,
  cluster_ip: '192.0.2.41',
  env_name: 'hci-test',
  env_status: 'completed',
  report_time: '2026-12-29 10:00:00',
  confirm_status: '',
  raw_report: {
    env_context: {
      env_type: 'HCI',
      cluster_ip: '192.0.2.41',
      nodes: ['10.0.0.1', '10.0.0.2'],
      env_version: '8.0.0',
      check_time_start: '2026-12-29 08:00:00',
      check_time_end: '2026-12-29 09:00:00',
      test_suite_type: '稳定性',
    },
  },
  stats: {
    total: 2,
    known_non_bug: 0,
    suspected_bug: 1,
    known_bug: 0,
    pending: 1,
    actionable_count: 0,
    by_verdict: {
      suspected_bug: 1,
      pending: 1,
      manual_processing: 0,
      known_bug: 0,
      known_non_bug: 0,
    },
  },
  summary: {},
  filter_options: {},
};

const ANOMALIES = [
  {
    id: 201,
    source: '前台告警',
    verdict: 'suspected_bug',
    verdict_label: '疑似BUG',
    disposition: 'product_issue',
    disposition_confidence: 'high',
    raw_data: {
      type: '告警',
      occurrence_count: 3,
      description: '磁盘使用率过高',
      affected_targets: ['node-1'],
      uuid: 'abcdef1234567890',
    },
  },
  {
    id: 202,
    source: '测试日志',
    verdict: 'pending',
    verdict_label: '待确认',
    disposition: '',
    raw_data: {
      type: '日志',
      occurrence_count: 1,
      description: '测试套失败',
      affected_targets: ['node-2'],
      uuid: '0011223344556677',
    },
  },
];

function closableAnomaly(id) {
  return {
    id,
    source: '前台告警',
    verdict: 'suspected_bug',
    verdict_label: '疑似BUG',
    disposition: 'product_issue',
    item: { id: 2000 + id, stage: 'review_pending_diagnosed', process_state: 'pending' },
    raw_data: {
      type: '告警',
      occurrence_count: 1,
      description: `异常 ${id}`,
      affected_targets: ['node-1'],
      uuid: `uuid-${id}`,
    },
  };
}

const MULTI_TOTAL = 45;
const MULTI_PAGE_ANOMALIES = Array.from({ length: 20 }, (_, i) => closableAnomaly(401 + i));
const MULTI_ALL_ANOMALIES = Array.from({ length: 25 }, (_, i) => closableAnomaly(401 + i));
const MULTI_DETAIL = {
  id: 102,
  cluster_ip: '192.0.2.42',
  env_name: 'hci-multi',
  env_status: 'completed',
  report_time: '2026-12-29 10:00:00',
  confirm_status: '',
  raw_report: {
    env_context: { env_type: 'HCI', cluster_ip: '192.0.2.42', test_suite_type: '稳定性' },
  },
  stats: {
    total: MULTI_TOTAL,
    known_non_bug: 0,
    suspected_bug: 20,
    known_bug: 0,
    pending: 20,
    actionable_count: 0,
    by_verdict: { suspected_bug: 20 },
  },
  summary: { pending: 20, reviewable: 1 },
  filter_options: {},
};
let multiPages = [];
let positionCalls = [];

const DETAIL_REFRESH = {
  ...DETAIL_ROW,
  id: 103,
  env_name: 'hci-refresh',
  cluster_ip: '192.0.2.43',
  stats: { ...DETAIL_ROW.stats, total: 1, pending: 0, suspected_bug: 0 },
};
let state103 = null;
let detailRequests103 = 0;
let fullRequests103 = 0;

function resetState103() {
  detailRequests103 = 0;
  fullRequests103 = 0;
  state103 = {
    anomaly: {
      id: 301,
      source: '前台告警',
      verdict: 'manual_processing',
      verdict_label: '待人工处理',
      disposition: '',
      item: { id: 9101, stage: 'no_review', process_state: 'none_needed' },
      raw_data: {
        type: '告警',
        occurrence_count: 2,
        description: '需要人工处理的异常',
        affected_targets: ['node-1'],
        uuid: 'refresh-301',
      },
    },
  };
}

test.beforeAll(async () => {
  const app = express();
  const ui = path.resolve(__dirname, '../../Web_UI');
  app.use('/api', products.scope);
  app.get('/api/platform-products', (_req, res) => res.json({ items: products.catalog() }));
  app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa', userid: 'qa' } }));
  app.get('/api/testclaw/results/101/reviews', (_req, res) => res.json({ success: true, reviews: [] }));
  app.get('/api/testclaw/results/101/corrections', (_req, res) => res.json({ success: true, corrections: [] }));
  app.get('/api/testclaw/results/101/batches', (_req, res) => res.json({ success: true, batches: [] }));
  app.get('/api/testclaw/results/101/review-session', (_req, res) => res.json({ success: true, hasContext: false }));
  app.get('/api/testclaw/results/101', (req, res) => {
    detailRequests += 1;
    res.json({ data: DETAIL_ROW, anomalies: ANOMALIES, total: ANOMALIES.length });
  });
  app.patch('/api/testclaw/results/101/confirm', (_req, res) => res.json({ success: true }));
  app.get('/api/testclaw/results/102/reviews', (_req, res) => res.json({
    success: true,
    reviews: [{ id: 7001, anomaly_id: 401, status: 'pending', decision: 'suspected_bug', created_at: '' }],
  }));
  app.get('/api/testclaw/results/102/corrections', (_req, res) => res.json({ success: true, corrections: [] }));
  app.get('/api/testclaw/results/102/batches', (_req, res) => res.json({
    success: true,
    batches: [{
      id: 501,
      batch_no: 1,
      status: 'completed',
      total: 1,
      done_count: 1,
      failed_count: 0,
      create_time: '2026-12-29 09:30:00',
    }],
  }));
  app.get('/api/testclaw/results/102/review-session', (_req, res) => res.json({ success: true, hasContext: false }));
  app.get('/api/testclaw/results/102/anomalies/:aid/position', (req, res) => {
    positionCalls.push({
      aid: req.params.aid,
      search: req.query.search || '',
      page: req.query.page || '',
    });
    res.json({ matched: true, page: 3 });
  });
  app.get('/api/testclaw/results/102', (req, res) => {
    if (!('page' in req.query)) {
      res.json({ data: MULTI_DETAIL, anomalies: MULTI_ALL_ANOMALIES, total: MULTI_ALL_ANOMALIES.length });
      return;
    }
    const page = Number(req.query.page) || 1;
    multiPages.push(page);
    if (page === 3) {
      res.json({ data: MULTI_DETAIL, anomalies: [closableAnomaly(450)], total: MULTI_TOTAL });
      return;
    }
    res.json({ data: MULTI_DETAIL, anomalies: MULTI_PAGE_ANOMALIES, total: MULTI_TOTAL });
  });
  app.get('/api/testclaw/batches/501', (_req, res) => res.json({
    success: true,
    data: {
      actions: [{ id: 8001, anomaly_id: 450, action: 'download_logs', state: 'completed', note: '' }],
    },
  }));
  app.get('/api/testclaw/results/103/reviews', (_req, res) => res.json({ success: true, reviews: [] }));
  app.get('/api/testclaw/results/103/corrections', (_req, res) => res.json({ success: true, corrections: [] }));
  app.get('/api/testclaw/results/103/batches', (_req, res) => res.json({ success: true, batches: [] }));
  app.get('/api/testclaw/results/103/review-session', (_req, res) => res.json({ success: true, hasContext: false }));
  app.get('/api/testclaw/results/103', (req, res) => {
    if ('page' in req.query) detailRequests103 += 1;
    else fullRequests103 += 1;
    res.json({ data: DETAIL_REFRESH, anomalies: [state103.anomaly], total: 1 });
  });
  app.post('/api/testclaw/results/103/anomalies/bulk-close', (_req, res) => {
    state103.anomaly = {
      ...state103.anomaly,
      verdict: 'known_non_bug',
      verdict_label: '已知非BUG',
      item: { ...state103.anomaly.item, stage: 'closed', process_state: 'closed' },
    };
    res.json({ success: true, failed: [] });
  });
  app.get('/api/testclaw/actions', (_req, res) => res.json({ success: true, actions: [] }));
  app.get('/api/experience-library/ids', (_req, res) => res.json({ success: true, ids: [] }));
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

async function openDetail(page) {
  await page.goto(base + '/app.html?platform_product=hci#/testclaw-detail?id=101');
  await expect(page.locator('#page-testclaw-detail')).toBeVisible();
  await expect(page.locator('#tc-detail-groups table tbody tr')).toHaveCount(2);
}

test.describe('AI 运维详情页', () => {
  test('页头、信息卡、环境详情与异常表格可见', async ({ page }) => {
    await openDetail(page);
    await expect(page.locator('#page-testclaw-detail h1')).toHaveText('AI 运维详情');
    await expect(page.locator('#tc-detail-id')).toHaveText('ID: 101');
    await expect(page.locator('#tc-detail-env')).toHaveText('hci-test');
    await expect(page.locator('#tc-summary-total')).toHaveText('2');
    await expect(page.locator('#tc-detail-status')).toHaveText('已完成');
    await expect(page.locator('#tc-summary-confirm')).toHaveText('○ 待确认');
    await expect(page.locator('#tc-info-meta')).toContainText('192.0.2.41');
    await expect(page.locator('#tc-summary-legend')).toContainText('疑似BUG');
    const rows = page.locator('#tc-detail-groups table tbody tr');
    await expect(rows.nth(0)).toContainText('疑似BUG');
    await expect(rows.nth(0)).toContainText('产品问题');
    await expect(rows.nth(1)).toContainText('待确认');
    await page.locator('#tc-env-toggle').click();
    await expect(page.locator('#tc-env-context-panel')).toBeVisible();
    await expect(page.locator('#tc-env-context-panel')).toContainText('10.0.0.1');
    await expect(page.locator('#tc-env-toggle')).toHaveText('环境详情 ⌃');
  });

  test('行内详情按钮打开异常弹窗并可关闭', async ({ page }) => {
    await openDetail(page);
    await page.locator('#tc-detail-groups tbody tr').first().getByRole('button').click();
    const modal = page.locator('#tc-anomaly-detail-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('磁盘使用率过高');
    await modal.locator('.tc-anomaly-header .tc-modal-close').click();
    await expect(modal).toHaveCount(0);
  });

  test('刷新按钮重新加载详情，确认记录按钮提交 PATCH', async ({ page }) => {
    await openDetail(page);
    const before = detailRequests;
    await page.getByRole('button', { name: '刷新' }).click();
    await expect.poll(() => detailRequests).toBeGreaterThan(before);
    page.on('dialog', (dialog) => dialog.accept());
    let confirmCalled = false;
    await page.route('**/api/testclaw/results/101/confirm', async (route) => {
      confirmCalled = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    });
    await page.locator('#tc-confirm-btn').click();
    await expect.poll(() => confirmCalled).toBe(true);
  });

  test('SmartTable 就绪后渲染表格不卡在加载态', async ({ page }) => {
    multiPages = [];
    await page.goto(base + '/app.html?platform_product=hci#/testclaw-detail?id=102');
    await expect(page.locator('#page-testclaw-detail')).toBeVisible();
    await expect(page.locator('#tc-detail-groups table tbody tr')).toHaveCount(20);
    await expect(page.locator('#page-testclaw-detail .tc-table-state')).toHaveCount(0);
  });

  test('批量关闭表头全选只作用于当前页行', async ({ page }) => {
    multiPages = [];
    await page.goto(base + '/app.html?platform_product=hci#/testclaw-detail?id=102');
    await expect(page.locator('#tc-detail-groups table tbody tr')).toHaveCount(20);
    await expect(page.locator('#tc-btn-pending')).toContainText('逐条审核（1）');
    // 打开过逐条审核后 allAnomalies 被填入全量（25 行），仍只应选中当前页 20 行
    await page.locator('#tc-btn-pending').click();
    const pending = page.locator('#tc-pending-modal');
    await expect(pending).toBeVisible();
    await pending.locator('.tc-modal-close').click();
    await expect(pending).toHaveCount(0);
    await page.locator('#tc-btn-enter-bulk').click();
    const header = page.locator('#tc-detail-groups .st-checkbox-header');
    await expect(header).toBeVisible();
    await header.click();
    await expect(page.locator('#tc-btn-bulk-close')).toContainText('批量关闭（20）');
    await expect(page.locator('#tc-detail-groups tbody input.st-checkbox:checked')).toHaveCount(20);
    await header.click();
    await expect(page.locator('#tc-btn-bulk-close')).toContainText('批量关闭（0）');
  });

  test('批次历史定位调用 position 翻页并高亮目标行', async ({ page }) => {
    multiPages = [];
    positionCalls = [];
    await page.goto(base + '/app.html?platform_product=hci#/testclaw-detail?id=102');
    await expect(page.locator('#tc-detail-groups table tbody tr')).toHaveCount(20);
    await page.locator('.tc-batch-link').click();
    const history = page.locator('#tc-batch-history');
    await expect(history).toBeVisible();
    await page.locator('#tc-batch-row-501').getByRole('button', { name: '详情' }).click();
    const link = page.locator('#tc-batch-detail-501 .tc-anomaly-link');
    await expect(link).toBeVisible();
    await link.click();
    await expect(history).toHaveCount(0);
    await expect.poll(() => positionCalls.length).toBe(1);
    expect(positionCalls[0].aid).toBe('450');
    await expect.poll(() => multiPages.includes(3)).toBe(true);
    const target = page.locator('#tc-detail-groups tr[data-tc-anomaly-id="450"]');
    await expect(target).toBeVisible();
    await expect(target).toHaveClass(/tc-jump-highlight/, { timeout: 8000 });
  });

  test('审核标记已处理后异常弹窗随刷新链更新', async ({ page }) => {
    resetState103();
    await page.goto(base + '/app.html?platform_product=hci#/testclaw-detail?id=103');
    await expect(page.locator('#tc-detail-groups table tbody tr')).toHaveCount(1);
    await page.locator('#tc-detail-groups tbody tr').first().getByRole('button').click();
    const modal = page.locator('#tc-anomaly-detail-modal');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: /已处理/ }).click();
    await expect.poll(() => detailRequests103).toBeGreaterThanOrEqual(2);
    await expect.poll(() => fullRequests103).toBeGreaterThanOrEqual(1);
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('已闭环', { timeout: 8000 });
  });
});
