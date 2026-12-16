'use strict';

const request = require('supertest');
const express = require('express');

// mock 依赖：硬件库、HCI 虚拟机接口层
jest.mock('../../Service/export_service/hardware_db', () => ({
  getClusterInfo: jest.fn(),
  getNodePassword: jest.fn(),
  getVnodePassword: jest.fn()
}));

jest.mock('../../config', () => ({
  loadProductsConfig: jest.fn()
}));

jest.mock('../../Service/export_service/hci/vm', () => {
  const RUNNING_STATES = ['running', 'starting', 'stoping', 'suspend'];
  return {
    login: jest.fn(),
    listVms: jest.fn(),
    powerOffVms: jest.fn(),
    // 默认：全部就绪（已停止）
    waitVmsStopped: jest.fn(),
    deleteVms: jest.fn(),
    clearRecycleBin: jest.fn(),
    // 默认：全部就绪进入回收站
    waitVmsInRecycleBin: jest.fn(),
    RUNNING_STATES,
    // filterVms 用真实逻辑（与实现一致），方便验证匹配
    filterVms: (allVms, keywords, exact, group) => allVms.filter(vm => {
      const hit = keywords.some(kw => (exact ? vm.name === kw : (vm.name || '').includes(kw)));
      if (!hit) return false;
      if (group && vm.groupname !== group) return false;
      return true;
    }),
    vmStatus: (vm) => (vm && vm.status) ? String(vm.status) : (vm && vm.running ? 'running' : 'stopped'),
    toVmid: (v) => v == null ? null : String(v).replace(/L$/, ''),
    matchName: () => true
  };
});

const hardwareDb = require('../../Service/export_service/hardware_db');
const config = require('../../config');
const hciVm = require('../../Service/export_service/hci/vm');
const vmClean = require('../../Service/dfx_platform/vm_clean');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(vmClean.router);
  return app;
}

const SAMPLE_VMS = [
  { vmid: 101, name: 'data_erase_test', status: 'running', groupname: '02-运维' },
  { vmid: 102, name: 'rd_vm_1', status: 'stopped', groupname: '02-运维' },
  { vmid: 103, name: 'keep_alive_vm', status: 'running', groupname: 'other' }
];

