'use strict';

/**
 * 巡检进度标记解析（Service/dfx_platform/ops_progress.js）。
 *
 * 这是"查进度 + 假死检测"的地基：env-ops 技能写 [[OPS_PROGRESS]] 标记，
 * 平台从会话消息里抠出来判断走到哪、静默多久。
 */
const p = require('../../Service/dfx_platform/ops_progress');

const mkLine = (stage, done, total, ts) =>
    `[[OPS_PROGRESS]] stage=${stage} done=${done} total=${total} ts=${ts} [[/OPS_PROGRESS]]`;

describe('parseProgressFromText', () => {
    test('解析一条合法标记', () => {
        const r = p.parseProgressFromText(mkLine('all-check', 0, 5, '2026-11-05T10:00:00+08:00'));
        expect(r.length).toBe(1);
        expect(r[0].stage).toBe('all-check');
        expect(r[0].done).toBe(0);
        expect(r[0].total).toBe(5);
        expect(r[0].tsMs).toBe(Date.parse('2026-11-05T10:00:00+08:00'));
    });

    test('一条消息里多个标记按顺序都解析出来', () => {
        const text = 'x\n' + mkLine('init', 0, 5, '2026-11-05T10:00:00+08:00')
            + '\ny\n' + mkLine('report', 4, 5, '2026-11-05T11:00:00+08:00');
        const r = p.parseProgressFromText(text);
        expect(r.map(x => x.stage)).toEqual(['init', 'report']);
    });

    test('stage 不在白名单则丢弃', () => {
        expect(p.parseProgressFromText(mkLine('bogus', 0, 5, '2026-11-05T10:00:00Z'))).toEqual([]);
    });

    test('没有标记返回空数组', () => {
        expect(p.parseProgressFromText('普通文字，没有进度')).toEqual([]);
        expect(p.parseProgressFromText(null)).toEqual([]);
    });

    test('缺 ts 时 tsMs 为 null，不报错', () => {
        const r = p.parseProgressFromText('[[OPS_PROGRESS]] stage=done done=5 total=5 [[/OPS_PROGRESS]]');
        expect(r.length).toBe(1);
        expect(r[0].tsMs).toBeNull();
    });
});

describe('fingerprint · 动没动', () => {
    const M = (text) => ({ messages: [{ parts: [{ type: 'text', text }] }] });

    test('相同内容指纹一致（未动）', () => {
        expect(p.fingerprint(M('abc'))).toBe(p.fingerprint(M('abc')));
    });

    test('末条内容变化 → 指纹变化（在动）', () => {
        expect(p.fingerprint(M('abc'))).not.toBe(p.fingerprint(M('abcd')));
    });

    test('条数变化 → 指纹变化', () => {
        const a = { messages: [{ parts: [{ type: 'text', text: 'x' }] }] };
        const b = { messages: [
            { parts: [{ type: 'text', text: 'x' }] },
            { parts: [{ type: 'text', text: 'y' }] },
        ] };
        expect(p.fingerprint(a)).not.toBe(p.fingerprint(b));
    });

    test('空消息也有稳定指纹', () => {
        expect(p.fingerprint({ messages: [] })).toBe(p.fingerprint({ messages: [] }));
    });
});

describe('latestProgress', () => {
    const nowMs = Date.parse('2026-11-05T12:00:00+08:00');

    test('取 ts 最新的一条', () => {
        const data = { messages: [
            { info: { role: 'assistant' }, parts: [{ type: 'text', text: mkLine('init', 0, 5, '2026-11-05T10:00:00+08:00') }] },
            { info: { role: 'assistant' }, parts: [{ type: 'text', text: mkLine('unmatched-diagnose', 3, 5, '2026-11-05T11:30:00+08:00') }] },
        ] };
        const r = p.latestProgress(data, { nowMs });
        expect(r.stage).toBe('unmatched-diagnose');
        expect(r.done).toBe(3);
        expect(r.staleSeconds).toBe(30 * 60); // 11:30 → 12:00 = 1800s
    });

    test('数组形式与数字键对象都能归一化', () => {
        const arr = [{ parts: [{ type: 'text', text: mkLine('report', 4, 5, '2026-11-05T11:59:00+08:00') }] }];
        expect(p.latestProgress(arr, { nowMs }).stage).toBe('report');
        const obj = { 0: { parts: [{ type: 'text', text: mkLine('report', 4, 5, '2026-11-05T11:59:00+08:00') }] } };
        expect(p.latestProgress(obj, { nowMs }).stage).toBe('report');
    });

    test('无标记返回 null（看门狗据此回落到消息时间/超时）', () => {
        expect(p.latestProgress({ messages: [{ parts: [{ type: 'text', text: 'hi' }] }] }, { nowMs })).toBeNull();
    });

    test('无 ts 时 staleSeconds 为 null', () => {
        const data = { messages: [{ parts: [{ type: 'text', text: '[[OPS_PROGRESS]] stage=all-check done=0 total=5 [[/OPS_PROGRESS]]' }] }] };
        const r = p.latestProgress(data, { nowMs });
        expect(r.stage).toBe('all-check');
        expect(r.staleSeconds).toBeNull();
    });

    test('同一 ts 取消息流更靠后的那条', () => {
        const same = '2026-11-05T11:00:00+08:00';
        const data = { messages: [
            { parts: [{ type: 'text', text: mkLine('all-check', 0, 5, same) }] },
            { parts: [{ type: 'text', text: mkLine('complex-verify', 2, 5, same) }] },
        ] };
        expect(p.latestProgress(data, { nowMs }).stage).toBe('complex-verify');
    });
});
