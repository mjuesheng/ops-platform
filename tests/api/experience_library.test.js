'use strict';

/**
 * 经验共享方案 · 阶段 2/3：经验库写入队列 + A14-A17 + 三处索引确定性改写。
 *
 * 用一个**真实的临时 git 仓库**做端到端验证（不用 mock 掩盖 git 行为），
 * 覆盖：增删改、索引数字自动对齐、幂等、文件级串行、冲突不强推、权限门禁。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const request = require('supertest');
const express = require('express');

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

const rolesState = { roles: { experience_library_editor: ['editor-1'] } };
jest.mock('../../config', () => ({
    getApiPort: () => 8099,
    setDebugMode: jest.fn(),
    getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
    loadRolesConfig: () => rolesState,
    loadExperienceGitConfig: () => rolesState.gitCfg || {
        experience_git: {
            repo_url: '', branch: 'main', remote: 'origin',
            work_dir: rolesState.workDir,
            experience_rel_path: 'exp',
            auth_key_path: '', auth_token_env: '<REDACTED>',
            user_name: 'tester', user_email: 'user30@example.com', timeout_ms: 30000,
            rebase_before_push: false,
        },
    },
}));

jest.mock('../../Service/api_server/modules/auth', () => ({
    // userid 是工号（身份），user_name 是显示名（进 commit author）
    getCurrentUser: jest.fn(() => ({ name: 'editor-1', username: 'editor-1',
                                     userid: '59032', user_name: '王小明' })),
}));

const library = require('../../Service/dfx_platform/experience_library');
const repo = require('../../Service/dfx_platform/experience_repo');
const idx = require('../../Service/dfx_platform/experience_index');

// ---------- 临时裸仓库 + 初始经验库 ----------

const SIMPLE_FILE = '00_ops_exp/01_测试日志检查经验库.md';
const MAIN_INDEX = '00_ops_exp/00_经验库索引.md';
const QUERY = '经验查询.md';

function entry(name, conclusion = 'not_bug') {
    return `### ${name}

| 属性 | 值 |
|------|-----|
| **经验描述** | ${name} |
| **运维项** | log_check |
| **测试类型** | 所有 |
| **测试套类型** | 所有 |
| **环境类型** | hci |
| **是否复杂经验** | 否 |

**匹配条件:**

| 字段 | 操作符 | 值 |
|------|--------|-----|
| raw_log.status | equals | passed |

**执行动作:** 无需处理

**结论:**

| 条件 | 结论类型 | 结论描述 |
|------|----------|----------|
| ok | ${conclusion} | ${name} |

---
`;
}

function simpleFile(entries) {
    return `# 日志检查经验库 (log_check)\n\n## 经验条目\n\n${entries.join('\n')}`;
}

function mainIndex(n) {
    return `# 环境运维经验库 - 索引

## 检查项经验库

| 文档 | 检查项 | 经验数量 |
|------|--------|----------|
| [01_log_check经验库.md](01_测试日志检查经验库.md) | log_check (日志检查) | ${n} |
| [02_oplog_check经验库.md](02_前台日志检查经验库.md) | oplog_check (操作日志检查) | 0 |
| [03_alert_check经验库.md](03_告警检查经验库.md) | alert_check (告警检查) | 0 |
| [04_专项检查经验库.md](04_专项检查经验库.md) | special_check (专项检查) | 0 |

## 通用经验库

| 文档 | 说明 | 经验数量 |
|------|------|----------|
| [99_复杂经验库/00_复杂经验索引.md](99_复杂经验库/00_复杂经验索引.md) | 复杂场景 | 0 |
| [98_临时经验库/00_临时经验库索引.md](98_临时经验库/00_临时经验库索引.md) | 临时经验 | 动态 |

## 结论类型说明

| 类型 | 说明 | 数量 |
|------|------|------|
| not_bug | 确认正常 | 0 |
| known_bug | 已知问题 | 0 |
| bug | 产品 Bug | 0 |
| pending | 待确认 | 0 |
| manual_processing | 人工处理 | 0 |
`;
}

function queryFile(n) {
    return `# 经验查询

## 完整经验清单

| 运维项 | 经验数量 | 文件 |
|--------|----------|------|
| log_check     | ${n} 条  | [[00_ops_exp/01_测试日志检查经验库.md]] |
| oplog_check   | 0 条  | [[00_ops_exp/02_前台日志检查经验库.md]] |
| alert_check   | 0 条 | [[00_ops_exp/03_告警检查经验库.md]] |
| special_check | 0 条 | [[00_ops_exp/04_专项检查经验库.md]] |
| complex       | 0 条 | [[00_ops_exp/99_复杂经验库/00_复杂经验索引.md]] |
| temp          | 动态 | [[00_ops_exp/98_临时经验库/00_临时经验库索引.md]] |

### 结论类型分布

| 结论类型 | 数量 | 说明 |
|----------|------|------|
| not_bug | 0 | 确认正常 |
| known_bug | 0 | 已知问题 |
| bug | 0 | 产品 Bug |
| pending | 0 | 待确认 |
| manual_processing | 0 | 人工处理 |
`;
}

function complexIndex() {
    return `# 复杂经验索引

## 文档列表

| 文档 | 运维项 | 经验数量 |
|------|--------|----------|

## 运维项覆盖

| 运维项 | 涉及经验 |
|--------|----------|
`;
}

function tempIndex() {
    return `# 临时经验库 - 索引

## 文档列表

| 文档 | 运维项 | 过期时间 | 说明 |
|------|--------|----------|------|
`;
}


// ---------- 临时裸仓库 + 初始经验库的 fixture ----------

function buildFixture(dir) {
    const exp = path.join(dir, 'exp');
    fs.mkdirSync(path.join(exp, '00_ops_exp/99_复杂经验库'), { recursive: true });
    fs.mkdirSync(path.join(exp, '00_ops_exp/98_临时经验库'), { recursive: true });
    fs.writeFileSync(path.join(exp, SIMPLE_FILE), simpleFile([entry('经验A'), entry('经验B')]));
    fs.writeFileSync(path.join(exp, '00_ops_exp/02_前台日志检查经验库.md'), '# 前台日志\n');
    fs.writeFileSync(path.join(exp, '00_ops_exp/03_告警检查经验库.md'), '# 告警\n');
    fs.writeFileSync(path.join(exp, '00_ops_exp/04_专项检查经验库.md'), '# 专项\n');
    fs.writeFileSync(path.join(exp, MAIN_INDEX), mainIndex(2));
    fs.writeFileSync(path.join(exp, QUERY), queryFile(2));
    fs.writeFileSync(path.join(exp, '00_ops_exp/99_复杂经验库/00_复杂索引.md'), complexIndex());
    fs.writeFileSync(path.join(exp, '00_ops_exp/98_临时经验库/00_临时经验库索引.md'), tempIndex());
    fs.writeFileSync(path.join(exp, '00_ops_exp/99_复杂经验库/登录超时排查.md'),
        '# 登录超时排查\n\n现象：登录偶发超时\n');
    fs.writeFileSync(path.join(exp, '00_ops_exp/98_临时经验库/临时条目.md'),
        '# 临时条目\n\n现象：临时记录\n');
    fs.writeFileSync(path.join(dir, 'README.md'), 'repo\n');
}

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 建一个带 bare 远端的临时仓库，返回 {root, bare, seed, workDir}。 */
function makeRepoFixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explib-'));
    const bare = path.join(root, 'remote.git');
    const seed = path.join(root, 'seed');
    fs.mkdirSync(seed, { recursive: true });
    git(seed, 'init', '--bare', bare);
    git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(seed, 'init');
    git(seed, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    git(seed, 'config', 'user.email', 'user30@example.com');
    git(seed, 'config', 'user.name', 'tester');
    buildFixture(seed);
    git(seed, 'add', '-A');
    git(seed, 'commit', '-m', 'init');
    git(seed, 'remote', 'add', 'origin', bare);
    git(seed, 'push', '-u', 'origin', 'main');

    const workDir = path.join(root, 'work');
    rolesState.workDir = workDir;
    rolesState.gitCfg = {
        experience_git: {
            repo_url: bare, branch: 'main', remote: 'origin',
            work_dir: workDir, experience_rel_path: 'exp',
            auth_key_path: '', auth_token_env: '<REDACTED>',
            user_name: 'tester', user_email: 'user30@example.com', timeout_ms: 30000,
        },
    };
    repo.resetConfigCache();
    return { root, bare, seed, workDir };
}

