'use strict';

const express = require('express');
const { ownsAll, ownsEnvironments, canonicalProduct, ids } = require('./pipeline_product_scope');

function outside(message = '目标不属于当前产品') {
    throw Object.assign(new Error(message), { status: 409 });
}

function createPipelineProductGuard(pool) {
    const router = express.Router();
    router.use((req, res, next) => {
        const path = String(req.path || req.url || '').split('?')[0].replace(/\/$/, '');
        const requiresProduct = path === '/api/pipelines/sync-builds-batch'
            || path === '/api/pipelines/sync-builds-progress'
            || /^\/api\/pipelines\/[^/]+\/spec-results$/.test(path);
        if (requiresProduct && !req.productCode) {
            return res.status(400).json({ code: 1, msg: '请求必须指定产品范围', error: '请求必须指定产品范围' });
        }
        next();
    });
    function on(method, paths, check) {
        router[method](paths, async (req, res, next) => {
            if (!req.productCode) return next();
            const body = req.body || {};
            async function owns(table, key, raw) {
                const keys = ids(raw);
                if (!await ownsAll(pool, req.productCode, table, key, keys)) outside();
                if (table === 'pipeline_info' && key === 'id' && keys.length) {
                    const [rows] = await pool.query('SELECT pipeline_id FROM pipeline_info WHERE id IN (?)',[keys]);
                    const targets = rows.map(row => row.pipeline_id).filter(Boolean);
                    if (!await ownsAll(pool, req.productCode, table, 'pipeline_id', targets)) outside();
                }
            }
            const env = async raw => {
                if (!await ownsEnvironments(pool, req.productCode, raw)) outside('环境归属与当前产品不一致');
            };
            const pipe = raw => owns('pipeline_info', 'pipeline_id', raw);
            const config = raw => owns('pipeline_config', 'id', raw);
            const tasks = raw => env((Array.isArray(raw) ? raw : []).flatMap(task => {
                const variables = task?.variables;
                if (Array.isArray(variables)) return variables.filter(v => v?.name === 'ENV_VERSION').map(v => v.value);
                return variables?.ENV_VERSION?.value || variables?.ENV_VERSION || [];
            }));
            const product = code => { if (code && canonicalProduct(code) !== req.productCode) outside(); };
            try {
                await check({ req, body, params: req.params, owns, env, pipe, config, tasks, product });
                next();
            } catch (err) {
                const message = err.status ? err.message : '无法校验当前产品目标';
                res.status(err.status || 503).json({ code: 1, msg: message, error: message });
            }
        });
    }
    on('post', ['/api/batch-ops/execute', '/api/batch-ops/upload', '/api/batch-ops/vm-clean'], ({ body, env }) => env(body.env_ips));
    on('post', '/api/pipelines', async ({ req, body, product, env }) => {
        product(body.product);
        body.product ||= req.productCode.toUpperCase();
        await env(body.env_version);
        if (body.pipeline_id) {
            const [existing] = await pool.query('SELECT product FROM pipeline_info WHERE pipeline_id=?',[body.pipeline_id]);
            if (existing.some(row => canonicalProduct(row.product) !== req.productCode)) outside();
        }
    });
    on('get', '/api/crh/pipeline-tree', ({ req, product }) => product(req.query.product));
    on('post', '/api/pipelines/sync-builds', ({ body, pipe }) => pipe(body.pipeline_id));
    on('post', '/api/pipelines/:pipeline_id/sync-builds', ({ params, pipe }) => pipe(params.pipeline_id));
    on('post', '/api/pipelines/sync-builds-batch', async ({ body, pipe }) => {
        const pipelineIds = Array.isArray(body.pipeline_ids) ? body.pipeline_ids : [];
        if (pipelineIds.length > 50) outside('一次最多同步 50 个测试套');
        await pipe(pipelineIds);
    });
    on('get', '/api/pipelines/:pipeline_id/spec-results', ({ params, pipe }) => pipe(params.pipeline_id));
    on('get', '/api/pipelines/:id/crh-timed-tasks', ({ params, owns, pipe }) =>
        /^\d+$/.test(params.id) ? owns('pipeline_info', 'id', params.id) : pipe(params.id));
    on('put', '/api/pipelines/:id', async ({ params, body, owns, pipe, env }) => {
        await owns('pipeline_info', 'id', params.id);
        await pipe(body.pipeline_id);
        await env(body.env_version);
    });
    on('delete', '/api/pipelines/:id', ({ params, owns }) => owns('pipeline_info', 'id', params.id));
    on('post', ['/api/pipelines/batch-edit','/api/pipelines/batch-move'], async ({ body, owns, product, env, tasks }) => {
        await owns('pipeline_info', 'id', body.pipeline_ids);
        product(body.target?.product);
        if (['add_env','remove_env','overwrite_env'].includes(body.action)) await env(body.values);
        if (body.action === 'delete_env_timed_tasks') await env(body.values?.env || body.values?.target_env);
        if (body.action === 'update_timed_tasks') await tasks(body.timed_tasks);
    });
    on('put', '/api/failures/:id', async ({ params, body, owns, pipe, env }) => {
        if (['new','null','undefined'].includes(params.id)) {
            await pipe(body.pipeline_id);
            await env(body.env_info);
        } else {
            await owns('case_failure', 'id', params.id);
        }
    });
    on('post', '/api/failures/:id/issue', ({ params, owns }) => owns('case_failure', 'id', params.id));
    on('post', '/api/failures/batch-mark', async ({ body, owns, pipe }) => {
        await owns('case_failure','id',body.case_ids);
        await pipe(body.pipeline_id);
    });
    async function configWrite({ params, body, config, pipe, env }) {
        if (params.id) await config(params.id);
        if (!body.pipeline_id) outside('当前产品下的配置需要关联流水线');
        await pipe(body.pipeline_id);
        await env(body.env_ips);
        await env(body.env_version);
    }
    on('post','/api/pipeline-configs',configWrite);
    on('put','/api/pipeline-configs/:id',configWrite);
    on('delete','/api/pipeline-configs/:id',({params,config}) => config(params.id));
    on('post','/api/pipeline-configs/batch',async ({ req, body, pipe, env }) => {
        const rows = Array.isArray(body.configs) ? body.configs : [];
        for (const item of rows) {
            const [existing] = await pool.query('SELECT c.pipeline_id, p.product FROM pipeline_config c LEFT JOIN pipeline_info p ON p.pipeline_id=c.pipeline_id WHERE c.pipeline_name=?',[item.name]);
            if (existing.some(row => canonicalProduct(row.product) !== req.productCode)) outside();
            if (!item.pipeline_id && existing.length === 1) item.pipeline_id = existing[0].pipeline_id;
            if (!item.pipeline_id) outside('配置缺少当前产品的流水线标识');
        }
        await pipe(rows.map(item => item.pipeline_id));
        await env(rows.flatMap(item => ids(item.env_version)));
    });
    on('post','/api/pipeline-configs/batch-env',async ({body,config,env}) => {
        await config(body.pipeline_ids);
        await env(body.env_ips);
    });
    on('put','/api/env-pipelines/:env_ip',({params,env}) => env(params.env_ip));
    on('post','/api/env-pipelines/:env_ip/pipelines',async ({params,body,env,config,owns}) => {
        await env(params.env_ip);
        await config(body.pipeline_ids);
        await owns('pipeline_config','pipeline_name',body.pipeline_names);
    });
    on('post','/api/test-scenes',({body,env}) => env(body.env_ips));
    const scene = async ({params,body,owns,env,pipe}) => {
        await owns('test_scene','id',params.id);
        const [linked] = await pool.query('SELECT pipeline_id FROM test_scene_pipeline WHERE scene_id=?',[params.id]);
        const [existing] = await pool.query('SELECT env_ips FROM test_scene WHERE id=?',[params.id]);
        await pipe(linked.map(link => link.pipeline_id));
        await env(existing[0]?.env_ips);
        await env(body.env_ips);
        await pipe(body.pipeline_ids || params.pipeline_id);
    };
    on('patch','/api/test-scenes/:id/env-ips',scene);
    on('put',['/api/test-scenes/:id','/api/test-scenes/:id/pipelines'],scene);
    on('post','/api/test-scenes/:id/pipelines',scene);
    on('delete',['/api/test-scenes/:id','/api/test-scenes/:id/pipelines/:pipeline_id'],scene);
    on('post','/api/test-scenes/timed-tasks/batch',async ({body,owns,tasks}) => {
        const items = Array.isArray(body.items) ? body.items : [];
        await owns('pipeline_info','id',items.map(item => item.pipeline_info_id));
        await tasks(items.flatMap(item => item.timed_tasks || []));
    });
    on('post','/api/tp/plan/:planId/pipelines',async ({req,params,body,owns}) => {
        await owns('pipeline_info','id',body.pipelineId);
        const tp = require('./tp_proxy').forProduct(req.productCode);
        await tp.requirePlan(params.planId, req.query.vid);
    });
    on('delete','/api/tp/plan-link/:linkId',({params,owns}) => owns('tp_plan_pipeline_link','id',params.linkId));
    on('get','/api/issues/env-version',({req,env}) => env(req.query.ip));
    on('post','/api/issues/render-template',({body,env}) => env(body.env_ip));
    return router;
}

module.exports = { createPipelineProductGuard };

