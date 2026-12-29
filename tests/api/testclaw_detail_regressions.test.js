'use strict';

/**
 * AI 运维详情页（Vue 模块 frontend/src/modules/testclaw-detail/）若干回归点：
 *  - 审核列表请求带时间戳 + 304 空响应保护（避免审核列被清空）
 *  - 确认记录对非 JSON / 非 2xx 友好提示，且不空指针
 *  - 刷新审核窗口不重开已关闭的异常详情弹窗；开头先补全量
 *  - 「无需处理」面板在有 failed 草稿时不能隐藏
 *  - 失败草稿单独渲染并带重试入口
 *  - 草稿仓库名展示短名
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const ROOT = path.join(__dirname, '../..');
const MODEL_DIR = path.join(ROOT, 'frontend/src/modules/testclaw-detail');
const READ = (file) => fs.readFileSync(path.join(MODEL_DIR, file), 'utf8');

const PAGE = READ('TestclawDetailPage.vue');
const MODAL = READ('TestclawAnomalyModal.vue');
const SIDE = READ('TestclawReviewSide.vue');
const DRAFT = READ('TestclawDraftPane.vue');
const ENV = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/env.js'), 'utf8');
const OPS = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/ops.js'), 'utf8');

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
    '{ tcConfirmParse, tcConfirmNext }');
const reviewModel = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawReviewModel.ts'],
    '{ tcIsNoReviewPane, tcFailedDrafts, tcRepoShortName, tcDraftMetaText }');

describe('AI 运维详情页回归', () => {
    test('审核列表请求带时间戳且 304 直接返回', () => {
        // 页级 loadReviews：走 query 参数 t，304 直接 return 保留原审核列
        expect(PAGE).toContain("tcResultPath(id, '/reviews'), undefined, { query: { t: Date.now() } }");
        expect(PAGE).toContain('if (resp.status === 304) return;');
        // 弹窗内 loadReviews 同样带时间戳并在 304 时 return（不清空 reviews）
        expect(MODAL).toContain('`/api/testclaw/results/${id}/reviews?t=${Date.now()}`');
        expect(MODAL).toContain('if (res.status === 304) return;');
        expect(PAGE).not.toContain("'/reviews');");
    });

    test('确认记录对非 JSON / 非 2xx 友好提示，不空指针', () => {
        expect(PAGE).toContain('tcConfirmParse(resp.ok, resp.status, resp.data)');
        expect(PAGE).toContain('if (!out.success)');
        expect(PAGE).toContain('toast(out.error, \'error\')');
        expect(PAGE).toContain('const next = tcConfirmNext(detail.value);');
        expect(PAGE).toContain('if (next) detail.value = next;');
        // 模型层兜底：非 2xx / 非 JSON / success=false 都返回可读 error，而不是抛异常
        expect(pageModel.tcConfirmParse(false, 500, '')).toEqual({
            success: false, error: '确认失败（500）',
        });
        expect(pageModel.tcConfirmParse(true, 200, 'not json')).toEqual({
            success: false, error: '确认失败（200）',
        });
        expect(pageModel.tcConfirmParse(true, 200, { success: false, error: '记录不存在' }))
            .toEqual({ success: false, error: '记录不存在' });
        expect(pageModel.tcConfirmParse(true, 200, { success: true }))
            .toEqual({ success: true, error: '' });
        expect(pageModel.tcConfirmNext(null)).toBeNull();
        expect(pageModel.tcConfirmNext({ id: 1, confirm_status: '' }))
            .toEqual({ id: 1, confirm_status: 'confirmed' });
    });

    test('刷新审核窗口先补全量并只在弹窗存在时重开', () => {
        // 刷新回调先重载详情/审核/纠正，再补全量；仅异常弹窗原本可见且条目仍存在时才重开
        expect(PAGE).toContain('async function handleAnomalyRefresh(): Promise<void> {');
        expect(PAGE).toContain('const all = await ensureAllAnomalies();');
        expect(PAGE).toContain("const openId = anomalyShow.value && anomalyItem.value ? asStr(anomalyItem.value.id) : '';");
        expect(PAGE).toContain('if (!openId) return;');
        expect(PAGE).toContain('anomalyShow.value = false;');
        expect(PAGE).toContain('anomalyShow.value = true;');
        expect(PAGE).toContain('@refresh="handleAnomalyRefresh"');
        // 补全量走 ensureAllAnomalies（有缓存直接复用，无 id 返回 null）
        expect(PAGE).toContain('function ensureAllAnomalies(): Promise<TcRec[] | null>');
        expect(PAGE).toContain('allAnomalies.value = parsed.anomalies;');
        // 弹窗内部刷新只在可见时重载数据，不重新弹窗
        expect(MODAL).toContain('if (!visible.value) return;');
        expect(MODAL).toContain('function onRefresh(): void {\n  emit(\'refresh\');\n  void reloadData();\n}');
        expect(PAGE).not.toContain('openAnomalyDetailModal(anomalyId)');
    });

    test('无需处理面板把 failed 草稿视为待处理', () => {
        const pane = { item: { process_state: 'none_needed' } };
        expect(reviewModel.tcIsNoReviewPane({ ...pane, artifacts: [] })).toBe(true);
        expect(reviewModel.tcIsNoReviewPane({ ...pane, artifacts: [{ status: 'proposed' }] })).toBe(false);
        expect(reviewModel.tcIsNoReviewPane({ ...pane, artifacts: [{ status: 'failed' }] })).toBe(false);
        expect(reviewModel.tcIsNoReviewPane({ ...pane, artifacts: [{ status: 'done' }] })).toBe(true);
        // 右栏按 branch 分支渲染，无需处理分支保留论证/操作区
        expect(SIDE).toContain('branch === \'no_review\'');
    });

    test('失败草稿单独渲染并带重试入口', () => {
        expect(reviewModel.tcFailedDrafts({
            artifacts: [
                { id: 1, status: 'failed' },
                { id: 3, status: 'failed' },
                { id: 2, status: 'proposed' },
            ],
        }).map(a => a.id)).toEqual([3, 1]);
        expect(SIDE).toContain('提交失败草稿（已保留，可重试）');
        expect(SIDE).toContain(':failed="true"');
        expect(DRAFT).toContain('失败原因：{{ failReason }}');
        expect(DRAFT).toContain("asStr(props.art.errorText) || '未知错误'");
        expect(DRAFT).toContain('⇪ 重试提交');
        expect(DRAFT).toContain('✎ 手动编辑');
        expect(DRAFT).toContain('@click="directSubmit"');
        expect(DRAFT).toContain('@click="beginEdit"');
    });

    test('直接提交走 artifacts/:id/submit 且防重入', () => {
        expect(DRAFT).toContain('if (directBusy.value) return;');
        expect(DRAFT).toContain('/api/testclaw/artifacts/${encodeURIComponent(artId)}/submit');
        expect(DRAFT).toContain('directBusy.value = true;');
        expect(DRAFT).toContain('directBusy.value = false;');
        // 提交成功后刷新详情（由上层 emit('refresh') 触发重新加载）
        expect(SIDE).toContain('function onDraftRefresh(): void {\n  emit(\'refresh\');\n}');
        expect(MODAL).toContain('emit(\'refresh\');');
    });

    test('草稿元信息展示仓库短名', () => {
        expect(reviewModel.tcRepoShortName('https://gitlab.example.com/group/proj')).toBe('group/proj');
        expect(reviewModel.tcRepoShortName({ name: '短名' })).toBe('短名');
        expect(reviewModel.tcDraftMetaText({
            kind: 'issue',
            payload: { repo: { project: 'https://gitlab.example.com/a/b/c' } },
        })).toContain('仓库：b/c');
        expect(reviewModel.tcDraftMetaText({
            kind: 'issue',
            repoName: '显示名',
            payload: { repo: { project: 'x/y' } },
        })).toContain('仓库：显示名');
    });
});

describe('AI 运维后端回归', () => {
    test('createGitLabIssue 对 /issues 结尾地址做父项目回退探测', () => {
        expect(ENV).toContain('const postIssue = (p) => new Promise');
        expect(ENV).toContain('const projectExists = (p) => new Promise');
        expect(ENV).toContain('/(?:\\/-\\/issues|\\/issues)$/i.test(projectPath)');
        expect(ENV).toContain('按父项目重试');
    });

    test('环境列表 env_key 为空时按 single-{id}/cluster-{ip} 兜底', () => {
        expect(OPS).toContain("e.env_type === 'SINGLE' ? `single-${e.id}` : `cluster-${e.cluster_ip}`");
        expect(OPS).toContain('displayNameMap.get(envKey)');
        expect(OPS).toContain('productMap.get(envKey)');
    });
});
