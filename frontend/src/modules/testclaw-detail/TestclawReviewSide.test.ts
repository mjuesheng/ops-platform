/**
 * 右侧审核操作面板组件测试。
 *
 * 覆盖：待审核分派下动作区/会话栏渲染、无可用动作空态、免参动作直接提交裁决、
 * 带参动作（驳回）弹参数框后提交、重新诊断与补提纠正失败时提示并 emit refresh、
 * 待人工处理「已处理」成功/失败及批量模式退出条件、专项检查修改找不到条目分支。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import TestclawReviewSide from './TestclawReviewSide.vue';
import { tcRequest } from '../../api/testclaw';
import type { TcRec } from './tcTypes';
import type { TcSessionView } from './testclawReviewModel';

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
    { key: 'diagnose', label: '按新证据重新诊断', group: 'diagnose', need: 'note', hint: '说明哪里不对' },
    { key: 'close_ignore', label: '直接关闭忽略', group: 'other' },
  ],
  stageActions: {
    review_pending_diagnosed: ['diagnose', 'close_ignore'],
    review_pending_empty: [],
  },
  reviewVerdict: 'pending',
};

function resp(
  data: Record<string, unknown>,
  over: { ok?: boolean; status?: number } = {},
): { ok: boolean; status: number; data: Record<string, unknown> } {
  return { ok: over.ok ?? true, status: over.status ?? 200, data };
}

function makeItem(overrides: TcRec = {}): TcRec {
  return {
    id: 7,
    source: '巡检',
    verdict: 'pending',
    disposition: 'product_issue',
    item: {
      id: 77,
      stage: 'review_pending_diagnosed',
      diagnose_state: 'settled',
      process_state: '',
      actions: [],
    },
    artifacts: [],
    ...overrides,
  };
}

function makeReview(overrides: TcRec = {}): TcRec {
  return {
    id: 11,
    status: 'pending',
    disposition: 'product_issue',
    delivery_status: 'pending',
    ...overrides,
  };
}

function mountSide(
  item: TcRec,
  opts: {
    review?: TcRec | null;
    correction?: TcRec | null;
    catalog?: TcRec | null;
    session?: TcSessionView;
  } = {},
) {
  return mount(TestclawReviewSide, {
    props: {
      item,
      resultId: 9,
      review: opts.review === undefined ? makeReview() : opts.review,
      correction: opts.correction ?? null,
      catalog: opts.catalog === undefined ? catalog : opts.catalog,
      reviews: { '7': makeReview() },
      session: opts.session ?? { kind: 'reused', threadId: 'thread-abc' },
    },
    global: { stubs: { Teleport: true, NButton: NButtonStub } },
  });
}

const toast = vi.fn();

beforeEach(() => {
  window.showToast = toast as (message: string, type?: string) => void;
  toast.mockReset();
  tcRequestMock.mockReset();
  tcRequestMock.mockResolvedValue(resp({ success: true }));
});

afterEach(() => {
  delete window.showToast;
  document.body.innerHTML = '';
  tcRequestMock.mockReset();
});

describe('TestclawReviewSide 审核操作面板', () => {
  it('待审核分派下渲染完整动作区与会话栏', () => {
    const w = mountSide(makeItem());
    expect(w.find('.tc-review-side').exists()).toBe(true);
    expect(w.find('#tc-review-action-panel-7').exists()).toBe(true);
    expect(w.find('.tc-na-group-session').exists()).toBe(true);
    expect(w.find('#tc-review-session-bar').text()).toContain('thread-abc');
    expect(w.find('[data-key="close_ignore"]').exists()).toBe(true);
    expect(w.find('[data-key="diagnose"]').exists()).toBe(true);
    expect(w.text()).toContain('去会话里追问');
  });

  it('当前阶段没有可选动作时显示空态', () => {
    const w = mountSide(
      makeItem({
        item: {
          id: 77,
          stage: 'review_pending_empty',
          diagnose_state: 'settled',
          process_state: '',
          actions: [],
        },
      }),
      {
        catalog: {
          actions: catalog.actions,
          stageActions: { review_pending_empty: ['deprecated_action'] },
          reviewVerdict: 'pending',
        },
      },
    );
    expect(w.find('.tc-na-sections-inner').exists()).toBe(true);
    expect(w.find('.tc-no-actions').text()).toBe('当前阶段没有可选动作');
  });

  it('点击无需参数动作会提交裁决并 emit refresh', async () => {
    const w = mountSide(makeItem());
    await w.find('[data-key="close_ignore"]').trigger('click');
    await flushPromises();
    await nextTick();
    expect(tcRequestMock).toHaveBeenCalledWith(
      'POST',
      '/api/testclaw/reviews/11/decide',
      expect.objectContaining({
        status: 'approved',
        stage: 'review_pending_diagnosed',
        note: null,
        action: expect.objectContaining({ action: ['close_ignore'] }),
      }),
    );
    expect(w.emitted('refresh')).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith('已关闭，这条不需要执行机处理', 'success');
  });

  it('点击需要说明的动作先弹参数框，确认后提交驳回', async () => {
    const w = mountSide(makeItem());
    await w.find('[data-key="diagnose"]').trigger('click');
    await nextTick();
    expect(w.find('#tc-param-modal').exists()).toBe(true);
    expect(w.find('#tc-param-modal .tc-note').exists()).toBe(true);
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
    expect(w.emitted('refresh')).toHaveLength(1);
  });
});

describe('TestclawReviewSide 失败提示与批量模式收尾', () => {
  it('未诊断项重新诊断提交失败时提示并 emit refresh', async () => {
    tcRequestMock.mockResolvedValue(resp({ message: '队列忙' }, { ok: false, status: 409 }));
    const w = mountSide(
      {
        id: 7,
        source: '巡检',
        verdict: 'suspected_bug',
        item: { id: 77, stage: '', diagnose_state: '', process_state: '' },
        artifacts: [],
      },
      { review: null, catalog: null },
    );
    const btn = w.findAll('button').find(b => b.text().includes('重新诊断'));
    expect(btn).toBeTruthy();
    if (btn) await btn.trigger('click');
    await nextTick();
    expect(w.find('#tc-param-modal').exists()).toBe(true);
    await w.find('#tc-param-modal .tc-btn-primary').trigger('click');
    await flushPromises();
    await nextTick();
    expect(tcRequestMock).toHaveBeenCalledWith(
      'POST',
      '/api/testclaw/items/77/actions',
      expect.objectContaining({ actions: ['diagnose'] }),
    );
    expect(toast).toHaveBeenCalledWith('队列忙', 'error');
    expect(w.emitted('refresh')).toHaveLength(1);
  });

  it('补提纠正提交失败时提示并 emit refresh', async () => {
    tcRequestMock.mockResolvedValue(resp({ message: 'DB busy' }, { ok: false, status: 500 }));
    const w = mountSide(
      {
        id: 7,
        source: '巡检',
        verdict: 'suspected_bug',
        item: { stage: 'review_pending_undiagnosed', diagnose_state: 'settled', process_state: 'pending' },
        artifacts: [],
      },
      { review: null, catalog: null },
    );
    const btn = w.findAll('button').find(b => b.text().includes('重新诊断'));
    expect(btn).toBeTruthy();
    if (btn) await btn.trigger('click');
    await nextTick();
    await w.find('#tc-param-modal .tc-btn-primary').trigger('click');
    await flushPromises();
    await nextTick();
    expect(tcRequestMock).toHaveBeenCalledWith(
      'POST',
      '/api/testclaw/results/9/anomalies/7/corrections',
      expect.objectContaining({ action: ['diagnose'] }),
    );
    expect(toast).toHaveBeenCalledWith('提纠正失败: DB busy', 'error');
    expect(w.emitted('refresh')).toHaveLength(1);
  });

  function mountManualBoxes(pids: string[]): ReturnType<typeof vi.fn> {
    const cancel = document.createElement('button');
    cancel.id = 'tc-btn-bulk-cancel';
    const clicked = vi.fn();
    cancel.addEventListener('click', clicked);
    document.body.appendChild(cancel);
    for (const pid of pids) {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'st-checkbox';
      box.setAttribute('data-pid', pid);
      document.body.appendChild(box);
    }
    return clicked;
  }

  function manualItem(): TcRec {
    return {
      id: 7,
      source: '巡检',
      verdict: 'manual_processing',
      disposition: '',
      item: {
        id: 77,
        stage: '',
        diagnose_state: 'settled',
        process_state: 'none_needed',
        actions: [],
      },
      artifacts: [],
    };
  }

  it('待人工处理「已处理」成功且没有其他行时退出批量模式并刷新', async () => {
    tcRequestMock.mockResolvedValue(resp({ success: true, failed: [] }));
    const clicked = mountManualBoxes(['7']);
    const w = mountSide(manualItem(), { review: null, catalog: null });
    const btn = w.findAll('button').find(b => b.text().includes('已处理'));
    expect(btn).toBeTruthy();
    if (btn) await btn.trigger('click');
    await flushPromises();
    await nextTick();
    await nextTick();
    expect(tcRequestMock).toHaveBeenCalledWith(
      'POST',
      '/api/testclaw/results/9/anomalies/bulk-close',
      { anomaly_ids: [7], note: '待人工处理：人工确认已处理' },
    );
    expect(w.emitted('refresh')).toHaveLength(1);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('已处理，已闭环', 'success');
  });

  it('批量模式下还有其他可关闭行时不退出批量模式', async () => {
    tcRequestMock.mockResolvedValue(resp({ success: true, failed: [] }));
    const clicked = mountManualBoxes(['7', '99']);
    const w = mountSide(manualItem(), { review: null, catalog: null });
    const btn = w.findAll('button').find(b => b.text().includes('已处理'));
    if (btn) await btn.trigger('click');
    await flushPromises();
    await nextTick();
    await nextTick();
    expect(w.emitted('refresh')).toHaveLength(1);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('待人工处理「已处理」失败时提示、刷新且不退出批量模式', async () => {
    tcRequestMock.mockResolvedValue(resp({ message: '关闭失败' }, { ok: false, status: 500 }));
    const clicked = mountManualBoxes(['7']);
    const w = mountSide(manualItem(), { review: null, catalog: null });
    const btn = w.findAll('button').find(b => b.text().includes('已处理'));
    if (btn) await btn.trigger('click');
    await flushPromises();
    await nextTick();
    await nextTick();
    expect(toast).toHaveBeenCalledWith('标记已处理失败：关闭失败', 'error');
    expect(w.emitted('refresh')).toHaveLength(1);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('专项检查修改找不到条目时给出提示且不打开会话', async () => {
    const openSpy = vi.fn();
    const win = window as Window & { scOpenAiSession?: (id: unknown, name: unknown) => void };
    win.scOpenAiSession = openSpy;
    try {
      const item = makeItem({ source: '专项检查' });
      delete item.id;
      const w = mountSide(item);
      const btn = w.findAll('button').find(b => b.text().includes('修改该专项检查'));
      expect(btn).toBeTruthy();
      if (btn) await btn.trigger('click');
      await nextTick();
      expect(toast).toHaveBeenCalledWith('找不到这条问题，刷新后重试', 'warning');
      expect(openSpy).not.toHaveBeenCalled();
      expect(tcRequestMock).not.toHaveBeenCalled();
    } finally {
      delete win.scOpenAiSession;
    }
  });
});
