'use strict';

/**
 * 待确认异常的"趋向四字段"校验（告警，不拒收）。
 *
 * 审核会话不一定有原始上下文（技能可能以非平台下发的方式被调用），所以
 * 趋向、可信度、证据、诊断摘要应当写全。但"诊断漏跑了"是真实运维里会发生、
 * 且需要人看见的状态：人应在页面上看到这条没诊断，再点「重新诊断」打回去。
 * 整份拒收会让它连页面都进不来。因此缺字段降级为 warnings，条目照常入库，
 * diagnose_state 推成 none → review_pending_undiagnosed。
 */

const ing = require('../../Service/dfx_platform/report_ingest');

function uuid(n) {
    const h = String(n).padStart(12, '0');
    return `00000000-0000-4000-8000-${h}`;
}

function pendingAnomaly(extra = {}) {
    return Object.assign({
        uuid: uuid(1),
        source: 'env_check',
        type: 'node_offline',
        description: '节点 3 掉线',
        verdict: 'pending',
        verdict_label: '待确认',
        disposition: 'product_issue',
        disposition_confidence: 'medium',
        disposition_evidence: ['dmesg 显示网卡驱动异常', '同型号节点复现'],
        diagnosis_note: '排查了网络、电源、驱动三方面，指向驱动缺陷',
    }, extra);
}

describe('report_ingest · pending 异常缺失趋向四字段 → 告警入库', () => {
    test('四字段齐全 → 通过且无告警', () => {
        const r = ing.validateReport({ anomalies: [pendingAnomaly()] }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toEqual([]);
    });

    test('缺 disposition → 仍入库，但告警指出缺什么', () => {
        const a = pendingAnomaly();
        delete a.disposition;
        const r = ing.validateReport({ anomalies: [a] }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toHaveLength(1);
        expect(r.warnings[0].reason).toBe('pending_missing_disposition_fields');
        expect(r.warnings[0].missing).toContain('disposition');
        expect(r.warnings[0].uuid).toBe(uuid(1));
    });

    test('证据为空数组也算缺（不能拿空证据来审）', () => {
        const r = ing.validateReport(
            { anomalies: [pendingAnomaly({ disposition_evidence: [] })] },
            ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings[0].missing).toContain('disposition_evidence');
    });

    test('缺 diagnosis_note → 仍入库但告警（undetermined 时尤其等于没说）', () => {
        const a = pendingAnomaly({ disposition: 'undetermined' });
        delete a.diagnosis_note;
        const r = ing.validateReport({ anomalies: [a] }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings[0].missing).toEqual(['diagnosis_note']);
    });

    test('非 pending 异常不要求趋向四字段；有论证时照常通过', () => {
        const r = ing.validateReport({
            anomalies: [{
                uuid: uuid(2), verdict: 'diagnosed_by_human', description: 'x',
                disposition: 'product_issue',
                disposition_argument: { claim: '已知问题', derivation: ['匹配已知缺陷'] },
            }],
        }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toEqual([]);
    });

    test('只有机器 verdict、没有诊断字段 → 不要求 disposition_argument', () => {
        const r = ing.validateReport({
            anomalies: [{
                uuid: uuid(4), verdict: 'known_non_bug', description: '匹配已知非问题',
                match_result: { matched: true, verdict: 'not_bug' },
            }],
        }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toEqual([]);
    });

    test('有 diagnosis_note 但没有 disposition → 仍算已诊断，缺论证 422', () => {
        const r = ing.validateReport({
            anomalies: [{
                uuid: uuid(5), verdict: 'suspected_bug', description: 'x',
                diagnosis_note: '排查后指向驱动',
            }],
        }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DIAGNOSIS_ARGUMENT_REQUIRED');
    });

    test('多个异常各自独立告警，能定位到条目', () => {
        const a1 = pendingAnomaly();
        delete a1.disposition;
        const a2 = pendingAnomaly();
        delete a2.disposition_confidence;
        a2.uuid = uuid(3);
        const r = ing.validateReport({ anomalies: [a1, a2] }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toHaveLength(2);
        expect(r.warnings.map(w => w.index)).toEqual([0, 1]);
        expect(r.warnings[0].uuid).toBe(uuid(1));
        expect(r.warnings[1].uuid).toBe(uuid(3));
    });

    test('缺 uuid 仍然硬拒（告警口子不能放过脏数据）', () => {
        const r = ing.validateReport({
            anomalies: [{ verdict: 'pending', description: 'x' }],
        }, ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(false);
        expect(r.httpStatus).toBe(422);
        expect(r.detail.errors[0].reason).toBe('missing_uuid');
    });
});

describe('report_ingest · 结构化论证 disposition_argument（已诊断必填）', () => {
    const ARG = {
        claim: '服务异常退出，判为产品问题',
        derivation: ['无重启计划即异常退出', '同型号节点可复现'],
        reasoning_mode: 'abduction',
        warrants: [{ id: 'W1', statement: '无重启计划即异常退出', strength: 'strong' }],
        hypotheses: [{ id: 'H1', statement: '产品问题', status: 'adopted' }],
        coverage: { gaps: [{ id: 'G1', statement: '日志缺失' }] },
        rebuttals: [{ condition: '发现计划重启', then: '降级' }],
        qualifier: { level: 'medium', rationale: '日志缺失' },
    };

    function diagnosedAnomaly(extra = {}) {
        return pendingAnomaly(Object.assign({ verdict: 'suspected_bug', verdict_label: '疑似BUG' }, extra));
    }

    test('合法对象 → 通过且无告警', () => {
        const r = ing.validateReport(
            { anomalies: [diagnosedAnomaly({ disposition_argument: ARG })] },
            ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(true);
        expect(r.warnings).toEqual([]);
    });

    test('已诊断但缺 argument → 422，不落库', () => {
        const r = ing.validateReport(
            { anomalies: [diagnosedAnomaly()] },
            ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DIAGNOSIS_ARGUMENT_REQUIRED');
        expect(r.detail.errors[0].reason).toBe('missing_disposition_argument');
        expect(r.detail.errors[0].uuid).toBe(uuid(1));
    });

    test('不是对象 → 422，不降级', () => {
        const r = ing.validateReport(
            { anomalies: [diagnosedAnomaly({ disposition_argument: 'not-an-object' })] },
            ing.REPORT_PROTOCOL_V2);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DIAGNOSIS_ARGUMENT_REQUIRED');
        expect(r.detail.errors[0].reason).toBe('invalid_disposition_argument');
    });

    test('extractMachineFields 把对象序列化成 JSON 列值', () => {
        const mf = ing.extractMachineFields(pendingAnomaly({ disposition_argument: ARG }), {});
        expect(typeof mf.disposition_argument).toBe('string');
        expect(JSON.parse(mf.disposition_argument).claim).toBe(ARG.claim);
    });

    test('没有论证时列值为 null，旧数据形状不变', () => {
        const mf = ing.extractMachineFields(pendingAnomaly(), {});
        expect(mf.disposition_argument).toBeNull();
    });
});
