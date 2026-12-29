/**
 * 专项检查只读库：同步 ops-all-check 仓库 → 列表/详情/筛选。
 * 用本地临时 git 仓库，不碰网络。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const express = require('express');
const request = require('supertest');

const config = require('../../config');
const lib = require('../../Service/dfx_platform/special_check_library');

// 字段与 ops-all-check/references/check-items.json 的真实 schema 一致：
// 名称/执行指令/超时秒数/通过条件(object)/前置检测(bool) 等。
const ITEMS = [
    {
        '序号': 1, '名称': '磁盘健康', '描述': '检查磁盘 SMART 状态',
        '环境类型': ['HCI'], '测试类型': ['巡检'],
        '工具依赖': ['smartctl'], '执行范围': 'all_nodes', '适用版本': '>=6.8.0',
        '执行指令': 'smartctl -a /dev/sda',
        '通过条件': { '包含': ['PASSED'], '不包含': ['reallocated'] },
        '前置检测': true, '可靠性测试期间跳过': false, '长时运行': false,
        '超时秒数': 30,
    },
    {
        '序号': 2, '名称': '网卡错包', '描述': '检查网卡 rx/tx 错误计数',
        '环境类型': ['HCI', 'SCP'], '测试类型': ['巡检', '可靠性'],
        '工具依赖': ['ethtool'], '执行范围': 'master_ip', '适用版本': '',
        '执行指令': 'ethtool -S eth0',
        '通过条件': { '不包含': 'err' },
        '可靠性测试期间跳过': true,
        '长时运行': true,
        '获取方式': { 'source': 'sftp', 'remote_path': '/samba/sc/ethtool.sh' },
    },
];

function makeRepo(root) {
    fs.mkdirSync(path.join(root, 'references'), { recursive: true });
    fs.writeFileSync(path.join(root, 'references', 'check-items.json'),
        JSON.stringify(ITEMS, null, 2));
    const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
    git('init', '-q', '.');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('add', '.');
    git('-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init');
}

function setCfg(c) {
    config.loadSpecialCheckGitConfig.mockReturnValue({ special_check_git: c });
}

describe('专项检查只读库', () => {
    let tmp;
    let repo;
    let app;

    beforeEach(() => {
        jest.clearAllMocks();
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-lib-'));
        repo = path.join(tmp, 'repo');
        fs.mkdirSync(repo);
        makeRepo(repo);
        setCfg({
            repo_url: repo, branch: 'main', remote: 'origin',
            work_dir: path.join(tmp, 'work'),
            items_rel_path: 'references/check-items.json',
            auth_token: '', auth_token_env: '<REDACTED>',
            timeout_ms: 30000, sync_ttl_seconds: 0,
        });
        // 模块级状态在用例间保持，重置 revision 让每次重新同步
        lib._state.lastSyncAt = 0;
        lib._state.revision = '';
        lib._state.commitTime = '';
        lib._state.loading = null;
        app = express();
        app.use(lib.init(null));
    });

    afterEach(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('GET /special-checks：同步仓库并返回列表和筛选维度', async () => {
        const res = await request(app).get('/api/testclaw/special-checks');
        expect(res.status).toBe(200);
        expect(res.body.total).toBe(2);
        expect(res.body.items.map(i => i.id)).toEqual(['1', '2']);
        expect(res.body.facets.envs).toEqual(['HCI', 'SCP']);
        expect(res.body.facets.deps).toEqual(['ethtool', 'smartctl']);
        expect(res.body.revision).toMatch(/^[0-9a-f]{40}$/);
    });

    test('GET /special-checks：环境/测试类型/依赖和关键词过滤', async () => {
        let res = await request(app).get('/api/testclaw/special-checks?env=SCP');
        expect(res.body.items.map(i => i.id)).toEqual(['2']);
        res = await request(app).get('/api/testclaw/special-checks?type=可靠性');
        expect(res.body.items.map(i => i.id)).toEqual(['2']);
        res = await request(app).get('/api/testclaw/special-checks?dep=smartctl');
        expect(res.body.items.map(i => i.id)).toEqual(['1']);
        res = await request(app).get('/api/testclaw/special-checks?q=rx/tx');
        expect(res.body.items.map(i => i.id)).toEqual(['2']);
        res = await request(app).get('/api/testclaw/special-checks?skipReliability=1');
        expect(res.body.items.map(i => i.id)).toEqual(['2']);
        res = await request(app).get('/api/testclaw/special-checks?skipReliability=0');
        expect(res.body.items.map(i => i.id)).toEqual(['1']);
    });

    test('GET /special-checks/:id：按序号取详情，包含命令和通过条件', async () => {
        const res = await request(app).get('/api/testclaw/special-checks/1');
        expect(res.status).toBe(200);
        expect(res.body.item.name).toBe('磁盘健康');
        expect(res.body.item.commands).toContain('smartctl');
        expect(res.body.item.expect).toContain('PASSED');
        expect(res.body.item.envs).toEqual(['HCI']);
        expect(res.body.item.scope).toBe('all_nodes');
        expect(res.body.item.precheck).toBe(true);
        expect(res.body.item.skipReliability).toBe(false);
        expect(res.body.item.timeout).toBe('30');
    });

    test('normalize：布尔字段转 boolean，通过条件对象转文本', () => {
        const first = lib.normalize(ITEMS[0], 0);
        const second = lib.normalize(ITEMS[1], 1);
        expect(first.precheck).toBe(true);
        expect(first.skipReliability).toBe(false);
        expect(second.skipReliability).toBe(true);
        expect(second.longRun).toBe(true);
        expect(first.download).toBe('');
        expect(second.fetch).toContain('/samba/sc/ethtool.sh');
        expect(first.expect).toContain('包含: PASSED');
        expect(first.expect).toContain('不包含: reallocated');
    });

    test('GET /special-checks/:id：找不到返回 404', async () => {
        const res = await request(app).get('/api/testclaw/special-checks/999');
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('NOT_FOUND');
    });

    test('仓库不可用且没有缓存时返回 502，不伪造数据', async () => {
        setCfg({
            repo_url: path.join(tmp, 'missing-repo'), branch: 'main', remote: 'origin',
            work_dir: path.join(tmp, 'work2'),
            items_rel_path: 'references/check-items.json',
            auth_token: '', auth_token_env: '<REDACTED>',
            timeout_ms: 5000, sync_ttl_seconds: 0,
        });
        lib._state.lastSyncAt = 0;
        lib._state.revision = '';
        const res = await request(app).get('/api/testclaw/special-checks');
        expect(res.status).toBe(502);
        expect(res.body.error).toBe('REPO_UNAVAILABLE');
    });

    test('POST /special-checks/sync 强制刷新成功', async () => {
        const res = await request(app).post('/api/testclaw/special-checks/sync');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.count).toBe(2);
    });
});
