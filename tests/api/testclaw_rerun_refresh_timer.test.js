'use strict';

/**
 * 覆盖重跑成功后会延迟 1.5s 刷新详情页。用户可能在这段时间内返回列表，
 * 页面销毁会把 testclawDetailId 置空；旧实现里定时器照样醒来，去请求
 * /api/testclaw/results/null，后端返回 404「结果不存在」。
 *
 * P4 迁移后：定时器逻辑在 TestclawDetailPage.vue（rerunRefreshTimer /
 * clearRerunTimer / handleRerunSuccess），判定口径抽在 testclawPageModel.ts。
 * 这里验证两件事：定时器随页面销毁取消；没有记录 id 时不发详情请求。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const MODEL_DIR = path.join(__dirname, '../../frontend/src/modules/testclaw-detail');
const READ = (file) => fs.readFileSync(path.join(MODEL_DIR, file), 'utf8');
const PAGE = READ('TestclawDetailPage.vue');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(READ(file), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

const pageModel = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawPageModel.ts'],
    `{
        TC_RERUN_REFRESH_DELAY, tcRerunMode, tcRerunPayload,
        tcShouldScheduleRerunRefresh, tcShouldRunRerunRefresh, tcRerunMissingIdText
    }`);

describe('详情页 · 重跑后的延迟刷新', () => {
    test('没有记录 id 时加载详情直接返回，不请求 /results/null', () => {
        // 定时器回调守卫：id 为空/空串时不再刷新
        expect(pageModel.tcShouldRunRerunRefresh(null)).toBe(false);
        expect(pageModel.tcShouldRunRerunRefresh(undefined)).toBe(false);
        expect(pageModel.tcShouldRunRerunRefresh('')).toBe(false);
        expect(pageModel.tcShouldRunRerunRefresh(6376)).toBe(true);
        // 页面 loadDetail 开头取 id 为空直接 return
        expect(PAGE).toContain('async function loadDetail(): Promise<void> {\n  const id = resultId.value;\n  if (!id) return;');
        // openRerun 无 id 时只提示、不打开弹窗
        expect(PAGE).toMatch(/function openRerun\(\): void \{[\s\S]*?if \(!resultId\.value\) \{[\s\S]*?tcRerunMissingIdText\(\)[\s\S]*?return;[\s\S]*?\}/);
        expect(pageModel.tcRerunMissingIdText()).toBe('缺少记录ID');
        // 定时器回调内再次检查记录 id
        expect(PAGE).toContain('if (!tcShouldRunRerunRefresh(resultId.value)) return;');
    });

    test('覆盖模式挂 1.5s 定时器，离开页面后取消且不再刷新', () => {
        expect(pageModel.TC_RERUN_REFRESH_DELAY).toBe(1500);
        expect(pageModel.tcRerunMode('overwrite')).toBe('overwrite');
        expect(pageModel.tcRerunMode('new')).toBe('new');
        expect(pageModel.tcRerunMode(undefined)).toBe('new');
        expect(pageModel.tcShouldScheduleRerunRefresh('overwrite')).toBe(true);
        expect(pageModel.tcShouldScheduleRerunRefresh('new')).toBe(false);
        expect(pageModel.tcRerunPayload('overwrite')).toEqual({ mode: 'overwrite' });
        // 页面实现：成功回调里按模式决定是否挂定时器，挂之前先清旧定时器
        const handler = PAGE.slice(
            PAGE.indexOf('function handleRerunSuccess'),
            PAGE.indexOf('function refresh(): void'));
        expect(handler).toContain('rerunShow.value = false;');
        expect(handler).toContain('if (!tcShouldScheduleRerunRefresh(mode)) return;');
        expect(handler).toContain('clearRerunTimer();');
        expect(handler).toContain('rerunRefreshTimer = setTimeout(() => {');
        expect(handler).toContain('rerunRefreshTimer = null;');
        expect(handler).toContain('if (!active) return;');
        expect(handler).toContain('if (!tcShouldRunRerunRefresh(resultId.value)) return;');
        expect(handler).toContain('void loadDetail();');
        expect(handler).toContain('}, TC_RERUN_REFRESH_DELAY);');
        // clearRerunTimer 清定时器并置空，离开页面（resetState / onBeforeUnmount）都会调用
        expect(PAGE).toContain('function clearRerunTimer(): void {');
        expect(PAGE).toContain('clearTimeout(rerunRefreshTimer);');
        const reset = PAGE.slice(PAGE.indexOf('function resetState(): void {'));
        expect(reset.slice(0, reset.indexOf('\n}'))).toContain('clearRerunTimer();');
        const unmount = PAGE.slice(PAGE.indexOf('onBeforeUnmount('));
        expect(unmount.slice(0, unmount.indexOf('});'))).toContain('resetState();');
        expect(unmount.slice(0, unmount.indexOf('});'))).toContain("resultId.value = '';");
        // 卸载时摘掉全局桥接入口，防止页面外调用
        expect(PAGE).toContain('w.tcRerunInspection = openRerun;');
        expect(PAGE).toContain('if (w.tcRerunInspection === openRerun) delete w.tcRerunInspection;');
    });
});
