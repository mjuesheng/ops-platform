'use strict';
const {test,expect}=require('@playwright/test');
const express=require('express');
const path=require('node:path');
let server, base;
test.beforeAll(async()=>{
    const app=express();
    app.get('/api/platform-products',(_req,res)=>res.json({items:[{code:'hci',label:'HCI'}]}));
    app.get('/api/auth/userinfo',(_req,res)=>res.json({success:true,data:{name:'qa'}}));
    app.use('/api', (_req,res)=>res.json({success:true,data:[],items:[]}));
    app.use(express.static(path.resolve(__dirname,'../../Web_UI')));
    server=await new Promise(resolve=>{const listening=app.listen(0,'127.0.0.1',()=>resolve(listening));});
    base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{if(server)await new Promise(resolve=>server.close(resolve));});
test('环境导入支持名称筛选、集群节点子集和单节点，信息同步回写后刷新',async({page})=>{
    const clusters=[
        {id:7,env_key:'cluster-192.0.2.9',env_type:'CLUSTER',cluster_ip:'192.0.2.9',env_name:'版本验证环境',product:'HCI',version:'7.0.0',arch:'x86',node_count:2,exists:false},
        {id:11,env_key:'single-11',env_type:'SINGLE',manage_ip:'192.0.2.12',env_name:'验证单节点',product:'HCI',node_count:1,exists:false},
    ];
    let loads=0;
    await page.route('**/api/envs',route=>{loads++;return route.fulfill({json:{success:true,data:[]}})});
    await page.route('**/api/hardware/clusters/search?*',route=>route.fulfill({json:{data:clusters}}));
    await page.route('**/api/environments/nodes',route=>route.fulfill({json:{success:true,nodes:[
        {node_id:123,manage_ip:'192.0.2.10',node_type:'主机',brand:'Vendor',model:'A'},
        {node_id:124,manage_ip:'192.0.2.11',node_type:'主机',brand:'Vendor',model:'B'},
    ]}}));
    let payload;
    await page.route('**/api/environments/import',route=>{
        payload=route.request().postDataJSON();
        clusters.forEach(row=>row.exists=true);
        return route.fulfill({json:{success:true,imported:2,updated:0,failed:0}});
    });
    await page.route('**/api/hardware/clusters/sync-all',route=>{
        expect(route.request().method()).toBe('POST');
        expect(route.request().headers()['x-platform-product']).toBe('hci');
        return route.fulfill({json:{success:true,total:2,synced:1,updated:1,missing:['single-11'],failed:0}});
    });
    await page.goto(base+'/app.html?platform_product=hci#/environments');
    await page.getByRole('button',{name:'导入环境',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'从环境管理平台导入'});
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('搜索 IP 或名称').fill('版本验证');
    await dialog.getByRole('button',{name:'查询',exact:true}).click();
    await expect(dialog.getByText('版本验证环境')).toBeVisible();
    await expect(dialog.getByText('验证单节点')).toHaveCount(0);
    await dialog.getByPlaceholder('搜索 IP 或名称').clear();
    await dialog.getByRole('button',{name:'查询',exact:true}).click();
    const cluster=dialog.getByRole('row').filter({hasText:'192.0.2.9'});
    await cluster.getByRole('button',{name:'选择节点'}).click();
    const nodes=page.getByRole('dialog',{name:'选择导入节点'});
    await nodes.getByRole('checkbox',{name:'选择节点 192.0.2.11'}).uncheck();
    await nodes.getByRole('button',{name:'确认节点'}).click();
    await expect(cluster.getByRole('checkbox')).toBeChecked();
    await dialog.getByRole('checkbox',{name:'选择 192.0.2.12',exact:true}).check();
    await dialog.getByRole('button',{name:'导入选中',exact:true}).click();
    await expect(dialog.getByText(/导入完成.*新增 2 个/)).toBeVisible();
    expect(payload.clusters).toEqual([
        {env_key:'cluster-192.0.2.9',env_id:7,env_type:'CLUSTER',cluster_ip:'192.0.2.9',selected_node_ids:[123],source_product:'HCI'},
        {env_key:'single-11',env_id:11,env_type:'SINGLE',cluster_ip:null,source_product:'HCI'},
    ]);
    await expect(dialog.locator('.env-import-state.is-imported')).toHaveCount(2);
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    const previous=loads;
    await page.getByRole('button',{name:'同步信息',exact:true}).click();
    await expect(page.getByText('已同步 1 / 2 个环境 · 版本更新 1 个 · 硬件库无记录 1 个')).toBeVisible();
    await expect.poll(()=>loads).toBeGreaterThan(previous);
    await page.setViewportSize({width:390,height:750});
    await page.getByRole('button',{name:'导入环境',exact:true}).click();
    expect((await dialog.boundingBox()).width).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
});
