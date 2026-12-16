'use strict';

/**
 * 经验库/专项检查「让 AI 修改」跳转参数的解析、清理与维护会话定位（纯前端逻辑）。
 *
 * 现行规则：
 *  - 跳转只带 `src=el` / `src=sc` + prompt，**不带 thread、不写 localStorage**；
 *  - AI 会话页按固定名称完全匹配找维护会话：src=el →「运维经验修改」，
 *    src=sc →「专项检查修改」；找不到就新建；
 *  - src 消费后必须从 hash 里摘掉。
 *
 * 与 experience_library_ui.test.js 同法：vm 抽源码片段执行，不依赖浏览器。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_PATH = path.join(__dirname, '../../Web_UI/pages/ai-chat.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

/** 抽取一个具名函数声明（按花括号配平）。 */
function extractFunction(name) {
    // 先试 async 版本，否则会把 async 前缀切掉，抽出来的片段里有顶层 await
    let start = SRC.indexOf(`async function ${name}(`);
    if (start < 0) start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') {
            depth--;
            if (depth === 0) return SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

function runInSandbox(body, extraGlobals = {}) {
    const sandbox = { console, ...extraGlobals };
    vm.createContext(sandbox);
    return vm.runInContext(body, sandbox);
}

describe('维护跳转 · aichatPendingFromUrl', () => {
    function pendingFrom(params) {
        const body = `${extractFunction('aichatPendingFromUrl')}
            ({ pending: aichatPendingFromUrl })`;
        return runInSandbox(body, { getPageParams: () => params }).pending();
    }

    test('只有 src=el（无 thread 无 prompt）也返回 pending，并标 source=el', () => {
        const p = pendingFrom({ src: 'el', prompt: '请使用经验管理技能修改' });
        expect(p).not.toBeNull();
        expect(p.source).toBe('el');
    });

    test('src=el 但连 prompt 都没带，仍返回 pending', () => {
        const p = pendingFrom({ src: 'el' });
        expect(p).not.toBeNull();
        expect(p.source).toBe('el');
        expect(p.threadId).toBeNull();
    });

    test('旧链接带 thread + src=el 时 parser 保留 threadId（apply 仍按名称定位）', () => {
        const p = pendingFrom({ src: 'el', thread: 'cid-123', prompt: 'x' });
        expect(p.threadId).toBe('cid-123');
        expect(p.source).toBe('el');
    });

    test('src=sc：source=sc，与经验来源区分', () => {
        const p = pendingFrom({ src: 'sc', thread: 'cid-sc', prompt: '请修改第 12 项' });
        expect(p.source).toBe('sc');
        expect(p.threadId).toBe('cid-sc');
    });

    test('无 src 无 thread 无 prompt（普通打开）返回 null', () => {
        expect(pendingFrom({ tab: 'runtime' })).toBeNull();
    });

    test('审核弹窗跳转（anomaly）source 为空', () => {
        const p = pendingFrom({ anomaly: '22', prompt: 'review' });
        expect(p.source).toBeNull();
        expect(p.anomalyId).toBe('22');
    });
});

describe('维护跳转 · aichatStripPendingParams', () => {
    function stripOf(hash) {
        const replaced = [];
        let currentHash = hash;
        const body = `${extractFunction('aichatStripPendingParams')}
            ({ strip: aichatStripPendingParams })`;
        const sandbox = {
            console, URLSearchParams,
            location: { hash: currentHash },
            history: { replaceState: (_a, _b, h) => { replaced.push(h); currentHash = h; } },
            // 清理走 ConsoleRouter.replaceTab（页面上由路由统一改写 hash），沙箱补最小实现
            window: {
                ConsoleRouter: {
                    replaceTab: h => { replaced.push(h); currentHash = h; },
                },
            },
        };
        vm.createContext(sandbox);
        vm.runInContext(body, sandbox).strip();
        return { replaced, final: currentHash };
    }

    test('消费后摘掉 thread/prompt/anomaly/src，保留 tab', () => {
        const { replaced } = stripOf('#ai-assistant?tab=runtime&thread=cid&prompt=x&src=el');
        expect(replaced.length).toBe(1);
        const q = new URLSearchParams(replaced[0].split('?')[1]);
        expect(q.has('thread')).toBe(false);
        expect(q.has('prompt')).toBe(false);
        expect(q.has('src')).toBe(false);
        expect(q.get('tab')).toBe('runtime');
    });

    test('只有 src=el 也会触发清理', () => {
        const { replaced } = stripOf('#ai-assistant?src=el');
        expect(replaced.length).toBe(1);
        expect(replaced[0].includes('src')).toBe(false);
    });

    test('无 pending 参数时不做任何改写', () => {
        const { replaced } = stripOf('#ai-assistant?tab=runtime');
        expect(replaced.length).toBe(0);
    });
});

describe('维护跳转 · aichatApplyPending 按名称定位会话', () => {
    function runApply(pending, opts = {}) {
        const calls = { select: [], highlight: [], created: [], alerts: [] };
        const sandbox = {
            console, setTimeout, clearTimeout,
            alert: msg => calls.alerts.push(msg),
            confirm: () => true,
            showToast: () => {},
            fillAichatInput: () => {},
            _aichatPendingToken: null,
            _aichatPendingThread: null,
            EXPERIENCE_SESSION_TITLE: '运维经验修改',
            SPECIAL_CHECK_SESSION_TITLE: '专项检查修改',
            aichatBootLoad: null,
            aichatLoadSessions: async () => {},
            aichatSessions: opts.sessions || [],
            aichatWorkspaceAgentId: opts.ws === undefined ? 6 : opts.ws,
            aichatSessionCid: s => String(s.id || s.cid || ''),
            aichatSelectSession: cid => calls.select.push(cid),
            aichatHighlightSession: cid => calls.highlight.push(cid),
            aichatNewSession: async o => { calls.created.push(o); return { id: 'cid-new' }; },
            // aichatApplyPending 原样无引用的模块级变量
            aichatPendingAttachments: [],
            aichatInputEl: { value: '' },
        };
        vm.createContext(sandbox);
        vm.runInContext([
            extractFunction('aichatApplyPending'),
            ';__r = aichatApplyPending;',
        ].join('\n'), sandbox);
        return sandbox.__r(pending).then(() => calls);
    }

    it('经验跳转命中同名会话：直接选中，不新建', async () => {
        const calls = await runApply({ source: 'el', threadId: null, text: 'x' }, {
            sessions: [
                { id: 'cid-scan-9', title: '巡检会话 9' },
                { id: 'cid-el-1', title: '运维经验修改' },
            ],
        });
        expect(calls.select).toEqual(['cid-el-1']);
        expect(calls.created).toEqual([]);
    });

    it('名称必须完全一致：只有副本时新建「运维经验修改」', async () => {
        const calls = await runApply({ source: 'el', threadId: null, text: 'x' }, {
            sessions: [{ id: 'cid-copy', title: '运维经验修改-副本' }],
        });
        expect(calls.created).toEqual([{ title: '运维经验修改' }]);
        expect(calls.select).toEqual([]);
    });

    it('专项检查跳转命中「专项检查修改」，与经验会话互不串', async () => {
        const calls = await runApply({ source: 'sc', threadId: null, text: 'x' }, {
            sessions: [
                { id: 'cid-el-1', title: '运维经验修改' },
                { id: 'cid-sc-1', title: '专项检查修改' },
            ],
        });
        expect(calls.select).toEqual(['cid-sc-1']);
        expect(calls.created).toEqual([]);
    });

    it('旧链接即使带 thread 也按名称定位，不落到 thread 指向的巡检会话', async () => {
        const calls = await runApply({ source: 'el', threadId: 'cid-scan-9', text: 'x' }, {
            sessions: [
                { id: 'cid-scan-9', title: '巡检会话 9' },
                { id: 'cid-el-1', title: '运维经验修改' },
            ],
        });
        expect(calls.select).toEqual(['cid-el-1']);
    });

    it('没有就绪工作区：提示并保留提示词，不新建', async () => {
        const calls = await runApply({ source: 'sc', threadId: null, text: 'x' }, {
            sessions: [], ws: null,
        });
        expect(calls.alerts).toHaveLength(1);
        expect(calls.created).toEqual([]);
    });

    it('非维护跳转仍按 thread 复用（审核场景不受影响）', async () => {
        const calls = await runApply({ source: null, threadId: 'cid-audit', text: 'r' }, {
            sessions: [{ id: 'cid-audit', title: '审核' }],
        });
        expect(calls.select).toEqual(['cid-audit']);
        expect(calls.created).toEqual([]);
    });
});

describe('维护跳转 · aichatNewSession 固定标题', () => {
    function loadNewSession(captured, opts) {
        const sandbox = {
            console,
            alert: () => {},
            EXPERIENCE_SESSION_TITLE: '运维经验修改',
            AICHAT_WS_QUERY: '',
            aichatWsQuery: () => '',
            currentWorkspace: null,
            aichatApplySession: () => {},
            aichatRenderSessionList: () => {},
            showToast: () => {},
            fetch: (url, init) => {
                captured.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 'c9' }) });
            },
        };
        vm.createContext(sandbox);
        vm.runInContext([
            extractFunction('aichatNewSession'),
            ';__r = aichatNewSession;',
        ].join('\n'), sandbox);
        return sandbox.__r(opts);
    }

    it('显式 title → body.title 原样传给后端', async () => {
        const captured = [];
        await loadNewSession(captured, { title: '运维经验修改' });
        expect(captured[0].body).toEqual({ title: '运维经验修改' });
    });

    it('普通新建（无 opts）→ 不传 title，仍用设备默认名', async () => {
        const captured = [];
        await loadNewSession(captured, undefined);
        expect(captured[0].body).toEqual({});
    });
});
