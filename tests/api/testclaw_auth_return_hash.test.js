'use strict';

/**
 * IDTrust 回跳固定 redirect('/')，SPA 的 hash 会丢。此前从「AI 修改经验」
 * 新开的 AI 助手标签页一旦遇到登录态失效，重新认证后会掉到默认看板。
 * 登录前记下当前 hash，回跳后恢复。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/common/nav.js'), 'utf8');

function extractFunction(name) {
    const start = SRC.indexOf(`function ${name}(`);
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

function storageStub(initial) {
    const map = new Map(Object.entries(initial || {}));
    return {
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: k => map.delete(k),
        _map: map,
    };
}

function load(sessionStorage, hash) {
    const sandbox = {
        location: { hash: hash || '', search: '' },
        sessionStorage,
    };
    vm.createContext(sandbox);
    vm.runInContext(
        `${extractFunction('rememberAuthReturnHash')}\n` +
        `${extractFunction('takeAuthReturnHash')}\n` +
        `${extractFunction('resolveBootHash')}`,
        sandbox);
    return sandbox;
}

describe('登录回跳 · 恢复原页面', () => {
    test('有明确 hash 时优先用它', () => {
        const s = load(storageStub(), '');
        expect(s.resolveBootHash('ai-assistant?tab=runtime', '', '#dashboard'))
            .toBe('ai-assistant?tab=runtime');
        expect(s.resolveBootHash('', '', '#ai-assistant?tab=assistant'))
            .toBe('ai-assistant?tab=assistant');
    });

    test('登录失败（auth_error）不恢复，避免反复跳转', () => {
        const s = load(storageStub(), '');
        expect(s.resolveBootHash('', '?auth_error=state_invalid', '#ai-assistant'))
            .toBe('');
    });

    test('登录前记录当前页，看板和无 hash 不记', () => {
        const storage = storageStub();
        const s = load(storage, '#ai-assistant?tab=runtime&src=el&prompt=abc');
        s.rememberAuthReturnHash();
        expect(storage.getItem('ops_auth_return_hash'))
            .toBe('#ai-assistant?tab=runtime&src=el&prompt=abc');

        const s2 = load(storageStub(), '#dashboard');
        s2.rememberAuthReturnHash();
        expect(s2.sessionStorage.getItem('ops_auth_return_hash')).toBeNull();

        const s3 = load(storageStub(), '');
        s3.rememberAuthReturnHash();
        expect(s3.sessionStorage.getItem('ops_auth_return_hash')).toBeNull();
    });

    test('取出后立即清除，只恢复一次', () => {
        const storage = storageStub({ ops_auth_return_hash: '#ai-assistant?tab=runtime' });
        const s = load(storage, '');
        expect(s.takeAuthReturnHash()).toBe('#ai-assistant?tab=runtime');
        expect(storage.getItem('ops_auth_return_hash')).toBeNull();
        expect(s.takeAuthReturnHash()).toBe('');
    });

    test('登录跳转前会记录、切换路由时会恢复', () => {
        expect(SRC).toContain('rememberAuthReturnHash();');
        expect(SRC).toContain('resolveBootHash(\'\', location.search, saved)');
        expect(SRC).toContain('takeAuthReturnHash()');
    });
});
