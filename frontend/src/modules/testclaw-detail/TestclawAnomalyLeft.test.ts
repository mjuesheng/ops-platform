/**
 * 异常详情弹窗左侧只读组件测试。
 *
 * 覆盖：论证区块默认折叠/展开与四类依据、定性趋向区块（有/无趋向、旧版证据链降级、
 * 无审核行也能看到论证）、送达失败重投与人工纠正动作事件、专项检查摘要卡、
 * 原始字段/经验信息/日志摘录、进行中动作提示、左侧容器标题与 split 行为。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import TestclawAnomalyLeft from './TestclawAnomalyLeft.vue';
import TestclawArgumentBlock from './TestclawArgumentBlock.vue';
import TestclawCheckSummary from './TestclawCheckSummary.vue';
import TestclawCorrectionBlock from './TestclawCorrectionBlock.vue';
import TestclawDispositionBlock from './TestclawDispositionBlock.vue';
import TestclawInFlightPanel from './TestclawInFlightPanel.vue';
import TestclawRawFields from './TestclawRawFields.vue';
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
      assumptions: [{ statement: '监控采样准确', verified: false }],
      gaps: [{ text: '缺少内核日志', impact: '无法定位驱动栈' }],
    },
    rebuttals: [{ condition: 'CPU 使用率恢复正常', then: '结论失效' }],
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

afterEach(() => {
  delete window.showToast;
  vi.restoreAllMocks();
});

describe('TestclawArgumentBlock 结构化论证渲染', () => {
  it('默认渲染结论、推导简述和展开按钮，点击展开/收起明细', async () => {
    const wrapper = mount(TestclawArgumentBlock, { props: { item: makeItem() } });
    expect(wrapper.find('.tc-argument').exists()).toBe(true);
    expect(wrapper.find('.tc-arg-claim').text()).toBe('节点 CPU 打满导致接口超时');
    expect(wrapper.find('.tc-arg-mode').text()).toBe('溯因推理');
    expect(wrapper.find('.tc-arg-steps-title').text()).toBe('推导简述');
    expect(wrapper.findAll('.tc-arg-step-text').map((w) => w.text())).toEqual([
      'CPU 使用率持续 99%',
      '接口 RT 上升',
    ]);
    const toggle = wrapper.find('.tc-arg-toggle');
    expect(toggle.text()).toBe('展开详细推导');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(toggle.attributes('data-target')).toBe('tc-arg-details-42');
    const details = wrapper.find('#tc-arg-details-42');
    expect(details.exists()).toBe(true);
    expect(details.attributes('style') ?? '').toContain('display: none');

    await toggle.trigger('click');
    expect(wrapper.find('.tc-arg-toggle').text()).toBe('收起详细推导');
    expect(wrapper.find('.tc-arg-toggle').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('#tc-arg-details-42').attributes('style') ?? '').not.toContain(
      'display: none',
    );

    await wrapper.find('.tc-arg-toggle').trigger('click');
    expect(wrapper.find('.tc-arg-toggle').text()).toBe('展开详细推导');
    expect(wrapper.find('.tc-arg-toggle').attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('#tc-arg-details-42').attributes('style') ?? '').toContain(
      'display: none',
    );
  });

  it('明细折叠区包含四类依据与诊断摘要原文，默认隐藏', async () => {
    const wrapper = mount(TestclawArgumentBlock, { props: { item: makeItem() } });
    const details = wrapper.find('#tc-arg-details-42');
    expect((details.attributes('style') ?? '').includes('display: none')).toBe(true);
    expect(wrapper.find('.tc-arg-warrant').exists()).toBe(true);
    // 折叠内容仍渲染在 DOM 里（v-show 控制可见性）
    const text = details.text();
    expect(text).toContain('理论依据（结论依赖的规则 / 理论）');
    expect(text).toContain('事实依据');
    expect(text).toContain('假设与排除');
    expect(text).toContain('结论成立的边界');
    expect(text).toContain('诊断摘要（原文）');
    expect(text).toContain('W1');
    expect(text).toContain('强度：强');
    expect(text).toContain('引用：E1');
    expect(text).toContain('依据：内核调度原理');
    expect(text).toContain('适用范围：单节点范围');
    expect(text).toContain('E1');
    expect(text).toContain('top 显示 cpu 99%');
    expect(text).toContain('可靠性 high');
    expect(text).toContain('支撑 H1');
    expect(text).toContain('反驳 H2');
    expect(text).toContain('缺口 缺少内核日志');
    expect(details.find('.tc-arg-raw pre').text()).toBe('cpu 99% line');
    expect(text).toContain('✓ 采纳');
    expect(text).toContain('✗ 排除');
    expect(text).toContain('? 未验证');
    expect(text).toContain('排除理由：ping 丢包 0%');
    expect(text).toContain('假设（未验证的前提）（1 条）');
    expect(text).toContain('监控采样准确（未验证）');
    expect(text).toContain('证据缺口（1 条）');
    expect(text).toContain('缺少内核日志；影响：无法定位驱动栈');
    expect(text).toContain('反证条件（出现即结论失效）（1 条）');
    expect(text).toContain('CPU 使用率恢复正常 → 结论失效');
    expect(text).toContain('可信度：高可信 · 证据充分');
    expect(text).toContain('第一句诊断。第二句补充。');
  });

  it('无论证时不渲染区块（调用方走旧版罗列）', () => {
    const wrapper = mount(TestclawArgumentBlock, { props: { item: { id: 1 } } });
    expect(wrapper.find('.tc-argument').exists()).toBe(false);
  });
});

describe('TestclawDispositionBlock 定性趋向区块', () => {
  it('有待审记录时进入 TC 定性趋向区块', () => {
    const wrapper = mount(TestclawDispositionBlock, {
      props: {
        item: makeItem(),
        review: { id: 1, status: 'approved', delivery_status: 'not_required' },
        correction: null,
        catalog: null,
      },
    });
    expect(wrapper.find('.tc-disp-block').exists()).toBe(true);
    expect(wrapper.find('.tc-disp-block .tc-argument').exists()).toBe(true);
    const text = wrapper.text();
    expect(text).toContain('🧭 定性趋向');
    expect(text).toContain('产品问题 · 高可信');
    expect(text).toContain('处置路径：提 issue');
    expect(text).toContain('审核：已通过');
    expect(text).toContain('— 无需下发执行机');
    expect(text).not.toContain('证据链');
  });

  it('旧版无论证数据仍显示诊断摘要与逐条证据链', () => {
    const wrapper = mount(TestclawDispositionBlock, {
      props: {
        item: {
          id: 11,
          source: '操作日志',
          disposition: 'product_issue',
          verdict: 'suspected_bug',
          diagnosis_note: '诊断内容',
          disposition_evidence: ['一条证据', { a: 1 }],
        },
        review: null,
        correction: null,
        catalog: null,
      },
    });
    expect(wrapper.find('.tc-argument').exists()).toBe(false);
    const text = wrapper.text();
    expect(text).toContain('诊断摘要');
    expect(text).toContain('诊断内容');
    expect(text).toContain('证据链（2 条）');
    const lines = wrapper.findAll('.tc-evidence-line').map((w) => w.text());
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('· 一条证据');
    expect(lines[1]).toContain('· {"a":1}');
  });

  it('没有证据时显示（无证据），JSON 字符串证据也能解析', () => {
    const noEvidence = mount(TestclawDispositionBlock, {
      props: {
        item: {
          id: 12,
          disposition: 'product_issue',
          verdict: 'suspected_bug',
          disposition_evidence: '',
        },
        review: null,
        correction: null,
        catalog: null,
      },
    });
    expect(noEvidence.text()).toContain('证据链（0 条）');
    expect(noEvidence.find('.tc-evidence-empty').text()).toBe('（无证据）');
    const jsonEvidence = mount(TestclawDispositionBlock, {
      props: {
        item: {
          id: 13,
          disposition: 'product_issue',
          verdict: 'suspected_bug',
          disposition_evidence: JSON.stringify(['字符串证据']),
        },
        review: null,
        correction: null,
        catalog: null,
      },
    });
    expect(jsonEvidence.find('.tc-evidence-line').text()).toContain('字符串证据');
  });

  it('无趋向待确认 / 经验匹配结论两个分支文案', () => {
    const pending = mount(TestclawDispositionBlock, {
      props: { item: { id: 1, verdict: 'pending' }, review: null, correction: null, catalog: null },
    });
    expect(pending.text()).toContain('缺失');
    expect(pending.text()).toContain('这条判定是「待确认」');
    const expOnly = mount(TestclawDispositionBlock, {
      props: {
        item: { id: 2, verdict: 'known_non_bug' },
        review: null,
        correction: null,
        catalog: null,
      },
    });
    expect(expOnly.text()).toContain('经验匹配结论');
    expect(expOnly.text()).toContain('未做现场诊断');
    expect(expOnly.text()).toContain('这条异常没有进过诊断层');
  });

  it('送达失败时点击重投触发 redeliver，纠正按钮转发 correction-action', async () => {
    const correction: TcRec = {
      status: 'pending',
      delivery_status: 'failed',
      verdict_snapshot: '疑似bug',
      reason: '理由A',
      next_action: 'diagnose',
      batch_id: 'b1',
    };
    const wrapper = mount(TestclawDispositionBlock, {
      props: {
        item: makeItem({ review_next_action: 'diagnose', disposition_evidence: [] }),
        review: {
          id: 7,
          status: 'approved',
          delivery_status: 'failed',
          delivery_error: '连接超时',
        },
        correction,
        catalog: { actions: [{ key: 'diagnose', label: '让AI重新诊断' }] },
      },
    });
    expect(wrapper.find('.tc-delivery-warn').text()).toContain('⚠ 未送达：连接超时');
    expect(wrapper.find('.tc-req-actions').text()).toContain('上次要求的动作');
    expect(wrapper.find('.tc-req-actions').text()).toContain('让AI重新诊断');

    await wrapper.find('.tc-delivery-btn').trigger('click');
    expect(wrapper.emitted('redeliver')).toEqual([[7]]);

    const buttons = wrapper.findAll('.tc-corr-btn');
    expect(buttons.map((b) => b.text())).toEqual(['重投', '撤回']);
    await buttons[0].trigger('click');
    expect(wrapper.emitted('correction-action')?.[0]).toEqual(['redeliver', correction]);
    await buttons[1].trigger('click');
    expect(wrapper.emitted('correction-action')?.[1]).toEqual(['dismiss', correction]);
  });
});

describe('TestclawCorrectionBlock 人工纠正区块', () => {
  it('无纠正记录不渲染；单条下发无批次号时可拉回重发', async () => {
    const none = mount(TestclawCorrectionBlock, {
      props: { item: makeItem(), correction: null, catalog: null },
    });
    expect(none.find('.tc-corr-block').exists()).toBe(false);

    const correction: TcRec = {
      status: 'dispatched',
      verdict_snapshot: '疑似bug',
      reason: '理由B',
      next_action: 'diagnose',
    };
    const wrapper = mount(TestclawCorrectionBlock, {
      props: { item: makeItem(), correction, catalog: null },
    });
    const text = wrapper.text();
    expect(text).toContain('✋ 人工纠正');
    expect(text).toContain('已下达');
    expect(text).toContain('原判定：疑似bug');
    expect(text).toContain('这条是单条下发的（没有批次号）');
    expect(text).toContain('理由：理由B');
    expect(text).toContain('要求动作：diagnose');
    const buttons = wrapper.findAll('.tc-corr-btn');
    expect(buttons.map((b) => b.text())).toEqual(['拉回待下发后重发', '撤回']);
    await buttons[0].trigger('click');
    expect(wrapper.emitted('correction-action')?.[0]).toEqual(['requeue', correction]);
  });

  it('已重查显示回执正文，处理失败显示失败原因', () => {
    const resolved = mount(TestclawCorrectionBlock, {
      props: {
        item: makeItem(),
        correction: { status: 'resolved', result_summary: '已重新检查：通过' },
        catalog: null,
      },
    });
    expect(resolved.find('.tc-corr-result').text()).toBe('已重新检查：通过');
    const failed = mount(TestclawCorrectionBlock, {
      props: {
        item: makeItem(),
        correction: { status: 'dispatched', processing_state: 'failed', process_error: '超时' },
        catalog: null,
      },
    });
    expect(failed.find('.tc-corr-error').text()).toBe('处理失败：超时');
  });
});

describe('TestclawAnomalyLeft 左侧容器与原始字段', () => {
  it('专项检查来源渲染检查摘要卡', () => {
    const raw: TcRec = {
      raw_check: {
        序号: 4,
        名称: '磁盘检查',
        all_passed: false,
        nodes: [
          { node: '10.0.0.1', passed: false, output: '第一行错误\n详细输出' },
          { node: '10.0.0.2', passed: true },
        ],
        执行指令: 'ls -la',
        环境类型: ['白屏'],
        通过条件: { x: 1 },
      },
      status_text: '失败',
      occurrence_count: 2,
      time_range: { first: '2026-12-01 10:00:00', last: '2026-12-01 11:00:00' },
    };
    const wrapper = mount(TestclawCheckSummary, {
      props: { item: { id: 1, source: '专项检查' }, raw },
    });
    expect(wrapper.find('.tc-check-state').text()).toBe('失败');
    expect(wrapper.find('.tc-check-state').classes()).toContain('is-bad');
    expect(wrapper.find('.tc-check-name').text()).toBe('磁盘检查');
    expect(wrapper.find('.tc-check-seq').text()).toBe('#4');
    expect(wrapper.find('.tc-check-meta').text()).toBe(
      '1/2 节点未通过 · 发生 2 次 · 12-01 10:00:00 → 12-01 11:00:00',
    );
    const facts = wrapper.find('.tc-check-facts').text();
    expect(facts).toContain('环境类型');
    expect(facts).toContain('白屏');
    expect(facts).toContain('通过条件');
    expect(wrapper.find('.tc-node-ok').text()).toContain('10.0.0.2 通过');
    const failedNode = wrapper.find('.tc-node');
    expect(failedNode.find('summary').text()).toContain('❌');
    expect(failedNode.find('summary').text()).toContain('10.0.0.1');
    expect(failedNode.find('summary').text()).toContain('第一行错误');
    expect(failedNode.find('summary').text()).toContain('展开');
    expect(failedNode.find('pre').text()).toBe('第一行错误\n详细输出');
    expect(wrapper.text()).toContain('检查命令');
    expect(wrapper.find('.tc-check-cmd').text()).toContain('ls -la');
  });

  it('专项检查来源渲染摘要卡，其余来源渲染标题；split 控制定性趋向是否显示', () => {
    const check = mount(TestclawAnomalyLeft, {
      props: {
        item: { id: 9, source: '专项检查', raw_data: '{}' },
        raw: { raw_check: { 名称: '专项检查名', all_passed: true } },
        split: true,
        correction: null,
        review: null,
        catalog: null,
      },
    });
    expect(check.find('.tc-check-summary').exists()).toBe(true);
    expect(check.find('.tc-anomaly-title').exists()).toBe(false);
    expect(check.find('.tc-disp-block').exists()).toBe(false);

    const normal = mount(TestclawAnomalyLeft, {
      props: {
        item: { id: 8, source: '操作日志', description: '磁盘空间不足', raw_data: '{}' },
        raw: {},
        split: false,
        correction: null,
        review: null,
        catalog: null,
      },
    });
    expect(normal.find('.tc-anomaly-title').text()).toBe('磁盘空间不足');
    expect(normal.find('.tc-check-summary').exists()).toBe(false);
    expect(normal.find('.tc-disp-block').exists()).toBe(true);
  });

  it('无审核行的条目（已处理/非问题）也能看到论证', () => {
    const wrapper = mount(TestclawAnomalyLeft, {
      props: {
        item: makeItem(),
        raw: {},
        split: false,
        correction: null,
        review: null,
        catalog: null,
      },
    });
    expect(wrapper.find('.tc-disp-block .tc-argument').exists()).toBe(true);
    expect(wrapper.text()).toContain('节点 CPU 打满导致接口超时');
  });

  it('从左侧容器向上转发 redeliver 与 correction-action', async () => {
    const correction: TcRec = {
      status: 'pending',
      delivery_status: 'failed',
      reason: 'r',
      next_action: 'diagnose',
    };
    const wrapper = mount(TestclawAnomalyLeft, {
      props: {
        item: makeItem({ disposition_evidence: [] }),
        raw: {},
        split: false,
        correction,
        review: {
          id: 21,
          status: 'approved',
          delivery_status: 'failed',
          delivery_error: '网络错误',
        },
        catalog: null,
      },
    });
    await wrapper.find('.tc-delivery-btn').trigger('click');
    expect(wrapper.emitted('redeliver')).toEqual([[21]]);
    await wrapper.find('.tc-corr-btn').trigger('click');
    expect(wrapper.emitted('correction-action')?.[0]).toEqual(['redeliver', correction]);
  });

  it('原始字段与经验信息渲染，复制按钮给出反馈', async () => {
    const toast = vi.fn();
    window.showToast = toast as (message: string, type?: string) => void;
    const original = document.execCommand;
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => true),
      configurable: true,
      writable: true,
    });
    try {
      const wrapper = mount(TestclawRawFields, {
        props: {
          item: {
            id: 5,
            source: '操作日志',
            experience_desc: '经验X',
            match_result: { 结论描述: '结论Y' },
          },
          raw: { uuid: 'u1', raw_log: { host: '10.0.0.1', status: 2 } },
        },
      });
      expect(wrapper.find('.tc-exp-info').text()).toContain('📖 经验信息');
      expect(wrapper.find('.tc-exp-info').text()).toContain('经验描述:');
      expect(wrapper.find('.tc-exp-info').text()).toContain('经验X');
      expect(wrapper.find('.tc-exp-info').text()).toContain('经验结论:');
      expect(wrapper.find('.tc-exp-info').text()).toContain('结论Y');
      expect(wrapper.text()).toContain('📋 原始字段（');
      const labels = wrapper.findAll('.raw-field-label').map((w) => w.text());
      expect(labels).toContain('UUID:');
      expect(labels).toContain('主机:');
      await wrapper.find('.tc-copy-btn').trigger('click');
      expect(toast).toHaveBeenCalledWith('已复制到剪贴板', 'success');
    } finally {
      Object.defineProperty(document, 'execCommand', {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  });

  it('专项检查原始字段默认折叠，测试日志额外展示摘录', () => {
    const check = mount(TestclawRawFields, {
      props: {
        item: { id: 6, source: '专项检查' },
        raw: { raw_check: { 名称: '检查项', 序号: 1, all_passed: true } },
      },
    });
    expect(check.find('details.tc-raw-fold').exists()).toBe(true);
    expect(check.find('details.tc-raw-fold summary').text()).toContain('📋 原始字段（');
    expect(check.find('.tc-raw-head').exists()).toBe(false);

    const log = mount(TestclawRawFields, {
      props: {
        item: { id: 7, source: '测试日志' },
        raw: {
          summary: { time_range: { head: 'HEAD', tail: 'TAIL' } },
          error_analysis: { error_context_lines: ['x', 'y'] },
        },
      },
    });
    expect(log.findAll('.tc-log-title').map((w) => w.text())).toEqual([
      '📝 日志开头',
      '📝 日志结尾',
      '⚠️ 错误上下文（前10条）',
    ]);
    expect(log.find('.tc-log-pre.is-error').text()).toBe('x\ny');
    expect(log.findAll('.tc-log-pre')[0].text()).toBe('HEAD');
  });
});

describe('TestclawInFlightPanel 进行中动作提示', () => {
  it('queued / running / 无在途动作三种状态', () => {
    const queued = mount(TestclawInFlightPanel, {
      props: { item: { item: { stage: 's', actions: [{ state: 'queued' }] } } },
    });
    expect(queued.find('.tc-action-picker').text()).toContain('已选好、还没下发');
    expect(queued.find('.tc-action-picker').text()).toContain('要换做法');

    const running = mount(TestclawInFlightPanel, {
      props: { item: { item: { stage: 's', actions: [{ state: 'running' }] } } },
    });
    expect(running.find('.tc-action-picker').text()).toContain('已下发，等执行机回执');
    expect(running.find('.tc-action-picker').text()).not.toContain('要换做法');

    const none = mount(TestclawInFlightPanel, {
      props: { item: { item: { stage: 's', actions: [{ state: 'cancelled' }] } } },
    });
    expect(none.find('.tc-action-picker').exists()).toBe(false);
  });
});
