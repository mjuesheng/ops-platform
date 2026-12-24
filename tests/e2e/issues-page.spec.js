'use strict';
const { test, expect } = require('@playwright/test');
const express = require('express');
const path = require('node:path');
const products = require('../../Service/api_server/modules/platform-products');

const ui = path.resolve(__dirname, '../../Web_UI');
let server;
let base;
let teamIssueRequests = 0;
let detailRequests = 0;

/** 输入控件边框的计算颜色不透明度（0 表示边框不可见，暗色主题下 naive-ui 默认透明） */
async function inputBorderAlpha(page, selector) {
  return page.locator(selector).first().evaluate((el) => {
    const color = getComputedStyle(el).borderTopColor || '';
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (!match) return null;
    const parts = match[1].split(',').map((value) => value.trim());
    return parts.length === 4 ? Number(parts[3]) : 1;
  });
}

const issues = [
  {
    id: 1, iid: 101, title: '集群升级后节点状态异常', state: 'opened',
    author: 'zhangsan', author_name: '张三',
    created_at: '2026-12-22T03:00:00.000Z', web_url: 'https://gitlab.example.com/hci/issues/101',
    labels: ['集群升级'], repo_name: 'HCI-issue', repo_project: 'HCI/hci-issue',
    description: '# 集群升级后节点状态异常\n\n**复现步骤**：\n\n- 升级主控节点\n- 查看 [升级文档](https://gitlab.example.com/docs)\n\n| 节点 | 状态 |\n| --- | --- |\n| node1 | NotReady |',
  },
  {
    id: 2, iid: 102, title: '主控服务重启失败', state: 'opened',
    author: 'zhangsan', author_name: '张三',
    created_at: '2026-12-16T03:00:00.000Z', web_url: 'https://gitlab.example.com/hci/issues/102',
    labels: ['主控'], repo_name: 'HCI-issue', repo_project: 'HCI/hci-issue',
  },
  {
    id: 3, iid: 103, title: 'SCP 扩容流程卡住', state: 'opened',
    author: 'lisi', author_name: '李四',
    created_at: '2026-12-15T06:00:00.000Z', web_url: 'https://gitlab.example.com/scp/issues/103',
    labels: ['扩容'], repo_name: 'SCP-issue', repo_project: 'SCP/scp-issue',
  },
  {
    id: 4, iid: 104, title: '升级包校验失败', state: 'closed',
    author: 'wangwu', author_name: '王五',
    created_at: '2026-12-08T06:00:00.000Z', web_url: 'https://gitlab.example.com/hci/issues/104',
    labels: ['升级'], repo_name: 'HCI-issue', repo_project: 'HCI/hci-issue',
  },
];
const settings = {
  success: true,
  canEdit: true,
  members: [
    { code: '19112', name: '张三', gitlab_username: 'zhangsan' },
    { code: '19113', name: '李四', gitlab_username: 'lisi' },
    { code: '19114', name: '王五', gitlab_username: 'wangwu' },
  ],
  repos: [
    { name: 'HCI-issue', project: 'https://gitlab.example.com/hci/hci-issue', description: 'HCI&SCP 问题仓' },
    { name: 'SCP-issue', project: 'https://gitlab.example.com/scp/scp-issue', description: 'SCP 问题仓' },
  ],
  responsibility: [
    {
      l1: 'VT团队', l2: '平台团队', owner: '张三19112',
      repo: 'https://gitlab.example.com/hci/hci-issue', tags: ['集群升级', '主控'],
    },
  ],
};
const syncConfig = {
  interval_minutes: 60,
  last_sync_at: '2026-12-23T06:00:00.000Z',
  last_sync_status: 'success',
  last_sync_count: 4,
  last_sync_msg: '同步 2 个仓库，共 4 条 issue',
};

test.beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', products.scope);
  app.get('/api/platform-products', (_req, res) => res.json({ items: products.catalog() }));
  app.get('/api/auth/userinfo', (_req, res) => res.json({ success: true, data: { name: 'qa' } }));
  app.get('/api/team/issues', (_req, res) => {
    teamIssueRequests += 1;
    // 模拟 lean=1 列表：不带 description，展开行再走 detail 接口
    const lean = issues.map((item) => {
      const copy = { ...item };
      delete copy.description;
      return copy;
    });
    res.json({ data: lean, source: 'db', count: lean.length });
  });
  app.get('/api/team/issues/detail', (req, res) => {
    detailRequests += 1;
    const found = issues.find(
      (item) => item.repo_name === req.query.repo_name && String(item.iid) === String(req.query.iid),
    );
    if (!found) return res.status(404).json({ error: '问题不存在' });
    return res.json({ success: true, description: found.description || '' });
  });
  app.get('/api/team/settings', (_req, res) => res.json(settings));
  app.get('/api/issues/sync-config', (_req, res) => res.json({ data: syncConfig }));
  app.get('/api/gitlab/config', (_req, res) => res.json({
    base_url: 'https://gitlab.example.com',
    project: 'HCI/hci-issue',
    assignee: '',
    labels: '集群升级',
    issue_repos: settings.repos,
  }));
  app.post('/api/team/issues/sync', (_req, res) => res.json({
    success: true, total: 4, teamCount: 4, upsertCount: 4, repos: 2, data: issues,
  }));
  app.get('/api/envs', (_req, res) => res.json({ success: true, data: [] }));
  app.use('/api', (_req, res) => res.json({ success: true, data: [], items: [] }));
  app.use(express.static(ui));
  app.get('/', (_req, res) => res.sendFile(path.join(ui, 'app.html')));
  server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });

