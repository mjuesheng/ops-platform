'use strict';

/**
 * 设置页 CSC 安装面板的登录区块显隐。
 *
 * 真机现象（198.51.100.130）：浏览器登录成功后，页面仍显示
 * "需要在浏览器完成登录"，用户以为要再点一次链接。
 * 根因是渲染只判断 `login_url` 是否存在，而它登录后仍保留。
 *
 * `cscSetupWaitingLogin` 是前端 settings.js 里的纯函数，这里从源码里取出
 * 求值——页面脚本是传统 script（无 ESM 导出），不能直接 require。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

function loadFn(name) {
    const start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`未找到 ${name}`);
    // 取到成对的右花括号
    let depth = 0, i = src.indexOf('{', start);
    for (let j = i; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') { depth--; if (depth === 0) { i = j; break; } }
    }
    const code = src.slice(start, i + 1);
    const sandbox = {};
    vm.runInNewContext(`${code}\n;__out = ${name};`, sandbox);
    return sandbox.__out;
}

describe('登录区块显隐 · cscSetupWaitingLogin', () => {
    const waiting = loadFn('cscSetupWaitingLogin');

    test('正在等待登录时显示', () => {
        expect(waiting({ login_state: 'pending', done: false, login_url: 'https://x' })).toBe(true);
    });

    test('登录完成后不显示——即便 login_url 还留着（真机踩过的坑）', () => {
        expect(waiting({ login_state: 'ok', done: false, login_url: 'https://x' })).toBe(false);
        expect(waiting({ login_state: 'ok', done: true, login_url: 'https://x' })).toBe(false);
    });

    test('整体完成时不显示', () => {
        expect(waiting({ login_state: 'pending', done: true, login_url: 'https://x' })).toBe(false);
    });

    test('空/异常输入不抛错', () => {
        expect(waiting(null)).toBe(false);
        expect(waiting(undefined)).toBe(false);
        expect(waiting({})).toBe(false);
    });

    test('renderCscSetup 用的是这个判断，而不是裸看 login_url', () => {
        const block = src.slice(src.indexOf('function renderCscSetup('));
        expect(block).toContain('cscSetupWaitingLogin(s)');
        // 不允许出现 `(s.login_url || loginLog) ?` 这类只看字段的写法
        expect(block).not.toMatch(/=\s*\(s\.login_url\s*\|\|\s*loginLog\)\s*\?/);
    });
});
