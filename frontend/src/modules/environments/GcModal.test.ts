import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import GcModal from './GcModal.vue';
import { gcProgressStates, stopAllGcPolling } from './gcTasks';
import { envOpsTasks } from './envOps';
import type { EnvOpsTask } from './envOps';
import { fetchGcList, fetchGcStatus, startGcScan } from '../../api/environments';
import type { GcStorageItem } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  fetchGcList: vi.fn(),
  startGcScan: vi.fn(),
  fetchGcStatus: vi.fn(),
}));

const fetchGcListMock = vi.mocked(fetchGcList);
const startGcScanMock = vi.mocked(startGcScan);
const fetchGcStatusMock = vi.mocked(fetchGcStatus);

const CLUSTER_IP = '10.0.0.1';
const STORAGES: GcStorageItem[] = [
  { id: 's1', name: '存储A', type: 'volume' },
  { id: 's2', name: '存储B', type: 'storage' },
];

interface ModalProps {
  open: boolean;
  clusterIp: string;
  initialProgress?: { taskId: string; items?: unknown[] } | null;
}

function mountModal(overrides: Partial<ModalProps> = {}) {
  const props: ModalProps = { open: true, clusterIp: CLUSTER_IP, ...overrides };
  return mount(GcModal, { props });
}

function storedTasks(): EnvOpsTask[] {
  return JSON.parse(localStorage.getItem('env_ops_tasks_v1') || '[]') as EnvOpsTask[];
}

function runningTask(taskId: string, items: unknown[]): EnvOpsTask {
  return {
    id: 'op-seed',
    kind: 'gc',
    label: '存储垃圾处理',
    product: 'hci',
    target: CLUSTER_IP,
    status: 'running',
    message: '已下发，等待执行',
    done: 0,
    total: items.length,
    taskId,
    items,
    startedAt: Date.now() - 1000,
    finishedAt: null,
  };
}

let showToast: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  showToast = vi.fn();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;
  fetchGcListMock.mockReset();
  startGcScanMock.mockReset();
  fetchGcStatusMock.mockReset();
  envOpsTasks.value = [];
  localStorage.clear();
});

afterEach(() => {
  stopAllGcPolling(true);
  vi.useRealTimers();
  document.body.innerHTML = '';
  envOpsTasks.value = [];
  localStorage.clear();
  delete (window as unknown as { showToast?: unknown }).showToast;
  vi.restoreAllMocks();
});

