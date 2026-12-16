'use strict';

/**
 * 前端统一请求层静态检查。
 *
 * 行为测试在：
 *   - frontend/src/api/client.test.ts（base path / 查询串 / 校验 / 超时 / 中止）
 *   - frontend/src/api/domains.test.ts（各业务域 URL、方法、请求头、错误文案）
 *   - frontend/src/api/pagination.test.ts、composables/useServerPage.test.ts、useApiRequest.test.ts
 * 这里守住：所有页面/组件/Model 必须通过 frontend/src/api/*.ts 访问接口，
 * 只有 api/client.ts 允许出现底层 fetch，且 base path / 凭据 / 超时 / 校验能力不能被移除。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const SRC = path.join(ROOT, 'frontend/src');
const API_DIR = path.join(SRC, 'api');

function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx|vue|js|jsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
}

function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('只有 api/client.ts 允许直接调用 fetch，页面/组件/Model 不再散落裸 fetch', () => {
    const offenders = [];
    for (const file of walk(SRC)) {
        const rel = path.relative(ROOT, file).replace(/\\/g, '/');
        if (rel === 'frontend/src/api/client.ts') continue;
        const src = fs.readFileSync(file, 'utf8');
        // 去掉注释后再找 fetch 调用，避免说明文字误报
        const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        if (/\bfetch\s*\(/.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
    const client = read('frontend/src/api/client.ts');
    expect(client).toContain('await fetch(apiUrl(path, query), init)');
});

test('统一请求层具备 base path、凭据、超时、响应校验与错误类型', () => {
    const client = read('frontend/src/api/client.ts');
    expect(client).toContain('window.__OPS_BASE__');
    expect(client).toContain("credentials: 'same-origin'");
    expect(client).toContain('timeoutMs');
    expect(client).toContain('TIMEOUT_MESSAGE');
    expect(client).toContain('class ApiError extends Error');
    expect(client).toContain('validate');
    // 页面不再自行读取 window.API_BASE 拼地址
    const baseUsers = walk(SRC)
        .filter((rel) => !rel.endsWith('legacy.d.ts'))
        .filter((rel) => fs.readFileSync(rel, 'utf8').includes('window.API_BASE'));
    expect(baseUsers).toEqual([]);
});

test('业务域 API 模块齐全，服务端分页能力（参数契约 + composable）存在', () => {
    const missing = [
        'client.ts', 'dashboard.ts', 'knowledgeLibrary.ts', 'modelLibrary.ts', 'monitoring.ts',
        'personnel.ts', 'productLibrary.ts', 'specialCheck.ts', 'system.ts', 'testPlan.ts',
        'upgrades.ts', 'pagination.ts',
    ].filter((name) => !fs.existsSync(path.join(API_DIR, name)));
    expect(missing).toEqual([]);
    const pagination = read('frontend/src/api/pagination.ts');
    expect(pagination).toContain('serverPageParams');
    expect(pagination).toContain('serverPageQuery');
    expect(pagination).toContain('serverPageResult');
    expect(pagination).toContain("qs.set('sortDirection'");
    expect(pagination).toContain('JSON.stringify(params.filters)');

    const serverPage = read('frontend/src/composables/useServerPage.ts');
    expect(serverPage).toContain('setDataServerRows');
    expect(serverPage).toContain('serverPageParams(state)');
    expect(serverPage).toContain('useApiRequest');

    const request = read('frontend/src/composables/useApiRequest.ts');
    expect(request).toContain('loading');
    expect(request).toContain('error');
    expect(request).toContain('onScopeDispose');
});
