'use strict';

/**
 * Agent 技能声明：配置层校验 + 写回 + 平台内置助手的技能目录就绪。
 *
 * 设计定位（用户提出）：平台把「AI agent」当成可配置单元，除了运行环境（工作空间）
 * 还记录 agent 需要的**技能名**。技能内容与版本不进平台，由运行时从 hub 拉取，
 * 平台只在派发前比对名称与版本。这样增加新领域能力只需加一条 agent 配置，不用改代码。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

const CONFIG_MODULE = path.resolve(__dirname, '../../config/index.js');
const REAL_AI = path.resolve(__dirname, '../../config/ai.yaml');
const realFs = jest.requireActual('fs');
const realConfig = jest.requireActual(CONFIG_MODULE);

const SAMPLE = [
    '# 顶层注释（必须保留）',
    'openclaw:',
    '  timeout: 60000',
    'agents:',
    '  alpha:',
    '    name: 甲',
    '    model: null',
    'quick_actions:',
    '  - icon: x',
    '    label: y',
    '    prompt: z',
    'settings:',
    '  stream: true',
].join('\n') + '\n';

/**
 * config/index.js 把 ai.yaml 的路径写成模块内常量，测试改不了。
 * 做法：把 fs 里只涉及 ai.yaml 的读写截住，换成一个"虚拟文件"，
 * 其它读写仍走真实 fs。这样测到的就是真实模块的真实逻辑。
 */
function installVirtualAiYaml(initial) {
    const state = { content: initial, written: null };
    jest.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
        if (String(p).endsWith('ai.yaml')) return state.content;
        return realFs.readFileSync(p, enc);
    });
    jest.spyOn(fs, 'writeFileSync').mockImplementation((p, content, enc) => {
        if (String(p).endsWith('ai.yaml')) {
            state.content = content;
            state.written = content;
            return;
        }
        return realFs.writeFileSync(p, content, enc);
    });
    return state;
}

/**
 * 取真实 config 模块（tests/setup.js 全局 mock 了 `../config`）。
 * 每次返回同一个 instance，但缓存要在用例之间清掉——各用例的 ai.yaml 内容不同。
 */
function loadConfig() {
    return realConfig;
}

describe('config: agent 技能声明', () => {
    beforeEach(() => {
        // config 内部缓存 ai.yaml，用例之间必须清掉，否则读到上一条的数据
        realConfig.clearAiConfigCache();
    });

    afterEach(() => jest.restoreAllMocks());

    test('校验：合法技能名通过', () => {
        installVirtualAiYaml(SAMPLE);
        const cfg = loadConfig();
        expect(cfg.validateAgentSkills([{ name: 'env-ops' }])).toEqual([]);
        expect(cfg.validateAgentSkills([{ name: 'env-ops' }, { name: 'log-triage' }])).toEqual([]);
        expect(cfg.validateAgentSkills([])).toEqual([]);
        expect(cfg.validateAgentSkills(undefined)).toEqual([]);
        expect(cfg.validateAgentSkills(['env-ops'])).toEqual([]);
    });

    test('校验：非法名 / 重复 / 非数组都报错', () => {
        installVirtualAiYaml(SAMPLE);
        const cfg = loadConfig();
        expect(cfg.validateAgentSkills([{ name: 'Bad Name' }])[0]).toMatch(/不合法/);
        expect(cfg.validateAgentSkills([{ name: 'UPPER' }])[0]).toMatch(/不合法/);
        expect(cfg.validateAgentSkills([{ name: '-lead' }])[0]).toMatch(/不合法/);
        expect(cfg.validateAgentSkills([{ name: 'a' }, { name: 'a' }])[0]).toMatch(/重复/);
        expect(cfg.validateAgentSkills([{ name: '' }])[0]).toMatch(/缺少技能名/);
        expect(cfg.validateAgentSkills('env-ops')[0]).toMatch(/必须是数组/);
    });

    test('写入：只替换 agents 段，顶层注释与其它段原样保留', () => {
        const state = installVirtualAiYaml(SAMPLE);
        const cfg = loadConfig();
        cfg.updateAiAgents({ alpha: { skills: [{ name: 'env-ops', note: '主技能' }] } });
        expect(state.written).toBeTruthy();
        expect(state.written).toContain('# 顶层注释（必须保留）');
        expect(state.written).toContain('openclaw:');
        expect(state.written).toContain('quick_actions:');
        expect(state.written).toContain('settings:');
        const parsed = yaml.load(state.written);
        expect(parsed.agents.alpha.skills).toEqual([{ name: 'env-ops', note: '主技能' }]);
        expect(parsed.quick_actions).toHaveLength(1);
        expect(parsed.settings.stream).toBe(true);
    });

    test('写入：新增 agent 与删除 agent', () => {
        const state = installVirtualAiYaml(SAMPLE);
        loadConfig().updateAiAgents({ beta: { name: '乙', skills: [{ name: 'demo' }] } });
        let parsed = yaml.load(state.content);
        expect(Object.keys(parsed.agents)).toEqual(['alpha', 'beta']);
        expect(parsed.agents.beta.skills).toEqual([{ name: 'demo', note: '' }]);

        // 下一次读到上一步写出的内容
        loadConfig().updateAiAgents({ alpha: null });
        parsed = yaml.load(state.content);
        expect(Object.keys(parsed.agents)).toEqual(['beta']);
    });

    test('写入：技能不合法时抛错且不落盘', () => {
        const state = installVirtualAiYaml(SAMPLE);
        const cfg = loadConfig();
        expect(() => cfg.updateAiAgents({ alpha: { skills: [{ name: 'Bad!' }] } }))
            .toThrow(/技能配置不合法/);
        expect(state.written).toBeNull();
    });

    test('getAgentSkillNames 只返回名称', () => {
        const state = installVirtualAiYaml(SAMPLE);
        loadConfig().updateAiAgents({ alpha: { skills: [{ name: 'env-ops' }, { name: 'log-triage', note: '日志' }] } });
        const cfg2 = loadConfig();
        expect(cfg2.getAgentSkillNames('alpha')).toEqual(['env-ops', 'log-triage']);
        expect(cfg2.getAgentSkillNames('nope')).toEqual([]);
        expect(state.written).toBeTruthy();
    });

    test('真实配置文件结构可被原样解析（回归守卫）', () => {
        const parsed = yaml.load(realFs.readFileSync(REAL_AI, 'utf8'));
        expect(parsed.agents).toBeTruthy();
        for (const [, a] of Object.entries(parsed.agents)) {
            if (a.skills !== undefined) {
                expect(Array.isArray(a.skills)).toBe(true);
                for (const s of a.skills) expect(typeof s.name).toBe('string');
            }
        }
    });
});