describe('vm_clean 模块', () => {
  let app;

  beforeAll(() => {
    app = buildApp();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    hardwareDb.getClusterInfo.mockResolvedValue({ product: 'hci' });
    config.loadProductsConfig.mockReturnValue({ hci: { front_user: 'admin' }, scp: { front_user: 'admin' } });
    hardwareDb.getNodePassword.mockResolvedValue({ ip: '10.0.0.1', password: 'BarePwd' });
    hardwareDb.getVnodePassword.mockResolvedValue({ ip: '10.0.0.1', password: 'VnodePwd' });
    hciVm.login.mockResolvedValue({ ip: '10.0.0.1' });
    hciVm.listVms.mockResolvedValue(SAMPLE_VMS);
    hciVm.powerOffVms.mockResolvedValue([]);
    hciVm.waitVmsStopped.mockImplementation(async (session, ids) => ({ ready: ids.slice(), missing: [] }));
    hciVm.deleteVms.mockResolvedValue(2);
    hciVm.clearRecycleBin.mockResolvedValue(2);
    // 默认：等待回收站返回全部就绪、无未就绪
    hciVm.waitVmsInRecycleBin.mockImplementation(async (session, ids) => ({ ready: ids.slice(), missing: [] }));
  });

  describe('参数校验', () => {
    it('缺 env_ips 返回 400', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({ vm_names: ['x'] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('环境');
    });

    it('env_ips 为空数组返回 400', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({ env_ips: [], vm_names: ['x'] });
      expect(res.status).toBe(400);
    });

    it('缺 vm_names 返回 400', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({ env_ips: ['10.0.0.1'] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('名称');
    });

    it('vm_names 全是空白返回 400', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({ env_ips: ['10.0.0.1'], vm_names: ['  ', ''] });
      expect(res.status).toBe(400);
    });
  });

  describe('预览模式（confirm 缺省）', () => {
    it('只返回命中列表，不做删除', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_']
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.mode).toBe('preview');
      expect(res.body.matched_count).toBe(2);
      expect(res.body.deleted_count).toBe(0);
      expect(hciVm.deleteVms).not.toHaveBeenCalled();
      expect(hciVm.powerOffVms).not.toHaveBeenCalled();
      const r = res.body.results[0];
      expect(r.status).toBe('preview');
      expect(r.matched_count).toBe(2);
      expect(r.running_count).toBe(1); // 仅 data_erase_test 是 running
      expect(r.vms.map(v => v.name)).toEqual(expect.arrayContaining(['data_erase_test', 'rd_vm_1']));
    });

    it('分组过滤生效', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'keep_alive_vm'],
        group: 'other'
      });
      expect(res.body.matched_count).toBe(1);
      expect(res.body.results[0].vms[0].name).toBe('keep_alive_vm');
    });

    it('精确匹配精确相等', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase'],
        exact: true
      });
      expect(res.body.matched_count).toBe(0);
    });
  });

  describe('执行模式（confirm=true）', () => {
    it('先关机再删除（power_off 默认 true）', async () => {
      hciVm.powerOffVms.mockResolvedValue([{ name: 'data_erase_test', vmid: '101', ok: true, error: null }]);
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        confirm: true
      });
      expect(res.body.mode).toBe('execute');
      expect(res.body.matched_count).toBe(2);
      expect(res.body.deleted_count).toBe(2);
      expect(hciVm.powerOffVms).toHaveBeenCalledTimes(1);
      expect(hciVm.deleteVms).toHaveBeenCalledTimes(1);
      // 删除传入的就是命中的 vmid
      expect(hciVm.deleteVms.mock.calls[0][1]).toEqual(expect.arrayContaining(['101', '102']));
      expect(hciVm.clearRecycleBin).not.toHaveBeenCalled();
    });

    it('power_off=false 时不关机', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test'],
        power_off: false,
        confirm: true
      });
      expect(res.body.mode).toBe('execute');
      expect(hciVm.powerOffVms).not.toHaveBeenCalled();
      expect(hciVm.deleteVms).toHaveBeenCalledTimes(1);
    });

    it('关机与删除之间等待虚拟机停止（waitVmsStopped）', async () => {
      const order = [];
      hciVm.powerOffVms.mockImplementation(async () => { order.push('poweroff'); return []; });
      hciVm.waitVmsStopped.mockImplementation(async (session, ids) => {
        order.push('waitstop');
        return { ready: ids.slice(), missing: [] };
      });
      hciVm.deleteVms.mockImplementation(async () => { order.push('delete'); return 2; });

      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        confirm: true
      });
      expect(order).toEqual(['poweroff', 'waitstop', 'delete']);
      // 只等待运行态的虚拟机（SAMPLE_VMS 中 101/running 命中）
      expect(hciVm.waitVmsStopped.mock.calls[0][1]).toEqual(['101']);
      expect(res.body.results[0].power_off_skipped).toBe(0);
    });

    it('关机超时未就绪的虚拟机不参与删除', async () => {
      hciVm.powerOffVms.mockResolvedValue([]);
      hciVm.waitVmsStopped.mockImplementation(async () => ({ ready: [], missing: ['101'] }));
      // 命中的 101(running) 超时未就绪，102(stopped) 无命中 → 删除目标应为空
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test'],
        confirm: true
      });
      expect(hciVm.waitVmsStopped).toHaveBeenCalledTimes(1);
      expect(res.body.results[0].power_off_skipped).toBe(1);
      // 删除目标为空 → deleteVms 实际未收到任何 id
      expect(hciVm.deleteVms.mock.calls[0][1]).toEqual([]);
    });

    it('purge=true 时先等待回收站再清除', async () => {
      const order = [];
      hciVm.deleteVms.mockImplementation(async () => { order.push('delete'); return 2; });
      hciVm.waitVmsInRecycleBin.mockImplementation(async (session, ids) => {
        order.push('wait');
        return { ready: ids.slice(), missing: [] };
      });
      hciVm.clearRecycleBin.mockImplementation(async () => { order.push('clear'); return 2; });

      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        purge: true,
        erase: true,
        confirm: true
      });
      expect(order).toEqual(['delete', 'wait', 'clear']);
      expect(hciVm.clearRecycleBin).toHaveBeenCalledTimes(1);
      const opts = hciVm.clearRecycleBin.mock.calls[0][2];
      expect(opts).toEqual({ erase: true });
      expect(res.body.results[0].purged_count).toBe(2);
      expect(res.body.results[0].purge_skipped).toBe(0);
    });

    it('部分未进回收站时只清除就绪的，跳过的计入 purge_skipped', async () => {
      hciVm.waitVmsInRecycleBin.mockResolvedValue({ ready: ['101'], missing: ['102'] });
      hciVm.clearRecycleBin.mockResolvedValue(1);

      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        purge: true,
        confirm: true
      });
      // 只对就绪的 101 擦除，不再用不存在的 102 触发失败
      expect(hciVm.clearRecycleBin).toHaveBeenCalledTimes(1);
      expect(hciVm.clearRecycleBin.mock.calls[0][1]).toEqual(['101']);
      const r = res.body.results[0];
      expect(r.purged_count).toBe(1);
      expect(r.purge_skipped).toBe(1);
      expect(r.purge_error).toBeNull();
    });

    it('全部未进回收站时不调用清除且不报错', async () => {
      hciVm.waitVmsInRecycleBin.mockResolvedValue({ ready: [], missing: ['101', '102'] });
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        purge: true,
        confirm: true
      });
      expect(hciVm.clearRecycleBin).not.toHaveBeenCalled();
      const r = res.body.results[0];
      expect(r.purged_count).toBe(0);
      expect(r.purge_skipped).toBe(2);
      expect(r.purge_error).toBeNull();
    });

    it('字符串 "true" 被识别为执行模式', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test'],
        confirm: 'true'
      });
      expect(res.body.mode).toBe('execute');
      expect(hciVm.deleteVms).toHaveBeenCalledTimes(1);
    });

    it('无命中时不做删除', async () => {
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['no_such_vm_xyz'],
        confirm: true
      });
      expect(res.body.matched_count).toBe(0);
      expect(res.body.deleted_count).toBe(0);
      expect(hciVm.deleteVms).not.toHaveBeenCalled();
    });
  });

  describe('认证与异常', () => {
    it('SCP 使用虚拟节点密码', async () => {
      hardwareDb.getClusterInfo.mockResolvedValue({ product: 'scp' });
      await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['rd_']
      });
      expect(hardwareDb.getVnodePassword).toHaveBeenCalledWith('10.0.0.1');
      expect(hciVm.login).toHaveBeenCalledWith('10.0.0.1', 'admin', 'VnodePwd');
    });

    it('密码缺失时该环境 status=failed', async () => {
      hardwareDb.getNodePassword.mockResolvedValue(null);
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['rd_']
      });
      expect(res.body.results[0].status).toBe('failed');
      expect(res.body.failed_count).toBe(1);
    });

    it('登录失败时该环境 status=failed', async () => {
      hciVm.login.mockRejectedValue(new Error('auth error'));
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['rd_']
      });
      expect(res.body.results[0].status).toBe('failed');
      expect(res.body.results[0].error).toContain('登录失败');
    });

    it('删除失败时返回 failed 且带 matched_count', async () => {
      hciVm.deleteVms.mockRejectedValue(new Error('delete boom'));
      const res = await request(app).post('/api/batch-ops/vm-clean').send({
        env_ips: ['10.0.0.1'],
        vm_names: ['data_erase_test', 'rd_'],
        confirm: true
      });
      const r = res.body.results[0];
      expect(r.status).toBe('failed');
      expect(r.error).toContain('删除失败');
      expect(r.matched_count).toBe(2);
    });
  });
});
