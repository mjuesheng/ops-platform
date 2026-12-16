'use strict';

/**
 * 「能力使用场景」标签的防呆护栏。
 *
 * 事故：模板里配出过 `tags: ["hci","scp","scg","scc"]`，
 *  `scg` / `scc` 都不是平台产品（平台只有 hci / scp / acg）。
 *  能存进去是因为 tags 在设计上是**自由文本**（workspace_agent.js 里
 *  normalizeTags 的注释明写允许"巡检"、"知识库"这类标签），后端不校验产品名。
 *
 *  但「能力使用场景」这排芯片用户就是当产品用的 —— 填错了
 *  既匹配不到任何能力，又让真正该勾的 acg 漏掉。
 *
 * 修法（只看前端，不动后端、不动数据模型）：
 *  填标签的输入框确认时，如果出现平台没登记的产品名，
 *  弹一次确认，列出「不认识哪些 / 平台有哪些」。
 *  点「确定」仍可保存 —— 保留自由文本能力，不硬拦。
 *  拿不到产品清单时不拦（宁可放过，不要误拦）。
 *
 * 这里守三件事：
 *   A. waUnknownProductTags 是纯函数且判断正确（大小写不敏感 / 空输入不炸）
 *   B. 保存前确实调用了它，并且只在用户点「取消」时才中断
 *   C. 清单取不到时不做任何拦截
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

/** 从源码里按花括号配对截出函数定义。 */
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

/** 把纯函数放进沙箱执行。 */
function loadUnknownTags() {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(extractFunction('waUnknownProductTags'), sandbox);
    return sandbox.waUnknownProductTags;
}

const PROD = ['hci', 'scp', 'acg'];

describe('能力使用场景 · 未知产品名检测', () => {
    let fn;
    beforeAll(() => { fn = loadUnknownTags(); });

    test('正常产品一个都不许挑出来', () => {
        expect(fn(['hci', 'scp', 'acg'], PROD)).toEqual([]);
    });

    test('scg / scc 这种平台没有的必须挑出来（真实事故值）', () => {
        // 返回保持入参顺序：hci/scp 被滤掉，剩下 scg、scc
        expect(fn(['hci', 'scp', 'scg', 'scc'], PROD)).toEqual(['scg', 'scc']);
    });

    test('大小写不敏感（HCI 不应被误判成非法）', () => {
        expect(fn(['HCI', 'ACG'], PROD)).toEqual([]);
        expect(fn(['Scg'], PROD)).toEqual(['Scg']);
    });

    test('拿不到产品清单时全放过（不误拦）', () => {
        expect(fn(['scg', 'whatever'], [])).toEqual([]);
        expect(fn(['scg'], null)).toEqual([]);
        expect(fn(['scg'], undefined)).toEqual([]);
    });

    test('空输入不炸', () => {
        expect(fn([], PROD)).toEqual([]);
        expect(fn(null, PROD)).toEqual([]);
        expect(fn(undefined, PROD)).toEqual([]);
        // 空串 / null 元素跳过，不当成"未知产品"
        expect(fn(['', null, 'hci'], PROD)).toEqual([]);
    });

    test('未知值原样返回（不改大小写、不做多余加工）', () => {
        expect(fn(['scg'], PROD)).toEqual(['scg']);
        expect(fn(['Scg'], PROD)).toEqual(['Scg']);
    });
});

describe('能力使用场景 · 保存前提示', () => {
    test('保存路径里确实调用了检测与确认', () => {
        const body = extractFunction('editWorkspaceSkillTags');
        expect(body).toContain('waUnknownProductTags');
        expect(body).toContain('waKnownProductCodes');
        expect(body).toContain('confirm(');
    });

    test('只在用户点「取消」时中断，点「确定」仍可保存（不硬拦）', () => {
        const body = extractFunction('editWorkspaceSkillTags');
        // 形态：if (!ok) return;
        expect(body).toMatch(/if\s*\(\s*!\s*ok\s*\)\s*return/);
        // 不允许出现「发现未知就直接 return」这种硬拦
        expect(body).not.toMatch(/if\s*\(\s*unknown\.length\s*\)\s*return/);
    });

    test('提示里要同时给出「不认识的」和「平台有的」', () => {
        const body = extractFunction('editWorkspaceSkillTags');
        expect(body).toContain('这些不是平台产品');
        expect(body).toContain('平台产品只有');
    });

    test('拿不到清单时 waKnownProductCodes 返回空数组（而非抛错）', () => {
        const body = extractFunction('waKnownProductCodes');
        // 取清单失败要兜底成 []
        expect(body).toMatch(/catch[\s\S]*waKnownProducts\s*=\s*\[\]/);
        // 成功后也只保留非空值
        expect(body).toContain('filter(Boolean)');
    });

    test('产品清单有缓存，不会每次填标签都请求一次', () => {
        const body = extractFunction('waKnownProductCodes');
        expect(body).toMatch(/if\s*\(\s*waKnownProducts\s*\)\s*return\s+waKnownProducts/);
    });
});

describe('能力使用场景 · 不改后端自由文本语义', () => {
    test('后端 normalizeTags 仍接受任意标签（护栏只在 UI 层）', () => {
        const back = fs.readFileSync(
            path.join(__dirname, '../../Service/dfx_platform/workspace_agent.js'), 'utf8');
        const start = back.indexOf('function normalizeTags(tags)');
        expect(start).toBeGreaterThan(-1);
        const body = back.slice(start, back.indexOf('\n}', start));
        // 不能加"必须是产品"的白名单校验，否则「巡检」「知识库」这类标签会被拒
        expect(body).not.toMatch(/hci|scp|acg/);
        expect(body).not.toMatch(/productCodes|canonicalProduct/);
    });
});
