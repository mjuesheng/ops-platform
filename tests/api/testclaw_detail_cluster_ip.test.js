'use strict';

/**
 * AI 运维详情记录弹窗顶部需要显示当前记录的集群IP，
 * 避免同一页多条异常时分不清环境。
 *
 * P4 迁移后：弹窗在 TestclawAnomalyModal.vue，页头环境名由 testclawPageModel.ts 的 tcHeaderInfo 计算。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const ROOT = path.join(__dirname, '../..');
const MODEL_DIR = path.join(ROOT, 'frontend/src/modules/testclaw-detail');
const MODAL = fs.readFileSync(path.join(MODEL_DIR, 'TestclawAnomalyModal.vue'), 'utf8');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(
        fs.readFileSync(path.join(MODEL_DIR, file), 'utf8'), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

describe('AI 运维详情记录弹窗', () => {
    test('顶部信息栏带集群IP', () => {
        expect(MODAL).toContain('集群IP:');
        expect(MODAL).toContain('asStr(detail.cluster_ip)');
        expect(MODAL).toContain('asStr(ctx.cluster_ip)');
        expect(MODAL).toContain('asStr(detail.env_name)');
        // 页头环境名同样以 env_context.env_name → detail.env_name 兜底
        const { tcHeaderInfo } = loadModel(
            ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawPageModel.ts'],
            '{ tcHeaderInfo }');
        expect(tcHeaderInfo({ env_name: '记录环境' }).envName).toBe('记录环境');
        expect(tcHeaderInfo({ raw_report: JSON.stringify({ env_context: { env_name: '上下文环境' } }) })
            .envName).toBe('上下文环境');
    });
});
