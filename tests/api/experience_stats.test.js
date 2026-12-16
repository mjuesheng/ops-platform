'use strict';

/**
 * experience_stats.js — 经验统计口径（对齐 ops-experience-manage 技能）。
 *
 * 两层测试：
 *  1. envTypesOf：环境类型归一（HCI→hci、所有/通用→三产品展开、空）。
 *  2. computeStats：在临时经验库目录上验证 total / category / env_dist /
 *     conclusion_dist / by_author_category / by_author_activity 的口径。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const stats = require('../../Service/dfx_platform/experience_stats');

describe('envTypesOf', () => {
    test('HCI/SCP/ACG 大小写归一', () => {
        expect(stats.envTypesOf('| **环境类型** | HCI |')).toEqual(['hci']);
        expect(stats.envTypesOf('| **环境类型** | SCP, ACG |').sort()).toEqual(['acg', 'scp']);
    });
    test('「所有」展开为三产品', () => {
        expect(stats.envTypesOf('| **环境类型** | 所有 |').sort()).toEqual(['acg', 'hci', 'scp']);
        expect(stats.envTypesOf('| **环境类型** | 通用 |').sort()).toEqual(['acg', 'hci', 'scp']);
    });
    test('去重：重复写同一产品只计一次', () => {
        expect(stats.envTypesOf('| **环境类型** | hci, HCI |')).toEqual(['hci']);
    });
    test('无字段返回空数组', () => {
        expect(stats.envTypesOf('没有环境类型字段')).toEqual([]);
    });
});

describe('computeStats', () => {
    let root;
    const EXP = '00_ops_exp';

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'expstats-'));
        fs.mkdirSync(path.join(root, EXP, '99_复杂经验库'), { recursive: true });
        fs.mkdirSync(path.join(root, EXP, '98_临时经验库'), { recursive: true });
        // 简单库：01 两个条目（一个 not_bug，一个 bug + 所有产品）
        fs.writeFileSync(path.join(root, EXP, '01_测试日志检查经验库.md'), [
            '# 01',
            '',
            '### 经验甲',
            '| **环境类型** | HCI |',
            '**结论：**',
            '| 场景 | 结论类型 | 说明 |',
            '| --- | --- | --- |',
            '| a | not_bug | x |',
            '',
            '### 经验乙',
            '| **环境类型** | 所有 |',
            '**结论：**',
            '| 场景 | 结论类型 | 说明 |',
            '| --- | --- | --- |',
            '| b | bug | y |',
        ].join('\n'));
        // 其余简单库文件留空（无条目）
        for (const f of ['02_前台日志检查经验库.md', '03_告警检查经验库.md', '04_专项检查经验库.md']) {
            fs.writeFileSync(path.join(root, EXP, f), '# empty\n');
        }
        // 复杂经验：一个文件，SCP
        fs.writeFileSync(path.join(root, EXP, '99_复杂经验库', '复杂一.md'),
            '# 复杂一\n| **环境类型** | SCP |\n');
        // 索引文件应被排除
        fs.writeFileSync(path.join(root, EXP, '99_复杂经验库', '00_复杂经验索引.md'), '# 索引\n');
        // 临时经验：一个文件，ACG
        fs.writeFileSync(path.join(root, EXP, '98_临时经验库', '临时一.md'),
            '# 临时一\n| **环境类型** | ACG |\n');
        fs.writeFileSync(path.join(root, EXP, '98_临时经验库', '00_临时经验库索引.md'), '# 索引\n');
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    const commits = [
        // 倒序：最新在前。经验文件由 alice 首次加入，bob 后续改复杂一
        { sha: 'h2', author: 'bob', date: '2026-11-02T10:00:00+08:00',
          files: [`${EXP}/99_复杂经验库/复杂一.md`] },
        { sha: 'h1', author: 'alice', date: '2026-11-01T10:00:00+08:00',
          files: [
              `${EXP}/01_测试日志检查经验库.md`,
              `${EXP}/99_复杂经验库/复杂一.md`,
              `${EXP}/98_临时经验库/临时一.md`,
          ] },
    ];

    test('总览：三类计数与总数', () => {
        const s = stats.computeStats(root, commits);
        expect(s.category['简单经验']).toBe(2);
        expect(s.category['复杂经验']).toBe(1);
        expect(s.category['临时经验']).toBe(1);
        expect(s.total).toBe(4);
        expect(s.category_order).toEqual(['简单经验', '复杂经验', '临时经验']);
    });

    test('产品覆盖：所有→三产品展开，合计可超总数', () => {
        const s = stats.computeStats(root, commits);
        // 甲 hci=1；乙 所有=三产品；复杂一 scp=1；临时一 acg=1
        expect(s.env_dist.hci).toBe(2); // 甲 + 乙
        expect(s.env_dist.scp).toBe(2); // 乙 + 复杂一
        expect(s.env_dist.acg).toBe(2); // 乙 + 临时一
        // 类别×产品交叉
        expect(s.category_env['简单经验'].hci).toBe(2);
        expect(s.category_env['复杂经验'].scp).toBe(1);
    });

    test('结论分布：一条经验可命中多个结论', () => {
        const s = stats.computeStats(root, commits);
        expect(s.conclusion_dist.not_bug).toBe(1); // 甲
        expect(s.conclusion_dist.bug).toBe(1);     // 乙
    });

    test('按人归因（文件级兜底）：取文件首次出现的 commit 作者', () => {
        const s = stats.computeStats(root, commits);
        // 简单库合集、复杂一、临时一都在 h1（alice）首次出现
        expect(s.by_author_category.alice).toEqual({ 简单经验: 2, 复杂经验: 1, 临时经验: 1 });
        // bob 只在 h2 改动复杂一，但首次出现是 alice → bob 不占归因
        expect(s.by_author_category.bob).toBeUndefined();
    });

    test('按人归因（条目级）：合集里后加的条目归给加它的人', () => {
        // 合集文件 h1 就存在（alice 建的），h2 bob 往同一个 01 文件里加了一条新条目。
        // 文件级归因会把这条也记到 alice 头上，和「新增 +1（bob）」自相矛盾。
        const other = { sha: 'h3', author: 'carol', date: '2026-11-03T10:00:00+08:00',
                        files: [`${EXP}/01_测试日志检查经验库.md`] };
        const withOther = [other, ...commits];
        const newEntries = {
            h3: [{ kind: 'simple', file: `${EXP}/01_测试日志检查经验库.md`, name: '经验乙' }],
            h1: [
                { kind: 'simple', file: `${EXP}/01_测试日志检查经验库.md`, name: '经验甲' },
                { kind: 'complex', file: `${EXP}/99_复杂经验库/复杂一.md`, name: '复杂一' },
                { kind: 'temp', file: `${EXP}/98_临时经验库/临时一.md`, name: '临时一' },
            ],
        };
        const s = stats.computeStats(root, withOther, { newEntries });
        expect(s.by_author_category.carol).toEqual({ 简单经验: 1, 复杂经验: 0, 临时经验: 0 });
        expect(s.by_author_category.alice).toEqual({ 简单经验: 1, 复杂经验: 1, 临时经验: 1 });
        // 合计仍等于总条目数——归因变了但不漏不重
        const sum = Object.values(s.by_author_category)
            .reduce((n, c) => n + c.简单经验 + c.复杂经验 + c.临时经验, 0);
        expect(sum).toBe(s.total);
    });

    test('按人归因（条目级）：历史里没扫到的条目退回文件首次作者', () => {
        const s = stats.computeStats(root, commits, { newEntries: {} });
        expect(s.by_author_category.alice.简单经验).toBe(2);
    });

    test('按人活跃：首次新增文件计 add，其后改动计 modify（文件级降级路径）', () => {
        const s = stats.computeStats(root, commits);
        expect(s.by_author_activity.alice.add).toBe(3); // 三个文件首次
        expect(s.by_author_activity.bob.modify).toBe(1); // 复杂一二次改
        expect(s.activity_unit).toBe('file'); // 没传 entryDelta 时如实标明
    });

    // 传 entryDelta 时按条目算：同一个合集文件里加几条就算几条新增。
    // 这是问题的核心——文件级把「一个文件加 10 条」算成 1，
    // 和页面上的条目数根本对不上。
    test('按人活跃：传 entryDelta 后按条目累加', () => {
        const bySha = {};
        for (const c of commits) bySha[c.sha] = { add: 0, modify: 0 };
        // h1: alice 首次带入 4 条（简单 2 + 复杂 1 + 临时 1）
        bySha[commits[commits.length - 1].sha] = { add: 4, modify: 0 };
        // h2: bob 改复杂一（标题不变，只算修改）
        bySha[commits[0].sha] = { add: 0, modify: 1 };
        const s = stats.computeStats(root, commits, { entryDelta: bySha });
        expect(s.by_author_activity.alice.add).toBe(4); // 条目级，不是 3 个文件
        expect(s.by_author_activity.bob.modify).toBe(1);
        expect(s.activity_unit).toBe('entry');
    });

    test('空历史不报错，归因为未知', () => {
        const s = stats.computeStats(root, []);
        expect(s.total).toBe(4);
        expect(s.by_author_category['(未知)'].简单经验).toBe(2);
    });
});

describe('computeStats · 时间窗口新增/修改', () => {
    let root;
    const EXP = '00_ops_exp';
    // 基准时间：2026-11-04T12:00:00+08:00
    const NOW = new Date('2026-11-04T12:00:00+08:00');

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'exprecent-'));
        fs.mkdirSync(path.join(root, EXP, '99_复杂经验库'), { recursive: true });
        // 简单库基础文件（老文件，窗口前就有）
        fs.writeFileSync(path.join(root, EXP, '01_测试日志检查经验库.md'), '# 01\n### 老经验\n');
        for (const f of ['02_前台日志检查经验库.md', '03_告警检查经验库.md', '04_专项检查经验库.md']) {
            fs.writeFileSync(path.join(root, EXP, f), '# empty\n');
        }
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    // 倒序：最新在前
    const commits = [
        // 2 天前：alice 新增一个复杂经验文件（窗口内首次出现 → add）
        { sha: 'c3', author: 'alice', date: '2026-11-02T10:00:00+08:00',
          files: [`${EXP}/99_复杂经验库/新复杂.md`] },
        // 10 天前：bob 修改老文件 01（老文件、窗口外首次 → modify）
        { sha: 'c2', author: 'bob', date: '2026-10-25T10:00:00+08:00',
          files: [`${EXP}/01_测试日志检查经验库.md`] },
        // 40 天前：carol 新增复杂文件（超出 30 天窗口）
        { sha: 'c1', author: 'carol', date: '2026-09-25T10:00:00+08:00',
          files: [`${EXP}/99_复杂经验库/旧复杂.md`] },
    ];

    test('近一周：只算 7 天内 commit；窗口内新文件计 add', () => {
        const s = stats.computeStats(root, commits, { now: NOW });
        const w7 = s.recent_activity['7d'];
        expect(w7.commits).toBe(1);       // 只有 c3（2 天前）
        expect(w7.add).toBe(1);           // 新复杂.md 首次出现
        expect(w7.modify).toBe(0);
        expect(w7.by_author.alice).toEqual({ add: 1, modify: 0 });
        // 分类列也按窗口过滤：只算窗口内新增，修改不计
        expect(w7.by_author_category.alice).toEqual({ 简单经验: 0, 复杂经验: 1, 临时经验: 0 });
    });

    test('近一月：10 天前首次出现的文件算新增；40 天前被排除', () => {
        const s = stats.computeStats(root, commits, { now: NOW });
        const w30 = s.recent_activity['30d'];
        expect(w30.commits).toBe(2);      // c3 + c2
        expect(w30.add).toBe(2);          // 新复杂 + 老文件 01（其全局首次即 c2，落在 30 天内）
        expect(w30.modify).toBe(0);
        expect(w30.by_author.bob).toEqual({ add: 1, modify: 0 });
        // carol 的 40 天前 commit 不在 30 天内
        expect(w30.by_author.carol).toBeUndefined();
        expect(w30.by_author_category.alice).toEqual({ 简单经验: 0, 复杂经验: 1, 临时经验: 0 });
        expect(w30.by_author_category.bob).toEqual({ 简单经验: 1, 复杂经验: 0, 临时经验: 0 });
    });

    test('近一月：全局首次在窗口外、窗口内被改 → modify', () => {
        // 加一条 90 天前首次建立 01 的 commit，令其全局首次落在窗口外
        const withOld = [...commits, {
            sha: 'c0', author: 'carol', date: '2026-08-06T10:00:00+08:00',
            files: [`${EXP}/01_测试日志检查经验库.md`],
        }];
        const s = stats.computeStats(root, withOld, { now: NOW });
        const w30 = s.recent_activity['30d'];
        expect(w30.add).toBe(1);          // 只剩 新复杂
        expect(w30.modify).toBe(1);       // 01 全局首次在 90 天前 → 窗口内改算 modify
        expect(w30.by_author.bob).toEqual({ add: 0, modify: 1 });
    });

    test('窗口元数据随响应返回，供前端切换', () => {
        const s = stats.computeStats(root, commits, { now: NOW });
        expect(s.recent_windows.map(w => w.key)).toEqual(['7d', '30d']);
        expect(s.recent_windows.map(w => w.days)).toEqual([7, 30]);
    });

    test('窗口内同一文件多次提交只计一次首触类型', () => {
        const multi = [
            { sha: 'm2', author: 'dave', date: '2026-11-03T10:00:00+08:00',
              files: [`${EXP}/99_复杂经验库/新复杂.md`] },
            { sha: 'm1', author: 'dave', date: '2026-11-02T10:00:00+08:00',
              files: [`${EXP}/99_复杂经验库/新复杂.md`] },
        ];
        const s = stats.computeStats(root, multi, { now: NOW });
        const w7 = s.recent_activity['7d'];
        expect(w7.commits).toBe(2);  // commit 数照算
        expect(w7.add).toBe(1);      // 但文件只计一次 add
        expect(w7.modify).toBe(0);
        expect(w7.by_author_category.dave).toEqual({ 简单经验: 0, 复杂经验: 1, 临时经验: 0 });
    });
});

describe('normalizeAuthor · 作者别名归一', () => {
    test('自动化账号归到 dfx-ops-console', () => {
        expect(stats.normalizeAuthor('platform-batch-23')).toBe('dfx-ops-console');
        expect(stats.normalizeAuthor('costrict-admin')).toBe('dfx-ops-console');
    });
    test('工号写法归一', () => {
        expect(stats.normalizeAuthor('郝伟59032')).toBe('郝伟');
        expect(stats.normalizeAuthor('郝伟')).toBe('郝伟');
    });
    test('大小写不敏感，未登记的名字原样返回', () => {
        expect(stats.normalizeAuthor('Platform-Batch-23')).toBe('dfx-ops-console');
        expect(stats.normalizeAuthor('alice')).toBe('alice');
    });
    test('空值归为 (未知)', () => {
        expect(stats.normalizeAuthor('')).toBe('(未知)');
        expect(stats.normalizeAuthor(null)).toBe('(未知)');
    });
    test('纯工号按目录反查人名；目录来自人名+工号或工号邮箱', () => {
        const dir = stats.buildAuthorDirectory([
            { author: '张三1234', authorEmail: 'zhangsan@sangfor.com' },
            { author: '李四', authorEmail: '5678@sangfor.com' },
        ]);
        expect(stats.normalizeAuthor('1234', dir)).toBe('张三');
        expect(stats.normalizeAuthor('5678', dir)).toBe('李四');
        expect(stats.normalizeAuthor('张三', dir)).toBe('张三');
    });
    test('computeStats 三处按人统计都走归一：同人不同写法合并成一行', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expstats-alias-'));
        const EXP = '00_ops_exp';
        fs.mkdirSync(path.join(root, EXP, '99_复杂经验库'), { recursive: true });
        fs.writeFileSync(path.join(root, EXP, '99_复杂经验库', '甲.md'), '# 甲\n');
        fs.writeFileSync(path.join(root, EXP, '99_复杂经验库', '乙.md'), '# 乙\n');
        const merged = [
            { sha: 'n2', author: 'platform-batch-23', date: '2026-11-03T10:00:00+08:00',
              files: [`${EXP}/99_复杂经验库/乙.md`] },
            { sha: 'n1', author: 'dfx-ops-console', date: '2026-11-02T10:00:00+08:00',
              files: [`${EXP}/99_复杂经验库/甲.md`] },
        ];
        const s = stats.computeStats(root, merged, { now: new Date('2026-11-05T10:00:00+08:00') });
        fs.rmSync(root, { recursive: true, force: true });
        expect(Object.keys(s.by_author_activity)).toEqual(['dfx-ops-console']);
        expect(s.by_author_activity['dfx-ops-console'].add).toBe(2);
        expect(Object.keys(s.by_author_category)).toEqual(['dfx-ops-console']);
        expect(s.by_author_category['dfx-ops-console']['复杂经验']).toBe(2);
        expect(Object.keys(s.recent_activity['7d'].by_author)).toEqual(['dfx-ops-console']);
        expect(s.recent_activity['7d'].by_author['dfx-ops-console'].add).toBe(2);
    });

    test('张三1234 / 张三 / 1234 合并为同一个人「张三」', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expstats-name-'));
        const EXP = '00_ops_exp';
        fs.mkdirSync(path.join(root, EXP, '99_复杂经验库'), { recursive: true });
        for (const f of ['甲.md', '乙.md', '丙.md']) {
            fs.writeFileSync(path.join(root, EXP, '99_复杂经验库', f), '# x\n');
        }
        const commits = [
            { sha: 'z3', author: '张三1234', authorEmail: 'zhangsan@sangfor.com',
              date: '2026-11-03T10:00:00+08:00', files: [`${EXP}/99_复杂经验库/丙.md`] },
            { sha: 'z2', author: '张三', authorEmail: 'zhangsan@sangfor.com',
              date: '2026-11-02T10:00:00+08:00', files: [`${EXP}/99_复杂经验库/乙.md`] },
            { sha: 'z1', author: '1234', authorEmail: '1234@sangfor.com',
              date: '2026-11-01T10:00:00+08:00', files: [`${EXP}/99_复杂经验库/甲.md`] },
        ];
        const s = stats.computeStats(root, commits, { now: new Date('2026-11-05T10:00:00+08:00') });
        fs.rmSync(root, { recursive: true, force: true });
        expect(Object.keys(s.by_author_activity)).toEqual(['张三']);
        expect(s.by_author_activity['张三'].add).toBe(3);
        expect(s.by_author_category['张三']['复杂经验']).toBe(3);
        expect(Object.keys(s.recent_activity['7d'].by_author)).toEqual(['张三']);
        expect(s.recent_activity['7d'].by_author_category['张三']['复杂经验']).toBe(3);
    });
});
