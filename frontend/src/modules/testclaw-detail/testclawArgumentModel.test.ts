/**
 * 异常详情弹窗左侧只读展示的数据模型测试。
 *
 * 覆盖旧 `tests/api/testclaw_argument.test.js` 的 11 条断言语义：
 * 论证解析（JSON 字符串/对象/无内容降级）、推导简述与折叠明细、
 * 推理方式/假设状态/依据强度映射、边界三块拆分、缺口影响与反证条件、
 * 未验证前提标注、进入定性趋向区块、无审核行也能看到论证；
 * 以及原始字段/经验信息/测试日志摘录的数据提取口径。
 */
import { describe, expect, it } from 'vitest';
import {
  buildArgumentView,
  buildExperienceInfo,
  buildLogExcerpts,
  getRawFields,
  rawFieldValueText,
  rawJsonCopyText,
  tcArgBoundary,
  tcArgDerivationSteps,
  tcArgHypothesisViews,
  tcArgRefs,
  tcArgText,
  tcArgumentOf,
  tcArgWarrants,
  tcFormatDateTime,
} from './testclawArgumentModel';
import type { TcRec } from './tcTypes';

function makeArg(): TcRec {
  return {
    claim: '节点 CPU 打满导致接口超时',
    reasoning_mode: 'abduction',
    derivation: ['CPU 使用率持续 99%', '接口 RT 上升'],
    warrants: [
      {
        id: 'W1',
        statement: 'CPU 饱和与接口超时存在因果关系',
        strength: 'strong',
        refs: ['E1'],
        basis: '内核调度原理',
        scope: '单节点范围',
      },
    ],
    evidence: [
      {
        id: 'E1',
        fact: 'top 显示 cpu 99%',
        kind: '日志',
        reliability: 'high',
        supports: ['H1'],
        refutes: ['H2'],
        gap: '缺少内核日志',
        raw: 'cpu 99% line',
      },
    ],
    hypotheses: [
      { id: 'H1', statement: 'CPU 饱和', status: 'adopted', support: ['E1'], via: ['W1'] },
      {
        id: 'H2',
        statement: '网络丢包',
        status: 'rejected',
        discriminate: ['E1'],
        reject_reason: 'ping 丢包 0%',
      },
      { id: 'H3', statement: '磁盘 IO 抖动', status: 'unverified', gap: '缺少 iostat' },
    ],
    coverage: {
      assumptions: [
        { statement: '监控采样准确', verified: false },
        { statement: '已确认前提', verified: true },
      ],
      gaps: [{ text: '缺少内核日志', impact: '无法定位驱动栈' }],
    },
    rebuttals: [{ condition: 'CPU 使用率恢复正常', then: '结论失效' }, '若超时与 CPU 无关'],
    qualifier: { level: 'high', rationale: '证据充分' },
  };
}

function makeItem(overrides: TcRec = {}): TcRec {
  return {
    id: 42,
    source: '操作日志',
    disposition: 'product_issue',
    disposition_confidence: 'high',
    verdict: 'suspected_bug',
    diagnosis_note: '第一句诊断。第二句补充。',
    disposition_evidence: ['旧证据一'],
    disposition_argument: JSON.stringify(makeArg()),
    ...overrides,
  };
}

describe('结构化论证：解析与降级', () => {
  it('tcArgumentOf 同时兼容 JSON 字符串和已解析对象', () => {
    const arg = makeArg();
    const fromObject = tcArgumentOf({ disposition_argument: arg });
    expect(fromObject).toEqual(arg);
    expect(tcArgumentOf({ disposition_argument: JSON.stringify(arg) })).toEqual(arg);
    expect(tcArgumentOf({ disposition_argument: { claim: '仅一句话结论' } })).toEqual({
      claim: '仅一句话结论',
    });
  });

  it('没有论证时返回 null，调用方继续走旧渲染', () => {
    expect(tcArgumentOf(null)).toBeNull();
    expect(tcArgumentOf({})).toBeNull();
    expect(tcArgumentOf({ disposition_argument: '不是 JSON' })).toBeNull();
    expect(tcArgumentOf({ disposition_argument: '[]' })).toBeNull();
    expect(tcArgumentOf({ disposition_argument: { claim: '   ' } })).toBeNull();
    expect(
      tcArgumentOf({ disposition_argument: { coverage: { gaps: [], assumptions: [] } } }),
    ).toBeNull();
    expect(buildArgumentView({ id: 1 })).toBeNull();
    expect(buildArgumentView({ id: 2, disposition_argument: { claim: '' } })).toBeNull();
  });
});

