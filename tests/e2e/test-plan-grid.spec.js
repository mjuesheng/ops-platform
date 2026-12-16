'use strict';

const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');

let server;
let origin;
const saved = { grid: null };
const puts = [];
let holdPut = false;
let releasePut = null;

const DEFAULT_GRID = {
  version: 1,
  columns: [
    { label: '专项', width: 96 }, { label: '目标', width: 180 }, { label: '事项', width: 150 },
    { label: '具体事项', width: 280 }, { label: '当前阶段', width: 110 }, { label: '预计完成时间', width: 130 },
    { label: '进度说明', width: 280 }, { label: '优先级', width: 90 }, { label: '责任人', width: 120 },
    { label: '备注', width: 180 },
  ],
  rowCount: 6,
  cells: {},
  merges: [],
};

test.beforeAll(async () => {
  saved.grid = null;
  puts.length = 0;
  holdPut = false;
  releasePut = null;
  const app = express();
  app.use(express.json());
  const ui = path.resolve(__dirname, '../../Web_UI');
  app.get('/api/auth/userinfo', (_req, res) => res.json({
    success: true, data: { username: 'test', userid: '99999', name: '99999' },
  }));
  app.get('/api/test-plan/grid', (_req, res) => res.json({
    success: true, year: 2026, grid: saved.grid, corrupt: false,
    updated_at: saved.grid ? '2026-12-16T10:00:00.000Z' : null,
  }));
  app.put('/api/test-plan/grid', async (req, res) => {
    if (holdPut) await new Promise((resolve) => { releasePut = resolve; });
    puts.push(req.body);
    saved.grid = req.body.grid;
    res.json({ success: true, year: req.body.year, updated_at: '2026-12-16T11:00:00.000Z', grid: saved.grid });
  });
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

function cell(page, r, c) {
  return page.locator(`td[data-r="${r}"][data-c="${c}"]`);
}

test('DFX计划：只保留整体表格，选中效果与保存反馈、合并拆分、行列操作、撤销重做与刷新', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/#/test-plan');

  const sheet = page.locator('#page-test-plan');
  await expect(sheet.getByRole('heading', { name: 'DFX计划', exact: true })).toBeVisible();
  // 旧页签与旧容器已移除
  await expect(page.locator('#tp-tab-dfx, #tp-tab-personal, #tp-tab-weekly, #tp-tab-grid')).toHaveCount(0);
  await expect(page.locator('#test-plan-content')).toHaveCount(0);
  const grid = page.locator('[data-testid="test-plan-grid"]');
  await expect(grid).toBeVisible();
  await expect(grid.locator('thead th')).toHaveText([
    '专项', '目标', '事项', '具体事项', '当前阶段', '预计完成时间', '进度说明', '优先级', '责任人', '备注',
  ]);
  await expect(grid.locator('tbody tr')).toHaveCount(6);
  await expect(grid).toContainText('6 行 × 10 列');

  // 选中效果：默认选中 R1C1，选中格与未选中格底色/描边不同，列头同步高亮
  const initialSelected = await cell(page, 0, 0).evaluate((el) => {
    const style = getComputedStyle(el);
    return { cls: el.className, bg: style.backgroundColor, shadow: style.boxShadow };
  });
  const initialUnselected = await cell(page, 0, 1).evaluate((el) => {
    const style = getComputedStyle(el);
    return { cls: el.className, bg: style.backgroundColor, shadow: style.boxShadow };
  });
  expect(initialSelected.cls).toContain('is-selected');
  expect(initialUnselected.cls).not.toContain('is-selected');
  expect(initialSelected.bg).not.toBe(initialUnselected.bg);
  expect(initialSelected.shadow).not.toBe('none');
  expect(initialUnselected.shadow).toBe('none');
  const th0 = grid.locator('thead th').nth(0);
  const th1 = grid.locator('thead th').nth(1);
  await expect(th0).toHaveClass(/is-col-selected/);
  await expect(th1).not.toHaveClass(/is-col-selected/);
  const thSelectedBg = await th0.evaluate((el) => getComputedStyle(el).backgroundColor);
  const thNormalBg = await th1.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(thSelectedBg).not.toBe(thNormalBg);

  // 1) 编辑单元格：双击、输入、回车提交
  await cell(page, 0, 0).dblclick();
  const editor = grid.locator('textarea.tp-grid-editor');
  await expect(editor).toBeVisible();
  await editor.fill('性能专项');
  await editor.press('Enter');
  await expect(editor).toHaveCount(0);
  await expect(cell(page, 0, 0)).toHaveText('性能专项');
  await expect(grid.getByTestId('dirty-tag')).toBeVisible();

  // 1b) 编辑中点击其它单元格：先提交已输入内容，不丢字
  await cell(page, 5, 4).dblclick();
  await expect(grid.locator('textarea.tp-grid-editor')).toBeVisible();
  await grid.locator('textarea.tp-grid-editor').fill('点走保存');
  await cell(page, 5, 5).click();
  await expect(grid.locator('textarea.tp-grid-editor')).toHaveCount(0);
  await expect(cell(page, 5, 4)).toHaveText('点走保存');
  await expect(cell(page, 5, 5)).toHaveClass(/is-selected/);

  // 1c) 编辑中双击其它单元格：旧内容先提交，新编辑器打开
  await cell(page, 4, 4).dblclick();
  await expect(grid.locator('textarea.tp-grid-editor')).toBeVisible();
  await grid.locator('textarea.tp-grid-editor').fill('双击切换');
  await cell(page, 5, 5).dblclick();
  await expect(cell(page, 4, 4)).toHaveText('双击切换');
  await expect(cell(page, 5, 5)).toHaveClass(/is-editing/);
  await grid.locator('textarea.tp-grid-editor').fill('');
  await grid.locator('textarea.tp-grid-editor').press('Escape');
  await expect(cell(page, 5, 5)).toHaveText('');

  // 2) 框选 R1C1–R2C2 并合并：保留左上角内容
  await cell(page, 0, 0).click();
  await cell(page, 1, 1).click({ modifiers: ['Shift'] });
  await expect(grid).toContainText('选区 R1C1–R2C2');
  await grid.locator('[data-action="merge"]').click();
  const merged = cell(page, 0, 0);
  await expect(merged).toHaveAttribute('rowspan', '2');
  await expect(merged).toHaveAttribute('colspan', '2');
  await expect(merged).toHaveText('性能专项');
  await expect(cell(page, 0, 1)).toHaveCount(0);
  await expect(cell(page, 1, 1)).toHaveCount(0);
  // 单击合并单元格：选中整个合并区域并高亮对应列头
  await merged.click();
  await expect(grid).toContainText('选区 R1C1–R2C2');
  await expect(merged).toHaveClass(/is-selected/);
  await expect(grid.locator('thead th').nth(0)).toHaveClass(/is-col-selected/);
  await expect(grid.locator('thead th').nth(1)).toHaveClass(/is-col-selected/);
  await expect(grid.locator('thead th').nth(2)).not.toHaveClass(/is-col-selected/);
  // 合并后的单元格再次双击编辑仍可改内容
  await merged.dblclick();
  await grid.locator('textarea.tp-grid-editor').fill('性能专项-改');
  await grid.locator('textarea.tp-grid-editor').press('Enter');
  await expect(cell(page, 0, 0)).toHaveText('性能专项-改');
  // 拆分
  await cell(page, 0, 0).click();
  await grid.locator('[data-action="split"]').click();
  await expect(cell(page, 0, 0)).not.toHaveAttribute('rowspan', /.*/);
  await expect(cell(page, 0, 0)).not.toHaveAttribute('colspan', /.*/);
  await expect(cell(page, 0, 0)).toHaveText('性能专项-改');
  await expect(cell(page, 0, 1)).toHaveCount(1);
  await expect(cell(page, 1, 1)).toHaveCount(1);

  // 3) 插入/删除行列
  await cell(page, 1, 1).click();
  await grid.locator('[data-action="insert-row-below"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(7);
  await grid.locator('[data-action="delete-row"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(6);
  await grid.locator('[data-action="insert-col-right"]').click();
  await expect(grid.locator('thead th')).toHaveCount(11);
  await grid.locator('[data-action="delete-col"]').click();
  await expect(grid.locator('thead th')).toHaveCount(10);

  // 4) 合并跨越插入行：在合并区域内插入行会扩展合并，撤销恢复
  await cell(page, 2, 2).click();
  await cell(page, 3, 3).click({ modifiers: ['Shift'] });
  await grid.locator('[data-action="merge"]').click();
  await expect(cell(page, 2, 2)).toHaveAttribute('rowspan', '2');
  await expect(cell(page, 2, 2)).toHaveAttribute('colspan', '2');
  await cell(page, 2, 2).click();
  await grid.locator('[data-action="insert-row-above"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(7);
  // 合并区域原在 2..3 行，插入点 2 位于其上方 → 整体下移到 3..4
  await expect(cell(page, 3, 2)).toHaveAttribute('rowspan', '2');
  await grid.locator('[data-action="undo"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(6);
  await expect(cell(page, 2, 2)).toHaveAttribute('rowspan', '2');
  await grid.locator('[data-action="redo"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(7);
  await grid.locator('[data-action="undo"]').click();
  await expect(grid.locator('tbody tr')).toHaveCount(6);

  // 5) 保存：按钮显示保存中→保存成功提示+已保存标记；PUT 载荷包含合并与内容
  holdPut = true;
  await grid.locator('[data-action="save"]').click();
  await expect(grid.locator('[data-action="save"]')).toContainText('保存中');
  await expect.poll(() => Boolean(releasePut)).toBe(true);
  holdPut = false;
  releasePut();
  releasePut = null;
  await expect(page.getByText('保存成功', { exact: true })).toBeVisible();
  await expect(grid.locator('[data-action="save"]')).toHaveText('保存');
  await expect(grid.getByTestId('saved-tag')).toBeVisible();
  await expect(grid.getByTestId('dirty-tag')).toHaveCount(0);
  expect(puts.length).toBe(1);
  expect(puts[0].year).toBe(2026);
  expect(puts[0].grid.cells['0:0']).toBe('性能专项-改');
  expect(puts[0].grid.merges).toContainEqual({ r1: 2, c1: 2, r2: 3, c2: 3 });

  // 6) 重新加载页面：从已保存文档恢复合并与内容
  await page.reload();
  await expect(grid.locator('thead th')).toHaveCount(10);
  await expect(cell(page, 0, 0)).toHaveText('性能专项-改');
  await expect(cell(page, 2, 2)).toHaveAttribute('rowspan', '2');
  await expect(cell(page, 2, 2)).toHaveAttribute('colspan', '2');
  await expect(grid.getByTestId('saved-tag')).toContainText('已保存');

  // 7) 有未保存修改时点页面「刷新」先确认：取消保留，确认后重新加载
  await cell(page, 0, 1).dblclick();
  await grid.locator('textarea.tp-grid-editor').fill('未保存');
  await grid.locator('textarea.tp-grid-editor').press('Enter');
  await expect(grid.getByTestId('dirty-tag')).toBeVisible();

  const refreshButton = page.getByRole('button', { name: '刷新', exact: true });
  await expect(refreshButton).toBeVisible();
  let dialogType = '';
  page.once('dialog', (dialog) => {
    dialogType = dialog.type();
    dialog.dismiss();
  });
  await refreshButton.click();
  await page.waitForTimeout(300);
  expect(dialogType).toBe('confirm');
  await expect(cell(page, 0, 1)).toHaveText('未保存');
  await expect(grid.getByTestId('dirty-tag')).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await refreshButton.click();
  await expect(cell(page, 0, 1)).toHaveText('');
  await expect(grid.getByTestId('dirty-tag')).toHaveCount(0);
  await expect(cell(page, 0, 0)).toHaveText('性能专项-改');
});

test('DFX计划：窄屏下滚动容器不撑破页面，横向滚动可操作', async ({ page }) => {
  saved.grid = null;
  await page.setViewportSize({ width: 650, height: 800 });
  await page.goto(origin + '/#/test-plan');
  const grid = page.locator('[data-testid="test-plan-grid"]');
  await expect(grid).toBeVisible();
  const wrap = grid.locator('.tp-grid-scroll');
  await expect(wrap).toBeVisible();
  const metrics = await wrap.evaluate((el) => ({
    clientW: el.clientWidth,
    scrollW: el.scrollWidth,
    bodyW: document.body.scrollWidth,
    winW: window.innerWidth,
  }));
  expect(metrics.scrollW).toBeGreaterThan(metrics.clientW);
  expect(metrics.bodyW).toBeLessThanOrEqual(metrics.winW + 1);
  // 横向滚动后仍可编辑最右侧单元格
  await cell(page, 0, 9).scrollIntoViewIfNeeded();
  await cell(page, 0, 9).dblclick();
  await grid.locator('textarea.tp-grid-editor').fill('备注内容');
  await grid.locator('textarea.tp-grid-editor').press('Enter');
  await expect(cell(page, 0, 9)).toHaveText('备注内容');
});
