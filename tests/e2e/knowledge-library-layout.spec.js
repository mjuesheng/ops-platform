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
            data = {
                content: url.pathname.includes('%E4%B8%8B')
                    ? '# 下一篇标题\n\n' + Array.from({ length: 60 }, (_, i) => `## 第 ${i + 1} 节\n\n长正文内容第 ${i + 1} 行，用于验证正文变长时阅读区高度不变。`).join('\n\n')
                    : '# 正文标题\n\n[继续阅读](下一篇.md)',
            };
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + '/#/experience-library');
    const kb = page.locator('#page-experience-library');
    await expect(kb.getByRole('heading', { name: '知识库', exact: true })).toBeVisible();
    // 阅读区（左文件树 + 右正文）撑满选项卡到统计/提交历史之间的可用高度
    await expect(kb.locator('.el-file-item').first()).toBeVisible();
    const reading = await page.evaluate(() => {
        const panel = document.querySelector('#kb-panel-experience');
        const file = document.querySelector('.kb-file-panel');
        const doc = document.querySelector('.kb-document');
        const readingEl = document.querySelector('.kb-reading');
        const fold = document.querySelector('.kb-fold-panel');
        return {
            viewport: window.innerHeight,
            fileHeight: file.getBoundingClientRect().height,
            docHeight: doc.getBoundingClientRect().height,
            readingBottom: readingEl.getBoundingClientRect().bottom,
            foldTop: fold.getBoundingClientRect().top,
            panelScrollHeight: panel.scrollHeight,
            panelClientHeight: panel.clientHeight,
        };
    });
    // 旧实现固定 59vh（900 高时只有 531px），现在至少占满视口可用空间（约 588px）
    expect(reading.fileHeight).toBeGreaterThanOrEqual(reading.viewport - 320);
    expect(Math.abs(reading.fileHeight - reading.docHeight)).toBeLessThanOrEqual(1);
    // 阅读区底部紧邻统计/提交历史折叠面板（14px margin）
    expect(reading.foldTop - reading.readingBottom).toBeLessThanOrEqual(16);
    // 默认折叠状态下列表区不产生滚动
    expect(reading.panelScrollHeight).toBeLessThanOrEqual(reading.panelClientHeight + 1);
    // 标题与下方选项卡保留统一的页面级间距（24px），不贴在一起；旧值 20px 不允许通过
    const headerGap = await page.evaluate(() => {
        const header = document.querySelector('#page-experience-library .header');
        const tabs = document.querySelector('#page-experience-library .kb-tabs');
        if (!header || !tabs) return -1;
        return tabs.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    });
    expect(headerGap).toBeGreaterThanOrEqual(23);
    expect(headerGap).toBeLessThanOrEqual(28);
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
    // 长正文只在正文容器内滚动，不把阅读区/文件树撑高
    const longContent = await page.evaluate(() => {
        const view = document.querySelector('#el-view');
        return {
            fileHeight: document.querySelector('.kb-file-panel').getBoundingClientRect().height,
            viewScrollHeight: view.scrollHeight,
            viewClientHeight: view.clientHeight,
        };
    });
    expect(longContent.viewScrollHeight).toBeGreaterThan(longContent.viewClientHeight);
    expect(Math.abs(longContent.fileHeight - reading.fileHeight)).toBeLessThanOrEqual(2);
    await expect(kb.getByRole('button', { name: 'AI修改经验' })).toBeVisible();
    await kb.getByRole('button', { name: '清空', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(kb.locator('.el-file-item[aria-current="true"]')).toContainText('下一篇.md');
    await kb.getByText('经验统计', { exact: true }).click();
    await expect(kb.getByText('经验总数', { exact: true })).toBeVisible();
    // 展开统计后阅读区高度保持（不被折叠项压矮），内容超出时面板内部滚动
    // 折叠高度有过渡动画，等面板真正出现滚动后再量高度
    await expect.poll(() => page.evaluate(() => {
        const panel = document.querySelector('#kb-panel-experience');
        return panel.scrollHeight - panel.clientHeight;
    })).toBeGreaterThan(0);
    const afterStats = await page.evaluate(() => ({
        fileHeight: document.querySelector('.kb-file-panel').getBoundingClientRect().height,
        panelScrollHeight: document.querySelector('#kb-panel-experience').scrollHeight,
        panelClientHeight: document.querySelector('#kb-panel-experience').clientHeight,
    }));
    expect(Math.abs(afterStats.fileHeight - reading.fileHeight)).toBeLessThanOrEqual(4);
    expect(afterStats.panelScrollHeight).toBeGreaterThan(afterStats.panelClientHeight);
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

    // 大屏同样撑满可用高度（1920×1080 下阅读区约 768px，而非旧 59vh 的 637px）
    await page.setViewportSize({ width: 1920, height: 1080 });
    await kb.getByRole('button', { name: '运维经验库', exact: true }).click();
    await expect(kb.locator('.kb-file-panel')).toBeVisible();
    const largeReading = await page.evaluate(() => ({
        viewport: window.innerHeight,
        fileHeight: document.querySelector('.kb-file-panel').getBoundingClientRect().height,
        docHeight: document.querySelector('.kb-document').getBoundingClientRect().height,
    }));
    expect(largeReading.fileHeight).toBeGreaterThanOrEqual(largeReading.viewport - 320);
    expect(Math.abs(largeReading.fileHeight - largeReading.docHeight)).toBeLessThanOrEqual(1);

    // 收起统计/提交历史后，800×900 下阅读区按可用高度撑到约 598px（若容器未定高只剩 min-height 的 ~582px）
    await kb.getByText('经验统计', { exact: true }).click();
    await kb.getByText('提交历史', { exact: true }).click();
    await page.setViewportSize({ width: 800, height: 900 });
    await expect.poll(() => page.evaluate(() => document.querySelector('.kb-file-panel').getBoundingClientRect().height))
        .toBeGreaterThanOrEqual(590);

    await page.setViewportSize({ width: 650, height: 800 });
    await kb.getByRole('button', { name: '运维经验库', exact: true }).click();
    const reader = kb.locator('.kb-reading');
    await expect(reader).toBeVisible();
    const fileBox = await reader.locator('.kb-file-panel').boundingBox();
    const contentBox = await reader.locator('.kb-document').boundingBox();
    expect(contentBox.y).toBeGreaterThan(fileBox.y);
    expect(contentBox.x + contentBox.width).toBeLessThanOrEqual(650);
    // 窄屏恢复固定高度（250 / 510），不采用桌面端的撑满高度
    expect(Math.round(fileBox.height)).toBe(250);
    expect(Math.round(contentBox.height)).toBe(510);
});
