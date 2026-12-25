import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ResourceRelationsModal from './ResourceRelationsModal.vue';
import { deleteResourcePool } from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return {
    ...actual,
    deleteResourcePool: vi.fn(),
  };
});

const deleteMock = vi.mocked(deleteResourcePool);

interface ModalProps {
  open: boolean;
  resourceId: string;
}

function mountModal(overrides: Partial<ModalProps> = {}) {
  const props: ModalProps = { open: true, resourceId: 'rp-cluster-1', ...overrides };
  return mount(ResourceRelationsModal, { props, attachTo: document.body });
}

function sectionItems(wrapper: VueWrapper, sectionIndex: number) {
  return wrapper.findAll('.rp-rel-section')[sectionIndex].findAll('.rp-rel-item');
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  deleteMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('ResourceRelationsModal', () => {
  it('打开时 dry run 查询并渲染集群、关联 NODE 与 STORAGE', async () => {
    deleteMock.mockResolvedValue({
      cluster: { cluster_ip: '10.0.0.1', version: 'V1.0' },
      nodes: [{ descriptor: { cluster_ip: '10.0.0.2' }, status: 'using' }, { _id: 'node-uuid-3' }],
      storages: [
        { name: 'storage-a', _id: 's-1' },
        { _id: 's-2' },
        null as unknown as Record<string, unknown>,
      ],
    });
    const wrapper = mountModal({ resourceId: 'rp-cluster-1' });
    expect(wrapper.find('.env-dialog-title').text()).toBe('关联资源');
    await flushPromises();

    expect(deleteMock).toHaveBeenCalledWith('rp-cluster-1', true);
    expect(wrapper.find('.rp-rel-cluster').text()).toContain('集群：10.0.0.1');
    expect(wrapper.find('.rp-rel-cluster').text()).toContain('版本 V1.0');

    const titles = wrapper.findAll('.rp-rel-title').map((t) => t.text());
    expect(titles).toEqual(['关联 NODE (2)：', '关联 STORAGE (2)：']);

    const nodeItems = sectionItems(wrapper, 0);
    expect(nodeItems).toHaveLength(2);
    expect(nodeItems[0].find('.rp-mono').text()).toBe('10.0.0.2');
    expect(nodeItems[0].find('.rp-rel-status').text()).toBe('using');
    expect(nodeItems[1].text()).toBe('node-uuid-3');

    const storageItems = sectionItems(wrapper, 1);
    expect(storageItems).toHaveLength(2);
    expect(storageItems[0].text()).toBe('storage-a (s-1)');
    expect(storageItems[1].text()).toBe('s-2 (s-2)');

    wrapper.unmount();
  });

  it('无 cluster 时提示资源不存在或已被删除', async () => {
    deleteMock.mockResolvedValue({ nodes: [], storages: [] });
    const wrapper = mountModal();
    await flushPromises();

    expect(deleteMock).toHaveBeenCalledWith('rp-cluster-1', true);
    expect(wrapper.find('.rp-rel-state').text()).toBe('资源不存在或已被删除');
    expect(wrapper.find('.rp-rel-cluster').exists()).toBe(false);
    expect(wrapper.find('.rp-rel-error').exists()).toBe(false);

    wrapper.unmount();
  });

  it('非 CLUSTER 资源展示类别说明，不误报资源不存在', async () => {
    deleteMock.mockResolvedValue({
      resource: { _id: 'rp-scp-1', category: 'SCP' },
      nodes: [],
      storages: [],
    });
    const wrapper = mountModal({ resourceId: 'rp-scp-1' });
    await flushPromises();

    expect(wrapper.find('.rp-rel-state').text()).toBe(
      '该资源（SCP）暂不支持展示集群/节点/存储关联',
    );
    expect(wrapper.text()).not.toContain('资源不存在或已被删除');
    expect(wrapper.find('.rp-rel-cluster').exists()).toBe(false);

    wrapper.unmount();
  });

  it('resource 无 category 时显示未知类别', async () => {
    deleteMock.mockResolvedValue({ resource: { _id: 'rp-acg-1' }, nodes: [], storages: [] });
    const wrapper = mountModal({ resourceId: 'rp-acg-1' });
    await flushPromises();

    expect(wrapper.find('.rp-rel-state').text()).toBe(
      '该资源（未知类别）暂不支持展示集群/节点/存储关联',
    );

    wrapper.unmount();
  });

  it('查询失败时展示 加载失败: <原因>', async () => {
    deleteMock.mockRejectedValue(new Error('网络错误'));
    const wrapper = mountModal();
    await flushPromises();

    const error = wrapper.find('.rp-rel-error');
    expect(error.exists()).toBe(true);
    expect(error.text()).toBe('加载失败: 网络错误');
    expect(wrapper.find('.rp-rel-cluster').exists()).toBe(false);

    wrapper.unmount();
  });

  it('集群信息走 host 兜底、版本缺失显示 -，空关联显示无', async () => {
    deleteMock.mockResolvedValue({
      cluster: { host: '10.9.9.9' },
      nodes: [],
      storages: [],
    });
    const wrapper = mountModal();
    await flushPromises();

    const cluster = wrapper.find('.rp-rel-cluster').text();
    expect(cluster).toContain('集群：10.9.9.9');
    expect(cluster).toContain('版本 -');

    const titles = wrapper.findAll('.rp-rel-title').map((t) => t.text());
    expect(titles).toEqual(['关联 NODE (0)：', '关联 STORAGE (0)：']);
    expect(wrapper.findAll('.rp-rel-empty').map((e) => e.text())).toEqual(['无', '无']);

    wrapper.unmount();
  });

  it('点击关闭按钮 emit close；open=false 时不发起请求', async () => {
    deleteMock.mockResolvedValue({ cluster: { cluster_ip: '10.0.0.1' }, nodes: [], storages: [] });
    const wrapper = mountModal({ open: false });
    await flushPromises();
    expect(deleteMock).not.toHaveBeenCalled();

    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith('rp-cluster-1', true);

    const closeButton = wrapper.findAll('button').find((b) => b.text().trim() === '关闭');
    expect(closeButton).toBeTruthy();
    await closeButton!.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);

    wrapper.unmount();
  });
});
