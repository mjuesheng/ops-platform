'use strict';

// hci/vm 的 listVms 需要真实的 parseVmList 逻辑与 HciSession（被 mock）
jest.mock('../../Service/export_service/hci/client', () => {
  const invalidate = jest.fn();
  const login = jest.fn();
  const session = { ip: '198.51.100.12', user: 'admin', loggedIn: true, login, get: jest.fn(), post: jest.fn(), markNoAuthRetry: jest.fn() };
  return {
    HciSession: { getSession: jest.fn(), invalidate, __session: session },
    isClusterUpgrading: jest.fn()
  };
});

const { HciSession } = require('../../Service/export_service/hci/client');
const hciVm = require('../../Service/export_service/hci/vm');

describe('hci/vm listVms 会话失效处理', () => {
  let session;

  beforeEach(() => {
    jest.clearAllMocks();
    session = HciSession.__session;
    session.loggedIn = true;
    session.login.mockResolvedValue();
  });

  it('正常返回数组时不重登', async () => {
    session.get.mockResolvedValue({ success: 1, data: [{ vmid: 1, name: 'vm-a' }] });
    const vms = await hciVm.listVms(session);
    expect(vms).toHaveLength(1);
    expect(session.get).toHaveBeenCalledTimes(1);
    expect(HciSession.invalidate).not.toHaveBeenCalled();
  });

  it('兼容 data.list 结构', async () => {
    session.get.mockResolvedValue({ success: 1, data: { list: [{ vmid: 2, name: 'b' }] } });
    const vms = await hciVm.listVms(session);
    expect(vms.map(v => v.name)).toEqual(['b']);
  });

  it('空列表时重登复取一次（模拟会话静默失效）', async () => {
    // 第一次返回空（会话失效），重登后返回真实数据
    session.get
      .mockResolvedValueOnce({ success: 1, data: [] })
      .mockResolvedValueOnce({ success: 1, data: [{ vmid: 9, name: 'recovered' }] });

    const vms = await hciVm.listVms(session);

    expect(HciSession.invalidate).toHaveBeenCalledWith('198.51.100.12', 'admin');
    expect(session.login).toHaveBeenCalledTimes(1);
    expect(vms.map(v => v.name)).toEqual(['recovered']);
  });

  it('重登后仍为空则认定为真实空列表', async () => {
    session.get.mockResolvedValue({ success: 1, data: [] });
    const vms = await hciVm.listVms(session);
    expect(vms).toEqual([]);
    // 只重登一次，不无限循环
    expect(session.get).toHaveBeenCalledTimes(2);
    expect(HciSession.invalidate).toHaveBeenCalledTimes(1);
  });

  it('返回结构异常时抛错而非静默返回空', async () => {
    session.get.mockResolvedValue({ success: 1, foo: 'bar' });
    await expect(hciVm.listVms(session)).rejects.toThrow(/结构异常/);
    expect(session.login).not.toHaveBeenCalled();
  });

  it('parseVmList 对无法识别的结构返回 null', () => {
    expect(hciVm.parseVmList({ success: 1 })).toBeNull();
    expect(hciVm.parseVmList({ success: 1, data: {} })).toBeNull();
    expect(hciVm.parseVmList([{ vmid: 1 }])).toEqual([{ vmid: 1 }]);
    expect(hciVm.parseVmList({ success: 1, data: [] })).toEqual([]);
  });
});

