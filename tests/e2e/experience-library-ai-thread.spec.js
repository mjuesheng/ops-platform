'use strict';

const { test, expect } = require('@playwright/test');

/**
 * 经验库/专项检查「让 AI 修改」→ 维护会话定位（真实浏览器 + 假后端）。
 *
 * 现在的规则：跳转只带 `src=el` / `src=sc` 和提示词，**不传 thread、不写
 * localStorage**。AI 会话页按固定名称完全匹配找维护会话：
 *   - src=el → 「运维经验修改」
 *   - src=sc → 「专项检查修改」
 * 找不到就新建。
 *
 * 这样换浏览器、清缓存、换工作区都能落到同一条维护会话，也不会因为
 * 最近活跃的是巡检会话而"跳过去看着对、下次却落到别人那条"。
 *
 * 会话/工作区接口在这个用例里全部打桩，不依赖真实执行机。
 */

const COOKIE = {
  name: 'idtrust_user',
  value: '%7B%22username%22%3A%22test%22%2C%22userid%22%3A%2299999%22%7D',
  domain: 'localhost',
  path: '/',
};

/** 安装假后端。sessions 由用例决定，默认只有巡检会话（最近活跃）。 */
async function installStub(page, sessions) {
  await page.addInitScript(list => {
    window.__fake = { sessions: list, created: [] };
    const realFetch = window.fetch.bind(window);
    window.fetch = (u, o) => {
      const url = String(u);
      const json = obj => Promise.resolve(new Response(JSON.stringify(obj), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      }));
      if (url.indexOf('/api/ai/sessions/workspaces') === 0) {
        return json({ workspaces: [{ workspace_agent_id: 6, name: 'dfx_env_ops', cloud_ip: '198.51.100.34' }] });
      }
      if (url.indexOf('/api/ai/sessions/codex-status') === 0) return json({ alive: true });
      if (url.indexOf('/api/ai/sessions/events') === 0) {
        return Promise.resolve(new Response('', { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
      }
      if (/\/api\/ai\/sessions\/[^/?]+\/messages/.test(url)) return json([]);
      if (url.indexOf('/api/ai/sessions') === 0 && o && o.method === 'POST') {
        let title = '';
        try { title = JSON.parse(o.body || '{}').title || ''; } catch (e) { /* 空 body 正常 */ }
        const id = `cid-fresh-${window.__fake.created.length + 1}`;
        window.__fake.created.push({ id, title });
        window.__fake.sessions.unshift({ id, title: title || '新建会话', last_active_at: 1000 });
        return json({ id });
      }
      if (url.indexOf('/api/ai/sessions') === 0 && (!o || !o.method || o.method === 'GET')) {
        return json(window.__fake.sessions);
      }
      return realFetch(u, o);
    };
  }, sessions);
}

async function openPage(page, sessions) {
  await page.context().addCookies([COOKIE]);
  await installStub(page, sessions || [
    { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
  ]);
  page.on('dialog', d => d.accept());
  await page.goto('/#experience-library');
  await page.waitForFunction(() => typeof window.elOpenAiSession === 'function');
}

const state = page => page.evaluate(() => ({
  current: (typeof aichatCurrentCid === 'undefined' ? null : aichatCurrentCid),
  created: window.__fake.created.slice(),
  keys: {
    el: localStorage.getItem('el:ai:thread'),
    sc: localStorage.getItem('sc:ai:thread'),
  },
  srcLeft: (location.hash.split('?')[1] || '').includes('src='),
  input: (document.getElementById('aichat-input') || {}).value || '',
}));

test.describe('维护跳转 · 按会话名称定位', () => {
  test('经验跳转：没有「运维经验修改」就新建，标题正确', async ({ page }) => {
    await openPage(page);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime&src=el&prompt=经验提示词';
    });
    await page.waitForFunction(() => window.__fake.created.length === 1);
    const s = await state(page);
    expect(s.created[0].title).toBe('运维经验修改');
    expect(s.current).toBe(s.created[0].id);
    // src 是一次性凭据，消费完必须从 hash 里消失
    expect(s.srcLeft).toBe(false);
    expect(s.input).toBe('经验提示词');
  });

  test('经验跳转：已有同名会话直接选中，不新建也不落最近活跃巡检会话', async ({ page }) => {
    await openPage(page, [
      { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
      { id: 'cid-el-1', title: '运维经验修改', last_active_at: 100 },
    ]);
    await page.evaluate(() => {
      // 即使 URL 里带了一个旧 thread（旧链接），也应以名称为准
      location.hash = '#ai-assistant?tab=runtime&src=el&thread=cid-scan-9&prompt=x';
    });
    await page.waitForFunction(() => typeof aichatCurrentCid !== 'undefined' && aichatCurrentCid === 'cid-el-1');
    const s = await state(page);
    expect(s.created).toHaveLength(0);
    expect(s.current).toBe('cid-el-1');
  });

  test('名称必须完全一致：仅有「运维经验修改-副本」时新建', async ({ page }) => {
    await openPage(page, [
      { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
      { id: 'cid-copy-2', title: '运维经验修改-副本', last_active_at: 800 },
    ]);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime&src=el&prompt=x';
    });
    await page.waitForFunction(() => window.__fake.created.length === 1);
    const s = await state(page);
    expect(s.created[0].title).toBe('运维经验修改');
    expect(s.current).not.toBe('cid-copy-2');
  });

  test('专项检查跳转：选中「专项检查修改」，与经验会话互不串', async ({ page }) => {
    await openPage(page, [
      { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
      { id: 'cid-el-1', title: '运维经验修改', last_active_at: 500 },
      { id: 'cid-sc-1', title: '专项检查修改', last_active_at: 100 },
    ]);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime&src=sc&prompt=专项提示词';
    });
    await page.waitForFunction(() => typeof aichatCurrentCid !== 'undefined' && aichatCurrentCid === 'cid-sc-1');
    const s = await state(page);
    expect(s.created).toHaveLength(0);
    expect(s.input).toBe('专项提示词');
  });

  test('专项检查跳转：没有维护会话就新建「专项检查修改」', async ({ page }) => {
    await openPage(page);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime&src=sc&prompt=x';
    });
    await page.waitForFunction(() => window.__fake.created.length === 1);
    expect((await state(page)).created[0].title).toBe('专项检查修改');
  });

  test('普通进入运行时会话：按最近活跃选中，不新建、不写本地缓存', async ({ page }) => {
    await openPage(page, [
      { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
      { id: 'cid-el-1', title: '运维经验修改', last_active_at: 100 },
    ]);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime';
    });
    await page.waitForFunction(() => typeof aichatCurrentCid !== 'undefined' && aichatCurrentCid === 'cid-scan-9');
    const s = await state(page);
    expect(s.created).toHaveLength(0);
    expect(s.keys.el).toBeNull();
    expect(s.keys.sc).toBeNull();
  });

  test('维护跳转后在同一页面切别的会话，不影响下次跳转定位', async ({ page }) => {
    await openPage(page, [
      { id: 'cid-scan-9', title: '巡检会话 9', last_active_at: 900 },
      { id: 'cid-el-1', title: '运维经验修改', last_active_at: 100 },
    ]);
    await page.evaluate(() => {
      location.hash = '#ai-assistant?tab=runtime&src=el&prompt=x';
    });
    await page.waitForFunction(() => typeof aichatCurrentCid !== 'undefined' && aichatCurrentCid === 'cid-el-1');
    await page.evaluate(() => aichatSelectSession('cid-scan-9'));
    const s = await state(page);
    expect(s.keys.el).toBeNull();
    expect(s.keys.sc).toBeNull();

    // 从别的页面再次跳：仍按名称命中 cid-el-1，而不是刚才浏览的 cid-scan-9
    await page.evaluate(() => { location.hash = '#experience-library'; });
    await page.waitForFunction(() => typeof window.elOpenAiSession === 'function');
    await page.evaluate(() => { location.hash = '#ai-assistant?tab=runtime&src=el&prompt=x2'; });
    await page.waitForFunction(() => typeof aichatCurrentCid !== 'undefined' && aichatCurrentCid === 'cid-el-1');
    expect((await state(page)).current).toBe('cid-el-1');
  });
});
