'use strict';

/**
 * 覆盖重跑成功后会延迟 1.5s 刷新详情页。用户可能在这段时间内返回列表，
 * 页面销毁会把 testclawDetailId 置空；旧实现里定时器照样醒来，去请求
 * /api/testclaw/results/null，后端返回 404「结果不存在」。
 *
 * 这里验证两件事：定时器随页面销毁取消；没有记录 id 时不发详情请求。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/testclaw-detail.js'), 'utf8');

function extractFunction(name) {
    let start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    // async 函数要连前缀一起取，否则 await 在非 async 函数里是语法错误
    if (SRC.slice(Math.max(0, start - 6), start) === 'async ') start -= 6;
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

function makeSandbox(extra) {
    const sandbox = Object.assign({
        closeAnomalyDetailModal: () => {},
        tcCancelParam: () => {},
        clearTimeout: () => {},
    }, extra);
    vm.createContext(sandbox);
    return sandbox;
}

describe('详情页 · 重跑后的延迟刷新', () => {
    test('没有记录 id 时加载详情直接返回，不请求 /results/null', async () => {
        const calls = [];
        const sandbox = makeSandbox({
            testclawDetailId: null,
            fetch: (...args) => {
                calls.push(args);
                return Promise.resolve({ json: async () => ({}) });
            },
        });
        vm.runInContext(extractFunction('loadTestclawDetailInfo'), sandbox);
        await sandbox.loadTestclawDetailInfo();
        expect(calls).toHaveLength(0);
    });

    test('覆盖模式挂 1.5s 定时器，离开页面后取消且不再刷新', async () => {
        const timers = [];
        const cleared = [];
        const loadCalls = [];
        const sandbox = makeSandbox({
            API_BASE: '',
            testclawDetailId: 6376,
            tcRerunRefreshTimer: null,
            document: {
                querySelector: () => ({ value: 'overwrite' }),
                getElementById: () => ({ disabled: false, textContent: '' }),
            },
            fetch: async () => ({ json: async () => ({ success: true }) }),
            showToast: () => {},
            tcCloseRerunModal: () => {},
            loadTestclawDetailInfo: () => loadCalls.push(1),
            setTimeout: (fn, ms) => {
                timers.push({ fn, ms });
                return 99;
            },
            clearTimeout: id => cleared.push(id),
        });
        vm.runInContext(
            `${extractFunction('tcSubmitRerun')}\n${extractFunction('destroyTestclawDetailPage')}`,
            sandbox);

        await sandbox.tcSubmitRerun();
        expect(timers).toHaveLength(1);
        expect(timers[0].ms).toBe(1500);
        expect(sandbox.tcRerunRefreshTimer).toBe(99);

        // 页面还在：定时器醒来刷新当前记录
        timers[0].fn();
        expect(loadCalls).toHaveLength(1);

        // 再挂一个定时器，1.5s 内返回列表
        await sandbox.tcSubmitRerun();
        const pendingId = sandbox.tcRerunRefreshTimer;
        sandbox.destroyTestclawDetailPage();
        expect(cleared).toContain(pendingId);
        expect(sandbox.testclawDetailId).toBeNull();

        // 即使回调已经被事件循环取出，也不应再发请求
        timers[1].fn();
        expect(loadCalls).toHaveLength(1);
    });
});