describe('GcModal', () => {
  it('打开时加载存储列表、展示旧字段并默认全选', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    const wrapper = mountModal();
    await flushPromises();

    expect(fetchGcListMock).toHaveBeenCalledWith(CLUSTER_IP);
    expect(wrapper.find('.env-dialog-title').text()).toBe('存储垃圾处理');
    expect(wrapper.text()).toContain('选择要处理的存储（默认全部）');
    const rows = wrapper.findAll('#gc-storage-list .gc-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('存储A');
    expect(rows[0].text()).toContain('虚拟卷');
    expect(rows[1].text()).toContain('存储B');
    expect(rows[1].text()).toContain('存储');
    expect(wrapper.find('.gc-select-all').text()).toContain('全选（2/2）');
    expect(rows[0].classes()).toContain('n-checkbox--checked');
    expect(wrapper.find('#gc-start-btn').attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('列表接口返回 code!==0 时 toast 并显示错误、禁用扫描', async () => {
    fetchGcListMock.mockResolvedValue({ code: 1, msg: '集群不可达' });
    const wrapper = mountModal();
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('获取存储列表失败: 集群不可达', 'error');
    expect(wrapper.find('#gc-list-error').text()).toContain('获取存储列表失败: 集群不可达');
    expect(wrapper.find('#gc-start-btn').attributes('disabled')).toBeDefined();

    wrapper.unmount();
  });

  it('列表请求抛错时 toast 并显示错误', async () => {
    fetchGcListMock.mockRejectedValue(new Error('网络错误'));
    const wrapper = mountModal();
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('获取存储列表失败: 网络错误', 'error');
    expect(wrapper.find('#gc-list-error').text()).toContain('获取存储列表失败: 网络错误');

    wrapper.unmount();
  });

  it('空存储列表时 toast warn 并显示空态', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: [] });
    const wrapper = mountModal();
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('该集群没有可用存储', 'warn');
    expect(wrapper.text()).toContain('该集群没有可用存储');
    expect(wrapper.find('#gc-start-btn').attributes('disabled')).toBeDefined();

    wrapper.unmount();
  });

  it('全选与单项选择联动，开始扫描只携带选中项', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    startGcScanMock.mockResolvedValue({ code: 0, data: { taskId: 't1' } });
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    const wrapper = mountModal();
    await flushPromises();

    const allBox = wrapper.find('.gc-select-all .n-checkbox');
    const rowBoxes = wrapper.findAll('#gc-storage-list .gc-row');
    expect(allBox.attributes('aria-checked')).toBe('true');

    // 取消第一个存储 → 部分选中
    await rowBoxes[0].trigger('click');
    expect(wrapper.find('.gc-select-all').text()).toContain('全选（1/2）');
    expect(allBox.attributes('aria-checked')).toBe('mixed');
    expect(allBox.classes()).toContain('n-checkbox--indeterminate');

    // 部分选中时点全选 → 全部选中
    await allBox.trigger('click');
    expect(wrapper.find('.gc-select-all').text()).toContain('全选（2/2）');

    // 再点全选 → 全部取消，扫描不可用
    await allBox.trigger('click');
    expect(wrapper.find('.gc-select-all').text()).toContain('全选（0/2）');
    expect(wrapper.find('#gc-start-btn').attributes('disabled')).toBeDefined();

    // 全部选中后只取消第一个 → 仅 s2
    await allBox.trigger('click');
    await wrapper.findAll('#gc-storage-list .gc-row')[0].trigger('click');
    expect(wrapper.find('.gc-select-all').text()).toContain('全选（1/2）');

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();

    expect(startGcScanMock).toHaveBeenCalledTimes(1);
    expect(startGcScanMock).toHaveBeenCalledWith(CLUSTER_IP, ['s2']);

    const stored = storedTasks();
    expect(stored[0].kind).toBe('gc');
    expect(stored[0].target).toBe(CLUSTER_IP);
    expect(stored[0].taskId).toBe('t1');
    expect(stored[0].total).toBe(1);
    expect(stored[0].items).toEqual([{ id: 's2', name: '存储B' }]);
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t1');

    wrapper.unmount();
  });

  it('开始扫描失败时 toast 且停留在选择阶段', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    startGcScanMock.mockResolvedValue({ code: 1, msg: '参数错误' });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('启动失败: 参数错误', 'error');
    expect(wrapper.find('#gc-start-btn').exists()).toBe(true);
    expect(fetchGcStatusMock).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('轮询更新进度，完成时同步 envOps 任务并停止轮询', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    startGcScanMock.mockResolvedValue({ code: 0, data: { taskId: 't1' } });
    fetchGcStatusMock
      .mockResolvedValueOnce({
        code: 0,
        data: {
          done: false,
          total: 2,
          items: [
            { id: 's1', name: '存储A', step: 'scanning' },
            { id: 's2', name: '存储B', step: 'pending' },
          ],
        },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: {
          done: true,
          total: 2,
          items: [
            { id: 's1', name: '存储A', step: 'done', cleaned: 3, freedMB: 120 },
            { id: 's2', name: '存储B', step: 'done', cleaned: 0 },
          ],
        },
      });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();

    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t1');
    let rows = wrapper.findAll('.gc-progress-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('存储A');
    expect(rows[0].text()).toContain('扫描中');
    expect(rows[1].text()).toContain('存储B');
    expect(rows[1].text()).toContain('待处理');
    expect(wrapper.find('.gc-progress-count').text()).toContain('已处理 0/2 · 0%');
    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].status).toBe('running');
    expect(envOpsTasks.value[0].message).toBe('已处理 0/2');
    expect(envOpsTasks.value[0].done).toBe(0);

    // 2 秒后第二次轮询返回 done
    vi.advanceTimersByTime(2000);
    await flushPromises();

    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);
    rows = wrapper.findAll('.gc-progress-row');
    expect(rows[0].text()).toContain('完成');
    expect(rows[0].text()).toContain('清理 3 个文件');
    expect(rows[0].text()).toContain('释放 120 MB');
    expect(rows[1].text()).toContain('完成');
    expect(wrapper.find('.gc-progress-count').text()).toContain('已处理 2/2 · 100%');
    expect(wrapper.find('#gc-summary').text()).toBe(
      '完成：共处理 2 个存储，清理 3 个文件，释放 120 MB',
    );
    expect(wrapper.find('#gc-summary').classes()).toContain('gc-summary--ok');

    const task = envOpsTasks.value[0];
    expect(task.status).toBe('success');
    expect(task.message).toBe('清理 3 个文件，释放 120 MB');
    expect(task.done).toBe(2);
    expect(task.total).toBe(2);
    expect(storedTasks()[0].status).toBe('success');
    expect(showToast).toHaveBeenCalledWith(
      '存储垃圾处理完成：清理 3 个文件，释放 120 MB',
      'success',
    );

    // 完成后不再轮询
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(2);

    wrapper.unmount();
  });

  it('项级失败时汇总显示失败数量并标记任务失败', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    startGcScanMock.mockResolvedValue({ code: 0, data: { taskId: 't1' } });
    fetchGcStatusMock.mockResolvedValue({
      code: 0,
      data: {
        done: true,
        total: 2,
        items: [
          { id: 's1', name: '存储A', step: 'done', cleaned: 1, freedMB: 5 },
          { id: 's2', name: '存储B', step: 'error', error: '权限不足' },
        ],
      },
    });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();

    const rows = wrapper.findAll('.gc-progress-row');
    expect(rows[1].text()).toContain('失败');
    expect(rows[1].text()).toContain('错误：权限不足');
    expect(wrapper.find('#gc-summary').text()).toBe('完成：共处理 2 个存储，1 个存储处理失败');
    expect(wrapper.find('#gc-summary').classes()).toContain('gc-summary--error');
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('完成，1 个存储处理失败');
    expect(showToast).toHaveBeenCalledWith('存储垃圾处理失败：完成，1 个存储处理失败', 'error');

    wrapper.unmount();
  });

  it('轮询返回 code!==0 时停止轮询并 toast 错误', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 1, msg: '任务不存在' });
    envOpsTasks.value = [runningTask('t1', [{ id: 's1', name: '存储A', step: 'scanning' }])];
    const wrapper = mountModal({
      initialProgress: { taskId: 't1', items: [{ id: 's1', name: '存储A', step: 'scanning' }] },
    });
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('任务不存在', 'error');
    expect(wrapper.find('#gc-summary').text()).toBe('GC 任务状态获取失败：任务不存在');
    expect(wrapper.find('#gc-summary').classes()).toContain('gc-summary--error');
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  it('点击后台挂起后 emit close 但后台轮询继续并保留进度', async () => {
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    envOpsTasks.value = [runningTask('t1', [])];
    const wrapper = mountModal({ initialProgress: { taskId: 't1', items: [] } });
    await flushPromises();
    expect(wrapper.find('#gc-suspend-btn').text()).toContain('后台挂起');
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    await wrapper.find('.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toBeTruthy();

    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(2000);
      await flushPromises();
    }
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(4);
    expect(gcProgressStates.value.t1).toBeTruthy();
    expect(envOpsTasks.value[0].status).toBe('running');

    wrapper.unmount();
  });

  it('open 变为 false 保留后台轮询与进度，再次打开复用运行中任务', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    startGcScanMock.mockResolvedValue({ code: 0, data: { taskId: 't1' } });
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll('.gc-progress-row')).toHaveLength(2);

    await wrapper.setProps({ open: false });
    await flushPromises();
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(2000);
      await flushPromises();
    }
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(4);

    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(fetchGcListMock).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll('.gc-progress-row')).toHaveLength(2);
    expect(wrapper.find('#gc-suspend-btn').exists()).toBe(true);

    wrapper.unmount();
  });

  it('关闭并切换环境后旧 startGcScan 响应不改写新弹窗，任务仍归属旧环境', async () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const oldScan = deferred<Awaited<ReturnType<typeof startGcScan>>>();
    const newScan = deferred<Awaited<ReturnType<typeof startGcScan>>>();
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    fetchGcStatusMock.mockResolvedValue({ code: 0, data: { done: false, items: [] } });
    startGcScanMock
      .mockImplementationOnce(() => oldScan.promise)
      .mockImplementationOnce(() => newScan.promise);

    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();
    expect(startGcScanMock).toHaveBeenCalledWith(CLUSTER_IP, ['s1', 's2']);

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true, clusterIp: '10.0.0.2' });
    await flushPromises();
    expect(fetchGcListMock).toHaveBeenCalledTimes(2);

    await wrapper.find('#gc-start-btn').trigger('click');
    await flushPromises();
    expect(startGcScanMock).toHaveBeenLastCalledWith('10.0.0.2', ['s1', 's2']);

    oldScan.resolve({ code: 0, data: { taskId: 't-old' } });
    await flushPromises();

    const oldTask = envOpsTasks.value.find((task) => task.taskId === 't-old');
    expect(oldTask?.target).toBe(CLUSTER_IP);
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t-old');
    expect(fetchGcStatusMock).not.toHaveBeenCalledWith('t-new');
    expect(wrapper.find('#gc-start-btn').exists()).toBe(true);
    expect(wrapper.find('#gc-start-btn').attributes('disabled')).toBeDefined();
    expect(wrapper.findAll('.gc-progress-row')).toHaveLength(0);
    expect(showToast).not.toHaveBeenCalled();

    newScan.resolve({ code: 0, data: { taskId: 't-new' } });
    await flushPromises();
    const newTask = envOpsTasks.value.find((task) => task.taskId === 't-new');
    expect(newTask?.target).toBe('10.0.0.2');
    expect(wrapper.findAll('.gc-progress-row')).toHaveLength(2);

    wrapper.unmount();
  });

  it('无运行中任务时关闭后再次打开重新加载存储列表', async () => {
    fetchGcListMock.mockResolvedValue({ code: 0, data: STORAGES });
    const wrapper = mountModal();
    await flushPromises();
    expect(fetchGcListMock).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(fetchGcListMock).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('#gc-storage-list .gc-row')).toHaveLength(2);

    wrapper.unmount();
  });

  it('initialProgress 时跳过选择阶段、复用进行中的任务并直接轮询', async () => {
    const seedItems = [{ id: 's1', name: '存储A', step: 'scanning' }];
    envOpsTasks.value = [runningTask('t1', seedItems)];
    fetchGcStatusMock.mockResolvedValue({
      code: 0,
      data: {
        done: true,
        total: 1,
        items: [{ id: 's1', name: '存储A', step: 'done', cleaned: 2, freedMB: 8 }],
      },
    });
    const wrapper = mountModal({ initialProgress: { taskId: 't1', items: seedItems } });
    await flushPromises();

    expect(fetchGcListMock).not.toHaveBeenCalled();
    expect(wrapper.find('#gc-start-btn').exists()).toBe(false);
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t1');
    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].id).toBe('op-seed');
    expect(wrapper.find('#gc-summary').text()).toBe(
      '完成：共处理 1 个存储，清理 2 个文件，释放 8 MB',
    );
    expect(envOpsTasks.value[0].status).toBe('success');

    wrapper.unmount();
  });

  it('组件卸载后后台轮询继续更新进度与 envOps 任务', async () => {
    envOpsTasks.value = [runningTask('t1', [])];
    fetchGcStatusMock.mockResolvedValue({
      code: 0,
      data: { done: false, items: [{ id: 's1', name: '存储A', step: 'done' }] },
    });
    const wrapper = mountModal({ initialProgress: { taskId: 't1', items: [] } });
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(2000);
      await flushPromises();
    }
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(3);
    expect(gcProgressStates.value.t1.items).toHaveLength(1);
    expect(envOpsTasks.value[0].done).toBe(1);
  });
});