describe('结构化论证：简述 + 折叠详细', () => {
  it('默认渲染结论、推导简述和展开按钮数据', () => {
    const view = buildArgumentView(makeItem());
    expect(view).not.toBeNull();
    expect(view?.claim).toBe('节点 CPU 打满导致接口超时');
    expect(view?.hasClaim).toBe(true);
    expect(view?.mode).toBe('溯因推理');
    expect(view?.steps.map((s) => s.text)).toEqual(['CPU 使用率持续 99%', '接口 RT 上升']);
    expect(view?.steps.map((s) => s.no)).toEqual([1, 2]);
    expect(view?.chips.map((c) => c.text)).toEqual([
      '理论 1',
      '证据 1',
      '假设 3',
      '缺口 1',
      '反证 2',
      '可信度 高',
    ]);
    expect(view?.boxId).toBe('tc-arg-details-42');
    expect(view?.hasDetails).toBe(true);
    expect(view?.diagnosisNote).toBe('第一句诊断。第二句补充。');
  });

  it('明细折叠区包含四类依据与诊断摘要原文', () => {
    const view = buildArgumentView(makeItem());
    expect(view?.warrants).toHaveLength(1);
    expect(view?.evidence).toHaveLength(1);
    expect(view?.hypotheses).toHaveLength(3);
    expect(view?.boundaryBlocks).toHaveLength(3);
    expect(view?.diagnosisNote).toBeTruthy();
    expect(view?.hasDetails).toBe(true);
  });

  it('推理方式、假设状态、依据强度有中文映射', () => {
    const view = buildArgumentView(makeItem());
    expect(view?.mode).toBe('溯因推理');
    expect(view?.warrants[0].strength).toBe('强');
    expect(view?.hypotheses.map((h) => h.statusLabel)).toEqual(['✓ 采纳', '✗ 排除', '? 未验证']);
    expect(view?.hypotheses.map((h) => h.statusColor)).toEqual([
      'var(--g)',
      'var(--t2)',
      'var(--y)',
    ]);
    expect(
      buildArgumentView({
        id: 9,
        disposition_argument: { claim: '演绎结论', reasoning_mode: 'deduction' },
      })?.mode,
    ).toBe('演绎推理');
    expect(
      buildArgumentView({
        id: 10,
        disposition_argument: { claim: '归纳结论', reasoning_mode: 'induction' },
      })?.mode,
    ).toBe('归纳推理');
  });

  it('结论缺省时回落到诊断摘要第一句，缺失则标记未给出结论', () => {
    const fallback = buildArgumentView({
      id: 3,
      disposition_argument: { evidence: ['有证据'] },
      diagnosis_note: '首句结论。后续细节',
    });
    expect(fallback?.claim).toBe('首句结论');
    const empty = buildArgumentView({ id: 4, disposition_argument: { evidence: ['有证据'] } });
    expect(empty?.hasClaim).toBe(false);
    expect(empty?.claim).toBe('');
  });
});

