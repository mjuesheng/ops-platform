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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

  it('竞态：重开弹窗后旧请求晚到不覆盖新会话记录，loading 以最新请求为准', async () => {
    const first = deferred<{ permissions: Record<string, unknown>[] }>();
    const second = deferred<{ permissions: Record<string, unknown>[] }>();
    api.getSessionPermissions
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await w.setProps({ show: false });
    await w.setProps({ show: true, cid: 'cid-2' });
    second.resolve({
      permissions: [{ permission_id: 'p2', tool: 'edit', command: 'cat b', decision: 'always', source: 'manual', asked_at: 2 }],
    });
    await flushPromises();
    expect(w.text()).toContain('cat b');
    first.resolve({
      permissions: [{ permission_id: 'p1', tool: 'shell', command: 'ls old', decision: 'once', source: 'manual', asked_at: 1 }],
    });
    await flushPromises();
    expect(w.text()).toContain('cat b');
    expect(w.text()).not.toContain('ls old');
    expect(w.find('#perm-records-hint').text()).toContain('共 1 条');
    expect(w.text()).not.toContain('加载中');
    w.unmount();
  });

  it('竞态：新请求已返回时旧请求失败不写错误提示', async () => {
    const first = deferred<{ permissions: Record<string, unknown>[] }>();
    api.getSessionPermissions
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({
        permissions: [{ permission_id: 'p2', tool: 'edit', command: 'cat b', decision: 'once', source: 'manual', asked_at: 2 }],
      });
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await w.setProps({ show: false });
    await w.setProps({ show: true, cid: 'cid-2' });
    await flushPromises();
    first.reject(new Error('旧请求失败'));
    await flushPromises();
    expect(w.text()).toContain('cat b');
    expect(w.text()).not.toContain('加载失败');
    expect(w.text()).not.toContain('加载中');
    w.unmount();
  });

  it('show 为 true 时切换 cid 会重新查询并丢弃旧响应', async () => {
    const first = deferred<{ permissions: Record<string, unknown>[] }>();
    api.getSessionPermissions
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({
        permissions: [{ permission_id: 'p2', tool: 'edit', command: 'cat new', decision: 'reject', source: 'auto', asked_at: 2 }],
      });
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await w.setProps({ cid: 'cid-2' });
    expect(api.getSessionPermissions).toHaveBeenLastCalledWith('cid-2', '6');
    await flushPromises();
    expect(w.text()).toContain('cat new');
    first.resolve({
      permissions: [{ permission_id: 'p1', tool: 'shell', command: 'ls old', decision: 'once', source: 'manual', asked_at: 1 }],
    });
    await flushPromises();
    expect(w.text()).toContain('cat new');
    expect(w.text()).not.toContain('ls old');
    expect(w.text()).not.toContain('加载中');
    w.unmount();
  });

  it('关闭弹窗使在途请求失效，迟到结果不写入', async () => {
    const pending = deferred<{ permissions: Record<string, unknown>[] }>();
    api.getSessionPermissions.mockImplementationOnce(() => pending.promise);
    const w = mount(PermissionRecordsModal, {
      props: { show: true, cid: 'cid-1', workspaceAgentId: '6' },
    });
    await w.setProps({ show: false });
    pending.resolve({
      permissions: [{ permission_id: 'p1', tool: 'shell', command: 'ls late', decision: 'once', source: 'manual', asked_at: 1 }],
    });
    await flushPromises();
    expect(w.text()).not.toContain('ls late');
    expect(w.find('#perm-records-hint').text()).toBe('');
    w.unmount();
  });
});
