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
    server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
});

test('知识库可查找经验、阅读正文、展开提交和访问产品知识卡', async ({ page }) => {
    await page.route('**/api/testclaw/experience-library/**', route => {
        const url = new URL(route.request().url());
        let data = {};
        if (url.pathname.endsWith('/files')) {
            data = {
                branch: 'main', head: 'abcdef9876',
                files: [{ path: "HCI/节点's 经验.md", size: 300 }, { path: 'HCI/下一篇.md', size: 190 }],
            };
        } else if (url.pathname.endsWith('/search')) {
            data = {
                query: '节点', total: 1,
                hits: [{ path: "HCI/节点's 经验.md", snippets: [{ line: 3, text: '节点恢复步骤' }] }],
            };
        } else if (url.pathname.endsWith('/stats')) {
            data = { total: 2, category: { 简单经验: 2 } };
        } else if (url.pathname.endsWith('/commits')) {
            data = { commits: [{ shortSha: 'abc123', subject: '维护节点经验', author: 'QA', files: ['HCI/经验.md'] }] };
        } else {
            data = { content: url.pathname.includes('%E4%B8%8B') ? '# 下一篇标题' : '# 正文标题\n\n[继续阅读](下一篇.md)' };
        }
        return route.fulfill({ json: { success: true, ...data } });
    });
    const card = {
        knowledge_id: 'HCI-1001', product_id: 'hci', module_id: 'storage',
        module_title: '存储', title: '产品配置要点', kind: 'configuration',
        source_statements: ['检查存储配置版本'],
    };
    await page.route('**/api/testclaw/product-library/**', route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/overview')) {
            return route.fulfill({ json: { success: true, revision: 'r2026', card_count: 1 } });
        }
        if (url.pathname.endsWith('/cards')) {
            return route.fulfill({ json: { success: true, data: [card], total: 1 } });
        }
        return route.fulfill({ json: { success: true, card } });
    });
    await page.goto(origin + '/#/experience-library');
    const kb = page.locator('#page-experience-library');
    await expect(kb.getByRole('heading', { name: '知识库', exact: true })).toBeVisible();
    // 标题与下方选项卡保留页面级间距，不贴在一起
    const headerGap = await page.evaluate(() => {
        const header = document.querySelector('#page-experience-library .header');
        const tabs = document.querySelector('#page-experience-library .kb-tabs');
        if (!header || !tabs) return -1;
        return tabs.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    });
    expect(headerGap).toBeGreaterThanOrEqual(12);
    expect(headerGap).toBeLessThanOrEqual(24);
    await expect(kb.locator('#el-head')).toHaveText('main @ abcdef98');
    const dir = kb.locator('.el-dir-head');
    await dir.press('Enter');
    await expect(dir).toHaveAttribute('aria-expanded', 'false');
    await expect(kb.locator('.el-file-item')).toHaveCount(0);
    await dir.press('Enter');
    await expect(kb.locator('.el-file-item')).toHaveCount(2);
    const search = kb.getByRole('searchbox', { name: '搜索经验内容' });
    // 搜索框聚焦效果与输入框一致：青色边框 + 3px 柔光，不叠加内层 outline
    await search.focus();
    await expect.poll(() => page.evaluate(() => {
        const nativeInput = document.getElementById('el-search-input');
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
    await search.fill('节点');
    await kb.locator('.kb-search-hit').press('Enter');
    await expect(kb.locator('#el-view')).toContainText('正文标题');
    await kb.getByRole('link', { name: '继续阅读' }).click();
    await expect(kb.locator('#el-editor-title')).toHaveText('HCI/下一篇.md');
    await expect(kb.locator('#el-view')).toContainText('下一篇标题');
    await expect(kb.getByRole('button', { name: 'AI修改经验' })).toBeVisible();
    await kb.getByRole('button', { name: '清空', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(kb.locator('.el-file-item[aria-current="true"]')).toContainText('下一篇.md');
    await kb.getByText('经验统计', { exact: true }).click();
    await expect(kb.getByText('经验总数', { exact: true })).toBeVisible();
    await kb.getByText('提交历史', { exact: true }).click();
    await kb.getByRole('button', { name: '维护节点经验' }).press('Enter');
    await expect(kb.getByText('· HCI/经验.md', { exact: true })).toBeVisible();
    // 展开箭头同样只切一次（行点击与箭头事件不相互抵消）
    await kb.locator('.n-data-table-expand-trigger').first().click();
    await expect(kb.locator('#el-commit-detail-0')).toHaveCount(0);
    await kb.locator('.n-data-table-expand-trigger').first().click();
    await expect(kb.locator('#el-commit-detail-0')).toBeVisible();
    const productTab = kb.getByRole('button', { name: '产品知识库', exact: true });
    await productTab.click();
    await expect(productTab).toHaveAttribute('aria-pressed', 'true');
    const cardTitle = kb.getByRole('button', { name: card.title });
    await cardTitle.press('Enter');
    await expect(page.locator('#pl-drawer')).toBeVisible();
    await expect(page.locator('#pl-d-body')).toContainText(card.source_statements[0]);
    await page.keyboard.press('Escape');
    await expect(page.locator('#pl-drawer')).toBeHidden();
    await expect(cardTitle).toBeFocused();

    await page.setViewportSize({ width: 650, height: 800 });
    await kb.getByRole('button', { name: '运维经验库', exact: true }).click();
    const reader = kb.locator('.kb-reading');
    await expect(reader).toBeVisible();
    const fileBox = await reader.locator('.kb-file-panel').boundingBox();
    const contentBox = await reader.locator('.kb-document').boundingBox();
    expect(contentBox.y).toBeGreaterThan(fileBox.y);
    expect(contentBox.x + contentBox.width).toBeLessThanOrEqual(650);
});
