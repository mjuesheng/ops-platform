'use strict';

/**
 * 「能力使用场景」标签的自由文本语义（后端侧护栏）。
 *
 * 事故：模板里配出过 `tags: ["hci","scp","scg","scc"]`，`scg` / `scc` 都不是平台产品。
 * 前端加了未知产品名的确认提示（见 frontend/src/modules/settings/settingsModel.test.ts
 * 与 useWorkspaceAgents.test.ts），但 tags 在设计上是自由文本，
 * normalizeTags 允许「巡检」「知识库」这类自定义标签，后端不能加产品白名单校验。
 *
 * 这里只守一件事：后端 normalizeTags 仍接受任意标签（护栏只在 UI 层）。
 */
const fs = require('fs');
const path = require('path');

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
