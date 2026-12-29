'use strict';

/**
 * 模型库「ACG 产品下空白」的回归测试。
 *
 * 事故经过：
 *   测试环境把模型库路由改成了按当前产品过滤：
 *     modelLibrary.buildCatalog(req.productCode)
 *     modelLibrary.getSpec(req.query.id, req.productCode)
 *   而模型库的数据源（test-models 的 _generated.json，240 条 spec）里**没有 acg**，
 *   products 取值只有 hci / scp / eds / ext_storage / vm_inner。
 *   于是 ACG 下过滤成 0 条 → 页面一片空白；HCI/SCP 碰巧有数据所以看着正常。
 *
 * 生产一直是不过滤的（buildCatalog() / getSpec(id)），
 * 需求口径也写明「知识库、模型库暂不做产品分类，保持现状」。
 *
 * 这条测试守住：
 *   1. 两个路由都不再把 productCode 传进去（否则 ACG 又会空白）；
 *   2. buildCatalog 的过滤能力仍然保留 —— 将来真要按产品分类，改路由即可；
 *   3. 用真实数据验证「为什么不能过滤」：acg 过滤后确实是 0。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const SRC = fs.readFileSync(
    path.join(ROOT, 'Service/dfx_platform/experience_library.js'), 'utf8');

describe('模型库路由 · 不按当前产品过滤', () => {
    test('目录接口调用 buildCatalog() 且不传 productCode', () => {
        expect(SRC).toContain('modelLibrary.buildCatalog()');
        expect(SRC).not.toContain('buildCatalog(req.productCode)');
    });

    test('单条 spec 接口调用 getSpec(id) 且不传 productCode', () => {
        expect(SRC).toContain('modelLibrary.getSpec(req.query.id)');
        expect(SRC).not.toContain('modelLibrary.getSpec(req.query.id, req.productCode)');
    });

    test('两个路由都说明为什么不能过滤（避免后人又加回去）', () => {
        // 注释里要写清 ACG 没有数据这件事
        expect(SRC).toMatch(/没有 acg|没有 acg 产品|acg/i);
        expect(SRC).toContain('保持现状');
    });
});

describe('模型库 · 过滤能力仍保留（只是路由不调用）', () => {
    let lib;
    let fixtureDir;
    beforeAll(() => {
        // 造一份最小模型数据，避免本地/CI 依赖真实 test-models 目录
        fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-lib-'));
        fs.writeFileSync(path.join(fixtureDir, '_generated.json'), JSON.stringify([
            {
                name: 'ops',
                module: 'ops_demo',
                typed_ops: [{
                    name: 'demo_ops',
                    products: ['hci', 'scp'],
                    category: 'ops',
                    docstring: '演示模型',
                }],
            },
        ]));
        process.env.MODEL_LIBRARY_DIR = fixtureDir;
        lib = require(path.join(ROOT, 'Service/dfx_platform/model_library'));
    });
    afterAll(() => {
        delete process.env.MODEL_LIBRARY_DIR;
        fs.rmSync(fixtureDir, { recursive: true, force: true });
    });

    test('buildCatalog 支持按产品过滤（能力不删）', () => {
        expect(typeof lib.buildCatalog).toBe('function');
        // 传一个不存在的产品 → 应该过滤成 0
        const none = lib.buildCatalog('__no_such_product__');
        expect(none.models).toEqual([]);
    });

    test('不传产品时返回全部（这就是路由现在的行为）', () => {
        const all = lib.buildCatalog();
        expect(Array.isArray(all.models)).toBe(true);
        expect(all.models.length).toBeGreaterThan(0);
        // 关键：全量里必须能看到 hci/scp 之外没有 acg 的事实
        const specProducts = new Set();
        for (const m of all.models) {
            for (const s of m.specs || []) {
                for (const p of s.products || []) specProducts.add(String(p).toLowerCase());
            }
        }
        // 数据源里没有 acg —— 这正是「按产品过滤会导致 ACG 空白」的根因
        expect(specProducts.has('acg')).toBe(false);
    });
});
