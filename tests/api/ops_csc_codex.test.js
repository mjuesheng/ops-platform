'use strict';

// CSC-Codex 定时巡检（走执行机会话）的单测。
// 与 tests/api/ops.test.js 里的 CSC-SSH 用例分开，SSH 那条通道的用例保持原样。
//
// 这里起一个真实的本地 http server 冒充平台自身的 /api/testclaw/tasks 接口，
// 因为 runSingleCscCodexInspection 是通过 callInternalApi 打自己的 HTTP 来建任务的。

const http = require('http');

jest.mock('../../Service/export_service', () => ({
  opsDb: {},
  hardwareDb: {
    getBatchClusterMaintainer: jest.fn().mockResolvedValue(new Map()),
    getBatchClusterProduct: jest.fn().mockResolvedValue(new Map())
  }
}));

let mockApiPort = 0;

jest.mock('../../config', () => ({
  getApiPort: () => mockApiPort,
  getLocalIp: () => '127.0.0.1',
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'h', port: 3306, user: 'u', password: 'p', database: 'd' }),
  getCollectSchedule: () => ({ enabled: false, cron: '0 2 * * *' }),
  getInspectSchedule: () => ({ enabled: false, cron: '0 3 * * *' }),
  getCrhConfig: () => ({ authorization: '', ipd_token: '' }),
  loadCollectConfig: () => ({}),
  loadInspectConfig: () => ({}),
  loadPipelineConfig: () => ({}),
  loadMonitorConfig: () => ({ node_bin_path: '/usr/local/nodejs/bin/node', resource_leak: { enabled: false } }),
  loadResourceLeakConfig: () => ({ resource_leak: { enabled: false } }),
  loadUpgradePkgConfig: () => ({ upgrade_pkg: { mount_path: '/tmp' } }),
  getScheduleConfig: () => ({ collect: {}, inspect: {}, pipeline_sync: {}, resource_leak: {} }),
  saveScheduleConfig: () => true,
  clearCollectConfigCache: jest.fn(),
  clearInspectConfigCache: jest.fn(),
  clearMonitorConfigCache: jest.fn(),
  loadGitlabConfig: () => ({ issue_repos: [], gitlab: {} }),
  getDefaultIssueRepo: () => null,
  loadReportConfig: () => ({ report_dir: '/tmp/reports', max_file_size_mb: 5, retention_days: 30 }),
  loadAiConfig: () => ({ openclaw: { base_url: 'http://localhost', hook_token: 't', default_agent: 'personal' }, agents: {}, quick_actions: [], settings: {} }),
  loadShenmaConfig: () => ({ dfx_ops_console_base_url: '' }),
  getReportDir: () => '/tmp/reports',
  loadProductsConfig: () => ({ hci: { front_user: 'admin', ssh_user: 'root' }, hci_sec: { front_user: 'sysadmin', ssh_user: 'root' }, scp: { front_user: 'admin', ssh_user: 'root' } }),
  loadInspectionItemsConfig: () => ({})
}));

// ops.init() 会顺带 upgrade.init()，后者起一个 5 分钟 setInterval，测试里不需要
jest.mock('../../Service/dfx_platform/upgrade', () => ({
  init: jest.fn(() => ({})),
}));
jest.mock('../../Service/dfx_platform/shenma', () => ({
  getValidToken: jest.fn()
}));
jest.mock('../../Service/dfx_platform/ai_session', () => ({
  proxyToDevice: jest.fn()
}));

const ops = require('../../Service/dfx_platform/ops');
const shenma = require('../../Service/dfx_platform/shenma');
const aiSession = require('../../Service/dfx_platform/ai_session');
const { hardwareDb } = require('../../Service/export_service');

// 冒充平台的内部接口：建任务返回 task_id，PATCH 状态记录下来
let taskSeq = 0;
let server;
const patched = [];

const readyRuntime = (employeeId = '79579') => ([{
  employee_id: employeeId,
  workspace_agent_id: 6,
  daemon_id: 'daemon-79579',
  workspace_path: '/config/data/ops',
  init_status: 'ok',
  is_builtin: 1
}]);

const codexEnv = (ip = '10.84.6.244', over = {}) => ({
  cluster_ip: ip,
  csc_codex_stability_enabled: 0,
  csc_codex_reliability_enabled: 1,
  csc_codex_stability_cron: null,
  csc_codex_reliability_cron: '* * * * *',
  ...over
});

