'use strict';
const {test,expect} = require('@playwright/test');
const path = require('node:path');

test('监控接入选择采集面并显示对应产品的持久回执', async ({page}) => {
    const express=require('express'),app=express(),root=path.resolve(__dirname,'../../Web_UI');
    app.use(express.static(root));
    app.get('/',(_q,res)=>res.sendFile(path.join(root,'app.html')));
    app.get('/api/platform-products',(_q,res)=>res.json({items:[{code:'hci',name:'HCI'}]}));
    app.use('/api',(_q,res)=>res.json({success:true,data:[]}));
    const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    try {
    let received;
    await page.route('**/api/platform-monitor**', r => {
        expect(r.request().headers()['x-platform-product']).toBe('hci');
        if (r.request().method()==='POST') {
            received=r.request().postDataJSON();
            return r.fulfill({status:202,json:{attempt_id:'job-1'}});
        }
        return r.fulfill({json:{can_write:true,upstream_available:true,connection_error:'',
            items:[{id:1,cluster_ip:'192.0.2.5',env_key:'cluster-192.0.2.5',candidates:[],configured:false,
                bound:!!received,collectors:received?['node','k8s']:[]}],
            attempts:received?[{id:'job-1',cluster_ip:'192.0.2.5',operation:'onboard',state:'succeeded',actor:'qa',
                steps:['监控平台已确认接入','已登记看板 HCI-192.0.2.5-K8s']}]:[]}});
    });
    await page.goto('http://127.0.0.1:'+server.address().port+'/?platform_product=hci#monitor');
    await page.getByRole('button',{name:'接入管理',exact:true}).click();
    const inventory=page.getByRole('region',{name:'平台接入清单'});
    await inventory.getByRole('button',{name:'接入监控'}).click();
    const dialog=page.getByRole('dialog',{name:'监控平台接入'});
    await expect(dialog.getByRole('button',{name:'接入或关联'})).toBeDisabled();
    await dialog.locator('input[aria-label="采集口令"]').fill('fixture-only');
    await dialog.getByRole('checkbox',{name:'进程',exact:true}).click();
    await dialog.getByRole('checkbox',{name:'K8s',exact:true}).click();
    page.once('dialog',confirm=>confirm.accept());
    await dialog.getByRole('button',{name:'接入或关联'}).click();
    await expect(dialog.getByText('已登记看板 HCI-192.0.2.5-K8s')).toBeVisible();
    expect(received).toEqual({env_id:1,components:['node','k8s'],collect_password:'fixture-only'});
    await dialog.getByRole('button',{name:'关闭'}).click();
    await expect(dialog).toBeHidden();
    await expect(inventory.getByText('已绑定',{exact:true})).toBeVisible();
    } finally {await new Promise(resolve=>server.close(resolve));}
});

test('监控登录在本机使用测试会话，关闭测试入口后走 IDTrust', async ({page}) => {
    const express = require('express');
    const app = express();
    const root = path.resolve(__dirname, '../../Web_UI');
    let allowTestLogin = true;
    let authRedirects = 0;
    let testAttempts = 0;
    app.use(express.json());
    app.use(express.static(root));
    app.get('/', (_req, res) => res.sendFile(path.join(root, 'app.html')));
    app.get('/api/platform-products', (_req, res) => res.json({items:[{code:'hci',name:'HCI'}]}));
    app.post('/api/auth/test-login', (req, res) => {
        testAttempts++;
        if (!allowTestLogin) return res.status(404).json({success:false});
        if (req.get('origin') !== base || !req.is('application/json')) return res.sendStatus(403);
        res.cookie('dfx_platform_session', 'test-session', {httpOnly:true, sameSite:'lax'});
        res.json({success:true, data:{id:'dfx-test:viewer',role:'viewer'}});
    });
    app.get('/api/auth/login', (req, res) => {
        authRedirects++;
        res.json({authorizeUrl:base+'/oauth-fixture', module:req.query.platform_module});
    });
    app.get('/api/platform-monitor', (req, res) => {
        if (!req.headers.cookie?.includes('dfx_platform_session=test-session')) {
            return res.status(401).json({error:'请登录', code:'PLATFORM_LOGIN_REQUIRED'});
        }
        res.json({items:[], attempts:[], can_write:false, upstream_available:true});
    });
    app.get('/oauth-fixture', (_req, res) => res.send('IDTrust fixture'));
    app.use('/api', (_req, res) => res.json({success:true, data:[]}));
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    const initial = base + '/?platform_product=hci#monitor';

    async function openLogin() {
        await page.goto(initial);
        await page.waitForFunction(() => window.PlatformMonitor?.open);
        await page.evaluate(() => window.PlatformMonitor.open());
        const dialog = page.getByRole('dialog', {name:'监控平台接入'});
        await expect(dialog.getByRole('button', {name:'登录监控中心'})).toBeVisible();
        return dialog.getByRole('button', {name:'登录监控中心'});
    }

    try {
        const login = await openLogin();
        const reload = page.waitForEvent('domcontentloaded');
        await login.click();
        await reload;
        expect(testAttempts).toBe(1);
        expect(authRedirects).toBe(0);
        await expect(page).toHaveURL(/platform_product=hci#\/?monitor$/);
        expect((await page.context().cookies(base)).some(cookie => cookie.name === 'dfx_platform_session')).toBeTruthy();

        await page.context().clearCookies();
        allowTestLogin = false;
        await (await openLogin()).click();
        await expect(page).toHaveURL(base + '/oauth-fixture');
        expect(testAttempts).toBe(2);
        expect(authRedirects).toBe(1);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