describe('结构化论证：结论成立的边界', () => {
  it('假设 / 缺口 / 反证三块分开渲染，各有颜色', () => {
    const boundary = tcArgBoundary(makeArg(), makeItem());
    expect(boundary.blocks.map((b) => b.key)).toEqual(['assumptions', 'gaps', 'rebuttals']);
    expect(boundary.blocks.map((b) => b.title)).toEqual([
      '假设（未验证的前提）',
      '证据缺口',
      '反证条件（出现即结论失效）',
    ]);
    expect(boundary.blocks.map((b) => b.color)).toEqual(['var(--b)', 'var(--y)', 'var(--r)']);
  });

  it('缺口带影响说明，反证带 condition → then', () => {
    const boundary = tcArgBoundary(makeArg(), makeItem());
    expect(boundary.blocks[1].rows).toEqual(['缺少内核日志；影响：无法定位驱动栈']);
    expect(boundary.blocks[2].rows).toEqual([
      'CPU 使用率恢复正常 → 结论失效',
      '若超时与 CPU 无关',
    ]);
    expect(boundary.qualifier).toBe('可信度：高可信 · 证据充分');
  });

  it('未验证前提显式标注，不冒充已验证', () => {
    const boundary = tcArgBoundary(makeArg(), makeItem());
    expect(boundary.blocks[0].rows).toEqual(['监控采样准确（未验证）', '已确认前提']);
  });
});

describe('结构化论证：进入左右两栏', () => {
  it('有待审记录时进入 TC 定性趋向区块的数据口径', () => {
    const view = buildArgumentView(makeItem({ review: { id: 1, status: 'pending' } }));
    expect(view).not.toBeNull();
    expect(view?.hasDetails).toBe(true);
    expect(view?.chips.some((c) => c.text === '证据 1')).toBe(true);
  });

  it('无审核行的条目（已处理/非问题）也能看到论证', () => {
    const noReview = buildArgumentView(
      makeItem({ verdict: 'known_bug', review: undefined, disposition_evidence: [] }),
    );
    expect(noReview).not.toBeNull();
    expect(noReview?.claim).toBe('节点 CPU 打满导致接口超时');
    expect(noReview?.warrants).toHaveLength(1);
    expect(noReview?.chips.map((c) => c.text)).toContain('证据 1');
  });
});

describe('结构化论证：数据提取兜底', () => {
  it('无 derivation 时从采纳/排除假设生成推导简述', () => {
    const arg = makeArg();
    delete arg.derivation;
    const steps = tcArgDerivationSteps(arg, makeItem());
    expect(steps).toEqual(['证据 E1 + 依据 W1 → CPU 饱和', '排除「网络丢包」（判别证据 E1）']);
  });

  it('无 derivation 且无假设时从证据提取推导步骤', () => {
    const arg: TcRec = {
      claim: '结论',
      evidence: [{ id: 'E7', fact: '节点重启记录' }, '日志里有 OOM'],
    };
    const steps = tcArgDerivationSteps(arg, { id: 1 });
    expect(steps).toEqual(['证据 E7：节点重启记录', '证据 E2：日志里有 OOM']);
  });

  it('tcArgText / tcArgRefs / 依据与假设提取口径', () => {
    expect(tcArgText('  文本  ')).toBe('文本');
    expect(tcArgText({ statement: '结论' })).toBe('结论');
    expect(tcArgText({ fact: '事实' })).toBe('事实');
    expect(tcArgText('')).toBe('');
    expect(tcArgRefs([' E1 ', '', 'W2'])).toEqual(['E1', 'W2']);
    expect(tcArgRefs('E1')).toEqual([]);
    const warrants = tcArgWarrants(makeArg());
    expect(warrants[0]).toMatchObject({
      id: 'W1',
      strength: '强',
      refs: ['E1'],
      basis: '内核调度原理',
      scope: '单节点范围',
    });
    const hyps = tcArgHypothesisViews(makeArg());
    expect(hyps[0].meta).toBe('支撑：E1 · 依据：W1');
    expect(hyps[1].meta).toBe('判别证据：E1');
    expect(hyps[1].rejectReason).toBe('ping 丢包 0%');
    expect(hyps[2].falsifyCondition).toBe('');
  });
});

