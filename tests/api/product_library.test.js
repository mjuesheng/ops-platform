'use strict';

/**
 * 产品知识库浏览（只读）测试。
 *
 * 用一个临时目录伪造 active.json + release（manifest.json + cards.jsonl），
 * 覆盖：只读当前发布版本、表头多选筛选、搜索、排序、分页、卡片详情、路径越界。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const express = require('express');

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-test-'));

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/identity_guard', () => ({
    requireVerifiedHuman: (req, res, next) => next(),
}));

jest.mock('../../Service/dfx_platform/experience_repo', () => ({
    init: jest.fn(),
    ensureClone: jest.fn(async () => ({ stale: false })),
    headCommit: jest.fn(async () => 'deadbeef'),
    branchName: jest.fn(() => 'release'),
    workDir: () => mockRoot,
    sanitize: (s) => String(s || ''),
}));

jest.mock('../../config', () => ({
    loadExperienceGitConfig: () => ({
        experience_git: { product_rel_path: 'product' },
    }),
}));

const lib = require('../../Service/dfx_platform/product_library');

function card(over) {
    return Object.assign({
        schema_version: 'product-kb-card.v1',
        knowledge_id: 'scp:test:card',
        product_id: 'scp',
        module_id: 'module-a',
        kind: 'behavior',
        title: '测试卡片',
        status: 'active',
        source_role: 'primary',
        normative_basis: false,
        scope: { version_selector: { mode: 'all' } },
        source_refs: [{ source_id: 'scp-whitepaper', document_version: '1.0', locator: 'L1-L2' }],
        source_statements: ['测试陈述一。'],
        derived_claims: [],
        knowledge_gaps: [],
        approved_at: '2026-10-01T00:00:00Z',
    }, over);
}

const CARDS = [
    card({ knowledge_id: 'scp:web:ha', product_id: 'scp', module_id: 'web-service',
           kind: 'architecture', title: 'Web 服务高可用', source_statements: ['主备切换。'] }),
    card({ knowledge_id: 'scp:log:heartbeat', product_id: 'scp', module_id: 'log-service',
           kind: 'log_semantics', title: '心跳日志语义', source_statements: ['心跳每 5 秒一次。'] }),
    card({ knowledge_id: 'acmp:deploy:scale', product_id: 'acmp', module_id: 'deploy',
           kind: 'behavior', title: '扩容流程', approved_at: '2026-10-02T00:00:00Z' }),
];

beforeAll(() => {
    const base = path.join(mockRoot, 'product');
    const rel = path.join(base, 'releases', 'kb-test');
    fs.mkdirSync(rel, { recursive: true });
    fs.writeFileSync(path.join(base, 'active.json'), JSON.stringify({
        product_knowledge_revision: 'kb-test',
        manifest: 'releases/kb-test/manifest.json',
    }));
    fs.writeFileSync(path.join(rel, 'manifest.json'), JSON.stringify({
        product_knowledge_revision: 'kb-test',
        built_at: '2026-10-15T03:30:35Z',
        products: ['scp', 'acmp'],
        card_count: CARDS.length,
        excluded_card_count: 2,
        cards_sha256: 'abc',
    }));
    fs.writeFileSync(path.join(rel, 'cards.jsonl'),
        CARDS.map(c => JSON.stringify(c)).join('\n') + '\n');

    const app = express();
    app.use(lib.init(null, { info() {}, warn() {}, error() {} }));
    global.__plApp = app;
});

afterAll(() => {
    fs.rmSync(mockRoot, { recursive: true, force: true });
});

describe('product_library 纯函数', () => {
    test('表头多选筛选：命中任一即可', () => {
        const opt = { products: ['scp', 'acmp'], modules: [], kinds: [], tokens: [] };
        expect(CARDS.every(c => lib._matches(c, opt))).toBe(true);
        expect(lib._matches(CARDS[0], { products: ['acmp'], modules: [], kinds: [], tokens: [] })).toBe(false);
        expect(lib._matches(CARDS[2], { products: ['acmp'], modules: [], kinds: [], tokens: [] })).toBe(true);
    });

    test('模块和种类多选可叠加', () => {
        const opt = { products: [], modules: ['log-service'], kinds: ['log_semantics'], tokens: [] };
        expect(CARDS.filter(c => lib._matches(c, opt)).map(c => c.knowledge_id))
            .toEqual(['scp:log:heartbeat']);
    });

    test('搜索词全部命中才算匹配（标题/模块/陈述）', () => {
        const opt = { products: [], modules: [], kinds: [], tokens: ['心跳'] };
        expect(CARDS.filter(c => lib._matches(c, opt)).map(c => c.knowledge_id))
            .toEqual(['scp:log:heartbeat']);
        const opt2 = { products: [], modules: [], kinds: [], tokens: ['心跳', '5 秒'] };
        expect(CARDS.filter(c => lib._matches(c, opt2))).toHaveLength(1);
        const opt3 = { products: [], modules: [], kinds: [], tokens: ['心跳', '不存在'] };
        expect(CARDS.filter(c => lib._matches(c, opt3))).toHaveLength(0);
    });

    test('parseListQuery 解析 filters JSON 数组', () => {
        const opt = lib._parseListQuery({
            page: '2', limit: '999', search: '心跳',
            filters: JSON.stringify({ product: ['scp', 'acmp'], module: ['web-service'], kind: 'behavior' }),
        });
        expect(opt.page).toBe(2);
        expect(opt.limit).toBe(200);
        expect(opt.products).toEqual(['scp', 'acmp']);
        expect(opt.modules).toEqual(['web-service']);
        expect(opt.kinds).toEqual(['behavior']);
        expect(opt.tokens).toEqual(['心跳']);
    });

    test('filters 非法 JSON 不抛错，按未筛选处理', () => {
        const opt = lib._parseListQuery({ filters: '{bad' });
        expect(opt.products).toEqual([]);
        expect(opt.limit).toBe(50);
    });

    test('排序支持 approved_at 升降序', () => {
        const asc = lib._sortCards(CARDS, 'approved_at', 'asc').map(c => c.product_id);
        expect(asc[0]).toBe('scp');
        const desc = lib._sortCards(CARDS, 'approved_at', 'desc').map(c => c.product_id);
        expect(desc[0]).toBe('acmp');
    });
});

describe('product_library 只读接口', () => {
    test('overview 返回发布版本与产品/种类/模块分布', async () => {
        const res = await request(global.__plApp).get('/api/testclaw/product-library/overview');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.revision).toBe('kb-test');
        expect(res.body.card_count).toBe(3);
        expect(res.body.excluded_card_count).toBe(2);
        expect(res.body.products).toEqual([
            { value: 'acmp', count: 1 },
            { value: 'scp', count: 2 },
        ]);
        expect(res.body.modules.map(x => x.value)).toEqual(['deploy', 'log-service', 'web-service']);
        expect(res.body.stale).toBe(false);
    });

    test('cards 支持多选筛选 + 分页 + 摘要字段', async () => {
        const res = await request(global.__plApp)
            .get('/api/testclaw/product-library/cards')
            .query({ limit: '1', page: '1', filters: JSON.stringify({ product: ['acmp', 'scp'] }) });
        expect(res.status).toBe(200);
        expect(res.body.total).toBe(3);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.data[0]).toHaveProperty('knowledge_id');
        expect(res.body.data[0]).toHaveProperty('summary');
        expect(res.body.data[0]).not.toHaveProperty('source_statements');
    });

    test('cards 支持关键词搜索', async () => {
        const res = await request(global.__plApp)
            .get('/api/testclaw/product-library/cards')
            .query({ search: '心跳' });
        expect(res.body.total).toBe(1);
        expect(res.body.data[0].knowledge_id).toBe('scp:log:heartbeat');
    });

    test('详情返回完整卡片，未知 id 404', async () => {
        const ok = await request(global.__plApp)
            .get('/api/testclaw/product-library/cards/' + encodeURIComponent('scp:web:ha'));
        expect(ok.status).toBe(200);
        expect(ok.body.card.title).toBe('Web 服务高可用');
        expect(ok.body.card.source_statements).toEqual(['主备切换。']);

        const missing = await request(global.__plApp)
            .get('/api/testclaw/product-library/cards/nope');
        expect(missing.status).toBe(404);
        expect(missing.body.error).toBe('CARD_NOT_FOUND');
    });

    test('filter-options 返回三组选项与数量', async () => {
        const res = await request(global.__plApp)
            .get('/api/testclaw/product-library/filter-options');
        expect(res.status).toBe(200);
        expect(res.body.products).toEqual([
            { value: 'acmp', count: 1 },
            { value: 'scp', count: 2 },
        ]);
        expect(res.body.kinds.map(x => x.value)).toEqual(['architecture', 'behavior', 'log_semantics']);
    });

    test('safePath 拒绝越界读取', () => {
        const base = path.resolve('/tmp/base');
        expect(() => lib._safePath(base, '../etc/passwd')).toThrow('路径越界');
        expect(lib._safePath(base, 'releases/x')).toBe(path.resolve(base, 'releases/x'));
    });
});
