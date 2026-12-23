'use strict';

/**
 * AI 运维详情页（Web_UI/pages/testclaw-detail.js）若干回归点：
 *  - 审核列表请求带时间戳 + 304 空响应保护（避免审核列被清空）
 *  - 确认记录对非 JSON / 非 2xx 友好提示，且不空指针
 *  - 刷新审核窗口不重开已关闭的异常详情弹窗；开头先补全量
 *  - 「无需处理」面板在有 failed 草稿时不能隐藏
 *  - 失败草稿单独渲染并带重试入口
 *  - 草稿仓库名展示短名
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const DETAIL = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/testclaw-detail.js'), 'utf8');
const ENV = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/env.js'), 'utf8');
const OPS = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/ops.js'), 'utf8');

describe('AI 运维详情页回归', () => {
    test('tcLoadReviews 带时间戳且 304 直接返回', () => {
        expect(DETAIL).toContain('/reviews?t=${Date.now()}`');
        expect(DETAIL).toContain('if (resp.status === 304) return;');
        expect(DETAIL).not.toContain('/reviews`);');
    });

    test('confirmTestclawDetail 容错非 JSON / 非 2xx，不空指针', () => {
        expect(DETAIL).toContain('response.json().catch(() => ({}))');
        expect(DETAIL).toContain('if (!response.ok || !result.success)');
        expect(DETAIL).toContain('if (testclawDetailData) testclawDetailData.confirm_status');
        expect(DETAIL).toContain("const btn = document.getElementById('tc-confirm-btn')");
        expect(DETAIL).toContain('if (btn) btn.style.display');
    });

    test('tcRefreshReviewWindows 先补全量并只在弹窗存在时重开', () => {
        expect(DETAIL).toContain("const all = await tcEnsureAllAnomalies();\n    if (!all) return;");
        expect(DETAIL).toContain("if (document.getElementById('tc-anomaly-detail-modal') && typeof openAnomalyDetailModal === 'function')");
        expect(DETAIL).not.toContain('if (typeof openAnomalyDetailModal === \'function\') openAnomalyDetailModal(anomalyId);');
    });

    test('tcIsNoReviewPane 把 failed 草稿视为待处理', () => {
        expect(DETAIL).toContain('const hasPendingDraft');
        expect(DETAIL).toContain("a.status === 'proposed' || a.status === 'failed'");
        expect(DETAIL).not.toContain('hasProposedDraft');
    });

    test('tcRenderFailedDrafts 渲染失败原因与重试入口', () => {
        expect(DETAIL).toContain('function tcRenderFailedDrafts(item)');
        expect(DETAIL).toContain("a.status === 'failed'");
        expect(DETAIL).toContain('提交失败草稿（已保留，可重试）');
        expect(DETAIL).toContain("art.errorText || '未知错误'");
        expect(DETAIL).toContain('tcDirectSubmitIssue(${art.id},${item.id})');
        expect(DETAIL).toContain('tcBeginEditArtifact(${art.id},${item.id})');
        expect(DETAIL).toContain('${failedBlock}');
    });

    test('tcDirectSubmitIssue 走 artifacts/:id/submit 且防重入', () => {
        expect(DETAIL).toContain('const _tcDirectSubmitInFlight = new Set();');
        expect(DETAIL).toContain('/api/testclaw/artifacts/${artifactId}/submit');
        expect(DETAIL).toContain("await loadTestclawDetailInfo();\n        await tcLoadReviews();");
        expect(DETAIL).toContain('await tcRefreshReviewWindows(anomalyId);');
    });

    test('草稿元信息展示仓库短名', () => {
        expect(DETAIL).toContain('function tcRepoShortName(repo)');
        expect(DETAIL).toContain('art.repoName ||');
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
