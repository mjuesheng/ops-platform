import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';

const messageMock = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { createNaiveUiMock } = await import('./leakTestHelpers');
  return createNaiveUiMock(messageMock);
});

import LeakInstancesModal from './LeakInstancesModal.vue';
import type { LeakIssuePayload, LeakProcess } from '../../api/monitor';

const KNOWN_ROW: LeakProcess = {
  process: 'G2H',
  type: 'memory',
  r_value: 0.95,
  is_leak: true,
  is_known: true,
  known_reason: '已知原因',
  known_td_id: 'TD-1',
  analysis: '增长明显',
};

const NEW_ROW: LeakProcess = {
  process: 'G2H-2',
  type: 'handle',
  r_value: 0.86,
  is_leak: true,
  is_known: false,
  analysis: '',
};

const NORMAL_ROW: LeakProcess = {
  process: 'node_exporter',
  type: 'memory',
  r_value: 0.5,
  is_leak: false,
};

interface ModalOverrides {
  show?: boolean;
  title?: string;
  rows?: LeakProcess[];
  clusterIp?: string;
  nodeIp?: string;
  days?: number;
  fromTs?: string;
  toTs?: string;
  product?: string;
}

function mountModal(over: ModalOverrides = {}) {
  const props = {
    show: true,
    title: '10.0.0.11 · 泄露实例 (3)',
    rows: [KNOWN_ROW, NEW_ROW, NORMAL_ROW],
    clusterIp: '10.0.0.1',
    nodeIp: '10.0.0.11',
    days: 7,
    fromTs: '',
    toTs: '',
    product: 'hci',
    ...over,
  };
  return mount(LeakInstancesModal, { props });
}

