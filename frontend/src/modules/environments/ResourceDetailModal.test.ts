import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ResourceDetailModal from './ResourceDetailModal.vue';
import { fetchResourcePoolList } from '../../api/environments';
import type { ResourcePoolRecord } from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return { ...actual, fetchResourcePoolList: vi.fn() };
});

const fetchListMock = vi.mocked(fetchResourcePoolList);
let showToast: ReturnType<typeof vi.fn>;

const CLUSTER_RESOURCE: Record<string, unknown> = {
  _id: 'rp-cluster-1',
  category: 'CLUSTER',
  cluster_ip: '10.0.0.1',
  descriptor: {
    category: 'CLUSTER',
    cluster_ip: '10.0.0.1',
    nodes: ['node-uuid-a', 'node-uuid-b'],
  },
};

const DOC_RECORD: ResourcePoolRecord = {
  _id: 'rp-cluster-1',
  status: 'idle',
  descriptor: { version: 'V1' },
};

function mountModal(resource: Record<string, unknown> | null, open = true) {
  return mount(ResourceDetailModal, { props: { open, resource }, attachTo: document.body });
}

function isNodeQuery(filter: Record<string, unknown>): boolean {
  const idFilter = filter._id;
  return !!idFilter && typeof idFilter === 'object' && '$in' in idFilter;
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  showToast = vi.fn();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;
  fetchListMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  delete (window as unknown as { showToast?: unknown }).showToast;
  delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  delete (document as unknown as { execCommand?: unknown }).execCommand;
});

