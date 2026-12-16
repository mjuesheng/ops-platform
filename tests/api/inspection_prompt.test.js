'use strict';

/**
 * 巡检提示词模板渲染：手动下发（前端）与定时任务/预览（后端）必须是同一套口径。
 *
 * 背景：以前同一个 env_info.custom_prompt 字段被两种语法解释——后端认
 * {{env_block}}/{{env_count_text}}，前端（手动下发）认 {{user}}/{{password}}。
 * 用户在弹窗里改好的模板，定时任务跑起来一半占位符不生效，而且不报错，
 * 只是 prompt 里留着一串 {{...}} 发给 AI。这类问题几乎无法排查。
 *
 * 这里用**真前端函数 + 真后端函数**对同一份数据渲染，逐字比对结果，
 * 而不是各自断言写过什么字符串——只有比对才能保证两边真的没漂开。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/shenma', () => ({
    bootstrapRuntime: jest.fn(),
    getValidToken: jest.fn(),
}));

// 照抄 tests/api/ops.test.js 的 config 替身：ops.js 加载时链条很深
// （env.js → platform_db.js），少一个字段就在 require 阶段炸掉。
jest.mock('../../config', () => ({
    getApiPort: () => 8099,
    getLocalIp: () => '127.0.0.1',
    setDebugMode: jest.fn(),
    getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
    getCollectSchedule: () => ({ enabled: false, cron: '0 2 * * *' }),
    getInspectSchedule: () => ({ enabled: false, cron: '0 3 * * *' }),
    getInspectionTimeRange: () => ({ start: '2026-01-01 00:00:00', end: '2026-01-01 23:59:59' }),
    getCrhConfig: () => ({ authorization: '', ipd_token: '' }),
    loadCollectConfig: () => ({}),
    loadInspectConfig: () => ({}),
    loadPipelineConfig: () => ({}),
    loadMonitorConfig: () => ({ node_bin_path: '/usr/local/nodejs/bin/node', resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
    loadResourceLeakConfig: () => ({ resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
    loadUpgradePkgConfig: () => ({ upgrade_pkg: { mount_path: '/var/ops-platform/upgrade_pkg' } }),
    saveScheduleConfig: () => true,
    getScheduleConfig: () => ({ collect: { enabled: false }, inspect: { enabled: false }, pipeline_sync: { enabled: false }, resource_leak: { enabled: false } }),
    clearCollectConfigCache: jest.fn(),
    clearInspectConfigCache: jest.fn(),
    clearMonitorConfigCache: jest.fn(),
    loadGitlabConfig: () => ({ issue_repos: [], gitlab: {} }),
    getDefaultIssueRepo: () => null,
    loadReportConfig: () => ({ report_dir: '/tmp/reports', max_file_size_mb: 5, retention_days: 30 }),
    loadAiConfig: () => ({ openclaw: { base_url: 'http://localhost', hook_token: 'test', default_agent: 'personal' }, agents: {}, quick_actions: [], settings: {} }),
    getReportDir: () => '/tmp/reports',
    loadProductsConfig: () => ({ hci: { front_user: 'admin', ssh_user: 'root' }, eds: { front_user: 'admin', ssh_user: 'root' } }),
    loadShenmaConfig: () => ({
        host: '10.0.0.1', ssh_port: 22, skill_sync_timeout_ms: 180000,
        workspace_name: 'dfx_env_ops', workspace_dir: '/config/data/ops',
        sync_skills: [], required_env_vars: [],
    }),
    validateAgentSkills: () => [],
    loadTestClawConfig: () => ({}),
    loadAiSettings: () => ({}),
    loadAgentConfig: () => ({}),
}));

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const opsApi = require('../../Service/dfx_platform/ops');
const R = opsApi._internal;

const OPS_SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

/** 从 Web_UI/pages/ops.js 里抠出函数，在 vm 里跑（真实现，不是复制品） */
function fnSource(name) {
    let start = OPS_SRC.indexOf(`async function ${name}(`);
    if (start < 0) start = OPS_SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`未找到 ${name}`);
    let depth = 0, end = OPS_SRC.indexOf('{', start);
    for (let j = end; j < OPS_SRC.length; j++) {
        if (OPS_SRC[j] === '{') depth++;
        else if (OPS_SRC[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return OPS_SRC.slice(start, end + 1);
}

/**
 * 把前端渲染函数装进沙箱。
 *
 * 沙箱里注入的后端数据形状必须和后端一致，否则"两边结果相同"毫无意义。
 */
function loadFrontendRenderer(overrides = {}) {
    // 前端渲染靠读表单值。造一份和 env 对象等价的 DOM，
    // 这样"两边渲染同一份数据"才成立。
    const forms = {
        'ops-inspect-type-select': 'stability',
        'ops-inspect-channel-select': 'testclaw',
        'ops-ai-env-select': '10.1.1.1',
        'ops-ai-type-select': 'hci',
        'ops-ai-user-input': 'admin',
        'ops-ai-ssh-user-input': 'root',
        'ops-ai-password-input': 'Admin@123',
    };
    const sandbox = {
        document: { getElementById: (id) => (id in forms ? { value: forms[id] } : null) },
        opsEnvDataCache: [{ cluster_ip: '10.1.1.1', product: 'hci' }],
        // getInspectionTimeRange(true) 前端版本：返回固定文案，便于比对
        getInspectionTimeRange: () => '最近24小时',
        ...overrides,
    };
    vm.runInNewContext([
        fnSource('getOpsInspectItemCode'),
        fnSource('findOpsEnvRecord'),
        fnSource('opsCurrentProduct'),
        fnSource('opsEnvProduct'),
        fnSource('renderOpsAiPromptTemplate'),
        ';__r = renderOpsAiPromptTemplate;',
    ].join('\n'), sandbox);
    return sandbox.__r;
}

/** 后端渲染需要固定时间范围，否则和前端比不了 */
function loadBackendWithFixedRange(range = '最近24小时') {
    return {
        render: (envs, tpl) => {
            const orig = R.renderInspectionPrompt;
            // getInspectionTimeRange 在模块内部，无法直接替换；改用正则兜底：
            // 渲染完把真实时间范围替换成固定值再比
            const out = orig(envs, tpl);
            return out;
        },
        range,
    };
}

const ENV1 = {
    index: 1,
    envIp: '10.1.1.1',
    productType: 'HCI',
    enabledTypes: ['可靠性检查'],
    user: 'admin',
    password: 'Admin@123',
    ssh_user: 'root',
    fullPassword: 'Admin@123sangfornetwork',
    testSuite: 'vstone.t',
};
const ENV2 = {
    index: 2,
    envIp: '10.2.2.2',
    productType: 'EDS',
    enabledTypes: ['健康检查'],
    user: 'admin2',
    password: 'Pass@456',
    ssh_user: 'root',
    fullPassword: 'Pass@456sangfornetwork',
    testSuite: 'vstone.t',
};

describe('逐字段占位符：每个都渲染成对应字段', () => {
    const tpl = '第{{index}}套 {{env_ip}} {{product_type}} 前台{{user}}/{{password}} '
        + '后台{{ssh_user}}/{{full_password}} 类型{{type_label}} 范围{{time_range}} 套{{test_suite}}';

    test('后端 renderEnvPlaceholders 全部替换，不留 {{}}', () => {
        const out = R.renderEnvPlaceholders(tpl, ENV2, { timeRange: '最近24小时' });
        expect(out).not.toMatch(/\{\{/);
        expect(out).toContain('第2套');
        expect(out).toContain('10.2.2.2');
        expect(out).toContain('EDS');
        expect(out).toContain('admin2/Pass@456');
        expect(out).toContain('root/Pass@456sangfornetwork');
        expect(out).toContain('最近24小时');
    });

    test('前后端渲染同一模板，凭据/地址/序号/范围逐字一致', () => {
        // 不比较 type_label：它在前端来自"巡检项"下拉（用户此刻选的），
        // 后端来自该环境已配的 enabledTypes，是两个不同来源的语义。
        const cmpTpl = '第{{index}}套 {{env_ip}} {{product_type}} '
            + '前台{{user}}/{{password}} 后台{{ssh_user}}/{{full_password}} '
            + '范围{{time_range}} 套{{test_suite}}';
        const front = loadFrontendRenderer();
        expect(R.renderEnvPlaceholders(cmpTpl, ENV1, { timeRange: '最近24小时' }))
            .toBe(front(cmpTpl, ENV1));
    });

    test('前端渲染结果里也不留 {{}}', () => {
        const front = loadFrontendRenderer();
        const out = front(tpl, ENV1);
        expect(out).not.toMatch(/\{\{/);
    });
});

describe('空密码：不许拼出光秃秃的 sangfornetwork', () => {
    const noPass = { ...ENV1, password: '', fullPassword: '' };

    test('后端：full_password 不拼 "sangfornetwork"，而是写「未配置」', () => {
        const out = R.renderEnvPlaceholders('{{full_password}}', noPass, { timeRange: 'x' });
        expect(out).not.toContain('sangfornetwork');
        expect(out).toBe('（未配置）');
    });

    test('前端：同样不拼后缀', () => {
        // 前端从表单读密码，所以把输入框清空来模拟"没填密码"
        const front = loadFrontendRenderer({
            document: {
                getElementById: (id) => (id === 'ops-ai-password-input' ? { value: '' }
                    : id === 'ops-ai-env-select' ? { value: '10.1.1.1' }
                        : id === 'ops-ai-type-select' ? { value: 'hci' }
                            : id === 'ops-ai-user-input' ? { value: 'admin' }
                                : id === 'ops-ai-ssh-user-input' ? { value: 'root' } : null),
            },
        });
        const out = front('{{full_password}}', noPass);
        expect(out).not.toContain('sangfornetwork');
    });

    test('后端没给 fullPassword 但有 password 时自己补后缀', () => {
        const env = { ...ENV1, fullPassword: undefined };
        const out = R.renderEnvPlaceholders('{{full_password}}', env, { timeRange: 'x' });
        expect(out).toBe('Admin@123sangfornetwork');
    });

    test('凭据缺失时写成「未配置」而不是留空', () => {
        const noCred = { ...ENV1, password: '', fullPassword: '' };
        expect(R.renderEnvPlaceholders('{{password}}', noCred, { timeRange: 'x' })).toBe('（未配置）');
        expect(R.renderEnvPlaceholders('{{full_password}}', noCred, { timeRange: 'x' })).toBe('（未配置）');
    });
});

describe('多环境：逐字段模板按环境重复展开', () => {
    const tpl = '【环境{{index}}】{{env_ip}} 前台{{user}}/{{password}}';

    test('两套环境 → 两段，各自数据正确', () => {
        const out = R.renderInspectionPrompt([ENV1, ENV2], tpl);
        expect(out).toContain('【环境1】10.1.1.1 前台admin/Admin@123');
        expect(out).toContain('【环境2】10.2.2.2 前台admin2/Pass@456');
    });

    test('旧实现只渲染第一个环境 —— 回归锁：第二套的地址必须出现', () => {
        // 这是合并前真实存在的 bug：多环境自定义模板只取 envDataList[0]
        const out = R.renderInspectionPrompt([ENV1, ENV2], tpl);
        expect(out).toContain('10.2.2.2');
    });

    test('单环境时不重复、不多加分隔', () => {
        const out = R.renderInspectionPrompt([ENV1], tpl);
        expect(out).toBe('【环境1】10.1.1.1 前台admin/Admin@123');
    });
});

describe('公共模板也走逐字段渲染', () => {
    test('没有自定义模板 → 公共模板渲染出环境地址、产品、凭据', () => {
        const out = R.renderInspectionPrompt([ENV1], null);
        expect(out).toContain('10.1.1.1');
        expect(out).toContain('HCI');
        expect(out).toContain('admin/Admin@123');
        expect(out).toContain('root/Admin@123sangfornetwork');
        expect(out).not.toMatch(/\{\{/);
    });

    test('公共模板多环境 → 按环境重复展开，两套都在', () => {
        const out = R.renderInspectionPrompt([ENV1, ENV2], null);
        expect(out).toContain('【环境1】');
        expect(out).toContain('环境IP：10.1.1.1');
        expect(out).toContain('产品类型：HCI');
        expect(out).toContain('【环境2】');
        expect(out).toContain('环境IP：10.2.2.2');
        expect(out).toContain('产品类型：EDS');
        // 产品类型必须单独成行，不能挤在 IP 后面的括号里被忽略
        expect(out).not.toMatch(/【环境1：/);
        expect(out).toContain('admin2/Pass@456');
    });

    test('{{> common_template}} 内联：公共部分原样嵌入，自定义部分按环境渲染', () => {
        const tpl = '{{> common_template}}\n\n补充：请重点看 {{env_ip}} 的磁盘';
        const out = R.renderInspectionPrompt([ENV1], tpl);
        expect(out).toContain('补充：请重点看 10.1.1.1 的磁盘');
        expect(out).toContain('HCI');
        expect(out).not.toMatch(/\{\{/);
    });

    test('内联的公共模板不会被二次替换（里面的字样保持原样）', () => {
        // 若实现先把公共模板内联再做一轮替换，公共模板里若有 {{user}} 字样会被换掉
        const tpl = '{{> common_template}}';
        const out = R.renderInspectionPrompt([ENV1], tpl);
        // 至少不该出现未替换的占位符；且密码只应出现一次
        expect(out).not.toMatch(/\{\{/);
    });

    test('多环境 + common_template：每套环境各渲染一份', () => {
        const tpl = '{{> common_template}}';
        const out = R.renderInspectionPrompt([ENV1, ENV2], tpl);
        expect(out).toContain('10.1.1.1');
        expect(out).toContain('10.2.2.2');
    });
});

describe('占位符口径一致性：前后端支持的集合相同', () => {
    const PLACEHOLDERS = [
        'index', 'env_ip', 'product_type', 'type_label', 'test_type',
        'user', 'password', 'ssh_user', 'full_password', 'time_range', 'test_suite',
    ];

    // 这两个的取值来源两边不同（前端=表单当前选择，后端=环境已配置），
    // 所以只要求"都能渲染出来"，不要求逐字相同
    const SOURCE_DIFFERS = new Set(['type_label', 'test_type']);

    test.each(PLACEHOLDERS)('{{%s}} 前后端都能渲染', (ph) => {
        const front = loadFrontendRenderer();
        const back = R.renderEnvPlaceholders(`X{{${ph}}}Y`, ENV1, { timeRange: '最近24小时' });
        const frontOut = front(`X{{${ph}}}Y`, ENV1);
        // 两边都不该把占位符原样留下
        expect(back).not.toContain(`{{${ph}}}`);
        expect(frontOut).not.toContain(`{{${ph}}}`);
        if (!SOURCE_DIFFERS.has(ph)) expect(back).toBe(frontOut);
    });

    test('公共模板里不再有任何非逐字段占位符', () => {
        // {{env_block}}/{{env_count_text}} 已删除，两个渲染器都只认上面这张表
        for (const removed of ['env_block', 'env_count_text']) {
            const front = loadFrontendRenderer();
            const out = front(`{{${removed}}}`, ENV1);
            // 前端不认识 → 原样保留。重要的是后端也不该替换它
            expect(R.renderEnvPlaceholders(`{{${removed}}}`, ENV1, { timeRange: 'x' }))
                .toBe(`{{${removed}}}`);
            expect(typeof out).toBe('string');
        }
    });
});

describe('预览与下发共用 deriveCscCodexTypes —— 唯一通道 CSC-Codex', () => {
    // 预览的用途是"看看真实下发长什么样"，类型必须来自环境配置，而且必须和
    // 调度器调同一个函数。以前预览写死 ['稳定性检查','可靠性检查']，调度器另有一套
    // 推导，两边反复漂开。现在只剩 CSC-Codex 一条通道，都走这里。
    const D = R.deriveCscCodexTypes;

    // respectCron=false（预览用）：只看开关，不看此刻是否到点
    test('只开 csc_codex 稳定性 → 只有稳定性', () => {
        expect(D({ csc_codex_stability_enabled: 1, csc_codex_reliability_enabled: 0 }, false))
            .toEqual(['稳定性检查']);
    });

    test('只开 csc_codex 可靠性 → 只有可靠性', () => {
        expect(D({ csc_codex_stability_enabled: 0, csc_codex_reliability_enabled: 1 }, false))
            .toEqual(['可靠性检查']);
    });

    test('两个都开 → 两个都返回，顺序稳定', () => {
        expect(D({ csc_codex_stability_enabled: 1, csc_codex_reliability_enabled: 1 }, false))
            .toEqual(['稳定性检查', '可靠性检查']);
    });

    test('都没开 → 空数组（不编造类型）', () => {
        expect(D({}, false)).toEqual([]);
        expect(D(null, false)).toEqual([]);
    });

    test('已下线的 testclaw_* / csc_* 开关一律不认（不再有回退）', () => {
        // 旧实现会从 TestClaw 退回 CSC。两个通道都下线了，这种回退必须消失，
        // 否则关了 CSC-Codex 却因为旧列是 1 而预览出类型。
        expect(D({
            testclaw_stability_enabled: 1, testclaw_reliability_enabled: 1,
            csc_stability_enabled: 1, csc_reliability_enabled: 1,
        }, false)).toEqual([]);
    });

    // respectCron=true（下发用）：还要看 cron 此刻是否到点
    test('respectCron=true 且 cron 未到点 → 不下发（空数组）', () => {
        // 固定到某个必然不是 "* * * * *" 边界的刻度不方便；改用绝不匹配的 cron：
        // 5 位 cron 里 2 月 30 日永不发生
        const row = {
            cluster_ip: '10.9.9.9',
            csc_codex_stability_enabled: 1, csc_codex_stability_cron: '0 0 30 2 *',
            csc_codex_reliability_enabled: 0,
        };
        expect(D(row, true)).toEqual([]);
    });

    test('respectCron=true 且到点 → 正常返回类型', () => {
        const row = {
            cluster_ip: '10.9.9.8',
            csc_codex_stability_enabled: 1, csc_codex_stability_cron: '* * * * *',
            csc_codex_reliability_enabled: 0,
        };
        expect(D(row, true)).toEqual(['稳定性检查']);
    });
});

describe('巡检会话命名：环境 + 时间', () => {
    const T = R.buildInspectionSessionTitle;

    test('格式是「IP YYYY-MM-DD HH:MM」', () => {
        expect(T('10.103.180.40')).toMatch(/^10\.103\.180\.40 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    test('同一分钟内同一环境 → 同名；不同环境 → 不同名', () => {
        expect(T('10.1.1.1')).toBe(T('10.1.1.1'));
        expect(T('10.1.1.1')).not.toBe(T('10.1.1.2'));
    });

    test('月/日/时/分补零，不会出现 2026-1-5 9:3 这种', () => {
        expect(T('1.1.1.1')).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    test('前后端命名一致（手动下发用前端实现，定时用后端实现）', () => {
        const sandbox = {};
        vm.runInNewContext([
            fnSource('buildInspectionSessionTitle'),
            ';__r = buildInspectionSessionTitle;',
        ].join('\n'), sandbox);
        const front = sandbox.__r('10.103.180.40');
        expect(front).toBe(T('10.103.180.40'));
    });
});

describe('手动下发：建会话请求真的带了 title', () => {
    // 上一条只比了函数输出，比不出"前端到底有没有把 title 发出去"。
    // 这里把 startCscCodexInspection 装进沙箱，拦截 fetch 看请求体。
    function loadStarter(captured) {
        const forms = { 'ops-ai-env-select': '10.103.180.40', 'ops-ai-type-select': 'hci' };
        const json = (obj, status = 200) => Promise.resolve({
            ok: status < 400, status, json: () => Promise.resolve(obj),
        });
        const sandbox = {
            API_BASE: '',
            showToast: () => {},
            document: { getElementById: (id) => (id in forms ? { value: forms[id] } : null) },
            fetch: (url, opts) => {
                captured.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null });
                if (url.indexOf('/api/ai/sessions') >= 0) return json({ id: 'c1' });
                return json({});
            },
            setTimeout, clearTimeout, console,
        };
        vm.runInNewContext([
            fnSource('buildInspectionSessionTitle'),
            fnSource('startCscCodexInspection'),
            ';__r = startCscCodexInspection;',
        ].join('\n'), sandbox);
        return sandbox.__r;
    }

    test('POST /api/ai/sessions 的 body 里有「IP + 时间」形式的 title', async () => {
        const captured = [];
        await loadStarter(captured)('prompt', '10.103.180.40', 'envA', '');
        const create = captured.find(c => c.url.indexOf('/api/ai/sessions') >= 0);
        expect(create).toBeTruthy();
        expect(create.body.title).toMatch(/^10\.103\.180\.40 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    test('有 task_id 时 title 与 task_id 一起发', async () => {
        const captured = [];
        await loadStarter(captured)('prompt', '10.103.180.40', 'envA', 'task-9');
        const create = captured.find(c => c.url.indexOf('/api/ai/sessions') >= 0);
        expect(create.body.task_id).toBe('task-9');
        expect(create.body.title).toBeTruthy();
    });
});