describe('LeakInstancesModal · 实例表格', () => {
  it('渲染弹窗标题与各列内容、状态与已知徽标', () => {
    const w = mountModal();
    expect(w.find('#leak-instances-modal').exists()).toBe(true);
    expect(w.find('.n-modal-title').text()).toBe('10.0.0.11 · 泄露实例 (3)');

    const rows = w.findAll('.lk-inst-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].find('.lk-col-type').text()).toBe('内存');
    expect(rows[1].find('.lk-col-type').text()).toBe('句柄');
    expect(rows[0].find('.lk-col-state').text()).toBe('泄露');
    expect(rows[2].find('.lk-col-state').text()).toBe('正常');
    expect(rows[0].find('.lk-col-r').text()).toBe('r=0.95');
    expect(rows[0].find('.lk-col-r').classes()).toContain('lk-r-red');
    expect(rows[1].find('.lk-col-r').classes()).toContain('lk-r-yellow');
    expect(rows[2].find('.lk-col-r').classes()).toContain('lk-r-dim');
    expect(rows[0].find('.lk-col-analysis').text()).toBe('增长明显');
    expect(rows[1].find('.lk-col-analysis').text()).toBe('-');

    const badge = rows[0].find('.lk-known-badge');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toBe('已知');
    expect(badge.attributes('title')).toContain('原因: 已知原因');
    expect(badge.attributes('title')).toContain('TD: TD-1');
    expect(rows[1].find('.lk-known-badge').exists()).toBe(false);
    expect(rows[0].classes()).toContain('lk-inst-row-leak');
    expect(rows[2].classes()).not.toContain('lk-inst-row-leak');
  });

  it('r值风险色按 0.9/0.85/0.8 阈值分级', () => {
    const rows: LeakProcess[] = [0.9, 0.89, 0.85, 0.84, 0.8, 0.79].map((r) => ({
      process: `proc-${r}`,
      type: 'memory',
      r_value: r,
      is_leak: false,
    }));
    const w = mountModal({ rows });
    const classes = w.findAll('.lk-inst-row .lk-col-r').map((cell) => cell.classes());
    expect(classes[0]).toContain('lk-r-red');
    expect(classes[1]).toContain('lk-r-yellow');
    expect(classes[2]).toContain('lk-r-yellow');
    expect(classes[3]).toContain('lk-r-orange');
    expect(classes[4]).toContain('lk-r-orange');
    expect(classes[5]).toContain('lk-r-dim');
  });

  it('泄露行渲染 Grafana 链接，支持相对时间窗与指定时间窗', () => {
    const w = mountModal();
    const links = w.findAll('.lk-grafana-link');
    expect(links).toHaveLength(2);
    const href = links[0].attributes('href') || '';
    expect(href).toContain(`${window.location.protocol}//${window.location.hostname}:3000/d/monitor-node-process/`);
    expect(href).toContain('var-job=10.0.0.11');
    expect(href).toContain('var-process=G2H');
    expect(href).toContain('from=now-7d&to=now');
    expect(href).toContain('viewPanel=panel-21');
    expect(links[0].text()).toBe('查看内存');

    const href2 = links[1].attributes('href') || '';
    expect(href2).toContain('var-process=G2H-2');
    expect(href2).toContain('viewPanel=panel-23');
    expect(links[1].text()).toBe('查看句柄');

    const normalRow = w.findAll('.lk-inst-row')[2];
    expect(normalRow.find('.lk-grafana-link').exists()).toBe(false);
    expect(normalRow.find('.lk-col-chart').text()).toBe('-');

    const withWindow = mountModal({ fromTs: '1700000000000', toTs: '1700086400000', days: 3 });
    const wh = withWindow.find('.lk-grafana-link').attributes('href') || '';
    expect(wh).toContain('from=1700000000000&to=1700086400000');
    expect(wh).not.toContain('now-3d');
  });

  it('空实例列表显示空态且不渲染表头', () => {
    const w = mountModal({ rows: [] });
    expect(w.find('#leak-instances-modal').text()).toContain('暂无实例数据');
    expect(w.find('.lk-inst-head').exists()).toBe(false);
    expect(w.findAll('.lk-inst-row')).toHaveLength(0);
  });

  it('show 为 false 时不渲染弹窗内容，切换后显示/隐藏', async () => {
    const w = mountModal({ show: false });
    expect(w.find('#leak-instances-modal').exists()).toBe(false);
    await w.setProps({ show: true });
    expect(w.find('#leak-instances-modal').exists()).toBe(true);
    await w.setProps({ show: false });
    expect(w.find('#leak-instances-modal').exists()).toBe(false);
  });
});

describe('LeakInstancesModal · 事件', () => {
  it('点击标注按钮触发 annotate 事件并携带已有原因与 TD 号', async () => {
    const w = mountModal();
    const buttons = w.findAll('.lk-annotate-btn');
    expect(buttons).toHaveLength(3);
    expect(buttons[0].text()).toBe('编辑标注');
    expect(buttons[1].text()).toBe('标注为已知');
    await buttons[0].trigger('click');
    await buttons[1].trigger('click');
    expect(w.emitted('annotate')).toEqual([
      ['G2H', '已知原因', 'TD-1'],
      ['G2H-2', '', ''],
    ]);
  });

  it('点击 Issue 按钮触发 issue 事件并携带实例参数与 Grafana 地址', async () => {
    const w = mountModal({ product: 'acg', days: 3, fromTs: '1700000000000', toTs: '1700086400000' });
    const issueButtons = w.findAll('.lk-issue-btn');
    expect(issueButtons).toHaveLength(2);
    expect(w.findAll('.lk-inst-row')[2].find('.lk-issue-btn').exists()).toBe(false);

    await issueButtons[0].trigger('click');
    const emitted = w.emitted('issue') as unknown[][];
    expect(emitted).toHaveLength(1);
    const payload = emitted[0][0] as LeakIssuePayload;
    expect(payload).toEqual({
      clusterIp: '10.0.0.1',
      nodeIp: '10.0.0.11',
      days: 3,
      process: 'G2H',
      type: 'memory',
      rValue: 0.95,
      analysis: '增长明显',
      grafanaUrl: expect.stringContaining(
        'from=1700000000000&to=1700086400000',
      ),
      product: 'acg',
      fromTs: '1700000000000',
      toTs: '1700086400000',
    });
    expect(payload.grafanaUrl).toContain('viewPanel=panel-21');
  });
});
