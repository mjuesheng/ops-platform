'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let origin;
test.beforeAll(async () => {
  const app = express();
  const ui = path.resolve(__dirname, '../../Web_UI');
  app.get('/api/auth/userinfo', (_req, res) => res.json({
    success: true, data: { username: 'test', userid: '99999', name: '99999' },
  }));
  app.use('/api', (_req, res) => res.json({ success: true, items: [], data: [] }));
  app.use(express.static(ui));
  app.get('/', (_req, res) => res.sendFile(path.join(ui, 'app.html')));
  server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

const card = {
  knowledge_id: 'HCI-1001',
  product_id: 'hci',
  module_id: 'storage',
  module_title: '存储',
  module_path: [{ id: 'root', name_cn: '基础' }, { id: 'storage', name_cn: '存储管理' }],
  level: 2,
  content_status: 'filled',
  card_role: '核心',
  kind: 'configuration',
  title: '存储池配置要点',
  status: 'published',
  source_role: '官方',
  normative_basis: true,
  approved_by: '张三',
  approved_at: '2026-11-24T08:00:00Z',
  source_id: 'hci-7.0.3-admin.pdf',
  source_count: 3,
  source_statements: ['存储池创建时需要选择对应的故障域。'],
  source_refs: [{ locator: 'p.12', source_id: 'hci-7.0.3-admin.pdf', document_version: '7.0.3' }],
  derived_claims: ['先校验故障域再创建存储池。'],
  knowledge_gaps: ['未覆盖双活部署模式。'],
  scope: { version_selector: { versions: ['7.0.3'] }, editions: ['标准版'] },
};
const card2 = {
  knowledge_id: 'SCP-2001',
  product_id: 'scp',
  module_id: 'net',
  module_title: '网络',
  level: 1,
  content_status: 'empty',
  kind: 'behavior',
  title: '网络健康检查机制',
  status: 'published',
  source_id: 'scp-ops.md',
  source_count: 1,
};

test('产品知识库：列表、搜索、筛选、排序、列设置、翻页与详情抽屉', async ({ page }) => {
  const cardRequests = [];
  let overviewCalls = 0;
  await page.route('**/api/testclaw/experience-library/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/files')) return route.fulfill({ json: { success: true, branch: 'main', head: 'abcdef9876', files: [] } });
    if (url.pathname.endsWith('/stats')) return route.fulfill({ json: { success: true, total: 0, category: {} } });
    if (url.pathname.endsWith('/commits')) return route.fulfill({ json: { success: true, commits: [] } });
    return route.fulfill({ json: { success: true, content: '' } });
  });
  await page.route('**/api/testclaw/product-library/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/overview')) {
      overviewCalls += 1;
      return route.fulfill({
        json: {
          success: true, revision: 'r2026.12', card_count: 60, built_at: '2026-11-24T08:00:00Z',
          products: [{ value: 'hci', count: 1 }, { value: 'scp', count: 1 }],
          modules: [{ value: 'root', label: '基础', level: 1, count: 0, total_count: 2 }],
          kinds: [{ value: 'configuration', count: 1 }, { value: 'behavior', count: 1 }],
          stale: false,
        },
      });
    }
    if (url.pathname.endsWith('/cards')) {
      cardRequests.push(url.search);
      const pageNo = Number(url.searchParams.get('page') || '1');
      const rows = pageNo === 1
        ? [card, card2, ...Array.from({ length: 48 }, (_, i) => ({
          ...card2, knowledge_id: `HCI-${2000 + i}`, title: `填充卡片 ${i + 1}`, product_id: 'hci', kind: 'configuration',
        }))]
        : Array.from({ length: 10 }, (_, i) => ({
          ...card2, knowledge_id: `HCI-${3000 + i}`, title: i === 0 ? '第二页卡片' : `第二页填充 ${i + 1}`,
        }));
      return route.fulfill({
        json: {
          success: true, revision: 'r2026.12', total: 60, page: pageNo, limit: 50,
          data: rows, stale: false,
        },
      });
    }
    if (url.pathname.includes('/cards/')) {
      return route.fulfill({
        json: {
          success: true, revision: 'r2026.12',
          card: { ...card, scope: { ...card.scope, deployment_modes: ['单节点'] } },
          stale: false,
        },
      });
    }
    return route.fulfill({ json: { success: true } });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/#/experience-library');
  const kb = page.locator('#page-experience-library');
  await kb.getByRole('button', { name: '产品知识库', exact: true }).click();
  await expect(page.locator('#kb-tab-product')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pl-head')).toContainText('r2026.12 · 60 张卡');
  const titleBtn = page.locator('#kb-panel-product .kb-card-title', { hasText: '存储池配置要点' });
  await expect(titleBtn).toBeVisible();
  await expect(page.locator('#kb-panel-product .pl-pill-hci').first()).toHaveText('HCI');
  await expect(page.locator('#kb-panel-product .pl-pending').first()).toHaveText('待补充');
  await expect(page.locator('#kb-panel-product .n-data-table__pagination')).toContainText('第 1–50 条，共 60 条');
  expect(cardRequests[0]).toContain('page=1&limit=50');

  // 表格内容居中：表头、单元格居中；标题按钮盒中心与单元格内容中心对齐
  const productTh0 = page.locator('#kb-panel-product .n-data-table th', { hasText: '产品' });
  await expect(productTh0).toHaveCSS('text-align', 'center');
  const firstRow = page.locator('#kb-panel-product .n-data-table tbody tr').first();
  await expect(firstRow.locator('td').first()).toHaveCSS('text-align', 'center');
  const titleCentering = await page.evaluate(() => {
    return [...document.querySelectorAll('#kb-panel-product .kb-card-title')].map((btn) => {
      const td = btn.closest('td');
      const tdRect = td.getBoundingClientRect();
      const cs = getComputedStyle(td);
      const contentLeft = tdRect.left + parseFloat(cs.paddingLeft);
      const contentRight = tdRect.right - parseFloat(cs.paddingRight);
      const r = btn.getBoundingClientRect();
      return {
        display: getComputedStyle(btn).display,
        offset: Math.round(((r.left + r.width / 2) - (contentLeft + contentRight) / 2) * 10) / 10,
      };
    });
  });
  expect(titleCentering.length).toBeGreaterThan(0);
  for (const item of titleCentering) {
    expect(item.display).toBe('inline-block');
    expect(Math.abs(item.offset)).toBeLessThanOrEqual(1);
  }

  // 搜索框聚焦效果与输入框一致：青色边框 + 3px 柔光，不叠加内层 outline
  const search = page.locator('#kb-panel-product .pl-search-wrap input');
  await search.focus();
  await expect.poll(() => page.evaluate(() => {
    const nativeInput = document.querySelector('#kb-panel-product .pl-search-wrap input');
    const wrap = nativeInput?.closest('.n-input');
    const state = wrap?.querySelector('.n-input__state-border');
    return {
      borderColor: state ? getComputedStyle(state).borderColor : '',
      boxShadow: state ? getComputedStyle(state).boxShadow : '',
      nativeOutlineStyle: nativeInput ? getComputedStyle(nativeInput).outlineStyle : '',
      height: wrap ? getComputedStyle(wrap).height : '',
    };
  })).toEqual({
    borderColor: 'rgb(112, 180, 239)',
    boxShadow: 'rgba(0, 212, 255, 0.15) 0px 0px 0px 3px',
    nativeOutlineStyle: 'none',
    height: '34px',
  });

  // 搜索：回车立即提交，带 search 参数并回到第 1 页
  await search.fill('存储');
  await search.press('Enter');
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain('search=' + encodeURIComponent('存储'));
  expect(cardRequests[cardRequests.length - 1]).toContain('page=1');

  // 产品列没有排序/筛选；模块/种类列没有排序但保留筛选
  const productTh = page.locator('#kb-panel-product .n-data-table th', { hasText: '产品' });
  await expect(productTh.locator('.n-data-table-sorter')).toHaveCount(0);
  await expect(productTh.locator('.n-data-table-filter')).toHaveCount(0);
  const moduleTh = page.locator('#kb-panel-product .n-data-table th', { hasText: '模块' });
  await expect(moduleTh.locator('.n-data-table-sorter')).toHaveCount(0);
  await expect(moduleTh.locator('.n-data-table-filter')).toHaveCount(1);
  const kindTh = page.locator('#kb-panel-product .n-data-table th', { hasText: '种类' });
  await expect(kindTh.locator('.n-data-table-sorter')).toHaveCount(0);
  await expect(kindTh.locator('.n-data-table-filter')).toHaveCount(1);

  // 列筛选：种类 配置（1）→ filters JSON + chip；点 chip 的 × 移除筛选
  await kindTh.locator('.n-data-table-filter').click();
  const popover = page.locator('.n-popover:visible', { hasText: '配置（1）' });
  await popover.locator('.n-checkbox', { hasText: '配置（1）' }).click();
  await popover.getByRole('button', { name: /确认|Confirm/i }).click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain(
    'filters=' + encodeURIComponent(JSON.stringify({ kind: ['configuration'] })),
  );
  const chip = page.locator('.pl-filter-chips .n-tag');
  await expect(chip).toContainText('种类：配置（1）');
  await chip.locator('.n-tag__close').click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).not.toContain('filters=');
  await expect(page.locator('.pl-filter-chips')).toHaveCount(0);

  // 排序：点标题列头 asc -> desc
  const titleTh = page.locator('#kb-panel-product .n-data-table th', { hasText: '标题' });
  await titleTh.locator('.n-data-table-sorter').click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain('sort=title&order=asc');
  await titleTh.locator('.n-data-table-sorter').click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain('sort=title&order=desc');

  // 列设置：隐藏「来源」列后表头消失
  await page.locator('#kb-panel-product').getByRole('button', { name: '列设置' }).click();
  const picker = page.locator('.n-popover:visible', { hasText: '选择显示列' });
  await picker.locator('.n-checkbox', { hasText: '来源' }).click();
  await expect(page.locator('#kb-panel-product .n-data-table th', { hasText: '来源' })).toHaveCount(0);
  const visible = await page.evaluate(() => JSON.parse(localStorage.getItem('product_library_columns') || '{}').visible);
  expect(visible).not.toContain('source');
  await picker.locator('.n-checkbox', { hasText: '来源' }).click();
  await expect(page.locator('#kb-panel-product .n-data-table th', { hasText: '来源' })).toHaveCount(1);

  // 翻页：第 2 页由服务端返回新数据
  await page.locator('#kb-panel-product .n-data-table__pagination .n-pagination-item', { hasText: /^2$/ }).click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain('page=2');
  await expect(page.locator('#kb-panel-product .kb-card-title', { hasText: '第二页卡片' })).toBeVisible();

  // 清除筛选：清空搜索/筛选/排序，回到第 1 页
  await page.locator('#kb-panel-product').getByRole('button', { name: /清除筛选/ }).click();
  await expect.poll(() => cardRequests[cardRequests.length - 1]).toContain('page=1');
  expect(cardRequests[cardRequests.length - 1]).not.toContain('search=');
  await expect(search).toHaveValue('');

  // 详情抽屉：字段、Esc 关闭、焦点归还标题按钮
  const firstTitle = page.locator('#kb-panel-product .kb-card-title').first();
  await firstTitle.press('Enter');
  const drawer = page.locator('#pl-drawer');
  await expect(drawer).toBeVisible();
  await expect(page.locator('#pl-d-title')).toHaveText('存储池配置要点');
  await expect(page.locator('#pl-d-body')).toContainText('基础 / 存储管理');
  await expect(page.locator('#pl-d-body')).toContainText('存储池创建时需要选择对应的故障域。');
  await expect(page.locator('#pl-d-body')).toContainText('未覆盖双活部署模式。');
  await expect(page.locator('#pl-d-body')).toContainText('部署模式 单节点');
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(firstTitle).toBeFocused();

  // 再次打开后用抽屉「关闭」按钮关闭并归还焦点
  await firstTitle.click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(firstTitle).toBeFocused();

  // 页头刷新：产品标签下重新拉取 overview + 列表
  const before = overviewCalls;
  await kb.getByRole('button', { name: '刷新', exact: true }).click();
  await expect.poll(() => overviewCalls).toBe(before + 1);

  // 抽屉打开状态下切换标签（等价于页面脚本/导航调用 switchKbTab）：抽屉自动关闭、产品面板隐藏
  await firstTitle.click();
  await expect(drawer).toBeVisible();
  await page.evaluate(() => { window.switchKbTab('experience'); });
  await expect(page.locator('#kb-panel-experience')).toBeVisible();
  await expect(page.locator('#kb-panel-product')).toBeHidden();
  await expect(drawer).toBeHidden();
});