test('问题管理页（HCI&SCP）：趋势优先的概览、页签与弹窗可用', async ({ page }) => {
  await page.goto(base + '/app.html?platform_product=hci#/issues');
  await expect(page.locator('#page-issues')).toBeVisible();
  await expect(page.getByRole('heading', { name: '问题管理', exact: true })).toBeVisible();
  await expect(page.locator('.issues-trend-card')).toBeVisible();
  await expect(page.locator('.issues-trend-card')).toContainText('人员周提交趋势');
  // 时间范围为单个日期区间选择器（对齐监控中心），常用档位作为日历面板内快捷选项
  await expect(page.locator('.issues-trend-card .issues-trend-date')).toHaveCount(1);
  await page.locator('.issues-trend-card .issues-trend-date input').first().click();
  const rangePanel = page.locator('.n-date-panel--daterange');
  await expect(rangePanel).toBeVisible();
  const rangeShortcuts = rangePanel.locator('.n-date-panel-actions__prefix');
  await expect(rangeShortcuts.getByRole('button', { name: '最近 1 周', exact: true })).toBeVisible();
  await expect(rangeShortcuts.getByRole('button', { name: '最近 2 周', exact: true })).toBeVisible();
  await expect(rangeShortcuts.getByRole('button', { name: '最近 1 个月', exact: true })).toBeVisible();
  await expect(rangeShortcuts.getByRole('button', { name: '最近 3 个月', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/issues-trend-range-panel.png' });
  await rangeShortcuts.getByRole('button', { name: '最近 2 周', exact: true }).click();
  await expect(rangePanel).toBeHidden();
  await expect(page.locator('.issues-trend-title-sub')).toContainText('2 个自然周');
  // 人员周提交趋势在概览中第一块（位于统计卡片之前）
  const order = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll('#page-issues .issues-overview-block')];
    return blocks.map((b) => (b.querySelector('.issues-trend-card') ? 'trend' : 'other'));
  });
  expect(order[0]).toBe('trend');
  // 顶部工具按钮
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '问题管理设置', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '同步 GitLab', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '提交 Issue', exact: true })).toBeVisible();
  // 问题管理设置弹窗
  await page.getByRole('button', { name: '问题管理设置', exact: true }).click();
  const settingsDialog = page.locator('#issue-settings-modal');
  await expect(settingsDialog).toBeVisible();
  // 弹窗内的输入框边框可见（暗色主题下 naive-ui 默认透明）
  await expect.poll(() => inputBorderAlpha(page, '#issue-settings-modal .n-input__border')).toBeGreaterThan(0);
  await expect(settingsDialog).toContainText('人员（3）');
  // 责任田页签：标签以标签样式展示（第二行），仓库地址完整可见
  await settingsDialog.locator('.n-tabs-tab').filter({ hasText: '责任田' }).click();
  const respRow = settingsDialog.locator('.issues-resp-row');
  await expect(respRow).toHaveCount(1);
  await expect(respRow.locator('.issues-resp-tags-line .issues-resp-tag', { hasText: '集群升级' })).toBeVisible();
  await expect(respRow.locator('.issues-resp-tags-line .issues-resp-tag', { hasText: '主控' })).toBeVisible();
  await expect(respRow.locator('.issues-resp-repo')).toContainText('https://gitlab.example.com/hci/hci-issue');
  await page.screenshot({ path: 'test-results/issues-settings-responsibility.png', fullPage: true });
  await settingsDialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(settingsDialog).toBeHidden();
  // 同步 GitLab 弹窗展示同步结果
  await page.getByRole('button', { name: '同步 GitLab', exact: true }).click();
  const syncDialog = page.locator('#issue-sync-modal');
  await expect(syncDialog).toBeVisible();
  await expect(syncDialog).toContainText('最近同步结果');
  await syncDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(syncDialog).toBeHidden();
  // 团队列表 / 仓库视图页签（naive-ui NTabs 渲染为 .n-tabs-tab 文本）
  const tabs = page.locator('#page-issues .n-tabs-tab');
  await tabs.filter({ hasText: '团队列表' }).click();
  await expect(page.locator('.issues-team-view')).toBeVisible();
  // 创建人分组支持人员过滤
  const teamView = page.locator('.issues-team-view');
  await expect(teamView.locator('.issues-group-card')).toHaveCount(3);
  // 分组默认折叠：只挂载首个分组的表格
  await expect(teamView.locator('.n-data-table')).toHaveCount(1);
  const visibleMenu = page.locator('.n-base-select-menu:visible');
  await teamView.locator('.issues-group-filter-select .n-base-selection').click();
  await expect(visibleMenu).toBeVisible();
  await expect(visibleMenu.locator('.n-base-select-option').filter({ hasText: '全部人员' })).toBeVisible();
  await visibleMenu.locator('.n-base-select-option').filter({ hasText: '张三' }).click();
  await expect(visibleMenu).toBeHidden();
  await expect(teamView.locator('.issues-group-card')).toHaveCount(1);
  await expect(teamView.locator('.issues-group-card')).toContainText('张三');
  await expect(teamView).toContainText('筛选后 2 / 4 条');
  await page.screenshot({ path: 'test-results/issues-team-author-filter.png', fullPage: true });
  // 切到按仓库分组：人员筛选清空，过滤控件变为仓库选择
  await teamView.locator('.issues-group-select .n-base-selection').click();
  await expect(visibleMenu).toBeVisible();
  await visibleMenu.locator('.n-base-select-option').filter({ hasText: '按仓库分组' }).click();
  await expect(visibleMenu).toBeHidden();
  await expect(teamView.locator('.issues-group-card')).toHaveCount(2);
  await expect(teamView.locator('.issues-group-filter-select')).toContainText('全部仓库');
  await teamView.locator('.issues-group-filter-select .n-base-selection').click();
  await expect(visibleMenu).toBeVisible();
  await visibleMenu.locator('.n-base-select-option').filter({ hasText: 'SCP-issue' }).click();
  await expect(visibleMenu).toBeHidden();
  await expect(teamView.locator('.issues-group-card')).toHaveCount(1);
  await expect(teamView.locator('.issues-group-card')).toContainText('SCP-issue');
  await expect(teamView).toContainText('筛选后 1 / 4 条');
  await page.screenshot({ path: 'test-results/issues-team-repo-filter.png', fullPage: true });
  await tabs.filter({ hasText: '仓库视图' }).click();
  await expect(page.locator('.issues-repo-view')).toBeVisible();
  // 切回概览
  await tabs.filter({ hasText: '概览' }).click();
  await expect(page.locator('.issues-trend-card')).toBeVisible();
  // 最近提交：展开行按 Markdown 渲染（标题、粗体、列表、链接、表格）
  const recentTable = page.locator('.issues-recent');
  await expect(recentTable).toContainText('最近提交');
  // 列表（lean）不携带 description：展开前不请求 detail，展开后才按需取
  expect(detailRequests).toBe(0);
  await recentTable.locator('.n-data-table-expand-trigger').first().click();
  const recentDetail = recentTable.locator('.issues-row-detail-text.is-md');
  await expect(recentDetail).toBeVisible();
  expect(detailRequests).toBe(1);
  await expect(recentDetail.locator('h3')).toHaveText('集群升级后节点状态异常');
  await expect(recentDetail.locator('strong')).toHaveText('复现步骤');
  await expect(recentDetail.locator('li')).toHaveCount(2);
  await expect(recentDetail.locator('a[href="https://gitlab.example.com/docs"]')).toHaveText('升级文档');
  await expect(recentDetail.locator('table th').first()).toHaveText('节点');
  await page.screenshot({ path: 'test-results/issues-recent-markdown.png', fullPage: true });
  // 浅色主题：输入控件边框可见
  await page.getByRole('button', { name: '切换浅色主题' }).click();
  await page.waitForTimeout(250);
  expect(await inputBorderAlpha(page, '#page-issues .issues-filter-input .n-input__border')).toBeGreaterThan(0);
  expect(await inputBorderAlpha(page, '#page-issues .n-base-selection__border')).toBeGreaterThan(0);
  await page.screenshot({ path: 'test-results/issues-page-light.png', fullPage: true });
  // 暗色主题：输入控件边框可见
  await page.getByRole('button', { name: '切换深色主题' }).click();
  await page.waitForTimeout(250);
  expect(await inputBorderAlpha(page, '#page-issues .issues-filter-input .n-input__border')).toBeGreaterThan(0);
  expect(await inputBorderAlpha(page, '#page-issues .n-base-selection__border')).toBeGreaterThan(0);
  await page.screenshot({ path: 'test-results/issues-page-dark.png', fullPage: true });
});

test('问题管理页：非 HCI&SCP 产品不展示入口且不请求数据', async ({ page }) => {
  await page.goto(base + '/app.html?platform_product=hosted_cloud#/issues');
  await expect(page.locator('#page-issues')).toBeVisible();
  await expect(page.getByText('当前产品不支持问题管理')).toBeVisible();
  await expect(page.locator('.issues-trend-card')).toHaveCount(0);
  const before = teamIssueRequests;
  await page.waitForTimeout(300);
  expect(teamIssueRequests).toBe(before);
  // 侧栏不展示问题管理入口（仅 HCI&SCP 可见）
  await expect(page.locator('.console-sidebar').getByRole('link', { name: '问题管理', exact: true })).toHaveCount(0);
});