describe('原始字段与经验信息', () => {
  it('getRawFields 按来源提取字段并过滤空值', () => {
    const raw: TcRec = {
      uuid: 'u-1',
      occurrence_count: 2,
      time_range: { first: '2026-12-01 10:00:00', last: '2026-12-01 11:00:00' },
      status_text: '失败',
      raw_log: { host: '10.0.0.1', user: 'admin', status: 2, vm: 'vm-1' },
      host: '',
    };
    const item: TcRec = {
      id: 1,
      source: '操作日志',
      verdict: 'suspected_bug',
      match_result: { match_percent: 85, experience_id: 9, matched: true },
    };
    const fields = getRawFields('操作日志', raw, item);
    const map = Object.fromEntries(fields.map((f) => [f.label, f.value]));
    expect(map.UUID).toBe('u-1');
    expect(map['首次发生']).toBe('2026-12-01 10:00:00');
    expect(map['主机']).toBe('10.0.0.1');
    expect(map['操作用户']).toBe('admin');
    expect(map['虚拟机ID']).toBe('vm-1');
    expect(map['状态']).toBe('已完成');
    expect(map['匹配度']).toBe('85%');
    expect(map['已匹配']).toBe('是');
    expect(map['判定']).toBe('suspected_bug');
    expect(fields.some((f) => f.label === '错误码')).toBe(false);
    expect(fields.some((f) => f.value === '')).toBe(false);
  });

  it('专项检查与测试日志字段口径', () => {
    const checkRaw: TcRec = {
      raw_check: {
        序号: 3,
        名称: '节点健康检查',
        check_time: '2026-12-01 10:00:00',
        all_passed: false,
        执行指令: 'ls -la',
        工具依赖: ['kubectl', 'curl'],
        通过条件: { a: 1 },
      },
    };
    const checkFields = getRawFields('专项检查', checkRaw, { id: 2 });
    const checkMap = Object.fromEntries(checkFields.map((f) => [f.label, f.value]));
    expect(checkMap['序号']).toBe(3);
    expect(checkMap['检查时间']).toBe('2026-12-01 10:00:00');
    expect(checkMap['检查结果']).toBe('❌ 有失败');
    expect(checkMap['检查命令']).toBe('ls -la');
    expect(checkMap['工具依赖']).toBe('kubectl, curl');
    expect(checkMap['通过条件']).toBe('{"a":1}');

    const logRaw: TcRec = {
      log_path: '/var/log/a.log',
      summary: {
        file_size: 2048,
        line_count: 100,
        time_range: { head: 'HEAD-LINE', tail: 'TAIL-LINE' },
      },
      error_analysis: { error_count: 3, error_context_lines: ['e1', 'e2', 'e3', 'e4'] },
    };
    const logFields = getRawFields('测试日志', logRaw, { id: 3 });
    const logMap = Object.fromEntries(logFields.map((f) => [f.label, f.value]));
    expect(logMap['文件大小']).toBe('2048 B');
    expect(logMap['行数']).toBe(100);
    expect(logMap['开始时间']).toBe('HEAD-LINE...');
    expect(logMap['结束时间']).toBe('TAIL-LINE...');
    expect(logMap['错误上下文']).toBe('e1\ne2\ne3');
    const excerpts = buildLogExcerpts(logRaw);
    expect(excerpts).toEqual({ head: 'HEAD-LINE', tail: 'TAIL-LINE', errorLines: 'e1\ne2\ne3\ne4' });
  });

  it('经验信息、原始 JSON 复制文本与字段值展示', () => {
    const item: TcRec = {
      id: 5,
      experience_desc: '经验描述内容',
      match_result: { 结论描述: '经验结论内容', 经验依据: '经验依据内容' },
    };
    const exp = buildExperienceInfo(item, {});
    expect(exp).not.toBeNull();
    expect(exp?.copyText).toBe(
      '【经验描述】经验描述内容\n【经验结论】经验结论内容\n【经验依据】经验依据内容',
    );
    expect(buildExperienceInfo({ id: 5 }, {})).toBeNull();
    expect(rawJsonCopyText({ id: 1, raw_data: '{"a":1}' }, { a: 1 })).toBe('{"a":1}');
    expect(rawJsonCopyText({ id: 1 }, { a: 1 })).toBe('{\n  "a": 1\n}');
    expect(rawFieldValueText({ a: 1 })).toBe('{"a":1}');
    expect(rawFieldValueText(12)).toBe('12');
    expect(tcFormatDateTime('')).toBe('-');
    expect(tcFormatDateTime('2026-12-01 10:00:00')).toBe('2026-12-01 10:00:00');
  });
});
