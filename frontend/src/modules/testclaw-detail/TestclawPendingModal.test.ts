/**
 * 待审核异常弹窗组件测试。
 *
 * 覆盖：右栏复用审核操作面板（动作区/会话栏/切换选中项重填）、草稿勾选后通过提交、
 * 驳回动作填写参数提交、用户直接提交、无定性趋向待审核项的缺失提示与纠正信息、
 * 当前阶段无可选动作空态、没有待审核异常时关闭，以及已裁决未送达项不显示 correction 块。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import TestclawPendingModal from './TestclawPendingModal.vue';
import { tcRequest } from '../../api/testclaw';
import type { TcRec } from './tcTypes';

vi.mock('../../api/testclaw', () => ({ tcRequest: vi.fn() }));

const tcRequestMock = vi.mocked(tcRequest);

const NButtonStub = defineComponent({
  name: 'NButton',
  props: {
    disabled: Boolean,
    size: String,
    type: String,
  },
  emits: ['click'],
  template: '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
});

const catalog: TcRec = {
  actions: [
    { key: 'submit_issue', label: '直接提交 issue', group: 'issue' },
    { key: 'submit_exp', label: '直接提交经验', group: 'experience' },
    { key: 'diagnose', label: '让AI重新诊断', group: 'diagnose', need: 'note', hint: '说明哪里不对' },
    { key: 'close_ignore', label: '直接关闭忽略', group: 'other' },
    { key: 'submit_user_issue', label: '按我说的提 issue', group: 'other' },
    { key: 'submit_user_exp', label: '按我说的提经验', group: 'other' },
  ],
  stageActions: {
    review_pending_diagnosed: [
      'submit_issue',
      'submit_exp',
      'diagnose',
      'close_ignore',
      'submit_user_issue',
      'submit_user_exp',
    ],
    review_pending_undiagnosed: ['diagnose'],
    review_pending_empty: ['deprecated_action'],
  },
  reviewVerdict: 'pending',
};

function resp(
  data: Record<string, unknown>,
  over: { ok?: boolean; status?: number } = {},
): { ok: boolean; status: number; data: Record<string, unknown> } {
  return { ok: over.ok ?? true, status: over.status ?? 200, data };
}

function makeAnomaly(
  id: number,
  innerId: number,
  overrides: TcRec = {},
  innerOverrides: TcRec = {},
): TcRec {
  return {
    id,
    source: '巡检',
    verdict: 'suspected_bug',
    disposition: 'product_issue',
    diagnosis_note: `异常 #${id} 的诊断说明`,
    item: {
      id: innerId,
      stage: 'review_pending_diagnosed',
      diagnose_state: 'settled',
      process_state: 'pending',
      actions: [],
      ...innerOverrides,
    },
    artifacts: [],
    ...overrides,
  };
}

function makeReview(id: number, innerId: number, overrides: TcRec = {}): TcRec {
  return {
    id,
    anomaly_id: innerId,
    status: 'pending',
    disposition: 'product_issue',
    delivery_status: 'pending',
    ...overrides,
  };
}

interface ApiFixture {
  anomalies: () => TcRec[];
  decideResp?: { ok: boolean; status: number; data: Record<string, unknown> };
  gitlabResp?: { ok: boolean; status: number; data: Record<string, unknown> };
}

function installApi(fixture: ApiFixture): void {
  tcRequestMock.mockImplementation(async (method, path) => {
    const p = String(path);
    if (method === 'GET' && p.includes('/review-session')) {
      return resp({ reused: true, threadId: 'thread-1' });
    }
    if (method === 'GET' && p.includes('/batches')) return resp({ batches: [] });
    if (method === 'GET' && p.includes('/api/ops/gitlab/config')) {
      return fixture.gitlabResp ?? resp({ success: true, repos: [] });
    }
    if (method === 'GET' && /\/api\/testclaw\/results\/9$/.test(p)) {
      return resp({ anomalies: fixture.anomalies() });
    }
    if (method === 'POST' && p.includes('/decide')) {
      return fixture.decideResp ?? resp({ success: true });
    }
    return resp({ success: true });
  });
}

const toast = vi.fn();

beforeEach(() => {
  window.showToast = toast as (message: string, type?: string) => void;
  toast.mockReset();
  tcRequestMock.mockReset();
});

afterEach(() => {
  delete window.showToast;
  document.body.innerHTML = '';
  tcRequestMock.mockReset();
});

async function mountPending(
  anomalies: TcRec[],
  reviews: Record<string, TcRec>,
  corrections: Record<string, TcRec> = {},
  useCatalog: TcRec | null = catalog,
) {
  installApi({ anomalies: () => anomalies });
  const w = mount(TestclawPendingModal, {
    props: {
      show: true,
      resultId: 9,
      anomalies,
      reviews,
      corrections,
      catalog: useCatalog,
    },
    global: { stubs: { Teleport: true, NButton: NButtonStub } },
  });
  await flushPromises();
  await nextTick();
  await flushPromises();
  await nextTick();
  return w;
}

function draftIssues(): TcRec[] {
  return [
    { id: 101, kind: 'issue', status: 'proposed', payload: { title: 'issue 标题', body_md: '现象\n\n期望' } },
    {
      id: 102,
      kind: 'experience',
      status: 'proposed',
      payload: { title: '经验标题', body_md: '经验正文', operation: 'create' },
    },
  ];
}

describe('TestclawPendingModal 审核操作面板', () => {
  it('待审核项右栏渲染完整审核操作区、会话栏与草稿，切换选中项时面板重填', async () => {
    const a1 = makeAnomaly(7, 77, { artifacts: draftIssues() });
    const a2 = makeAnomaly(8, 88, { diagnosis_note: '异常 #8 的诊断' }, { stage: 'review_pending_undiagnosed' });
    const w = await mountPending(
      [a1, a2],
      { '7': makeReview(11, 77), '8': makeReview(12, 88) },
    );
    expect(w.find('#tc-pending-modal').exists()).toBe(true);
    expect(w.find('.tc-review-side').exists()).toBe(true);
    expect(w.find('#tc-review-action-panel-7').exists()).toBe(true);
    expect(w.find('#tc-review-session-bar').text()).toContain('thread-1');
    expect(w.text()).toContain('去会话里追问');
    expect(w.find('.tc-na-draft-row').exists()).toBe(true);
    expect(w.find('.tc-na-draft-cb[data-kind="issue"]').exists()).toBe(true);
    expect(w.find('.tc-na-draft-cb[data-kind="experience"]').exists()).toBe(true);
    expect(w.find('.tc-pane-id').text()).toBe('#7');

    await w.find('.tc-review-list-item[data-anomaly-id="8"]').trigger('click');
    await nextTick();
    expect(w.find('#tc-review-action-panel-7').exists()).toBe(false);
    expect(w.find('#tc-review-action-panel-8').exists()).toBe(true);
    expect(w.find('.tc-pane-id').text()).toBe('#8');
    expect(w.find('.tc-na-draft-row').exists()).toBe(false);
  });

  it('草稿勾选后可通过提交，提交裁决并通知父页面刷新', async () => {
    const a1 = makeAnomaly(7, 77, { artifacts: draftIssues() });
    const w = await mountPending([a1], { '7': makeReview(11, 77) });
    const issueCb = w.find('.tc-na-draft-cb[data-kind="issue"]');
    const expCb = w.find('.tc-na-draft-cb[data-kind="experience"]');
    expect((issueCb.element as HTMLInputElement).checked).toBe(false);
    expect((expCb.element as HTMLInputElement).checked).toBe(false);
    const submitBtn = w.findAll('.tc-na-batch-btns button')[0];
    expect(submitBtn.attributes('disabled')).toBeDefined();

    await issueCb.setValue(true);
    await nextTick();
    expect((w.find('.tc-na-draft-cb[data-kind="issue"]').element as HTMLInputElement).checked).toBe(true);
    expect(submitBtn.attributes('disabled')).toBeUndefined();

    await submitBtn.trigger('click');
    await flushPromises();
    await nextTick();
    expect(tcRequestMock).toHaveBeenCalledWith(
      'POST',
      '/api/testclaw/reviews/11/decide',
      expect.objectContaining({
        status: 'approved',
        stage: 'review_pending_diagnosed',
        action: expect.objectContaining({ action: ['submit_issue'] }),
      }),
    );
    expect(toast).toHaveBeenCalledWith('已记录，等整批下发给执行机', 'success');
    expect(w.emitted('changed')).toHaveLength(1);
  });

  it('点击驳回动作先弹参数框，填写说明后提交裁决并通知父页面刷新', async () => {
    const a1 = makeAnomaly(7, 77, { artifacts: draftIssues() });
    const w = await mountPending([a1], { '7': makeReview(11, 77) });
    await w.find('[data-key="diagnose"]').trigger('click');
    await nextTick();
    expect(w.find('#tc-param-modal').exists()).toBe(true);
    await w.find('#tc-param-modal .tc-note').setValue('结论证据不足，请重新诊断');
    await nextTick();
    await w.find('#tc-param-modal .tc-btn-primary').trigger('click');
    await flushPromises();
    await nextTick();
    const call = tcRequestMock.mock.calls.find(c => String(c[1]).includes('/decide'));
    expect(call).toBeTruthy();
    const body = (call ? call[2] : {}) as {
      status?: string;
      note?: string;
      action?: { action?: string[] };
    };
    expect(body.status).toBe('rejected');
    expect(body.note).toBe('结论证据不足，请重新诊断');
    expect(body.action?.action).toEqual(['diagnose']);
    expect(w.emitted('changed')).toHaveLength(1);
  });

  it('点击按我说的提交勾选经验并填写说明后提交用户提交动作', async () => {
    const a1 = makeAnomaly(7, 77, { artifacts: draftIssues() });
    const w = await mountPending([a1], { '7': makeReview(11, 77) });
    const userBtn = w.findAll('button').find(b => b.text().includes('按我说的提交'));
    expect(userBtn).toBeTruthy();
    if (userBtn) await userBtn.trigger('click');
    await nextTick();
    await flushPromises();
    await nextTick();
    const modal = w.find('#tc-user-submit-modal');
    expect(modal.exists()).toBe(true);
    const checks = modal.findAll('input[type="checkbox"]');
    expect(checks.length).toBe(2);
    await checks[0].setValue(true);
    await nextTick();
    await flushPromises();
    await nextTick();
    const freshModal = w.find('#tc-user-submit-modal');
    expect(freshModal.exists()).toBe(true);
    const textarea = freshModal.find('.tc-us-textarea');
    expect(textarea.exists()).toBe(true);
    await textarea.setValue('经验：回灌基线过期，需重新采集');
    await nextTick();
    await flushPromises();
    await nextTick();
    await w.find('#tc-user-submit-modal .tc-btn-primary').trigger('click');
    await flushPromises();
    await nextTick();
    const call = tcRequestMock.mock.calls.find(c => String(c[1]).includes('/decide'));
    expect(call).toBeTruthy();
    const body = (call ? call[2] : {}) as {
      status?: string;
      note?: string;
      action?: { action?: string[] };
    };
    expect(body.status).toBe('approved');
    expect(body.action?.action).toEqual(['submit_user_exp']);
    expect(body.note).toContain('回灌基线过期');
    expect(w.emitted('changed')).toHaveLength(1);
  });

  it('待审核项缺少定性趋向时显示缺失提示与人工纠正信息，不渲染审核操作面板', async () => {
    const a1 = makeAnomaly(
      5,
      55,
      { verdict: 'pending', disposition: '' },
      { stage: 'review_pending_undiagnosed' },
    );
    const corrections: Record<string, TcRec> = {
      '5': {
        id: 3,
        status: 'pending',
        reason: '人工觉得经验匹配结论不对',
        verdict_snapshot: 'pending',
        next_action: ['diagnose'],
      },
    };
    const w = await mountPending([a1], { '5': makeReview(15, 55, { disposition: '' }) }, corrections);
    expect(w.find('.tc-review-side').exists()).toBe(false);
    expect(w.find('.tc-review-action-panel').exists()).toBe(false);
    expect(w.find('.tc-pending-missing-disp').exists()).toBe(true);
    expect(w.find('.tc-pending-missing-disp').text()).toContain('这条判定是「待确认」');
    expect(w.find('#tc-pending-pane').text()).toContain('人工纠正');
    expect(w.find('#tc-pending-pane').text()).toContain('人工觉得经验匹配结论不对');
  });

  it('当前阶段没有可选动作时显示空态', async () => {
    const a1 = makeAnomaly(7, 77, {}, { stage: 'review_pending_empty' });
    const w = await mountPending([a1], { '7': makeReview(11, 77) });
    expect(w.find('.tc-review-side').exists()).toBe(true);
    expect(w.find('.tc-no-actions').text()).toBe('当前阶段没有可选动作');
    expect(w.find('.tc-na-batch-btns').exists()).toBe(false);
  });

  it('没有待审核异常时提示并关闭弹窗', async () => {
    const w = await mountPending([], {});
    expect(w.find('#tc-pending-modal').exists()).toBe(false);
    expect(toast).toHaveBeenCalledWith('没有待审核的异常', 'warning');
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('已裁决但未送达的项不显示 correction 块', async () => {
    const a1 = makeAnomaly(6, 66);
    const review = makeReview(16, 66, { status: 'approved', delivery_status: 'failed' });
    const corrections: Record<string, TcRec> = {
      '6': { id: 4, status: 'dispatched', reason: '已裁决项不应显示的纠正', verdict_snapshot: 'product_issue' },
    };
    const w = await mountPending([a1], { '6': review }, corrections);
    expect(w.find('.tc-review-side').exists()).toBe(false);
    expect(w.find('#tc-pending-pane').text()).toContain('审核：');
    expect(w.find('.tc-undelivered-note').exists()).toBe(true);
    expect(w.find('.tc-correction-block').exists()).toBe(false);
    expect(w.find('#tc-pending-pane').text()).not.toContain('人工纠正');
    expect(w.find('#tc-pending-pane').text()).not.toContain('已裁决项不应显示的纠正');
  });
});