function install({ envs, runtimes = readyRuntime(), maintainer = new Map(), created = { status: 201, json: { id: 'cid-abc' } } } = {}) {
  const updates = [];
  const pool = {
    query: jest.fn(async (sql, params) => {
      if (sql.includes('FROM env_info')) return [envs, []];
      if (sql.includes('ops_workspace_agent_runtime')) {
        return [runtimes.filter(r => r.employee_id === params[0]), []];
      }
      if (sql.includes('UPDATE testclaw_results_new')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }, []];
      }
      return [[], []];
    }),
    execute: jest.fn()
  };
  hardwareDb.getBatchClusterMaintainer.mockResolvedValue(maintainer);
  hardwareDb.getBatchClusterProduct.mockResolvedValue(new Map([...maintainer.keys()].map(ip => [ip, 'hci'])));

  const calls = [];
  aiSession.proxyToDevice.mockImplementation(async (daemonId, subPath, o) => {
    calls.push({ daemonId, subPath, body: o?.body });
    if (subPath === '/api/v1/conversations') return created;
    return { status: 202, json: { accepted: true } };
  });

  ops.init(pool, { query: jest.fn() }, require('../../Service/export_service'));
  ops._internal.setPoolForTest(pool);
  return { updates, calls };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/testclaw/tasks') {
        const taskId = `task_test_${++taskSeq}`;
        res.end(JSON.stringify({ task_id: taskId }));
        return;
      }
      if (req.method === 'PATCH' && /^\/api\/testclaw\/tasks\/.+\/status$/.test(req.url)) {
        patched.push({ url: req.url, body: JSON.parse(body || '{}') });
        res.end(JSON.stringify({ success: true }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  mockApiPort = server.address().port;
});

afterAll(async () => {
  if (server) await new Promise(r => server.close(r));
});

beforeEach(() => {
  jest.clearAllMocks();
  patched.length = 0;
  shenma.getValidToken.mockResolvedValue({ token: 'tok', baseUrl: 'https://shenma.test' });
});


describe('CSC-Codex 定时巡检', () => {
  it('没有开启 csc_codex 的环境时不下发任何会话', async () => {
    const { calls } = install({ envs: [] });

    await ops.runCscCodexScheduledTasks();

    expect(calls).toEqual([]);
  });

  it('维护人没有已就绪的运行时时不下发（不会退化成 SSH）', async () => {
    const { calls } = install({
      envs: [codexEnv()],
      runtimes: [],
      maintainer: new Map([['10.84.6.244', '罗旭79579']]),
    });
    const csc = require('../../Service/export_service/csc');
    const chatSpy = jest.spyOn(csc, 'chat').mockImplementation(async () => ({ content: '' }));

    await ops.runCscCodexScheduledTasks();

    expect(calls).toEqual([]);
    expect(chatSpy).not.toHaveBeenCalled();
    chatSpy.mockRestore();
  });

  it('在本人执行机上建会话并下发 prompt，task_id 随消息带过去，cid 写回巡检记录', async () => {
    // 直接测单环境下发链路，绕开 cron 时间窗判断（那部分由 runCscCodexScheduledTasks 的用例覆盖）
    const { calls, updates } = install({
      envs: [codexEnv()],
      maintainer: new Map([['10.84.6.244', '罗旭79579']]),
    });

    await ops._internal.runSingleCscCodexInspection('罗旭79579', {
      index: 1, envIp: '10.84.6.244', productType: 'hci', enabledTypes: ['可靠性检查']
    });

    const create = calls.find(c => c.subPath === '/api/v1/conversations');
    const prompt = calls.find(c => c.subPath.endsWith('/prompt/async'));
    expect(create).toBeTruthy();
    expect(create.daemonId).toBe('daemon-79579');
    // 会话目录取自运行时绑定的工作区，不回退到别人的机器
    expect(create.body.directory).toBe('/config/data/ops');
    expect(prompt).toBeTruthy();
    expect(prompt.body.parts[0].text).toMatch(/task_id: task_/);
    // cid 必须落回巡检记录：看门狗只扫有 cid 的 pending，列表也靠它出会话链接
    expect(updates).toHaveLength(1);
    expect(updates[0].params[0]).toBe('cid-abc');
    // daemon / 工号同一次下发写回：后台任务据此直连会话，无需反查维护人
    expect(updates[0].params[1]).toBe('daemon-79579');
    expect(updates[0].params[2]).toBe('79579');
    expect(updates[0].params[3]).toMatch(/^task_/);
  });

  it('建会话失败时不发 prompt，并把任务标记为 failed', async () => {
    const { calls } = install({
      envs: [codexEnv()],
      maintainer: new Map([['10.84.6.244', '罗旭79579']]),
      created: { status: 503, json: { error: { message: 'codex: connection closed' } } },
    });

    await ops._internal.runSingleCscCodexInspection('罗旭79579', {
      index: 1, envIp: '10.84.6.244', productType: 'hci', enabledTypes: ['可靠性检查']
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].subPath).toBe('/api/v1/conversations');
    expect(patched).toHaveLength(1);
    expect(patched[0].body.status).toBe('failed');
  });

  it('运行时没有可用 token 时不建会话', async () => {
    shenma.getValidToken.mockResolvedValue(null);
    const { calls } = install({
      envs: [codexEnv()],
      maintainer: new Map([['10.84.6.244', '罗旭79579']]),
    });

    await ops._internal.runSingleCscCodexInspection('罗旭79579', {
      index: 1, envIp: '10.84.6.244', productType: 'hci', enabledTypes: ['可靠性检查']
    });

    expect(calls).toEqual([]);
  });

  it('稳定性 / 可靠性同时启用时，合并成一个会话、一个 prompt', async () => {
    const { calls } = install({
      envs: [codexEnv()],
      maintainer: new Map([['10.84.6.244', '罗旭79579']]),
    });

    await ops._internal.runSingleCscCodexInspection('罗旭79579', {
      index: 1, envIp: '10.84.6.244', productType: 'hci', enabledTypes: ['稳定性检查', '可靠性检查']
    });

    expect(calls.filter(c => c.subPath === '/api/v1/conversations')).toHaveLength(1);
    expect(calls.filter(c => c.subPath.endsWith('/prompt/async'))).toHaveLength(1);
  });
});

describe('pickCodexRuntimeForMaintainer', () => {
  it('从「姓名+工号」里取工号查询，只选 init_status=ok 且有 daemon 的运行时', async () => {
    install({ envs: [], runtimes: readyRuntime('79579') });

    const rt = await ops._internal.pickCodexRuntimeForMaintainer('罗旭79579');

    expect(rt).toBeTruthy();
    expect(rt.employee_id).toBe('79579');
    expect(rt.daemon_id).toBe('daemon-79579');
  });

  it('维护人字符串没有工号时返回 null', async () => {
    install({ envs: [], runtimes: readyRuntime('79579') });

    expect(await ops._internal.pickCodexRuntimeForMaintainer('罗旭')).toBeNull();
  });
});