describe('hci/vm 回收站等待', () => {
  let session;

  beforeEach(() => {
    jest.clearAllMocks();
    session = HciSession.__session;
    session.loggedIn = true;
  });

  it('listRecycleBinVms 提取 id 集合（兼容 vmid/尾部 L）', async () => {
    session.get.mockResolvedValue({ success: 1, data: [{ id: '101' }, { vmid: 102 }, { id: '103L' }] });
    const ids = await hciVm.listRecycleBinVms(session);
    expect(ids).toEqual(new Set(['101', '102', '103']));
  });

  it('listRecycleBinVms 结构异常抛错', async () => {
    session.get.mockResolvedValue({ success: 1, foo: 'bar' });
    await expect(hciVm.listRecycleBinVms(session)).rejects.toThrow(/回收站列表/);
  });

  it('recyclebin/vms 返回 401 时回退上级回收站接口', async () => {
    session.get
      .mockResolvedValueOnce({ success: 0, status: 401, data: null, message: '授权失败，请检查主控是否在线！' })
      .mockResolvedValueOnce({
        success: 1,
        data: [
          { id: '201', name: 'vm-a', type: 'vm' },
          { id: '202', name: 'disk', type: 'vdisk' },
          { id: '203', name: 'vm-b', type: 'vm' }
        ]
      });
    const ids = await hciVm.listRecycleBinVms(session);
    // 只取虚拟机条目，过滤掉 vdisk
    expect(ids).toEqual(new Set(['201', '203']));
    expect(session.get).toHaveBeenCalledTimes(2);
    // 命中兜底后标记该端点，避免后续轮询反复重登
    expect(session.markNoAuthRetry).toHaveBeenCalledWith('/vapi/extjs/cluster/recyclebin/vms');
  });

  it('回退接口结构异常时抛错', async () => {
    session.get
      .mockResolvedValueOnce({ success: 0, status: 401, data: null })
      .mockResolvedValueOnce({ success: 1, foo: 'bar' });
    await expect(hciVm.listRecycleBinVms(session)).rejects.toThrow(/回收站列表/);
  });

  it('parseRecycleBinEntries 只取 type=vm 且兼容缺省 type', () => {
    expect(hciVm.parseRecycleBinEntries({ success: 1 })).toBeNull();
    expect(hciVm.parseRecycleBinEntries({ success: 1, data: {} })).toBeNull();
    expect(hciVm.parseRecycleBinEntries({
      success: 1,
      data: [{ id: 1, type: 'vm' }, { id: 2, type: 'vdisk' }, { id: 3 }]
    })).toEqual(new Set(['1', '3']));
    expect(hciVm.parseRecycleBinEntries({ success: 1, data: [] })).toEqual(new Set());
  });

  it('isRecycleBinVmsUnavailable 仅对 401 判真', () => {
    expect(hciVm.isRecycleBinVmsUnavailable({ status: 401 })).toBe(true);
    expect(hciVm.isRecycleBinVmsUnavailable({ status: '401' })).toBe(true);
    expect(hciVm.isRecycleBinVmsUnavailable({ success: 1, data: [] })).toBe(false);
    expect(hciVm.isRecycleBinVmsUnavailable({ status: 500 })).toBe(false);
    expect(hciVm.isRecycleBinVmsUnavailable(null)).toBe(false);
  });

  it('parseRecycleBinIds 对无法识别的结构返回 null', () => {
    expect(hciVm.parseRecycleBinIds({ success: 1 })).toBeNull();
    expect(hciVm.parseRecycleBinIds({ success: 1, data: {} })).toBeNull();
    expect(hciVm.parseRecycleBinIds({ success: 1, data: [{ id: 'a' }] })).toEqual(new Set(['a']));
  });

  it('waitVmsInRecycleBin 轮询直到全部就绪', async () => {
    jest.useFakeTimers();
    try {
      // 第一次只进了 101，第二次 102 也进来了
      session.get
        .mockResolvedValueOnce({ success: 1, data: [{ id: '101' }] })
        .mockResolvedValueOnce({ success: 1, data: [{ id: '101' }, { id: '102' }] });

      const p = hciVm.waitVmsInRecycleBin(session, ['101', '102'], { timeoutMs: 10000, pollMs: 1000 });
      // 推进轮询定时器
      await jest.advanceTimersByTimeAsync(1000);
      const res = await p;

      expect(res.ready).toEqual(['101', '102']);
      expect(res.missing).toEqual([]);
      expect(session.get).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waitVmsInRecycleBin 超时返回未就绪列表', async () => {
    jest.useFakeTimers();
    try {
      session.get.mockResolvedValue({ success: 1, data: [{ id: '101' }] });

      const p = hciVm.waitVmsInRecycleBin(session, ['101', '102'], { timeoutMs: 2000, pollMs: 1000 });
      await jest.advanceTimersByTimeAsync(5000);
      const res = await p;

      expect(res.ready).toEqual(['101']);
      expect(res.missing).toEqual(['102']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('waitVmsInRecycleBin 全部已在回收站时不轮询', async () => {
    session.get.mockResolvedValue({ success: 1, data: [{ id: '101' }, { id: '102' }] });
    const res = await hciVm.waitVmsInRecycleBin(session, ['101', '102'], { timeoutMs: 10000, pollMs: 1000 });
    expect(res.missing).toEqual([]);
    expect(session.get).toHaveBeenCalledTimes(1);
  });

  it('resolveRecycleBinTimeoutMs 按台数放宽且不超上限', () => {
    const cfg = { recyclebin_wait_timeout_ms: 60000, recyclebin_wait_per_vm_ms: 10000, recyclebin_wait_max_timeout_ms: 3600000 };
    // 基础值：0 台
    expect(hciVm.resolveRecycleBinTimeoutMs(0, cfg)).toBe(60000);
    // 10 台：60s + 10×10s = 160s
    expect(hciVm.resolveRecycleBinTimeoutMs(10, cfg)).toBe(160000);
    // 100 台：60s + 100×10s = 1060s，未及 3600s 上限
    expect(hciVm.resolveRecycleBinTimeoutMs(100, cfg)).toBe(1060000);
    // 383 台：60s + 383×10s = 3890s 已超上限，取上限 3600s
    expect(hciVm.resolveRecycleBinTimeoutMs(383, cfg)).toBe(3600000);
  });

  it('resolveRecycleBinTimeoutMs 缺省配置项时回退基础超时', () => {
    const cfg = { recyclebin_wait_timeout_ms: 60000 };
    expect(hciVm.resolveRecycleBinTimeoutMs(100, cfg)).toBe(60000);
  });

  it('未指定 timeoutMs 时按台数放宽等待上限', async () => {
    jest.useFakeTimers();
    try {
      // 始终只进 101，用于观察超时窗口；用 3 台驱动放宽（60s+3×10s=90s）
      session.get.mockResolvedValue({ success: 1, data: [{ id: '101' }] });
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const p = hciVm.waitVmsInRecycleBin(session, ['101', '102', '103'], { pollMs: 1000 });
      // 推进到 60s 时不应超时（固定 60s 的旧逻辑此时会结束）
      await jest.advanceTimersByTimeAsync(60000);
      let settled = false;
      p.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);

      // 推进到 90s 之后应超时结束
      await jest.advanceTimersByTimeAsync(31000);
      const res = await p;
      expect(res.missing).toEqual(['102', '103']);
      warnSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('hci/vm 等待关机', () => {
  let session;

  beforeEach(() => {
    jest.clearAllMocks();
    session = HciSession.__session;
    session.loggedIn = true;
  });

  it('轮询直到全部停止', async () => {
    jest.useFakeTimers();
    try {
      session.get
        .mockResolvedValueOnce({ success: 1, data: [{ vmid: 101, status: 'running' }] })
        .mockResolvedValueOnce({ success: 1, data: [{ vmid: 101, status: 'stopped' }, { vmid: 102, status: 'stopped' }] });

      const p = hciVm.waitVmsStopped(session, ['101', '102'], { timeoutMs: 10000, pollMs: 1000 });
      await jest.advanceTimersByTimeAsync(1000);
      const res = await p;

      expect(res.ready).toEqual(['101', '102']);
      expect(res.missing).toEqual([]);
      expect(session.get).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('超时返回未停止列表', async () => {
    jest.useFakeTimers();
    try {
      session.get.mockResolvedValue({ success: 1, data: [{ vmid: 101, status: 'running' }] });

      const p = hciVm.waitVmsStopped(session, ['101'], { timeoutMs: 2000, pollMs: 1000 });
      await jest.advanceTimersByTimeAsync(5000);
      const res = await p;

      expect(res.ready).toEqual([]);
      expect(res.missing).toEqual(['101']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('已停止时不轮询', async () => {
    session.get.mockResolvedValue({ success: 1, data: [{ vmid: 101, status: 'stopped' }] });
    const res = await hciVm.waitVmsStopped(session, ['101'], { timeoutMs: 10000, pollMs: 1000 });
    expect(res.ready).toEqual(['101']);
    expect(session.get).toHaveBeenCalledTimes(1);
  });

  it('suspend/stoping 视为未就绪，lost/deleted 视为就绪', async () => {
    jest.useFakeTimers();
    try {
      session.get.mockResolvedValue({
        success: 1,
        data: [
          { vmid: 201, status: 'suspend' },
          { vmid: 202, status: 'stoping' },
          { vmid: 203, status: 'lost' },
          { vmid: 204, status: 'deleted' }
        ]
      });
      const p = hciVm.waitVmsStopped(session, ['201', '202', '203', '204'], { timeoutMs: 1000, pollMs: 1000 });
      await jest.advanceTimersByTimeAsync(2000);
      const res = await p;
      expect(res.ready.sort()).toEqual(['203', '204']);
      expect(res.missing.sort()).toEqual(['201', '202']);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('hci/vm 回收站彻底清除参数', () => {
  let session;

  beforeEach(() => {
    jest.clearAllMocks();
    session = HciSession.__session;
    session.loggedIn = true;
    session.post.mockResolvedValue({ success: 1 });
  });

  it('delbackup 固定为 1（连同备份一并删除）', async () => {
    const n = await hciVm.clearRecycleBin(session, ['101', '102']);
    expect(n).toBe(2);
    expect(session.post).toHaveBeenCalledTimes(1);
    const [url, params] = session.post.mock.calls[0];
    expect(url).toBe('https://198.51.100.12/vapi/extjs/cluster/recyclebin/clear');
    expect(params.get('devids')).toBe('101,102');
    expect(params.get('delbackup')).toBe('1');
    expect(params.get('is_erase')).toBe('0');
  });

  it('erase=true 时 is_erase=1', async () => {
    await hciVm.clearRecycleBin(session, ['101'], { erase: true });
    const [, params] = session.post.mock.calls[0];
    expect(params.get('is_erase')).toBe('1');
    expect(params.get('delbackup')).toBe('1');
  });

  it('ids 为空时不发请求', async () => {
    const n = await hciVm.clearRecycleBin(session, []);
    expect(n).toBe(0);
    expect(session.post).not.toHaveBeenCalled();
  });
});