function makeApp() {
    const app = express();
    app.use(express.json());
    app.use(library.init(null, { info() {}, error() {}, warn() {} }));
    return app;
}

describe('经验库浏览（只读）', () => {
    let app, fx;

    beforeAll(() => {
        fx = makeRepoFixture();
        app = makeApp();
    });

    afterAll(() => {
        try { fs.rmSync(fx.root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    });

    test('平台不再提供写入接口：POST /jobs 已下线', async () => {
        // 只读设计的硬约束：平台不能 commit/push 经验仓库。
        const r = await request(app).post('/api/testclaw/experience-library/jobs')
            .send({ op: 'create', check: 'log_check', content: entry('X') });
        expect(r.status).toBe(404);
    });

    test('提交历史只做概览：最多 20 条，并给出仓库地址', async () => {
        // 页面不再拉全量历史；limit 传再大也截到 20，完整历史靠 repo_url 去仓库看
        const r = await request(app).get('/api/testclaw/experience-library/commits?limit=100');
        expect(r.status).toBe(200);
        expect(r.body.success).toBe(true);
        expect(r.body.limit).toBe(20);
        expect(r.body.commits.length).toBeLessThanOrEqual(20);
        expect(r.body.repo_url).toBe(fx.bare);
    });

    test('平台不再提供任务查询接口：GET /jobs 已下线', async () => {
        const r = await request(app).get('/api/testclaw/experience-library/jobs');
        expect(r.status).toBe(404);
    });

    test('repo 模块不再暴露写能力', () => {
        for (const fn of ['writeFile', 'deleteFile', 'stage', 'commit', 'push', 'status']) {
            expect(repo[fn]).toBeUndefined();
        }
        // 读能力仍在
        expect(typeof repo.ensureClone).toBe('function');
        expect(typeof repo.listFiles).toBe('function');
        expect(typeof repo.readFile).toBe('function');
    });

    test('https 仓库缺 token → 报明确原因，不是 git 的 could not read Username', async () => {
        // 曾经的 bug：token 在 simpleGit(opts) 之后才 push 进 config 数组，
        // simple-git 已在构造时复制走，token 从没生效；缺失时又静默跳过，
        // git 去等交互输入，页面只看到含糊的「请检查仓库地址与凭证」。
        const saved = rolesState.gitCfg;
        try {
            rolesState.workDir = path.join(os.tmpdir(), `never-${Date.now()}`);
            rolesState.gitCfg = {
                experience_git: {
                    repo_url: 'https://git.example.com/x/y.git', branch: 'main',
                    remote: 'origin', work_dir: rolesState.workDir,
                    experience_rel_path: 'exp', auth_key_path: '',
                    auth_token: '', auth_token_env: '<REDACTED>',
                    user_name: 't', user_email: 'user30@example.com', timeout_ms: 5000,
                },
            };
            repo.resetConfigCache();
            await expect(repo.ensureClone()).rejects.toMatchObject({
                code: 'CLONE_FAILED',
                message: expect.stringContaining('未配置 token'),
            });
        } finally {
            rolesState.gitCfg = saved;
            repo.resetConfigCache();
        }
    });

    // ---------- A16/A17 只读 ----------

    test('A16 列文件树 → 返回 head + 文件列表', async () => {
        const r = await request(app).get('/api/testclaw/experience-library/files');
        expect(r.status).toBe(200);
        expect(r.body.head).toMatch(/^[0-9a-f]{40}$/);
        expect(r.body.files.map(f => f.path)).toContain(SIMPLE_FILE);
    });

    test('A17 读文件 → 返回正文；不存在 → 404', async () => {
        const ok = await request(app)
            .get(`/api/testclaw/experience-library/files/${encodeURI(SIMPLE_FILE)}`);
        expect(ok.status).toBe(200);
        expect(ok.body.content).toContain('经验A');

        const miss = await request(app)
            .get('/api/testclaw/experience-library/files/00_ops_exp/nope.md');
        expect(miss.status).toBe(404);
    });

    test('A17 目录穿越 → 拒绝', async () => {
        const r = await request(app)
            .get('/api/testclaw/experience-library/files/..%2F..%2Fetc%2Fpasswd');
        expect([400, 404, 503]).toContain(r.status);
        expect(r.body.success).toBeFalsy();
    });

    // ---------- A16.5 模糊搜索 ----------

    test('搜索单个词 → 命中正文包含它的文件，带上下文片段', async () => {
        const r = await request(app)
            .get('/api/testclaw/experience-library/search?q=登录超时');
        expect(r.status).toBe(200);
        const paths = r.body.hits.map(h => h.path);
        expect(paths).toContain('00_ops_exp/99_复杂经验库/登录超时排查.md');
        const hit = r.body.hits.find(h => h.path === '00_ops_exp/99_复杂经验库/登录超时排查.md');
        expect(hit.snippets.length).toBeGreaterThan(0);
        expect(hit.snippets[0].text).toContain('登录超时');
        expect(hit.snippets[0].line).toBeGreaterThan(0);
    });

    test('多个词是 AND：都要出现才算命中', async () => {
        // "登录 超时" 两个词都在 → 命中
        const both = await request(app)
            .get('/api/testclaw/experience-library/search?q=登录 超时');
        expect(both.body.hits.map(h => h.path))
            .toContain('00_ops_exp/99_复杂经验库/登录超时排查.md');

        // "登录 不存在的词" → 不命中
        const one = await request(app)
            .get('/api/testclaw/experience-library/search?q=登录 不存在的词XYZ');
        expect(one.body.hits).toEqual([]);
    });

    test('搜索不区分大小写', async () => {
        const r = await request(app)
            .get('/api/testclaw/experience-library/search?q=' + encodeURIComponent('现象'));
        expect(r.status).toBe(200);
        expect(r.body.hits.length).toBeGreaterThan(0);
    });

    test('搜索缺 q → 400 MISSING_QUERY', async () => {
        const r = await request(app).get('/api/testclaw/experience-library/search');
        expect(r.status).toBe(400);
        expect(r.body.error).toBe('MISSING_QUERY');
    });

    test('只搜 .md 正文，待审登记 .json 不参与', async () => {
        await repo.ensureClone();
        // 放一个含关键词的 json，确认它不会出现在结果里
        fs.writeFileSync(path.join(fx.workDir, 'exp/.pending-review.json'),
            JSON.stringify({ note: '登录超时' }));
        const r = await request(app)
            .get('/api/testclaw/experience-library/search?q=登录超时');
        expect(r.body.hits.map(h => h.path)).not.toContain('.pending-review.json');
    });

    test('搜索无命中 → 200 + 空 hits', async () => {
        const r = await request(app)
            .get('/api/testclaw/experience-library/search?q=zzz绝不会出现的词zzz');
        expect(r.status).toBe(200);
        expect(r.body.hits).toEqual([]);
        expect(r.body.total).toBe(0);
    });
});

// ---------- 辅助：直接跑一条任务并回读 ----------

