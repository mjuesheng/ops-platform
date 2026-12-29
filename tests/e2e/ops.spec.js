'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

/**
 * 运维页面 E2E 测试
 * 自包含 fixture：静态托管 Web_UI + 桩接口，不依赖外部服务。
 */

let server;
let base;

test.beforeAll(async () => {
  const app = express();
  const ui = path.resolve(__dirname, '../../Web_UI');
  app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
  app.get('/api/platform-products', (_req, res) => res.json({ items: [{ code: 'hci', label: 'HCI' }] }));
  app.get('/api/ops/environments', (_req, res) => res.json({ data: [] }));
  app.get('/api/environments', (_req, res) => res.json([]));
  app.get('/api/ops/overview-stats', (_req, res) => res.json({ ranges: [], summary: {}, failTops: [], recentEvents: [], maintainerCoverage: [], uninspectedEnvs: [], problemEnvs: [], unconfirmedEnvs: [] }));
  app.get('/api/testclaw/env-crons', (_req, res) => res.json({ success: true, defaultCron: '0 3 * * *', data: [] }));
  app.get('/api/testclaw/env-stats', (_req, res) => res.json({ success: true, data: [] }));
  app.get('/api/testclaw/results/filter-options', (_req, res) => res.json({ success: true, data: {}, product_by_ip: {} }));
  app.get('/api/testclaw/results', (_req, res) => res.json({ success: true, data: [], total: 0 }));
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

test.describe('运维页面', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(base + '/app.html?platform_product=hci#/ops');
    await expect(page.locator('#page-ops')).toBeVisible();
  });

  test('页面标题可见', async ({ page }) => {
    await expect(page.locator('#page-ops h1')).toBeVisible();
  });

  test('页面容器可见', async ({ page }) => {
    await expect(page.locator('#page-ops')).toBeVisible();
  });

  test('按钮组可见（采集记录、批量操作、刷新）', async ({ page }) => {
    const btns = page.locator('#page-ops .ops-btn-group button');
    await expect(btns.first()).toBeVisible();
    for (const name of ['采集记录', '批量操作', '刷新']) {
      await expect(page.locator('#page-ops').getByRole('button', { name })).toBeVisible();
    }
  });

  test('刷新按钮可点击不报错', async ({ page }) => {
    await page.locator('#page-ops').getByRole('button', { name: '刷新' }).click();
    await page.waitForTimeout(300);
    await expect(page.locator('#page-ops')).toBeVisible();
  });
});
