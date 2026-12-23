'use strict';
const express = require('express');
const session = require('./platform-session');
const {productCodes, canonicalProduct, nameFor} = require('./product-codes');
const codePattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
function catalog() {
    return productCodes.map(code => ({code,name:nameFor(code),parent:null}));
}
function scope(req, res, next) {
    const header = req.get('x-platform-product');
    const query = req.query.platform_product;
    if (header !== undefined && query !== undefined && header !== query) return res.status(400).json({error:'请求的产品范围不一致'});
    const code = header ?? query;
    if (code === undefined || code === 'all') req.productCode = null;
    else if (typeof code === 'string' && codePattern.test(code) && catalog().some(p => p.code === code)) req.productCode = code;
    else return res.status(400).json({error:'无效的产品范围'});
    res.vary('X-Platform-Product');
    if (req.productCode) res.set('Cache-Control','private, no-store');
    next();
}
function router(pool, hardware = require('../../export_service/hardware_adapter')) {
    const routes = express.Router();
    const run = fn => (req,res,next) => Promise.resolve(fn(req,res)).catch(next);
    routes.get('/', (_req,res) => res.json({items:catalog()}));
    routes.use(session.authorize);
    routes.get('/session', (req,res) => res.json({actor:req.platformActor}));
    routes.use((req,res,next) => req.platformActor.role === 'admin' ? next() : res.status(403).json({error:'环境归属管理需要管理员权限'}));
    routes.get('/assignments',run(async (req,res) => {
        const [items] = await pool.query('SELECT id,env_key,cluster_ip,platform_product_code FROM env_info ORDER BY env_key,id');
        res.json({items});
    }));
    routes.put('/assignments/:id',run(async (req,res) => {
        const id = Number(req.params.id), {code, previous} = req.body || {};
        const eligible = v => v === null || catalog().some(p=>p.code===v);
        if (!Number.isSafeInteger(id) || id <= 0 || !eligible(code) || !eligible(previous)) return res.status(400).json({error:'环境或产品无效'});
        const [result] = await pool.query('UPDATE env_info SET platform_product_code=? WHERE id=? AND platform_product_code <=> ?',[code,id,previous]);
        if (!result.affectedRows) return res.status(409).json({error:'环境归属已变更，请刷新后重试'});
        res.json({id,code});
    }));
    routes.post('/sync',run(async (_req,res) => {
        const [rows] = await pool.query('SELECT id,env_key FROM env_info WHERE platform_product_code IS NULL ORDER BY id');
        const codes = new Set(catalog().map(p => p.code));
        let assigned = 0;
        for (let offset = 0; offset < rows.length; offset += 200) {
            const batch = rows.slice(offset,offset+200);
            const candidates = await hardware.getBatchByKeys(batch.map(r=>r.env_key));
            for (const row of batch) {
                const evidence = canonicalProduct(candidates.get(row.env_key)?.sourceProduct);
                if (!codes.has(evidence)) continue;
                const [update] = await pool.query('UPDATE env_info SET platform_product_code=? WHERE id=? AND env_key=? AND platform_product_code IS NULL',
                    [evidence,row.id,row.env_key]);
                assigned += update.affectedRows;
            }
        }
        res.json({assigned,remaining:rows.length-assigned});
    }));
    return routes;
}
module.exports = {catalog,scope,router};

