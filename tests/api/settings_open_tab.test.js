'use strict';

/**
 * 设置页的「新窗口打开某个标签」与「从 URL 直达标签」。
 *
 * 背景：环境变量引导里的「去添加凭据」原来调 settingsSwitchTab，
 * 会在当前页切标签，把用户填了一半的绑定表单挤掉。改为新窗口打开，
 * 并让 initSettingsPage 认 #settings?tab=gitlab 这个参数。
 *
 * settings.js 是传统 script（无 ESM 导出），从源码里取函数在 vm 里跑。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

function loadFn(name, extraGlobals = {}) {
    const start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`未找到 ${name}`);
    let depth = 0, end = src.indexOf('{', start);
    for (let j = end; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    const code = src.slice(start, end + 1);
    const sandbox = { ...extraGlobals };
    vm.runInNewContext(`${code}\n;__out = ${name};`, sandbox);
    return sandbox.__out;
}

describe('设置页新窗口跳转 · settingsOpenTab', () => {
    function openWith(origin, pathname, tab) {
        const calls = [];
        const openTab = loadFn('settingsOpenTab', {
            location: { origin, pathname },
            window: { open: (...args) => calls.push(args) },
        });
        openTab(tab);
        return calls;
    }

    test('用 window.open 开新窗口，URL 直达对应标签', () => {
        const calls = openWith('http://localhost', '/app.html', 'gitlab');
        expect(calls.length).toBe(1);
        const [url, target, features] = calls[0];
        expect(target).toBe('_blank');
        expect(url).toBe('http://localhost/app.html#settings?tab=gitlab');
        // noopener：新窗口不能通过 window.opener 反过来操作本页
        expect(features).toContain('noopener');
    });

    test('标签名做 URL 编码，不会破坏 hash', () => {
        const calls = openWith('http://h', '/a', 'a b&c');
        expect(calls[0][0]).toBe('http://h/a#settings?tab=a%20b%26c');
    });
});

describe('设置页从 URL 直达标签 · initSettingsPage', () => {
    function runInit({ params, hash }) {
        const switched = [];
        const sandbox = {
            location: { hash },
            URLSearchParams,
            // initSettingsPage 会读"当前哪个 tab 是 active"，给个最小 document 桩：
            // 所有查询都返回 null，等价于"没有激活标签"，不影响本组用例的判断。
            document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
            getPageParams: () => params,
            settingsSwitchTab: (t) => switched.push(t),
            loadSettingsScheduleConfig() {},
            loadGitLabTokensConfig() {},
            loadSettingsCrhConfig() {},
            loadSettingsAIConfig() {},
        };
        // 异步 init 里的 await 不用等，同步部分已能触发切标签
        const start = src.indexOf('async function initSettingsPage(');
        let depth = 0, end = src.indexOf('{', start);
        for (let j = end; j < src.length; j++) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
        }
        const code = src.slice(start, end + 1);
        vm.runInNewContext(`${code}\n;__init = initSettingsPage;`, sandbox);
        sandbox.__init();
        return switched;
    }

    test('pageParams 里带 tab → 切到该标签', () => {
        expect(runInit({ params: { tab: 'gitlab' }, hash: '#settings?tab=gitlab' }))
            .toEqual(['gitlab']);
    });

    test('pageParams 读不到时从 hash 兜底解析', () => {
        expect(runInit({ params: {}, hash: '#settings?tab=crh' }))
            .toEqual(['crh']);
    });

    test('没有 tab 参数时不切（保持默认标签）', () => {
        expect(runInit({ params: {}, hash: '#settings' })).toEqual([]);
    });
});

describe('引导按钮确实走新窗口', () => {
    test('knowledgeInjectBlock 用 settingsOpenTab 而不是 settingsSwitchTab', () => {
        const block = src.slice(src.indexOf('function knowledgeInjectBlock'));
        expect(block).toContain("settingsOpenTab('gitlab')");
        expect(block).not.toContain("settingsSwitchTab('gitlab')");
    });
});