describe('ResourceDetailModal', () => {
  it('打开时按 _id 加载原始文档并与传入对象一起展示概览、Mongo 链接与关联节点', async () => {
    fetchListMock.mockImplementation(async (filter) => {
      if (isNodeQuery(filter)) {
        return {
          success: true,
          data: [
            { _id: 'node-uuid-a', status: 'using', descriptor: { cluster_ip: '10.0.0.2' } },
            { _id: 'node-uuid-b', status: 'idle', descriptor: { ip: '10.0.0.3' } },
          ],
        };
      }
      return { success: true, data: [DOC_RECORD] };
    });
    const wrapper = mountModal(CLUSTER_RESOURCE);
    await flushPromises();

    expect(fetchListMock).toHaveBeenCalledTimes(2);
    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'rp-cluster-1' });
    expect(fetchListMock).toHaveBeenCalledWith({ _id: { $in: ['node-uuid-a', 'node-uuid-b'] } });

    expect(wrapper.find('.env-dialog-title').text()).toBe('资源详情');
    const grid = wrapper.find('.rp-detail-grid');
    expect(grid.text()).toContain('资源 ID');
    expect(grid.text()).toContain('rp-cluster-1');
    expect(grid.text()).toContain('集群 IP');
    expect(grid.text()).toContain('10.0.0.1');
    expect(wrapper.find('.rp-chip').text()).toBe('CLUSTER');

    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('"version": "V1"');
    expect(json).toContain('"status": "idle"');
    expect(json).not.toContain('// 未在 CRH 资源池中查到');

    const link = wrapper.find('.rp-mongo-link');
    const expectedUrl = `http://198.51.100.60:27018/db/resource_controller_ruby/resource/${encodeURIComponent('"rp-cluster-1"')}`;
    expect(link.attributes('href')).toBe(expectedUrl);
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');
    expect(link.text()).toContain('↗ 在 Mongo 后台编辑');

    expect(wrapper.find('.rp-nodes .rp-section-title').text()).toContain('🔗 关联节点资源（2）');
    const rows = wrapper.findAll('.rp-node-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.rp-node-mark').text()).toBe('✓ 1');
    expect(rows[0].find('.rp-node-uuid').text()).toBe('node-uuid-a');
    expect(rows[0].find('.rp-node-ip-value').text()).toBe('10.0.0.2');
    expect(rows[0].find('.rp-node-status').text()).toBe('使用中');
    expect(rows[0].find('.rp-status-using').exists()).toBe(true);
    expect(rows[1].find('.rp-node-mark').text()).toBe('✓ 2');
    expect(rows[1].find('.rp-node-uuid').text()).toBe('node-uuid-b');
    expect(rows[1].find('.rp-node-ip-value').text()).toBe('10.0.0.3');
    expect(rows[1].find('.rp-node-status').text()).toBe('空闲');
    expect(rows[1].find('.rp-status-idle').exists()).toBe(true);

    wrapper.unmount();
  });

  it('无 _id 时不请求接口，展示未注册提示与传入对象 JSON，且隐藏 Mongo 链接与节点区', async () => {
    const resource: Record<string, unknown> = {
      category: 'SCP',
      host: '10.9.9.9',
      descriptor: { category: 'SCP', ip: '10.9.9.9' },
    };
    const wrapper = mountModal(resource);
    await flushPromises();

    expect(fetchListMock).not.toHaveBeenCalled();
    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('// 当前资源未注册到 CRH，无原始文档可拉取');
    expect(json).toContain('"category": "SCP"');
    expect(json).toContain('"ip": "10.9.9.9"');
    expect(wrapper.find('.rp-detail-grid').text()).toContain('-');
    expect(wrapper.find('.rp-detail-grid').text()).toContain('10.9.9.9');
    expect(wrapper.find('.rp-chip').text()).toBe('SCP');
    expect(wrapper.find('.rp-mongo-link').exists()).toBe(false);
    expect(wrapper.find('.rp-nodes').exists()).toBe(false);

    wrapper.unmount();
  });

  it('_id 为 Mongo 扩展 JSON {$oid} 时解析为字符串 id 发起查询', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const wrapper = mountModal({ _id: { $oid: 'oid-123' }, descriptor: {} });
    await flushPromises();

    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'oid-123' });
    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('// 未在 CRH 资源池中查到 _id=oid-123 的原始文档');
    expect(json).toContain('// 传入对象：');

    wrapper.unmount();
  });

  it('仅 remote_id 时按 CLUSTER 处理并展示 Mongo 链接', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [DOC_RECORD] });
    const wrapper = mountModal({ remote_id: 'remote-9', descriptor: {} });
    await flushPromises();

    expect(fetchListMock).toHaveBeenCalledTimes(1);
    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'remote-9' });
    expect(wrapper.find('.rp-chip').text()).toBe('CLUSTER');
    expect(wrapper.find('.rp-mongo-link').exists()).toBe(true);
    expect(wrapper.find('.rp-nodes').exists()).toBe(false);

    wrapper.unmount();
  });

  it('按 _id 未查到原始文档时展示提示与传入对象', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const wrapper = mountModal({ _id: 'rp-missing', descriptor: {} });
    await flushPromises();

    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'rp-missing' });
    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('// 未在 CRH 资源池中查到 _id=rp-missing 的原始文档');
    expect(json).toContain('// 传入对象：');
    expect(json).toContain('"rp-missing"');

    wrapper.unmount();
  });

  it('拉取原始文档失败时不崩溃并展示失败提示与传入对象', async () => {
    fetchListMock.mockRejectedValue(new Error('网络异常'));
    const wrapper = mountModal({ _id: 'rp-err', descriptor: {} });
    await flushPromises();

    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('// 拉取原始文档失败：网络异常');
    expect(json).toContain('// 传入对象：');
    expect(json).toContain('"rp-err"');
    expect(wrapper.find('.rp-section').exists()).toBe(true);

    wrapper.unmount();
  });

  it('关联节点缺失时展示 ❌ 行与不存在提示，非数组 nodes 不发起节点查询', async () => {
    fetchListMock.mockImplementation(async (filter) => {
      if (isNodeQuery(filter)) {
        return {
          success: true,
          data: [{ _id: 'node-uuid-a', status: 'busy', descriptor: { ip: '10.0.0.10' } }],
        };
      }
      return { success: true, data: [DOC_RECORD] };
    });
    const wrapper = mountModal({
      _id: 'rp-cluster-1',
      category: 'CLUSTER',
      cluster_ip: '10.0.0.1',
      descriptor: { nodes: ['node-uuid-a', 'node-gone'] },
    });
    await flushPromises();

    const rows = wrapper.findAll('.rp-node-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.rp-node-mark').text()).toBe('✓ 1');
    expect(rows[0].find('.rp-node-ip-value').text()).toBe('10.0.0.10');
    expect(rows[0].find('.rp-node-status').text()).toBe('busy');
    expect(rows[0].find('.rp-status-other').exists()).toBe(true);

    expect(rows[1].classes()).toContain('rp-node-bad');
    expect(rows[1].find('.rp-node-mark').text()).toBe('❌ 2');
    expect(rows[1].find('.rp-node-uuid').text()).toBe('node-gone');
    expect(rows[1].find('.rp-node-ip-value').text()).toBe('未知');
    expect(rows[1].find('.rp-node-missing').text()).toBe(
      '此节点 UUID 在资源池中不存在（NODE 资源未注册或已被删除）',
    );
    expect(rows[1].find('.rp-status-bad').text()).toBe('悬空');

    wrapper.unmount();

    // nodes 非数组：不发起节点查询，也不渲染节点区
    fetchListMock.mockReset();
    fetchListMock.mockResolvedValue({ success: true, data: [DOC_RECORD] });
    const wrapper2 = mountModal({
      _id: 'rp-cluster-1',
      category: 'CLUSTER',
      descriptor: { nodes: 'not-an-array' },
    });
    await flushPromises();
    expect(fetchListMock).toHaveBeenCalledTimes(1);
    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'rp-cluster-1' });
    expect(wrapper2.find('.rp-nodes').exists()).toBe(false);
    wrapper2.unmount();
  });

  it('关联节点查询失败时展示错误文案', async () => {
    fetchListMock.mockImplementation(async (filter) => {
      if (isNodeQuery(filter)) throw new Error('节点接口超时');
      return { success: true, data: [DOC_RECORD] };
    });
    const wrapper = mountModal(CLUSTER_RESOURCE);
    await flushPromises();

    expect(wrapper.find('.rp-nodes .rp-error').text()).toBe('节点资源查询失败: 节点接口超时');
    expect(wrapper.findAll('.rp-node-row')).toHaveLength(0);

    wrapper.unmount();
  });

  it('复制 JSON 走 clipboard 并 toast 已复制 JSON 到剪贴板', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const wrapper = mountModal({ _id: 'rp-copy', descriptor: {} });
    await flushPromises();

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制'));
    expect(copyBtn).toBeTruthy();
    await copyBtn!.trigger('click');
    await flushPromises();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('"rp-copy"');
    expect(showToast).toHaveBeenCalledWith('已复制 JSON 到剪贴板', 'success');

    wrapper.unmount();
  });

  it('clipboard 不可用时降级 execCommand，成功 toast 已复制并清理临时 textarea', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const exec = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    const wrapper = mountModal({ _id: 'rp-fallback', descriptor: {} });
    await flushPromises();

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制'));
    await copyBtn!.trigger('click');
    await flushPromises();

    expect(exec).toHaveBeenCalledWith('copy');
    expect(showToast).toHaveBeenCalledWith('已复制', 'success');
    expect(document.querySelectorAll('textarea')).toHaveLength(0);

    wrapper.unmount();
  });

  it('降级 execCommand 返回 false 时提示手动复制', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const exec = vi.fn().mockReturnValue(false);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    const wrapper = mountModal({ _id: 'rp-fallback-fail', descriptor: {} });
    await flushPromises();

    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制'));
    await copyBtn!.trigger('click');
    await flushPromises();

    expect(exec).toHaveBeenCalledWith('copy');
    expect(showToast).toHaveBeenCalledWith('复制失败，请手动选择后复制', 'error');

    wrapper.unmount();
  });

  it('关闭状态下不加载，open 置为 true 时加载，关闭按钮 emit close', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [DOC_RECORD] });
    const wrapper = mountModal({ _id: 'rp-lazy', descriptor: {} }, false);
    await flushPromises();
    expect(fetchListMock).not.toHaveBeenCalled();

    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(fetchListMock).toHaveBeenCalledWith({ _id: 'rp-lazy' });

    await wrapper.find('.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toBeTruthy();

    wrapper.unmount();
  });

  it('完整 JSON 对 password / ssh_password / 嵌套 token 脱敏并给出提示', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [
        {
          _id: 'rp-mask',
          status: 'idle',
          descriptor: { password: 'p@ss-1', ssh_password: 'ssh-p@ss-1', nested: { token: 'tok-123' } },
        },
      ],
    });
    const wrapper = mountModal({ _id: 'rp-mask', descriptor: {} });
    await flushPromises();
    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('"password": "***"');
    expect(json).toContain('"ssh_password": "***"');
    expect(json).toContain('"token": "***"');
    expect(json).not.toContain('p@ss-1');
    expect(json).not.toContain('ssh-p@ss-1');
    expect(json).not.toContain('tok-123');
    expect(wrapper.text()).toContain('敏感字段（password / ssh_password / token 等）已脱敏显示');
    wrapper.unmount();
  });

  it('未注册资源与复制的 JSON 同样脱敏', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const wrapper = mountModal({
      category: 'SCP',
      descriptor: { ip: '10.9.9.9', password: 'raw-secret' },
    });
    await flushPromises();
    const json = wrapper.find('[data-testid="rp-json"]').text();
    expect(json).toContain('"password": "***"');
    expect(json).not.toContain('raw-secret');
    const copyBtn = wrapper.findAll('button').find((b) => b.text().includes('复制'));
    await copyBtn!.trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('"password": "***"');
    expect(copied).not.toContain('raw-secret');
    wrapper.unmount();
  });
});
