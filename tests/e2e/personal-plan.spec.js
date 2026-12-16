'use strict';

const { test, expect } = require('@playwright/test');

/**
 * 个人月度计划 sheet E2E 测试
 * 验证 Task 8：单元格 OKR/版本拆分 UI 结构
 * 运行方式：先启动服务 systemctl start dfx-ops-console.service，再 npx playwright test tests/e2e/personal-plan.spec.js
 *
 * 依据 CLAUDE.md：验证页面加载、导航切换、按钮可点；数据从接口获取的不检查具体值（避免空数据导致误报）。
 */

test.describe('个人月度计划 sheet', () => {
  test.beforeEach(async ({ page }) => {
    // 直链到个人月度计划 sheet（hash 导航：#test-plan?sheet=personal）
    await page.goto('/#test-plan?sheet=personal');
    // 等待个人月度计划表格渲染
    await page.waitForSelector('#tp-personal-table', { timeout: 10000 });
    // 等待 tbody 渲染完成（含数据行或空状态行）
    await page.waitForSelector('#tp-pp-tbody', { timeout: 10000 });
  });

  test('sheet tab 切到「个人月度计划」并展示表格容器', async ({ page }) => {
    await expect(page.locator('#page-test-plan')).toBeVisible();
    await expect(page.locator('#tp-personal-table')).toBeVisible();
    await expect(page.locator('#tp-pp-tbody')).toBeVisible();
  });

  test('数据行单元格含 OKR 区、版本区两段结构', async ({ page }) => {
    // 跳过空状态行，定位实际的数据单元格（仅可见 cell，避免 col-hidden 干扰）
    const contentCells = page.locator('#tp-pp-tbody td.pp-content-cell:visible');
    const cellCount = await contentCells.count();

    // 数据可能为空（后端无数据），此时不应误报：仅在有数据行时校验结构
    if (cellCount === 0) {
      test.skip(true, '当前无个人月度计划数据，跳过单元格结构校验');
    }

    // 优先挑有版本事项的月份（避免当前月只有 OKR、无版本事项时误判）
    let target = contentCells.filter({ has: page.locator('.pp-cell-version') }).first();
    if ((await target.count()) === 0) {
      target = contentCells.first();
    }
    await expect(target.locator('.pp-cell-okr')).toBeVisible();
    // 版本区可能因当前数据为空而缺失，存在时再断言
    const versionCount = await target.locator('.pp-cell-version').count();
    if (versionCount > 0) {
      await expect(target.locator('.pp-cell-version')).toBeVisible();
    }
  });

  test('点击 OKR 区打开编辑器弹框', async ({ page }) => {
    const okrArea = page.locator('#tp-pp-tbody .pp-cell-okr:visible');
    const okrCount = await okrArea.count();
    if (okrCount === 0) {
      test.skip(true, '当前无可见 OKR 单元格可点击，跳过编辑器打开校验');
    }

    await okrArea.first().click();
    const modal = page.locator('#tp-personal-cell-editor-modal');
    await expect(modal).toBeVisible();
    await expect(modal.locator('#tp-pp-textarea')).toBeVisible();
  });

  test('点击版本区不打开任何编辑弹框', async ({ page }) => {
    const versionArea = page.locator('#tp-pp-tbody .pp-cell-version:visible');
    const versionCount = await versionArea.count();
    if (versionCount === 0) {
      test.skip(true, '当前无可见版本事项单元格可点击，跳过该用例');
    }

    // 先确认 modal 元素存在于 DOM（避免 not.toBeVisible() 在元素不存在时假性通过）
    await expect(page.locator('#tp-personal-cell-editor-modal')).toHaveCount(1);
    // 初始状态：modal 应隐藏
    await expect(page.locator('#tp-personal-cell-editor-modal')).not.toBeVisible();

    // 点击版本区
    await versionArea.first().click();
    // 仍应隐藏
    await expect(page.locator('#tp-personal-cell-editor-modal')).not.toBeVisible();
  });

  test('编辑器标题包含"编辑 OKR 事项"', async ({ page }) => {
    const okrArea = page.locator('#tp-pp-tbody .pp-cell-okr:visible');
    const okrCount = await okrArea.count();
    if (okrCount === 0) {
      test.skip(true, '当前无可见 OKR 单元格可点击，跳过编辑器标题校验');
    }

    await okrArea.first().click();
    await expect(page.locator('#tp-pp-editor-title')).toContainText('编辑 OKR 事项');
  });
});
