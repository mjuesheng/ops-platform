'use strict';

const { test, expect } = require('@playwright/test');

/**
 * SmartTable P1 迁移验证测试
 * 验证各页面导航正常，SmartTable 表格渲染正常
 * 通过侧栏导航切换页面
 */

const BASE = '/';

// 网络相关的错误不属于 SmartTable 代码问题
const NETWORK_ERROR_PATTERNS = [
  'favicon', 'DevTools', 'Redirect URL', 'net::ERR',
  '401', 'ipd', 'ERR_CONNECTION', 'Failed to fetch',
  'errcode', 'NetworkError', 'Load failed', 'Request failed',
  'Failed to load resource', 'Loading CSS', 'Loading module',
  'HttpError', 'BadRequest', 'Unauthorized', 'Forbidden',
  'service.worker', 'Workbox', 'Uncaught NetworkError',
  'Mixed Content', 'CORS', 'Cross-Origin',
  'Redirect', 'redirect', 'login', 'Login',
  'pipeline_id', 'timed_task',
  '500', '502', '503',
  'chrome-extension', 'moz-extension'
];

function isSmartTableError(errorText) {
  const isNetworkNoise = NETWORK_ERROR_PATTERNS.some(p => errorText.includes(p));
  if (isNetworkNoise) return false;
  const SMARTTABLE_KEYWORDS = ['SmartTable', 'smart-table', 'smartTable', 'renderTable', 'renderCell', 'columnKey'];
  return SMARTTABLE_KEYWORDS.some(k => errorText.includes(k));
}

function collectConsoleErrors(page) {
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', err => errors.push(`PAGE_ERROR: ${err.message}`));
  return errors;
}

test.describe('SmartTable P1 迁移验证', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE);
  });

  test('运维页 AI运维 巡检历史表格渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.click('.nav-item:has-text("运维")');
    await page.waitForTimeout(300);
    await expect(page.locator('#page-ops')).toBeVisible();

    // 默认 tab 是运维总览，切到 AI运维 后显示巡检历史表
    await page.click('.ops-tabs .tab-btn:has-text("AI运维")');
    const container = page.locator('#th-table-container');
    await expect(container).toBeVisible({ timeout: 10000 });

    const table = container.locator('table');
    await expect(table).toBeVisible();

    // 有数据行
    const rows = table.locator('tbody tr');
    const rowCount = await rows.count();
    expect(rowCount).toBeGreaterThan(0);

    // 列头正确
    const headers = table.locator('thead th');
    const headerTexts = await headers.allTextContents();
    expect(headerTexts.some(h => h.includes('集群IP'))).toBe(true);
    expect(headerTexts.some(h => h.includes('状态'))).toBe(true);

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });

  test('运维页 运维配置 环境列表表格渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.click('.nav-item:has-text("运维")');
    await page.waitForTimeout(300);
    await expect(page.locator('#page-ops')).toBeVisible();

    // 切到运维配置 tab
    await page.click('.ops-tabs .tab-btn:has-text("运维配置")');
    const container = page.locator('#ops-overview-data-view-container');
    await expect(container).toBeVisible({ timeout: 10000 });

    const table = container.locator('table');
    await expect(table).toBeVisible();

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });

  test('test-suite.js 失败用例表格渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.getByRole('link', { name: '流水线', exact: true }).click();
    await page.waitForTimeout(300);
    await expect(page.locator('#page-test-suite')).toBeVisible();

    await page.getByRole('button', { name: '执行分析', exact: true }).click();
    const container = page.locator('#test-suite-table-container');
    await expect(container).toBeVisible({ timeout: 10000 });

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });

  test('detail.js Owner表格渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.click('.nav-item:has-text("人员")');
    await page.waitForTimeout(300);
    // 人员页面的 page ID 是 page-personnel
    await expect(page.locator('#page-personnel')).toBeVisible();

    // SmartTable 容器或摘要存在
    const container = page.locator('#detail-owner-table-container');
    const summary = page.locator('#detail-owner-summary');
    const containerVisible = await container.isVisible().catch(() => false);
    const summaryVisible = await summary.isVisible().catch(() => false);
    expect(containerVisible || summaryVisible).toBe(true);

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });

  test('监控中心页面渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.click('.nav-item:has-text("监控")');
    await page.waitForTimeout(300);
    await expect(page.locator('#page-monitor')).toBeVisible();

    const tabContent = page.locator('#monitor-tab-content');
    await expect(tabContent).toBeVisible();

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });

  test('issues.js Issue页面渲染正常', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.click('.nav-item:has-text("问题")');
    await page.waitForTimeout(300);
    await expect(page.locator('#page-issues')).toBeVisible();

    // Issues 需要 GitLab Token 和选择仓库后才加载 SmartTable
    // 仅验证页面可见、仓库选择器存在（说明页面JS正常执行）
    const repoSelect = page.locator('#issues-repo-filter');
    await expect(repoSelect).toBeVisible({ timeout: 10000 });

    const jsErrors = errors.filter(isSmartTableError);
    expect(jsErrors.length).toBe(0);
  });
});
