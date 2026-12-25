/**
 * 权限审批记录弹窗：请求必须带上当前工作区的 workspace_agent_id，
 * 否则非预置工作区的会话会查到预置工作区的审批记录。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({ getSessionPermissions: vi.fn() }));
vi.mock('../../api/aiAssistant', () => api);

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NModal: defineComponent({
      name: 'NModal',
      props: { show: Boolean },
      setup(_, { slots }) {
        return () => h('div', { class: 'n-modal-stub' }, [
          slots.header?.(),
          slots.default?.(),
          slots.footer?.(),
        ]);
      },
    }),
    NDataTable: defineComponent({
      name: 'NDataTable',
      props: {
        data: { type: Array, default: () => [] },
        columns: { type: Array, default: () => [] },
      },
      setup(props) {
        return () => h(
          'div',
          { class: 'n-data-table-stub' },
          (props.data as Record<string, unknown>[]).map((row) => h('div', { class: 'perm-row' }, [
            h('span', String(row.tool || '')),
            h('span', String(row.command || '')),
          ])),
        );
      },
    }),
  };
});

import PermissionRecordsModal from './PermissionRecordsModal.vue';

describe('权限审批记录弹窗', () => {
  beforeEach(() => {
    api.getSessionPermissions.mockReset();
  });

  it('打开时按会话 id 与当前工作区 id 查询并展示记录与提示', async () => {
    api.getSessionPermissions.mockResolvedValue({
      permissions: [{
        permission_id: 'p1',
        tool: 'shell',
        command: 'ls -la',
        decision: 'once',
        source: 'manual',
        asked_at: 1700000000000,
      }],
    });
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await flushPromises();
    expect(api.getSessionPermissions).toHaveBeenCalledWith('cid-1', '6');
    expect(w.text()).toContain('shell');
    expect(w.text()).toContain('ls -la');
    expect(w.find('#perm-records-hint').text()).toContain('共 1 条');
    w.unmount();
  });

  it('没有选择会话时不发起查询', async () => {
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: null, workspaceAgentId: '6' },
    });
    await flushPromises();
    expect(api.getSessionPermissions).not.toHaveBeenCalled();
    w.unmount();
  });

  it('切换工作区后重新打开会带新的 workspace_agent_id 查询', async () => {
    api.getSessionPermissions.mockResolvedValue({ permissions: [] });
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await flushPromises();
    await w.setProps({ show: false, workspaceAgentId: '9' });
    await w.setProps({ show: true });
    await flushPromises();
    expect(api.getSessionPermissions).toHaveBeenLastCalledWith('cid-1', '9');
    w.unmount();
  });

  it('接口失败显示加载失败提示', async () => {
    api.getSessionPermissions.mockRejectedValue(new Error('无权限'));
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await flushPromises();
    expect(w.text()).toContain('加载失败：无权限');
    w.unmount();
  });
});