describe('平台内置助手：技能目录就绪', () => {
    let skillsRoot;
    let configDir;

    beforeEach(() => {
        jest.resetModules();
        skillsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-src-'));
        configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-dir-'));
        jest.doMock('../../config', () => ({
            loadLocalCscConfig: () => ({
                csc_config_dir: configDir,
                assistant_home: configDir,
                skill_source_dir: skillsRoot,
            }),
        }));
    });

    afterEach(() => {
        jest.dontMock('../../config');
        fs.rmSync(skillsRoot, { recursive: true, force: true });
        fs.rmSync(configDir, { recursive: true, force: true });
    });

    test('把已安装的技能软链进 csc 技能目录', () => {
        const lc = require('../../Service/export_service/local_csc');
        fs.mkdirSync(path.join(skillsRoot, 'env-ops'), { recursive: true });
        fs.writeFileSync(path.join(skillsRoot, 'env-ops', 'SKILL.md'), '---\nname: env-ops\n---\n');
        const r = lc.syncAgentSkills(['env-ops']);
        expect(r.linked).toEqual(['env-ops']);
        expect(r.missing).toEqual([]);
        const link = path.join(configDir, 'skills', 'env-ops');
        expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
        expect(fs.readFileSync(path.join(link, 'SKILL.md'), 'utf8')).toContain('name: env-ops');
    });

    test('本机没装的技能报 missing，不报错也不阻断', () => {
        const lc = require('../../Service/export_service/local_csc');
        const r = lc.syncAgentSkills(['not-installed']);
        expect(r.missing).toEqual(['not-installed']);
        expect(r.errors).toEqual([]);
    });

    test('重复就绪是幂等的（软链已存在也能重建）', () => {
        const lc = require('../../Service/export_service/local_csc');
        fs.mkdirSync(path.join(skillsRoot, 'env-ops'), { recursive: true });
        lc.syncAgentSkills(['env-ops']);
        const r = lc.syncAgentSkills(['env-ops']);
        expect(r.linked).toEqual(['env-ops']);
        expect(r.errors).toEqual([]);
    });

    test('未声明技能 → 什么都不做', () => {
        const lc = require('../../Service/export_service/local_csc');
        const r = lc.syncAgentSkills([]);
        expect(r.linked).toEqual([]);
        expect(r.missing).toEqual([]);
        expect(fs.existsSync(path.join(configDir, 'skills'))).toBe(false);
    });
});
