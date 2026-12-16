'use strict';

/**
 * 产品知识库 v2（特性树层级）兼容测试。
 *
 * 覆盖：v1 平铺卡片回退、v2 module_path、父节点筛选展开子节点、
 * module_mode=exact 回退、按模块中文路径排序、搜索命中模块路径、
 * 空叶子占位卡（待补充）、K12/K15 模块选项结构。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const express = require('express');

const mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-v2-test-'));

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

function pathEntry(id, name, nameCn, level) {
    return { id, name, name_cn: nameCn, level };
}

const VM_PATH = [pathEntry('hci:vm', 'vm', '虚拟机', 1)];
const HA_PATH = VM_PATH.concat([pathEntry('hci:vm/ha', 'ha', 'HA', 2)]);
const GPU_PATH = VM_PATH.concat([pathEntry('hci:vm/gpu', 'gpu', 'GPU', 2)]);

function v2Card(over) {
    return Object.assign({
        schema_version: 'product-kb-card.v2',
        product_id: 'hci',
        kind: 'behavior',
        status: 'active',
        card_role: 'atomic',
        content_status: 'filled',
        relations: [],
        source_refs: [{ source_id: 'hci-doc', document_version: '1.0',
                       locator: 'L10-L12', source_file_hash: 'x', excerpt_hash: 'y',
                       extractor_version: 'v2' }],
        source_statements: ['HA 在主机故障时自动重启虚拟机。'],
    }, over);
}

const HA = v2Card({
    knowledge_id: 'hci:vm/ha:ha说明', module_id: 'hci:vm/ha', module_title: 'HA',
    module_path: HA_PATH, parent_module_id: 'hci:vm', level: 2,
    feature_id: 'hci:vm/ha', feature_name: 'HA', feature_path: ['hci:vm', 'hci:vm/ha'],
    title: 'HA 自动重启',
});

const GPU = v2Card({
    knowledge_id: 'hci:vm/gpu', module_id: 'hci:vm/gpu', module_title: 'GPU',
    module_path: GPU_PATH, parent_module_id: 'hci:vm', level: 2,
    feature_id: 'hci:vm/gpu', feature_name: 'GPU', feature_path: ['hci:vm', 'hci:vm/gpu'],
    title: 'GPU', card_role: 'feature_shell', content_status: 'empty', source_statements: [],
});

const V1 = {
    schema_version: 'product-kb-card.v1', knowledge_id: 'scp:web:ha', product_id: 'scp',
    module_id: 'web-service', kind: 'architecture', title: 'Web 服务高可用',
    status: 'active', card_role: 'atomic', content_status: 'filled',
    scope: { version_selector: { mode: 'all' } },
    source_refs: [], source_statements: ['主备切换。'],
};

const CARDS = [HA, GPU, V1];

beforeAll(() => {
    const base = path.join(mockRoot, 'product');
    const rel = path.join(base, 'releases', 'kb-v2');
    fs.mkdirSync(rel, { recursive: true });
    fs.writeFileSync(path.join(base, 'active.json'), JSON.stringify({
        product_knowledge_revision: 'kb-v2',
        manifest: 'releases/kb-v2/manifest.json',
    }));
    fs.writeFileSync(path.join(rel, 'manifest.json'), JSON.stringify({
        product_knowledge_revision: 'kb-v2', card_count: CARDS.length,
        products: ['hci', 'scp'], cards_sha256: 'abc',
    }));
    fs.writeFileSync(path.join(rel, 'cards.jsonl'),
        CARDS.map(c => JSON.stringify(c)).join('\n') + '\n');

    const app = express();
    app.use(lib.init(null, { info() {}, warn() {}, error() {} }));
    global.__plV2App = app;
});

afterAll(() => {
    fs.rmSync(mockRoot, { recursive: true, force: true });
});

describe('v1/v2 模块信息', () => {
    test('v1 卡片回退到平铺 module_id', () => {
        const mi = lib._moduleInfo(V1);
        expect(mi.module_id).toBe('web-service');
        expect(mi.module_title).toBe('web-service');
        expect(mi.module_label).toBe('web-service');
        expect(mi.module_level).toBe(1);
        expect(mi.module_path_ids).toEqual([]);
    });

    test('v2 卡片保留路径、层级与父节点', () => {
        const mi = lib._moduleInfo(HA);
        expect(mi.module_title).toBe('HA');
        expect(mi.module_label).toBe('虚拟机 / HA');
        expect(mi.module_level).toBe(2);
        expect(mi.parent_module_id).toBe('hci:vm');
        expect(mi.module_path_ids).toEqual(['hci:vm', 'hci:vm/ha']);
    });

    test('父节点筛选展开子节点，exact 模式退化为精确匹配', () => {
        const expand = { products: [], modules: ['hci:vm'], kinds: [], tokens: [], module_mode: 'expand' };
        expect(lib._matches(HA, expand)).toBe(true);
        expect(lib._matches(GPU, expand)).toBe(true);
        expect(lib._matches(V1, expand)).toBe(false);

        const exact = { products: [], modules: ['hci:vm'], kinds: [], tokens: [], module_mode: 'exact' };
        expect(lib._matches(HA, exact)).toBe(false);
        exact.modules = ['hci:vm/ha'];
        expect(lib._matches(HA, exact)).toBe(true);
    });

    test('模块排序使用中文路径 label', () => {
        const labels = [lib._moduleInfo(HA).module_label, lib._moduleInfo(GPU).module_label]
            .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
        expect(lib._sortCards([GPU, HA], 'module', 'asc')
            .map(c => lib._moduleInfo(c).module_label)).toEqual(labels);
    });

    test('摘要携带 v2 层级字段与占位状态', () => {
        const s = lib._cardSummary(GPU);
        expect(s.module_title).toBe('GPU');
        expect(s.module_label).toBe('虚拟机 / GPU');
        expect(s.level).toBe(2);
        expect(s.parent_module_id).toBe('hci:vm');
        expect(s.content_status).toBe('empty');
        expect(s.card_role).toBe('feature_shell');
    });

    test('parseListQuery 支持 module_mode', () => {
        expect(lib._parseListQuery({ module_mode: 'exact' }).module_mode).toBe('exact');
        expect(lib._parseListQuery({}).module_mode).toBe('expand');
    });
});

describe('v1/v2 混合发布接口', () => {
    test('overview 模块选项含层级、路径与父子计数', async () => {
        const res = await request(global.__plV2App).get('/api/testclaw/product-library/overview');
        expect(res.status).toBe(200);
        const byValue = {};
        res.body.modules.forEach(m => { byValue[m.value] = m; });
        expect(byValue['hci:vm']).toMatchObject({
            label: '虚拟机', level: 1, parent: null, count: 0, total_count: 2,
        });
        expect(byValue['hci:vm/ha']).toMatchObject({
            label: '虚拟机 / HA', level: 2, parent: 'hci:vm', count: 1, total_count: 1,
        });
        expect(byValue['web-service']).toMatchObject({ level: 1, count: 1 });
    });

    test('按父模块筛选返回所有子节点卡片', async () => {
        const res = await request(global.__plV2App)
            .get('/api/testclaw/product-library/cards')
            .query({ module: 'hci:vm' });
        expect(res.status).toBe(200);
        expect(res.body.total).toBe(2);
        expect(res.body.data.map(x => x.knowledge_id).sort())
            .toEqual(['hci:vm/gpu', 'hci:vm/ha:ha说明']);
    });

    test('module_mode=exact 只匹配节点自身', async () => {
        const res = await request(global.__plV2App)
            .get('/api/testclaw/product-library/cards')
            .query({ module: 'hci:vm', module_mode: 'exact' });
        expect(res.body.total).toBe(0);
    });

    test('搜索命中模块中文路径', async () => {
        const res = await request(global.__plV2App)
            .get('/api/testclaw/product-library/cards')
            .query({ search: '虚拟机' });
        expect(res.body.total).toBe(2);
    });

    test('filter-options 模块选项与 overview 一致', async () => {
        const res = await request(global.__plV2App)
            .get('/api/testclaw/product-library/filter-options');
        expect(res.status).toBe(200);
        const vm = res.body.modules.find(m => m.value === 'hci:vm');
        expect(vm).toMatchObject({ level: 1, total_count: 2, count: 0 });
    });

    test('详情返回 v2 模块路径与占位状态', async () => {
        const res = await request(global.__plV2App)
            .get('/api/testclaw/product-library/cards/' + encodeURIComponent('hci:vm/gpu'));
        expect(res.status).toBe(200);
        expect(res.body.card.module_path).toHaveLength(2);
        expect(res.body.card.content_status).toBe('empty');
    });
});
