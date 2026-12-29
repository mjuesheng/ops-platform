'use strict';
const {test,expect} = require('@playwright/test');
const express = require('express');
const path = require('node:path');
const products = require('../../Service/api_server/modules/platform-products');
const ui = path.resolve(__dirname,'../../Web_UI');
let server, base;
let upgradeBatchRequests = 0;
test.beforeAll(async () => {
    const app=express();
    app.use('/api', products.scope);
    app.get('/api/platform-products', (_req,res)=>res.json({items:products.catalog()}));
    app.get('/api/auth/userinfo', (_req,res)=>res.json({success:true,data:{name:'qa'}}));
    app.get('/api/qa-product', (req,res)=>res.json({code:req.productCode}));
    // ACG 环境升级页读取真实返回结构（code:0 + data）
    app.get('/api/platform-upgrade/overview', (_req,res)=>res.json({code:0,data:{environments:[],downloads:[],catalog:[],history:[],batches:[],product:'acg',role:'viewer'}}));
    app.get('/api/platform-upgrade/acg-upgrade/batches', (_req,res)=>{ upgradeBatchRequests += 1; res.json({code:0,data:{items:[],total:0}}); });
    app.get('/api/platform-upgrade/acg-upgrade/records', (_req,res)=>res.json({code:0,data:{items:[],total:0}}));
    app.use('/api', (_req,res)=>res.json({success:true,data:[],items:[]}));
    app.use(express.static(ui));
    app.get('/', (_req,res)=>res.sendFile(path.join(ui,'app.html')));
    server=await new Promise(resolve=>{const listening=app.listen(0,'127.0.0.1',()=>resolve(listening));});
    base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{ if (server) await new Promise(resolve=>server.close(resolve)); });
test('原控制台导航、产品切换和深链接保持一致', async ({page,context}) => {
    test.setTimeout(90000);
    await page.goto(base+'/');
    const picker=page.getByRole('button',{name:'产品库'});
    async function select(label){
        await picker.click();
        await page.getByRole('option',{name:label,exact:true}).click();
    }
    await expect(page.locator('#app[data-v-app]')).toHaveCount(1);
    await expect(page.locator('.console-sidebar .nav-link')).toHaveCount(14);
    await expect(picker).toHaveText('HCI&SCP');
    await expect(page.getByRole('button',{name:'环境归属',exact:true})).toHaveCount(0);
    // 默认（未指定参数）即 HCI&SCP；切到其它产品再切回会把产品范围写入地址，选择当前产品不触发跳转
    await select('HCI&SCP');
    await expect(page).not.toHaveURL(/platform_product=/);
    await select('托管云');
    await expect(page).toHaveURL(/platform_product=hosted_cloud#\/?dashboard$/);
    await select('HCI&SCP');
    await expect(page).toHaveURL(/platform_product=hci#\/?dashboard$/);
    await page.locator('.nav-link[data-tip="DFX计划"]').click();
    await expect(page.locator('#page-test-plan')).toBeVisible();
    const productFetch=()=>page.evaluate(async()=>(await (await fetch('/api/qa-product')).json()).code);
    expect(await productFetch()).toBe('hci');
    const second=await context.newPage();
    await second.goto(page.url());
    await select('托管云');
    await expect(page).toHaveURL(/platform_product=hosted_cloud#\/?test-plan/);
    await page.waitForFunction(() => window.PlatformProduct?.current() === 'hosted_cloud');
    expect(await productFetch()).toBe('hosted_cloud');
    await expect(second.getByRole('button',{name:'产品库'})).toHaveText('HCI&SCP');
    const file=await page.evaluate(()=>PlatformProduct.url('/api/test-plan/grid'));
    expect(new URL(file).searchParams.get('platform_product')).toBe('hosted_cloud');
    await page.evaluate(()=>location.hash='inspection-detail?id=1');
    await select('ACG');
    await expect(page).toHaveURL(/platform_product=acg#\/?ops$/);
    await expect(page.locator('#page-ops')).toBeVisible();
    await page.getByRole('button',{name:'切换浅色主题'}).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme','light');
    await page.locator('.nav-link[data-tip="监控中心"]').click();
    await expect(page.getByRole('heading',{name:'监控中心',exact:true})).toBeVisible();
    await expect(page.locator('.breadcrumb').getByText('监控中心',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'接入管理',exact:true}).click();
    await page.locator('.monitor-access-actions').getByRole('button',{name:'接入监控',exact:true}).click();
    await expect(page.getByRole('dialog',{name:'监控平台接入'})).toBeVisible();
    await page.getByRole('dialog',{name:'监控平台接入'}).getByRole('button',{name:'关闭',exact:true}).click();
    const deliveryLinks=page.getByRole('group',{name:'运维与交付'});
    await deliveryLinks.getByRole('link',{name:'环境升级',exact:true}).click();
    // 环境升级页（ACG 与其他产品一致）有页面标题、产品副标题与页头刷新按钮
    const upgradeHead = page.locator('#page-upgrades .upgrade-head');
    await expect(upgradeHead.getByRole('heading',{name:'环境升级',exact:true})).toBeVisible();
    await expect(upgradeHead).toContainText('当前产品 · ACG');
    const upgradeRefresh = upgradeHead.getByRole('button',{name:'刷新',exact:true});
    await expect(upgradeRefresh).toBeVisible();
    // 标题与下方选项卡间距 24px（ACG 与其他页面统一，不再叠加子组件 margin）
    await expect(page.locator('#page-upgrades .acg-tabs')).toBeVisible();
    const acgHeaderGap = await page.evaluate(() => {
        const head = document.querySelector('#page-upgrades .upgrade-head');
        const tabs = document.querySelector('#page-upgrades .acg-tabs');
        return tabs.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
    });
    expect(acgHeaderGap).toBeGreaterThanOrEqual(23);
    expect(acgHeaderGap).toBeLessThanOrEqual(28);
    // 页头刷新转交 ACG 子组件：重新请求批次列表
    const beforeRefresh = upgradeBatchRequests;
    await upgradeRefresh.click();
    await expect.poll(() => upgradeBatchRequests).toBeGreaterThan(beforeRefresh);
    await expect(page.locator('#page-upgrades')).toBeVisible();
    await expect(page.locator('.breadcrumb').getByText('环境升级',{exact:true}).last()).toBeVisible();
    await expect(page).toHaveURL(/platform_product=acg#\/upgrades$/);
    await second.close();
});

test('主菜单、旧书签、浏览器历史和窄屏菜单由 Vue 路由控制', async ({page})=>{
    await page.goto(base+'/app.html?platform_product=hci#test-plan');
    await expect(page.locator('.business-page > #page-test-plan')).toBeVisible();
    const links=await page.locator('.console-sidebar a').evaluateAll(nodes=>nodes.map(n=>({text:n.getAttribute('aria-label'),page:n.hash.slice(2)})));
    for(const link of links){
        await page.getByRole('link',{name:link.text,exact:true}).click();
        await expect(page.locator('#page-'+link.page)).toBeVisible();
        await expect(page.locator('.route-outlet > :is(.business-page,.upgrade-page)')).toHaveCount(1);
    }
    await page.goBack();
    await expect(page.locator('.business-page > #page-ai-assistant')).toBeVisible();
    await page.goForward();
    await expect(page.locator('.business-page > #page-settings')).toBeVisible();
    await page.evaluate(()=>switchPage('inspection-detail',{id:'117'}));
    await expect(page.locator('.business-page > #page-inspection-detail')).toBeVisible();
    expect(await page.evaluate(()=>getPageParams('inspection-detail').id)).toBe('117');
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'打开导航'}).click();
    await page.getByRole('link',{name:'DFX计划',exact:true}).click();
    await expect(page.locator('.business-page > #page-test-plan')).toBeVisible();
    await expect(page.locator('.app-shell')).not.toHaveClass(/mobile-open/);
    await expect(page.getByRole('button',{name:'产品库'})).toBeInViewport();
});

test('侧栏分类可独立收起，详情、窄屏和前进后退保持导航位置', async ({page}) => {
    await page.setViewportSize({width:1366,height:768});
    await page.goto(base+'/app.html?platform_product=hci#/dashboard');
    const nav = page.getByRole('navigation',{name:'主导航'});
    const sections = [
        ['观测与分析',['运维看板','监控中心']],
        ['环境与资源',['环境管理']],
        ['运维与交付',['环境运维','流水线','环境升级','问题管理']],
        ['知识与工具',['模型库','知识库','专项检查']],
        ['团队与协作',['DFX计划','人员管理']],
        ['系统管理',['AI助手','设置']],
    ];
    for (const [name, entries] of sections) {
        const group = nav.getByRole('group',{name,exact:true});
        await expect(group.getByRole('button',{name})).toHaveAttribute('aria-expanded','true');
        await expect(group.getByRole('link')).toHaveText(entries);
    }
    await expect(page.getByRole('heading',{name:'运维看板',exact:true})).toBeVisible();
    await expect(page.locator('.breadcrumb').getByText('运维看板',{exact:true})).toBeVisible();
    const environment = nav.getByRole('link',{name:'环境管理',exact:true});
    await expect(environment).toHaveCSS('font-size','13px');
    await expect(environment).toHaveCSS('font-weight','400');
    await expect(environment).toHaveCSS('font-family',/Segoe UI/);
    await environment.click();
    await expect(page.locator('section.business-page[aria-label="环境管理"]')).toBeVisible();
    await expect(page.locator('.breadcrumb').getByText('环境管理',{exact:true})).toBeVisible();
    await expect(environment).toHaveCSS('font-weight','600');
    const team = nav.getByRole('button',{name:'团队与协作'});
    await team.focus();
    await page.keyboard.press('Enter');
    await expect(team).toHaveAttribute('aria-expanded','false');
    await page.reload();
    await expect(team).toHaveAttribute('aria-expanded','false');
    await expect(nav.getByRole('link',{name:'人员管理'})).toHaveCount(0);
    await expect(nav.getByRole('link',{name:'专项检查'})).toBeVisible();
    const knowledge = nav.getByRole('group',{name:'知识与工具'});
    const knowledgeToggle = knowledge.getByRole('button',{name:'知识与工具'});
    await knowledgeToggle.click();
    await expect(knowledgeToggle).toHaveAttribute('aria-expanded','false');
    await expect(knowledge.getByRole('link',{name:'知识库',exact:true})).toHaveCount(0);
    await page.evaluate(()=>switchPage('experience-library'));
    await expect(knowledgeToggle).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('.breadcrumb').getByText('知识库',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'折叠侧边栏'}).click();
    await expect(nav.getByRole('link')).toHaveCount(14);
    await nav.getByRole('link',{name:'知识库'}).click();
    await expect(page.locator('#page-experience-library')).toBeVisible();
    await nav.getByRole('link',{name:'专项检查'}).click();
    await expect(page.locator('#page-special-check')).toBeVisible();
    await page.getByRole('button',{name:'展开侧边栏'}).click();
    await expect(team).toHaveAttribute('aria-expanded','false');
    const deliver = nav.getByRole('button',{name:'运维与交付'});
    await expect(deliver).toHaveAttribute('aria-expanded','true');
    await deliver.click();
    await page.evaluate(()=>switchPage('inspection-detail',{id:'117'}));
    await expect(deliver).toHaveAttribute('aria-expanded','true');
    await expect(nav.locator('.current-section')).toHaveAttribute('aria-label','环境运维');
    await page.goBack();
    await expect(nav.locator('.current-section')).toHaveAttribute('aria-label','专项检查');
    await page.getByRole('button',{name:'折叠侧边栏'}).click();
    await page.setViewportSize({width:390,height:600});
    const menu = page.getByRole('button',{name:'打开导航'});
    await menu.click();
    await expect(team).toBeVisible();
    await knowledge.getByRole('link',{name:'模型库',exact:true}).click();
    await expect(page.locator('#page-model-library')).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded','false');
    await menu.click();
    await nav.getByRole('link',{name:'设置',exact:true}).click();
    await expect(page.locator('#page-settings')).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded','false');
    await expect(page.getByRole('button',{name:'产品库'})).toHaveText('HCI&SCP');
    await menu.click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await page.setViewportSize({width:1366,height:768});
    await expect(page.getByRole('button',{name:'展开侧边栏'})).toBeVisible();
});
test('内网加载、已移除的入口与保留的 AI 巡检和采集',async({page})=>{
    const external=[];
    page.on('request', req=>{if(/^https?:/.test(req.url()) && new URL(req.url()).origin!==base) external.push(req.url())});
    await page.route('**/api/ops/environments*', route => route.fulfill({json:{data:[
        {cluster_ip:'192.0.2.12',product:'hci',version:'6.11'},
        {cluster_ip:'192.0.2.13',product:'scp',version:'6.12'}
    ]}}));
    await page.goto(base+'/app.html?platform_product=hci#/ops');
    await expect(page.locator('#page-ops')).toBeVisible();
    await expect(page.locator('#page-ops').getByRole('heading',{name:'环境运维',exact:true})).toBeVisible();
    await expect(page.locator('.breadcrumb').getByText('环境运维',{exact:true})).toBeVisible();
    for(const label of ['巡检历史','环境运维分析','报告列表','发起巡检']){
        await expect(page.locator('#page-ops').getByRole('button',{name:label})).toHaveCount(0);
    }
    await expect(page.locator('#ops-inspection-form-panel')).toHaveCount(0);
    const ops = page.locator('#page-ops');
    await expect(ops.getByRole('button',{name:'专项检查',exact:true})).toHaveCount(0);
    await expect(ops.getByRole('button',{name:'知识库',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'AI运维'}).click();
    const aiForm = page.locator('#ops-aicheck-form-panel');
    const aiEnv = aiForm.locator('#ops-ai-env-select');
    await expect(aiForm).toBeVisible();
    // 环境下拉是 input + datalist（可输入），候选项在 #ops-ai-env-list 里
    await expect(page.locator('#ops-ai-env-list option[value="192.0.2.12"]')).toHaveAttribute('label', '192.0.2.12 (HCI | 6.11)');
    await aiEnv.fill('192.0.2.13');
    await aiEnv.dispatchEvent('change');
    await expect(aiForm.locator('option[value="reliability"]')).toBeDisabled();
    await page.getByRole('button',{name:'运维总览'}).click();
    await page.getByRole('button',{name:'AI运维'}).click();
    await expect(aiEnv).toHaveValue('192.0.2.13');

    await page.getByRole('button',{name:'采集记录'}).click();
    const collectModal = page.locator('#collect-logs-list-modal');
    await expect(collectModal).toBeVisible();
    await collectModal.getByText('启动日志采集').click();
    await expect(collectModal.locator('#ops-collect-env-ip')).toHaveValue('192.0.2.12');
    await collectModal.locator('#ops-collect-start-date').fill('2026-11-23T09:00');
    await collectModal.locator('#ops-collect-end-date').fill('2026-11-24T09:00');
    await page.route('**/api/collect/trigger*', route => route.fulfill({json:{success:true}}));
    const collectRequest = page.waitForRequest(r=>r.url().includes('/api/collect/trigger') && r.method()==='POST');
    await collectModal.getByRole('button',{name:'采集日志'}).click();
    expect((await collectRequest).postDataJSON()).toEqual({env_ip:'192.0.2.12',start_date:'2026-11-23 09:00',end_date:'2026-11-24 09:00'});
    await collectModal.getByRole('button',{name:'关闭'}).click();
    for(const route of ['test-cases','issue-create','report']){
        await page.evaluate(r=>location.hash='/'+r,route);
        await expect(page).toHaveURL(/#\/dashboard$/);
        await expect(page.locator('#page-'+route)).toHaveCount(0);
    }
    await expect(page.locator('#page-dashboard .n-button').first()).toBeVisible();
    expect(external).toEqual([]);
});

test('专项检查列表按新平台分页，列筛选、排序和每页条数生效', async({page})=>{
    // 第 1 行描述用长文本验证两行省略下的居中，其余行短文本
    const items = Array.from({length:46},(_,i)=>({id:'SC-'+String(i+1).padStart(2,'0'),name:'检查项 '+(i+1),description:i===0?'这是一段很长的检查项描述，用来验证居中之后多行文本的显示效果以及两行省略是否正常，应保持居中且不溢出。':'本地测试',envs:[i===0?'SCP':'HCI'],types:['稳定性'],deps:[],scope:'节点'}));
    let listLoads = 0;
    let syncRevision = 'a1b2c3d4';
    await page.route(url => url.pathname === '/api/testclaw/special-checks', async route => {
        listLoads++;
        await route.fulfill({json:{success:true,items,revision:syncRevision,syncedAt:'2026-11-24T08:00:00Z'}});
    });
    await page.route('**/api/testclaw/special-checks/sync', async route => {
        expect(route.request().method()).toBe('POST');
        syncRevision = 'e5f6ab12';
        await route.fulfill({json:{success:true,revision:syncRevision,count:items.length}});
    });
    await page.route('**/api/testclaw/special-checks/SC-46', route => route.fulfill({json:{success:true,item:{
        ...items[45],commands:'核对配置命令',expect:'检查通过',fetch:'从日志读取',
        download:'检查输出',longRun:true,timeout:30,raw:{name:items[45].name}
    }}}));
    await page.goto(base+'/app.html?platform_product=hci#/special-check');
    const list=page.locator('#sc-table'), pager=list.locator('.n-data-table__pagination');
    await expect(pager).toContainText('第 1–20 条，共 46 条');
    // 新版面：概览行（meta + 工具栏）在卡片外，表格放在填满剩余高度的 NCard 里
    const pageLayout = await page.evaluate(() => {
        const q = s => document.querySelector(s);
        const box = s => { const e = q(s); return e ? e.getBoundingClientRect() : null; };
        return {
            overviewDisplay: getComputedStyle(q('.sc-overview')).display,
            cardClass: q('.sc-list-card')?.className || '',
            cardHeight: box('.sc-list-card')?.height || 0,
            tableHeight: box('#sc-table')?.height || 0,
            paginationBottom: box('#sc-table .n-data-table__pagination')?.bottom || 0,
            cardBottom: box('.sc-list-card')?.bottom || 0,
            metaY: box('#sc-meta')?.y || 0,
            toolbarY: box('.sc-toolbar')?.y || 0,
        };
    });
    expect(pageLayout.overviewDisplay).toBe('flex');
    expect(pageLayout.cardClass).toContain('n-card');
    expect(pageLayout.cardHeight).toBeGreaterThan(300);
    expect(pageLayout.tableHeight).toBeGreaterThan(300);
    expect(pageLayout.paginationBottom).toBeLessThanOrEqual(pageLayout.cardBottom + 1);
    expect(Math.abs(pageLayout.metaY - pageLayout.toolbarY)).toBeLessThan(24);
    // 序号不带 #；列宽与对齐按配置：表格内容统一居中（含名称/描述，与产品知识库一致）
    const colLayout = await page.evaluate(() => {
        const ths = [...document.querySelectorAll('#sc-table thead th')];
        const th = (label) => ths.find((el) => el.textContent.trim().startsWith(label));
        const tds = [...document.querySelectorAll('#sc-table tbody tr:first-child td')];
        const w = (el) => Math.round(el.getBoundingClientRect().width);
        // 名称/描述文本逐行中心相对单元格内容中心的偏移（覆盖块级内部 div，不能只量 td 的 Range 包围盒；
        // 只量裁剪容器（如 .sc-clamp）可见范围内、未被 -webkit-line-clamp 隐藏的行；
        // 同一行的若干片段（省略号截断会产生多个 rect）先合并成整行再算中心）
        const textOffset = (td) => {
            const r = td.getBoundingClientRect();
            const cs = getComputedStyle(td);
            const contentLeft = r.left + parseFloat(cs.paddingLeft);
            const contentRight = r.right - parseFloat(cs.paddingRight);
            const center = (contentLeft + contentRight) / 2;
            const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
            const rects = [];
            let node;
            while ((node = walker.nextNode())) {
                if (!node.textContent.trim()) continue;
                let clip = null;
                let el = node.parentElement;
                while (el && el !== td) {
                    if (getComputedStyle(el).overflow.match(/hidden|clip/)) { clip = el.getBoundingClientRect(); break; }
                    el = el.parentElement;
                }
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const rect of range.getClientRects()) {
                    if (rect.width <= 0) continue;
                    if (clip && (rect.top >= clip.bottom - 0.5 || rect.bottom <= clip.top + 0.5)) continue;
                    rects.push(rect);
                }
            }
            const lines = [];
            for (const rect of rects) {
                const line = lines.find((item) => Math.abs(item.top - rect.top) <= 1);
                if (line) {
                    line.left = Math.min(line.left, rect.left);
                    line.right = Math.max(line.right, rect.right);
                } else {
                    lines.push({ top: rect.top, left: rect.left, right: rect.right });
                }
            }
            let max = 0;
            for (const line of lines) {
                max = Math.max(max, Math.abs((line.left + line.right) / 2 - center));
            }
            return Math.round(max * 10) / 10;
        };
        return {
            idText: tds[0]?.innerText.trim(),
            idThAlign: getComputedStyle(th('序号')).textAlign,
            nameThAlign: getComputedStyle(th('名称')).textAlign,
            descThAlign: getComputedStyle(th('描述')).textAlign,
            envThAlign: getComputedStyle(th('环境类型')).textAlign,
            typesThAlign: getComputedStyle(th('测试类型')).textAlign,
            depsThAlign: getComputedStyle(th('工具依赖')).textAlign,
            scopeThAlign: getComputedStyle(th('执行范围')).textAlign,
            opsThAlign: getComputedStyle(th('操作')).textAlign,
            idTdAlign: getComputedStyle(tds[0]).textAlign,
            nameTdAlign: getComputedStyle(tds[1]).textAlign,
            descTdAlign: getComputedStyle(tds[2]).textAlign,
            envTdAlign: getComputedStyle(tds[3]).textAlign,
            nameOffset: textOffset(tds[1]),
            descOffset: textOffset(tds[2]),
            // 首行描述为长文本且被两行省略裁剪（确保几何断言确实覆盖换行/省略场景）
            descClamped: (() => {
                const clamp = tds[2]?.querySelector('.sc-clamp');
                return clamp ? clamp.scrollHeight > clamp.clientHeight + 1 : false;
            })(),
            envTagsJustify: tds[3]?.querySelector('.sc-tags') ? getComputedStyle(tds[3].querySelector('.sc-tags')).justifyContent : '',
            typesTagsJustify: tds[4]?.querySelector('.sc-tags') ? getComputedStyle(tds[4].querySelector('.sc-tags')).justifyContent : '',
            depsTagsJustify: tds[5]?.querySelector('.sc-tags') ? getComputedStyle(tds[5].querySelector('.sc-tags')).justifyContent : '',
            widths: {
                id: w(th('序号')), name: w(th('名称')), description: w(th('描述')),
                envs: w(th('环境类型')), types: w(th('测试类型')), deps: w(th('工具依赖')),
                scope: w(th('执行范围')), ops: w(th('操作')),
            },
        };
    });
    expect(colLayout.idText).toBe('SC-01');
    expect(colLayout.idText.startsWith('#')).toBe(false);
    for (const key of ['idThAlign', 'nameThAlign', 'descThAlign', 'envThAlign', 'typesThAlign', 'depsThAlign', 'scopeThAlign', 'opsThAlign']) {
        expect(colLayout[key], key).toBe('center');
    }
    expect(colLayout.idTdAlign).toBe('center');
    expect(colLayout.nameTdAlign).toBe('center');
    expect(colLayout.descTdAlign).toBe('center');
    expect(colLayout.envTdAlign).toBe('center');
    // 名称/描述文本实际居中（文本中心相对单元格内容中心偏移 ≤1px）；长描述两行省略也保持居中
    expect(colLayout.descClamped).toBe(true);
    expect(Math.abs(colLayout.nameOffset)).toBeLessThanOrEqual(1);
    expect(Math.abs(colLayout.descOffset)).toBeLessThanOrEqual(1);
    expect(colLayout.envTagsJustify).toBe('center');
    expect(colLayout.typesTagsJustify).toBe('center');
    expect(colLayout.widths.id).toBeLessThanOrEqual(100);
    expect(colLayout.widths.ops).toBeLessThanOrEqual(100);
    expect(colLayout.widths.description).toBeGreaterThan(colLayout.widths.name);
    expect(colLayout.widths.name).toBeGreaterThan(colLayout.widths.types);
    expect(colLayout.widths.id + colLayout.widths.ops).toBeLessThan(colLayout.widths.description);
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(0);
    await pager.locator('.n-pagination-item').filter({hasText:/^2$/}).click();
    await expect(pager).toContainText('第 21–40 条，共 46 条');
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(1);
    const page2IdTh=list.locator('thead th').filter({hasText:'序号'});
    await page2IdTh.locator('.n-data-table-sorter').click();
    // 排序不重置页码（旧 SmartTable 行为）
    await expect(pager).toContainText('第 21–40 条，共 46 条');
    await page.getByRole('button',{name:'清除筛选'}).click();
    await expect(pager).toContainText('第 1–20 条，共 46 条');
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(0);
    await pager.locator('.n-base-selection').click();
    await expect(page.getByText('100 条/页',{exact:true})).toBeVisible();
    await expect(page.getByText('200 条/页',{exact:true})).toBeVisible();
    await page.getByText('50 条/页',{exact:true}).click();
    await expect(list.locator('tbody tr')).toHaveCount(46);
    expect((await pager.innerText()).includes('/ 页')).toBe(false);

    const idTh=list.locator('thead th').filter({hasText:'序号'});
    await expect(idTh.locator('.n-data-table-filter')).toHaveCount(0);
    const opsTh=list.locator('thead th').filter({hasText:'操作'});
    expect(await opsTh.evaluate(el => getComputedStyle(el).position)).toBe('sticky');
    await idTh.locator('.n-data-table-sorter').click();
    await expect(list.locator('tbody tr').first()).toContainText('SC-01');
    await idTh.locator('.n-data-table-sorter').click();
    await expect(list.locator('tbody tr').first()).toContainText('SC-46');
    await idTh.locator('.n-data-table-sorter').click();
    await expect(list.locator('tbody tr').first()).toContainText('SC-01');

    // 表头能力：名称/描述不再提供筛选（序号无筛选），执行范围不再提供排序；仅环境/测试类型/工具依赖/执行范围为多选筛选
    const nameTh=list.locator('thead th').filter({hasText:'名称'});
    const descTh=list.locator('thead th').filter({hasText:'描述'});
    const scopeTh=list.locator('thead th').filter({hasText:'执行范围'});
    await expect(nameTh.locator('.n-data-table-filter')).toHaveCount(0);
    await expect(descTh.locator('.n-data-table-filter')).toHaveCount(0);
    await expect(nameTh.locator('.n-data-table-sorter')).toHaveCount(1);
    await expect(scopeTh.locator('.n-data-table-sorter')).toHaveCount(0);
    await expect(scopeTh.locator('.n-data-table-filter')).toHaveCount(1);
    for (const label of ['环境类型','测试类型','工具依赖','执行范围']) {
        await expect(list.locator('thead th').filter({hasText:label}).locator('.n-data-table-filter')).toHaveCount(1);
    }

    // 多选筛选（环境类型 → SCP）：筛选生效并显示按钮，清除后恢复并隐藏按钮
    const envTh=list.locator('thead th').filter({hasText:'环境类型'});
    await envTh.locator('.n-data-table-filter').click();
    const envMenu=page.locator('.n-popover').filter({hasText:'SCP'});
    await expect(envMenu).toBeVisible();
    await envMenu.getByText('SCP',{exact:true}).click();
    await envMenu.getByRole('button',{name:'确认'}).click();
    await expect(list.locator('tbody tr')).toHaveCount(1);
    await expect(list.locator('tbody')).toContainText('SC-01');
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(1);
    await page.getByRole('button',{name:'清除筛选'}).click();
    await expect(list.locator('tbody tr')).toHaveCount(46);
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(0);

    const search=page.getByRole('textbox',{name:'搜索列表'});
    await search.fill('SC-43');
    await expect(list.locator('tbody tr')).toHaveCount(1);
    await expect(list.locator('tbody')).toContainText('SC-43');
    await expect(search).toBeFocused();
    await expect(page.getByRole('button',{name:'清除筛选'})).toHaveCount(1);
    await page.getByRole('button',{name:'清除筛选'}).click();
    await expect(list.locator('tbody tr')).toHaveCount(46);

    await search.fill('zzz-no-such');
    await expect(pager).toContainText('共 0 条');
    await expect(pager).not.toContainText('第 1–0 条');
    await page.getByRole('button',{name:'清除筛选'}).click();
    await expect(list.locator('tbody tr')).toHaveCount(46);

    await page.getByRole('button',{name:'列设置'}).click();
    const columns=page.locator('.n-popover').filter({hasText:'选择显示列'});
    await expect(columns).toBeVisible();
    await columns.getByText('描述',{exact:true}).click();
    await expect(list.locator('thead th').filter({hasText:'描述'})).toHaveCount(0);
    await columns.getByText('描述',{exact:true}).click();
    await expect(list.locator('thead th').filter({hasText:'描述'})).toHaveCount(1);
    await page.locator('#page-special-check h1').click();
    await expect(columns).toBeHidden();

    await idTh.locator('.n-data-table-sorter').click();
    await expect(list.locator('tbody tr').first()).toContainText('SC-01');
    await idTh.locator('.n-data-table-sorter').click();
    await expect(list.locator('tbody tr').first()).toContainText('SC-46');
    const details = list.locator('tbody tr').filter({hasText:'SC-46'}).getByRole('button',{name:'详情'});
    await details.click();
    const drawerRoot = page.locator('.n-drawer');
    const drawer = page.getByRole('dialog',{name:'检查项详情'});
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('heading',{name:'检查项 46'})).toBeVisible();
    await expect(drawer.getByText('30 秒')).toBeVisible();
    await expect(drawer.getByText('核对配置命令')).toBeVisible();
    await expect(drawer.getByRole('button',{name:'复制检查命令'})).toBeVisible();
    await expect(drawer.getByRole('button',{name:'让 AI 修改此项'})).toBeVisible();
    // 详情排版（naive NDescriptions 属性表 + NCard 代码块 + NCollapse 原始配置）与当前行高亮
    const detailStyles = await page.evaluate(() => {
        const q = s => document.querySelector(s);
        const cs = e => e ? getComputedStyle(e) : null;
        const active = q('#sc-table tbody tr.sc-row-active > td');
        const normal = q('#sc-table tbody tr:not(.sc-row-active) > td');
        return {
            headDisplay: cs(q('.n-drawer .sc-detail-head'))?.display,
            descTableDisplay: cs(q('.n-drawer .n-descriptions-table'))?.display,
            descLabelCount: document.querySelectorAll('.n-drawer .n-descriptions-table-header').length,
            descContentCount: document.querySelectorAll('.n-drawer .n-descriptions-table-content').length,
            descColCount: q('.n-drawer .n-descriptions-table tr:nth-child(2)')?.children.length || 0,
            descLabelSize: cs(q('.n-drawer .n-descriptions-table-header'))?.fontSize,
            codeCardCount: document.querySelectorAll('.n-drawer .n-card.sc-section').length,
            codeCardHeader: cs(q('.n-drawer .n-card.sc-section .n-card-header'))?.display,
            prePadding: cs(q('.n-drawer .sc-pre'))?.padding,
            nameSize: cs(q('.n-drawer .sc-detail-name'))?.fontSize,
            activeBg: cs(active)?.backgroundColor,
            normalBg: cs(normal)?.backgroundColor,
            badgeText: q('.n-drawer .sc-id-badge')?.innerText?.trim(),
        };
    });
    expect(detailStyles.badgeText).toBe('序号 SC-46');
    expect(detailStyles.badgeText.startsWith('#')).toBe(false);
    expect(detailStyles.headDisplay).toBe('flex');
    expect(detailStyles.descTableDisplay).toBe('table');
    expect(detailStyles.descLabelCount).toBe(9);
    expect(detailStyles.descContentCount).toBe(9);
    expect(detailStyles.descColCount).toBe(3);
    expect(detailStyles.descLabelSize).toBe('11px');
    expect(detailStyles.codeCardCount).toBeGreaterThan(0);
    expect(detailStyles.codeCardHeader).toBe('flex');
    expect(detailStyles.prePadding).toBe('10px 12px');
    expect(detailStyles.nameSize).toBe('20px');
    expect(detailStyles.activeBg).not.toBe(detailStyles.normalBg);
    await drawer.getByText('原始配置',{exact:true}).click();
    await expect(drawer.locator('.sc-raw pre')).toContainText('"name": "检查项 46"');
    await drawerRoot.locator('.n-base-close').click();
    await expect(drawer).toBeHidden();

    expect(listLoads).toBe(1);
    await page.getByRole('button',{name:'同步配置'}).click();
    await expect(page.locator('#sc-meta')).toContainText('e5f6ab1');
    expect(listLoads).toBe(2);
    await expect(list.locator('tbody tr')).toHaveCount(46);

    // 窄屏抽屉仍不超出视口（旧样式 width:min(720px,100vw)）
    await page.setViewportSize({width:650,height:800});
    await list.locator('tbody tr').first().getByRole('button',{name:'详情'}).click();
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(600);
    const narrowBox = await drawerRoot.boundingBox();
    expect(narrowBox.width).toBeLessThanOrEqual(650);
    expect(narrowBox.x).toBeGreaterThanOrEqual(0);
    await drawerRoot.locator('.n-base-close').click();
    await expect(drawer).toBeHidden();
});
test('服务端列表分页、行内勾选和展开各自生效',async({page})=>{
    await page.goto(base+'/app.html#/dashboard');
    await expect(page.locator('#page-dashboard')).toBeVisible();
    await page.evaluate(async()=>{
        const host=document.createElement('div');host.id='qa-list';document.querySelector('#page-dashboard').prepend(host);
        const rows=Array.from({length:24},(_,i)=>({id:i+1,name:'环境 '+(i+1)}));
        const table=new SmartTable({containerId:host.id,columns:[{key:'name',label:'环境'}],
            serverSide:true,pageSize:10,pageSizeOptions:[10,20],expandableColumn:'name',expandRowKey:'id',showCheckboxColumn:true,
            renderCheckboxCell:r=>'<td class="st-checkbox-td"><input type="checkbox" aria-label="选择环境 '+r.id+'"></td>',
            renderExpanded:r=>'巡检目标 '+r.id,
            onPageChange:async({page,limit})=>({total:rows.length,data:rows.slice((page-1)*limit,page*limit)})});
        await table._triggerServerLoad();
    });
    const list=page.locator('#qa-list');
    await list.getByText('2',{exact:true}).filter({visible:true}).last().click();
    await expect(list.getByRole('navigation')).toContainText('第 11–20 条，共 24 条');
    await list.getByRole('checkbox',{name:'选择环境 11',exact:true}).check();
    await expect(list.locator('.st-expanded-row')).toHaveCount(0);
    await list.getByText('环境 11',{exact:true}).click();
    await expect(list.locator('.st-expanded-content')).toHaveText('巡检目标 11');
});

test('环境清单使用页面滚动，行内可进入环境升级，机架详情按需打开', async ({page}) => {
    const rows = Array.from({length:18}, (_, index) => ({
        cluster_ip:'192.0.2.'+(index+1), env_name:'测试环境 '+(index+1),
        product:'hci', status:'空闲', monitor_enabled:0,
    }));
    await page.route('**/api/envs*', route => route.fulfill({json:{success:true,data:rows}}));
    await page.route('**/api/hardware/floors', route => route.fulfill({json:{data:[3]}}));
    await page.route('**/api/hardware/topology/3', route => route.fulfill({json:{data:[
        {server_id:17,manage_ip:'192.0.2.17',env_name:'稳定性验证',rack_column:'A',rack_number:2,node_id:4,is_healthy:true},
    ]}}));
    await page.route('**/api/hardware/storage-topology/3', route => route.fulfill({json:{data:[
        {id:17,asset_code:'ST-17',manage_ip:'192.0.2.18',rack_column:'A',rack_number:2,status:'ONLINE'},
    ]}}));
    await page.route('**/api/hardware/server/17', route => route.fulfill({json:{data:{server:{model:'Fixture Server'}}}}));
    await page.goto(base+'/app.html?platform_product=hci#/environments');
    const env = page.locator('#page-environments');
    const header = env.locator('.header');
    const importAction = header.getByRole('button',{name:'导入环境'});
    await expect(importAction).toBeVisible();
    await expect(importAction).toHaveCSS('color','rgb(255, 255, 255)');
    await page.getByRole('button',{name:'切换浅色主题'}).click();
    await expect(importAction).toHaveCSS('background-color','rgb(47, 109, 166)');
    await expect(importAction).toHaveCSS('color','rgb(255, 255, 255)');
    for (const name of ['知识库','专项检查','批量操作']) await expect(env.getByRole('button',{name,exact:true})).toHaveCount(0);
    const list = env.locator('#env-data-view-container');
    await expect(list).toBeVisible();
    await expect(list.locator('.n-data-table')).toBeVisible();
    // 表格不设内层高度限制：由页面容器滚动承载整张表
    await expect.poll(async () => env.evaluate(el => {
        const page = el.querySelector('.env-page');
        return Boolean(page) && page.scrollHeight > page.clientHeight + 1;
    })).toBe(true);
    await expect(list.locator('.n-data-table-base-table-body')).toHaveCSS('max-height', 'none');
    await env.getByRole('button',{name:'机房位置'}).click();
    const device = env.getByRole('button',{name:/192\.0\.2\.17/});
    await expect(device).toBeVisible();
    await expect(env.locator('.hardware-detail-panel')).toHaveCount(0);
    await device.click();
    const detail = env.getByRole('dialog',{name:'设备详情'});
    await expect(detail.getByText('Fixture Server',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(device).toHaveAttribute('aria-pressed','true');
    const storage = env.getByRole('button',{name:/192\.0\.2\.18/});
    await storage.click();
    await expect(detail.getByText('存储设备 ST-17')).toBeVisible();
    await expect(storage).toHaveAttribute('aria-pressed','true');
    await detail.getByRole('button',{name:'关闭'}).click();
    await env.getByRole('button',{name:'环境列表'}).click();
    const row = list.getByRole('row').filter({hasText:'192.0.2.17'});
    // 先滚动到目标行再等滚动事件落定：页面滚动会关闭打开中的「更多」菜单
    await row.getByRole('button',{name:/更多/}).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await row.getByRole('button',{name:/更多/}).click();
    // 行内「更多」菜单挂到 body，避免被吸顶/层叠上下文遮挡
    const rowMenu = page.locator('.env-action-menu');
    await expect(rowMenu.getByRole('menuitem',{name:'升级',exact:true})).toBeVisible();
    await rowMenu.getByRole('menuitem',{name:'升级',exact:true}).click();
    await expect(page).toHaveURL(/#\/upgrades\?tab=create&env=192\.0\.2\.17$/);
    // 普通产品（HCI）环境升级页同样有统一页面标题
    const upgradeHead = page.locator('#page-upgrades .upgrade-head');
    await expect(upgradeHead.getByRole('heading',{name:'环境升级',exact:true})).toBeVisible();
    await expect(upgradeHead).toContainText('当前产品 · HCI');
});

test('监控中心聚合看板、告警、接入与诊断', async ({page}) => {
    const errors=[];
    page.on('pageerror', error=>errors.push(error.message));
    await page.route('**/api/platform-monitor', route => route.fulfill({json:{items:[{id:2,env_key:'fixture',cluster_ip:'192.0.2.10',bound:true,collectors:['node','process']}],attempts:[],can_write:true}}));
    await page.route('**/api/platform-monitor/host-dashboard/2?*', route => route.fulfill({json:{
        start:1710000000,end:1710003600,step:15,panels:[
            {key:'cpu',title:'节点 CPU 使用率',unit:'%',threshold:85,series:[{labels:{name:'node 1'},points:[['2024-03-09T16:00:00Z',21],['2024-03-09T16:10:00Z',31]]}]},
        ],
    }}));
    await page.route('**/api/platform-monitor/alerts', route=>route.fulfill({json:[{name:'CPU 告警',target:'fixture',severity:'warning',state:'firing',summary:'测试告警'}]}));
    await page.route('**/api/platform-monitor/alert-rules', route=>route.fulfill({json:{
        rules:[
            {key:'node_down',title:'主机采集不可达',category:'主机',description:'节点主机采集器连续 1 分钟不可达',enabled:true,threshold:null,threshold_min:null,threshold_max:null,threshold_unit:'',severity:'critical',duration:'1m',default_threshold:null,default_severity:'critical',default_duration:'1m'},
            {key:'node_cpu_high',title:'主机 CPU 使用率过高',category:'主机',description:'主机 CPU 使用率持续超过阈值',enabled:true,threshold:85,threshold_min:1,threshold_max:100,threshold_unit:'%',severity:'warning',duration:'5m',default_threshold:85,default_severity:'warning',default_duration:'5m'},
        ],
        updated_by:'admin',updated_at:'2026-01-01T00:00:00Z',rules_file:'/usr/local/prometheus/rules/ops-platform.yml',can_edit:true,
    }}));
    await page.goto(base+'/app.html?platform_product=hci#/monitor');
    const monitor=page.locator('#page-monitor');
    await expect(monitor.getByRole('heading',{name:'节点 CPU 使用率'})).toBeVisible();
    await expect(monitor.getByRole('img',{name:/指标趋势/}).locator('canvas')).toBeVisible();
    await monitor.getByRole('button',{name:'告警中心'}).click();
    await expect(monitor.getByRole('tab',{name:'实时告警'})).toHaveAttribute('aria-selected','true');
    await expect(monitor.getByRole('cell',{name:'CPU 告警'})).toBeVisible();
    await monitor.getByRole('tab',{name:'告警配置'}).click();
    await expect(monitor.getByText('告警规则配置',{exact:true})).toBeVisible();
    await expect(monitor.locator('.alert-rules-table').getByText('主机采集不可达',{exact:true})).toBeVisible();
    await expect(monitor.getByText('已启用 2 / 共 2 条')).toBeVisible();
    for (const name of ['环境维度','节点维度','进程维度','存储维度','网络维度']) {
        await expect(monitor.getByRole('button',{name,exact:true})).toHaveCount(0);
    }
    await monitor.getByRole('button',{name:'接入管理',exact:true}).click();
    await expect(monitor.getByRole('region',{name:'平台接入清单'})).toBeVisible();
    await expect(monitor.getByText('采集器运维',{exact:true})).toBeVisible();
    await monitor.getByRole('button',{name:'诊断工具',exact:true}).click();
    for (const name of ['泄露检测','MySQL 进程','存储容量','网卡诊断']) {
        await expect(monitor.getByRole('button',{name,exact:true})).toBeVisible();
    }
    expect(errors).toEqual([]);
});

test('环境列表行在右侧抽屉展示环境和导入节点，保留行内操作', async ({page}) => {
    const rows = [
        {
            cluster_ip:'192.0.2.21', env_key:'cluster-192.0.2.21', env_type:'CLUSTER',
            env_name:'稳定性集群甲', product:'hci', version:'7.0.1', arch:'x86_64', status:'使用中',
            user_info:'测试负责人甲', purpose:'稳定性回归', monitor_enabled:0,
        },
        {
            env_key:'single-22', env_id:22, env_type:'SINGLE', display_name:'单节点环境乙',
            env_name:'单节点环境乙', manage_ip:'192.0.2.22', product:'hci', status:'空闲',
            user_info:'测试负责人乙', monitor_enabled:0,
        },
    ];
    const node = (node_id, manage_ip, esn) => ({
        node_id, manage_ip, node_type:'计算', is_virtual:false, brand:'示例品牌', model:'型号-A', esn,
    });
    await page.route('**/api/envs*', route => route.fulfill({json:{success:true,data:rows}}));
    await page.route('**/api/hardware/env/192.0.2.21', route => route.fulfill({json:{
        env:rows[0], cluster:{cluster_ip:'192.0.2.21',node_count:2}, nodes:[], node_health:'2/2', product:'HCI',
    }}));
    await page.route('**/api/environments/nodes', route => {
        const key = route.request().postDataJSON().env_key;
        const nodes = key === rows[0].env_key
            ? [node(1,'198.51.100.11','ESN-已导入'),node(2,'198.51.100.12','ESN-未导入')]
            : [node(3,'198.51.100.22','ESN-单节点')];
        return route.fulfill({json:{success:true,nodes}});
    });
    await page.route('**/api/environments/imported-nodes', route => {
        const key = route.request().postDataJSON().env_key;
        return route.fulfill({json:{success:true,node_ids:key === rows[0].env_key ? [1] : []}});
    });

    await page.route('**/api/hardware/node/*', route => route.fulfill({json:{
        cpu:[{model:'示例节点 CPU', core_count:32}],
    }}));

    await page.setViewportSize({width:1440,height:900});
    await page.goto(base+'/app.html?platform_product=hci#/environments');
    const list = page.locator('#env-data-view-container');
    const drawer = page.getByRole('dialog',{name:'环境详情',exact:true});
    const cluster = list.getByRole('row').filter({hasText:'192.0.2.21'});
    const single = list.getByRole('row').filter({hasText:'单节点环境乙'});
    await expect(cluster).toHaveAttribute('aria-haspopup','dialog');
    await expect(cluster).toHaveAttribute('tabindex','0');
    await expect(list.locator('thead th').first()).toHaveCSS('font-size','11px');
    await expect(cluster.locator('td').first()).toHaveCSS('font-size','12px');
    await expect(cluster.locator('.env-list-name')).toHaveCSS('white-space','nowrap');
    await expect(cluster.locator('.env-list-address')).toHaveCSS('white-space','nowrap');
    await expect(drawer).toBeHidden();

    const more = cluster.getByRole('button',{name:/更多/});
    await more.click();
    const rowMenu = page.locator('.env-action-menu');
    await expect(rowMenu.getByRole('menuitem',{name:'升级',exact:true})).toBeVisible();
    await expect(rowMenu.getByText('详情',{exact:true})).toHaveCount(0);
    await expect(drawer).toBeHidden();
    await more.click();

    await cluster.getByText('测试负责人甲',{exact:true}).click();
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('192.0.2.21');
    await expect(drawer).toContainText('稳定性集群甲');
    await expect(drawer).toContainText('7.0.1');
    await expect(drawer).toContainText('测试负责人甲');
    await expect(drawer.getByRole('heading',{name:'节点清单',exact:true})).toBeVisible();
    await expect(drawer.getByText('ESN-已导入',{exact:true})).toBeVisible();
    await expect(drawer.getByText('ESN-未导入',{exact:true})).toHaveCount(0);
    await expect(drawer).not.toContainText('├─');
    await expect(list.locator('.st-expanded-row')).toHaveCount(0);
    await expect.poll(async () => {
        const box = await drawer.boundingBox();
        return box && box.x > 0 && Math.abs(box.x + box.width - 1440) <= 2;
    }).toBe(true);

    await drawer.getByRole('button',{name:'硬件详情',exact:true}).click();
    await expect(drawer.getByRole('heading',{name:'节点硬件详情',exact:true})).toBeVisible();
    await expect(drawer.getByText('示例节点 CPU',{exact:true})).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(cluster).toBeFocused();

    await page.setViewportSize({width:390,height:844});
    await expect(single).toHaveAttribute('tabindex','0');
    await single.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('单节点环境乙');
    await expect(drawer.getByText('ESN-单节点',{exact:true})).toBeVisible();
    await expect(drawer).not.toContainText('ESN-已导入');
    await expect.poll(async () => {
        const box = await drawer.boundingBox();
        return box && box.x >= -1 && box.x + box.width <= 391;
    }).toBe(true);

    await drawer.getByRole('button',{name:'关闭',exact:true}).click();
    await expect(drawer).toBeHidden();
    await expect(single).toBeFocused();

    await page.setViewportSize({width:1440,height:900});
    // 视图固定为列表：不再提供分组切换
    await expect(page.getByRole('button',{name:'分组',exact:true})).toHaveCount(0);
    await cluster.focus();
    await cluster.press('Enter');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('稳定性集群甲');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(cluster).toBeFocused();
});

test('运维看板显示当前产品的统计和异常，支持刷新与模块跳转', async ({ page }) => {
    const dashboardPaths = [
        '/api/dashboard/monitor-summary',
        '/api/dashboard/health-summary',
        '/api/dashboard/ops-summary',
        '/api/dashboard/summary',
        '/api/testclaw/stats',
        '/api/dashboard/anomalies',
        '/api/testclaw/env-stats',
    ];
    const requestedProducts = new Map();
    let refresh = false;
    let failRefresh = false;
    const initial = {
        '/api/dashboard/monitor-summary': { total: 21, monitored: 17, collectErrors: ['192.0.2.35'] },
        '/api/dashboard/health-summary': { total: 27, offlineAlerts: 3, storageAlerts: 2 },
        '/api/dashboard/ops-summary': { total: 27, anyEnabled: 22, issueCount: 4 },
        '/api/dashboard/summary': { suite: { total: 20, completed: 15, failed: 3, running: 1, pending: 1 } },
        '/api/testclaw/stats': {
            stability: { total: 12, completed: 8, unconfirmed: 2 },
            reliability: { total: 9, completed: 6, unconfirmed: 1 },
        },
        '/api/dashboard/anomalies': { data: [
            { level: 'critical', message: '采集异常测试记录', env_ip: '192.0.2.35', time: '2026-11-20T08:00:00Z' },
            { level: 'warning', message: '环境存储容量预警', env_ip: '192.0.2.42', time: '2026-11-20T09:00:00Z' },
        ] },
        '/api/testclaw/env-stats': { data: [{ suspected_bug: 1, pending: 0 }, { suspected_bug: 0, pending: 2 }] },
    };
    await page.route(url => dashboardPaths.includes(url.pathname), route => {
        const request = route.request();
        const url = new URL(request.url());
        requestedProducts.set(url.pathname, request.headers()['x-platform-product']);
        if (failRefresh && url.pathname === '/api/dashboard/summary') {
            return route.fulfill({ status: 503, json: { error: 'fixture temporarily unavailable' } });
        }
        const json = refresh && url.pathname === '/api/dashboard/summary'
            ? { suite: { total: 20, completed: 10, failed: 8, running: 1, pending: 1 } }
            : initial[url.pathname];
        return route.fulfill({ json });
    });

    await page.route('**/api/envs*', route => route.fulfill({ json: { success: true, data: [{
        cluster_ip: '192.0.2.35', env_key: 'cluster-192.0.2.35', env_type: 'CLUSTER',
        env_name: '采集异常环境', product: 'hci', version: '7.0.1', status: '使用中',
    }] } }));
    await page.route('**/api/hardware/env/192.0.2.35', route => route.fulfill({ json: {
        cluster: { cluster_ip: '192.0.2.35', node_count: 1 }, nodes: [], node_health: '1/1', product: 'HCI',
    } }));
    await page.route('**/api/environments/nodes', route => route.fulfill({ json: { success: true, nodes: [{
        node_id: 1, manage_ip: '198.51.100.35', node_type: '计算', is_virtual: false, brand: '示例', model: '型号-A', esn: 'QA-35',
    }] } }));
    await page.route('**/api/environments/imported-nodes', route => route.fulfill({ json: { success: true, node_ids: [1] } }));

    await page.goto(base + '/app.html?platform_product=hci#/dashboard');
    const dashboard = page.locator('#page-dashboard');
    await expect(dashboard.getByRole('heading', { name: '运维看板', exact: true })).toBeVisible();
    const kpis = dashboard.locator('#dashboard-kpi-grid');
    await expect(kpis).toContainText('75%');
    await expect(kpis).toContainText('24/27');
    await expect(kpis).toContainText('17');
    await expect(dashboard.getByText('采集异常测试记录', { exact: true })).toBeVisible();
    await expect(dashboard.getByText('环境存储容量预警', { exact: true })).toBeVisible();
    expect([...requestedProducts.keys()].sort()).toEqual([...dashboardPaths].sort());
    expect([...new Set(requestedProducts.values())]).toEqual(['hci']);

    refresh = true;
    await dashboard.getByRole('button', { name: '刷新', exact: true }).click();
    await expect(kpis).toContainText('50%');

    failRefresh = true;
    await dashboard.getByRole('button', { name: '刷新', exact: true }).click();
    await expect(dashboard.locator('#dashboard-status')).toContainText('测试套');
    await expect(kpis).toContainText('50%');
    failRefresh = false;

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dashboard.getByRole('heading', { name: '运维看板', exact: true })).toBeVisible();
    await expect.poll(() => dashboard.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await dashboard.getByText('查看告警', { exact: true }).click();
    await expect(page).toHaveURL(/platform_product=hci#\/monitor\?tab=alerts$/);
    await expect(page.locator('#page-monitor')).toBeVisible();
    await page.goBack();
    await expect(kpis).toContainText('50%');

    await dashboard.locator('#dashboard-issue-summary').getByText('192.0.2.35', { exact: true }).click();
    await expect(page).toHaveURL(/platform_product=hci#\/environments\?envIp=192\.0\.2\.35$/);
    const details = page.getByRole('dialog', { name: '环境详情', exact: true });
    await expect(details).toBeVisible();
    await expect(details).toContainText('采集异常环境');
    await expect(details).toContainText('QA-35');
    await page.keyboard.press('Escape');
    await page.goBack();
    await expect(kpis).toContainText('50%');

    for (const [route, pageId] of [
        ['test-suite', 'page-test-suite'],
        ['ops', 'page-ops'],
        ['environments', 'page-environments'],
        ['monitor', 'page-monitor'],
    ]) {
        await kpis.locator(`a[href="#/${route}"]`).click();
        await expect(page.locator('#' + pageId)).toBeVisible();
        await page.goBack();
        await expect(kpis).toContainText('50%');
    }
});

test('模型库展示类型目录、搜索筛选、字段表与使用场景页签', async({page})=>{
    const cpuSpec = {
        id:'fault/CpuBurn', name:'CpuBurn', group:'L1_hardware', products:['HCI'],
        search_terms:['CpuBurn','stress-ng'], capability:'能力: CPU 压测\n影响: 只读\n# TODO: 待审核',
        docstring:'CPU 文档', script:'scripts/cpu.py', handler:'cpu_handler', model_title:'故障模型',
        interfaces:[{name:'run', input:{name:'RunIn', fields:[
            {name:'minutes', type:'int', required:true, default:5, description:'时长', unit:'分钟', range:'1-60', example:10},
        ]}, output:{name:'RunOut', fields:[]}}],
    };
    const catalog = {success:true, data:{
        summary:{models:2, specs:3, interfaces:1},
        usage_scenarios:{note:'场景说明'},
        models:[
            {key:'fault', title:'故障模型', name:'fault', description:'故障描述', spec_count:2, specs:[
                {id:'fault/sampleDemo', name:'sampleDemo', group:'示例', search_terms:['sample'], interfaces:[]},
                {...cpuSpec, interfaces:[]},
            ]},
            {key:'net', title:'网络模型', name:'net', description:'网络描述', spec_count:1, specs:[
                {id:'net/ping', name:'Ping', group:'', search_terms:['ping'], interfaces:[]},
            ]},
        ],
    }};
    await page.route(url => url.pathname === '/api/testclaw/model-library' || url.pathname === '/api/testclaw/model-library/spec',
        route => {
            const u = new URL(route.request().url());
            if (u.pathname.endsWith('/spec')) {
                const id = u.searchParams.get('id');
                return route.fulfill({json:{success:true, data:id === 'fault/CpuBurn' ? cpuSpec : {id, name:id === 'net/ping' ? 'Ping' : id.split('/').pop(), interfaces:[]}}});
            }
            return route.fulfill({json:catalog});
        });

    await page.goto(base+'/app.html?platform_product=hci#/model-library');
    const pageRoot = page.locator('#page-model-library');
    await expect(pageRoot).toBeVisible();
    await expect(pageRoot.getByRole('heading', {name:'模型库', exact:true})).toBeVisible();
    await expect(page.getByRole('heading', {name:'CpuBurn', exact:true})).toBeVisible();
    // 页头不再显示「N 个模型 · N 个类型 · N 个接口」汇总，标题与下方选项卡保留统一间距
    await expect(pageRoot.locator('#ml-sub')).toHaveCount(0);
    await expect(pageRoot.locator('.header')).not.toContainText('个模型');
    const modelHeaderGap = await page.evaluate(() => {
        const header = document.querySelector('#page-model-library .header');
        const tabs = document.querySelector('#page-model-library .ml-tabs');
        return tabs.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    });
    expect(modelHeaderGap).toBeGreaterThanOrEqual(23);
    expect(modelHeaderGap).toBeLessThanOrEqual(28);
    await expect(pageRoot.locator('#ml-count')).toContainText('3 个类型');
    await expect(pageRoot.locator('#ml-spec-meta')).toContainText('故障模型');
    await expect(pageRoot.locator('#ml-spec-view')).toContainText('CPU 文档');
    await expect(pageRoot.locator('#ml-spec-view')).toContainText('能力');
    await expect(pageRoot.locator('table[aria-label="入参字段"] tbody tr')).toHaveCount(1);
    await expect(pageRoot.locator('table[aria-label="入参字段"]')).toContainText('minutes');
    await expect(pageRoot.locator('table[aria-label="入参字段"]')).toContainText('必填');
    await expect(pageRoot.locator('table[aria-label="出参字段"]')).toContainText('无字段');

    const search = pageRoot.getByRole('searchbox', {name:'搜索模型、类型或字段'});
    // 搜索框文字/占位符不允许贴边或超出输入框：naive-ui 包装层 34px 高、13px 字，placeholder 在内边距以内
    const searchGeom = await pageRoot.locator('.ml-catalog-head .n-input').evaluate((wrap) => {
        const input = wrap.querySelector('input');
        const ph = wrap.querySelector('.n-input__placeholder');
        const wr = wrap.getBoundingClientRect();
        const ir = input.getBoundingClientRect();
        const pr = ph.getBoundingClientRect();
        const cs = getComputedStyle(input);
        return {
            wr: {x:wr.x,y:wr.y,w:wr.width,h:wr.height},
            ir: {x:ir.x,y:ir.y,w:ir.width,h:ir.height},
            pr: {x:pr.x,y:pr.y,w:pr.width,h:pr.height},
            fontSize: cs.fontSize,
            inputId: input.id,
            inputPadding: cs.padding,
            inputBorder: cs.borderTopWidth,
        };
    });
    expect(searchGeom.wr.h).toBeCloseTo(34, 1);
    expect(searchGeom.ir.h).toBeLessThanOrEqual(searchGeom.wr.h + 0.5);
    expect(searchGeom.ir.w).toBeLessThanOrEqual(searchGeom.wr.w + 0.5);
    expect(searchGeom.pr.x).toBeGreaterThanOrEqual(searchGeom.wr.x + 8);
    expect(searchGeom.pr.x + searchGeom.pr.w).toBeLessThanOrEqual(searchGeom.wr.x + searchGeom.wr.w - 8);
    expect(searchGeom.pr.y).toBeGreaterThanOrEqual(searchGeom.wr.y - 0.5);
    expect(searchGeom.pr.y + searchGeom.pr.h).toBeLessThanOrEqual(searchGeom.wr.y + searchGeom.wr.h + 0.5);
    expect(searchGeom.fontSize).toBe('13px');
    expect(searchGeom.inputId).toBe('ml-search-input');
    expect(searchGeom.inputPadding).toBe('0px');
    expect(searchGeom.inputBorder).toBe('0px');
    // hover 背景变 --surface-2，focus 背景保持 --surface-3（旧 filter-input 行为）
    const resolveCssVar = (name) => page.evaluate((varName) => {
        const d = document.createElement('div');
        d.style.backgroundColor = `var(${varName})`;
        document.body.appendChild(d);
        const color = getComputedStyle(d).backgroundColor;
        d.remove();
        return color;
    }, name);
    const surface2 = await resolveCssVar('--surface-2');
    const surface3 = await resolveCssVar('--surface-3');
    const searchBox = pageRoot.locator('.ml-catalog-head .n-input');
    await searchBox.hover();
    await expect.poll(() => searchBox.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(surface2);
    await searchBox.click();
    await page.mouse.move(5, 5);
    await expect.poll(() => searchBox.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(surface3);
    await search.fill('stress-ng');
    await expect(pageRoot.locator('#ml-count')).toContainText('全库检索 · 1 个类型');
    await expect(pageRoot.locator('.ml-spec-item')).toHaveCount(1);
    await search.fill('nope');
    await expect(pageRoot.locator('#ml-tree')).toContainText('没有匹配的类型。');
    await search.fill('');

    await pageRoot.locator('.ml-index-model[data-ml-key="net"]').click();
    await expect(pageRoot.locator('#ml-spec-title')).toHaveText('Ping');
    await expect(pageRoot.locator('.ml-model-head')).toHaveCount(1);
    await pageRoot.locator('.ml-index-model[data-ml-key="net"]').click();
    await expect(pageRoot.locator('.ml-model-head')).toHaveCount(2);

    await pageRoot.locator('#ml-tab-scenes').click();
    await expect(pageRoot.locator('#ml-panel-scenes')).toContainText('场景说明');
    await pageRoot.locator('#ml-tab-specs').click();
    await expect(pageRoot.locator('#ml-panel-specs')).toBeVisible();
});
