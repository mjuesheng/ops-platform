'use strict';

/**
 * 「重新执行运维」：按原记录重跑一次巡检。
 *
 * 关键前提：不能复用记录里的 init_prompt —— 收到报告时那一列被回填成了摘要
 * （「…巡检报告，疑似BUG=0… | xxx环境运维」），原样重发等于让 AI 看摘要。
 * 所以重跑必须按 cluster_ip 重新取凭据、渲染提示词。
 *
 * 这里重点锁三件事：
 *   1. 提示词里是真凭据，不是 undefined，也不是摘要
 *   2. new / overwrite 两种模式对原记录的处理不同
 *   3. 凭据缺失、类型认不出、没有执行机时明确拒绝，不做半吊子下发
 */

jest.mock('../../Service/export_service', () => ({
  opsDb: { initDatabase: jest.fn().mockResolvedValue(), pool: null },
  hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/shenma', () => ({
  bootstrapRuntime: jest.fn(),
  getValidToken: jest.fn(),
}));

// detectHciSec 会真的往环境 IP 发 HTTPS 探测，测试里必须挡住，否则单个用例挂到超时
jest.mock('../../Service/export_service/hci/client', () => ({
  detectHciSec: jest.fn().mockResolvedValue(false),
}));

jest.mock('../../config', () => ({
  getApiPort: () => global.__rerunApiPort,
  getLocalIp: () => '127.0.0.1',
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  getCollectSchedule: () => ({ enabled: false, cron: '0 2 * * *' }),
  getInspectSchedule: () => ({ enabled: false, cron: '0 3 * * *' }),
  getInspectionTimeRange: () => ({ start: '2026-01-01 00:00:00', end: '2026-01-01 23:59:59' }),
  getCrhConfig: () => ({ authorization: '', ipd_token: '' }),
  loadCollectConfig: () => ({}),
  loadInspectConfig: () => ({}),
  loadPipelineConfig: () => ({}),
  loadMonitorConfig: () => ({ node_bin_path: '/usr/local/nodejs/bin/node', resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
  loadResourceLeakConfig: () => ({ resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
  loadUpgradePkgConfig: () => ({ upgrade_pkg: { mount_path: '/var/dfx-ops-console/upgrade_pkg' } }),
  saveScheduleConfig: () => true,
  getScheduleConfig: () => ({ collect: { enabled: false }, inspect: { enabled: false }, pipeline_sync: { enabled: false }, resource_leak: { enabled: false } }),
  clearCollectConfigCache: jest.fn(),
  clearInspectConfigCache: jest.fn(),
  clearMonitorConfigCache: jest.fn(),
  loadGitlabConfig: () => ({ issue_repos: [], gitlab: {} }),
  getDefaultIssueRepo: () => null,
  loadReportConfig: () => ({ report_dir: '/tmp/reports', max_file_size_mb: 5, retention_days: 30 }),
  loadAiConfig: () => ({ openclaw: { base_url: 'http://localhost', hook_token: 'test', default_agent: 'personal' }, agents: {}, quick_actions: [], settings: {} }),
  getReportDir: () => '/tmp/reports',
  loadProductsConfig: () => ({
    hci: { front_user: 'admin', ssh_user: 'root', password_suffix: 'sangfornetwork' },
    eds: { front_user: 'admin', ssh_user: 'root', password_suffix: 'sangfornetwork' },
  }),
  loadShenmaConfig: () => ({
    host: '10.0.0.1', ssh_port: 22, skill_sync_timeout_ms: 180000,
    workspace_name: 'dfx_env_ops', workspace_dir: '/config/data/ops',
    sync_skills: [], required_env_vars: [],
  }),
  validateAgentSkills: () => [],
  loadTestClawConfig: () => ({}),
  loadAiSettings: () => ({}),
  loadAgentConfig: () => ({}),
}));

const http = require('http');
const opsApi = require('../../Service/dfx_platform/ops');
const ops = opsApi;
const { opsDb } = require('../../Service/export_service');

const ROW = {
  id: 11,
  result_id: 'task_old_001',
  cluster_ip: '10.103.180.40',
  env_name: '10.103.180.40',
  test_type: 'CSC-Codex可靠性巡检',
  // 真实库里这一列在收到报告后被回填成摘要——重跑绝不能拿它当提示词
  init_prompt: '可靠性测试环境运维巡检报告，疑似BUG=0 | reliability_helper环境运维',
};

let apiServer = null;
let taskPosts = [];
let statusPatches = [];

beforeAll(async () => {
  apiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/testclaw/tasks') {
        taskPosts.push(body);
        return res.end(JSON.stringify({ task_id: 'task_new_002' }));
      }
      if (req.method === 'PATCH' && /tasks\/.+\/status/.test(req.url)) {
        statusPatches.push(body);
        return res.end(JSON.stringify({ success: true }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise(r => apiServer.listen(0, '127.0.0.1', r));
  global.__rerunApiPort = apiServer.address().port;
});

afterAll(async () => {
  if (apiServer) await new Promise(r => apiServer.close(r));
});

let executed = [];
let updates = [];
let runtimeQueries = [];
let deletes = [];

function activeWorkKey(sql) {
  if (/FROM ops_review_batch/.test(sql)) return 'batches';
  if (/ops_ai_action/.test(sql)) return 'ai_actions';
  if (/ops_anomaly_action/.test(sql)) return 'actions';
  return '';
}

function install({ authInfo, runtime, product = 'hci', customPrompt = '', row = ROW, activeWork = null } = {}) {
  executed = [];
  updates = [];
  runtimeQueries = [];
  deletes = [];
  taskPosts = [];
  statusPatches = [];

  const runQuery = async (sql, params) => {
    if (/FROM testclaw_results_new WHERE id/.test(sql)) return [[row], []];
    if (/FROM ops_workspace_agent_runtime/.test(sql)) {
      runtimeQueries.push({ sql, params });
      return [runtime ? [runtime] : [], []];
    }
    if (/UPDATE testclaw_results_new/.test(sql)) { updates.push({ sql, params }); return [{ affectedRows: 1 }, []]; }
    if (/^\s*DELETE FROM/i.test(sql)) { deletes.push({ sql, params }); return [{ affectedRows: 1 }, []]; }
    // hasActiveWork 的三条 COUNT 查询
    if (/COUNT\(\*\)/i.test(sql)) {
      const c = activeWork && activeWork[activeWorkKey(sql)] != null ? activeWork[activeWorkKey(sql)] : 0;
      return [[{ c }], []];
    }
    return [[], []];
  };
  const conn = {
    query: jest.fn(runQuery),
    beginTransaction: jest.fn().mockResolvedValue(),
    commit: jest.fn().mockResolvedValue(),
    rollback: jest.fn().mockResolvedValue(),
    release: jest.fn(),
  };

  const pool = {
    query: jest.fn(runQuery),
    execute: jest.fn(async (sql, params) => { updates.push({ sql, params }); return [{ affectedRows: 1 }, []]; }),
    getConnection: jest.fn().mockResolvedValue(conn),
  };
  ops._internal.setPoolForTest(pool);

  const hwDb = require('../../Service/export_service/hardware_db');
  hwDb.getClusterAuthInfo = jest.fn(async () => authInfo || {});
  hwDb.getClusterMaintainer = jest.fn();
  hwDb.getBatchClusterProduct = jest.fn(async (ips) => new Map((ips || []).map(ip => [ip, product])));
  require('../../Service/export_service').hardwareDb = hwDb;

  // getEnvCustomPrompt 走 env_info.custom_prompt，上面的 pool 已经返回空
  const shenma = require('../../Service/dfx_platform/shenma');
  const aiSession = require('../../Service/dfx_platform/ai_session');
  jest.spyOn(shenma, 'getValidToken').mockResolvedValue({ token: 'tok', baseUrl: 'http://dev' });
  jest.spyOn(aiSession, 'proxyToDevice').mockImplementation(async (daemon, path, opts) => {
    if (path === '/api/v1/conversations') return { status: 201, json: { id: 'cid_new' } };
    if (/prompt\/async$/.test(path)) {
      executed.push({ daemon, text: opts?.body?.parts?.[0]?.text });
      return { status: 202, json: {} };
    }
    return { status: 200, json: {} };
  });

  ops.init(pool, { query: jest.fn() }, {
    hardwareDb: hwDb,
    collect: {},
    alert: {},
  });
}

const READY_RUNTIME = {
  employee_id: '79579', daemon_id: 'daemon_79579',
  workspace_path: '/ws/79579', init_status: 'ok',
};

beforeEach(() => { jest.restoreAllMocks(); });
afterEach(() => { jest.restoreAllMocks(); });

describe('重新执行运维：提示词按当前配置重建', () => {
  test('不使用记录里被回填的 init_prompt，而是用真凭据重新渲染', async () => {
    install({
      authInfo: { password: 'Admin@123', ssh_user: 'root', productType: 'hci' },
      runtime: READY_RUNTIME,
    });

    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });

    expect(out.ok).toBe(true);
    expect(executed).toHaveLength(1);
    const text = executed[0].text;
    // 绝不能是那条摘要
    expect(text).not.toContain('疑似BUG=0');
    expect(text).not.toContain('reliability_helper环境运维');
    // 必须是真凭据
    expect(text).not.toMatch(/undefined/);
    expect(text).toContain('10.103.180.40');
    expect(text).toContain('admin/Admin@123');
    expect(text).toContain('root/Admin@123sangfornetwork');
  });

  test('类型从原记录还原：可靠性记录只跑可靠性', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(executed[0].text).toContain('可靠性检查');
    expect(executed[0].text).not.toContain('稳定性检查');
  });

  test('稳定性记录只跑稳定性', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({
      row: { ...ROW, test_type: 'CSC-Codex稳定性巡检' }, employeeId: '79579', mode: 'new',
    });
    expect(executed[0].text).toContain('稳定性检查');
    expect(executed[0].text).not.toContain('可靠性检查');
  });
});

describe('重新执行运维：new / overwrite 两种模式', () => {
  test('new → 新建任务记录，不动原记录的结果字段', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });

    expect(out.task_id).toBe('task_new_002');
    expect(taskPosts).toHaveLength(1);
    const posted = JSON.parse(taskPosts[0]);
    expect(posted.cluster_ip).toBe('10.103.180.40');
    expect(posted.trigger_type).toBe('rerun');
    expect(posted.init_prompt).toContain('admin/p');

    // 唯一一条 UPDATE 应该是写 retry_of_run_id，不是清空结果
    const resultWipes = updates.filter(u => /env_status = 'pending'/.test(u.sql));
    expect(resultWipes).toHaveLength(0);
    const link = updates.find(u => /retry_of_run_id = \?/.test(u.sql));
    expect(link).toBeTruthy();
    expect(link.params).toEqual(['task_old_001', 'task_new_002']);
  });

  test('overwrite → 复用原任务号，清空结果并退回 pending', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'overwrite' });

    expect(out.task_id).toBe('task_old_001');
    // 覆盖不新建任务记录
    expect(taskPosts).toHaveLength(0);
    const wipe = updates.find(u => /env_status = 'pending'/.test(u.sql));
    expect(wipe).toBeTruthy();
    // 清空时把新渲染的提示词写回去（下次看到的不是旧摘要）
    expect(wipe.params[1]).toContain('admin/p');
    expect(wipe.params[2]).toBe('task_old_001');
    // 会话照常建
    expect(executed).toHaveLength(1);
  });

  test('overwrite → 审核链路整单硬删除，不只藏旧异常', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'overwrite' });
    expect(out.ok).toBe(true);

    const deletedTables = deletes.map(d => d.sql.replace(/\s+/g, ' '));
    for (const table of [
      'ops_action_receipt', 'ops_anomaly_action', 'ops_anomaly_artifact',
      'ops_anomaly_item', 'ops_anomaly_review', 'ops_anomaly_correction',
      'ops_review_batch', 'anomaly_experience_draft', 'anomaly_feedback_event',
      'ops_ai_action', 'testclaw_anomaly_machine_snapshot', 'testclaw_anomalies',
    ]) {
      expect(deletedTables.some(s => new RegExp(`DELETE FROM ${table}\\b`, 'i').test(s))).toBe(true);
    }
    // 不再用 is_current=0 藏旧数据
    expect(updates.some(u => /is_current = 0/i.test(u.sql))).toBe(false);
    // 删完照常下发
    expect(executed).toHaveLength(1);
  });

  test('还有正在执行的动作/批次 → 拒绝覆盖，不删任何东西', async () => {
    install({
      authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME,
      activeWork: { actions: 1 },
    });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'overwrite' });

    expect(out.ok).toBe(false);
    expect(out.code).toBe('REVIEW_IN_PROGRESS');
    expect(deletes).toHaveLength(0);
    expect(updates.filter(u => /env_status = 'pending'/.test(u.sql))).toHaveLength(0);
    expect(executed).toHaveLength(0);
  });

  test('覆盖必须刷新 create_time —— 否则刚下发就被判成超时', async () => {
    // 真实反馈：覆盖后记录立刻变 timeout。根因是复用老记录时 create_time
    // 还是几天前，超时扫描（testclaw.js 4h / ops.js 90min）一看到就把 pending 改掉。
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'overwrite' });

    const wipe = updates.find(u => /env_status = 'pending'/.test(u.sql));
    expect(wipe).toBeTruthy();
    expect(wipe.sql).toMatch(/create_time\s*=\s*CONVERT_TZ\(NOW\(\)/);
    // 上一轮的运行痕迹也要清掉，否则带着旧时间点
    expect(wipe.sql).toMatch(/run_deadline\s*=\s*NULL/);
    expect(wipe.sql).toMatch(/last_progress_at\s*=\s*NULL/);
    expect(wipe.sql).toMatch(/last_runtime_contact_at\s*=\s*NULL/);
    expect(wipe.sql).toMatch(/stop_reason\s*=\s*NULL/);
  });

  test('new 模式不碰原记录的 create_time（原记录时间线要保留）', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    for (const u of updates) {
      expect(u.sql).not.toMatch(/create_time\s*=/);
    }
  });

  test('缺省 mode 按 new 处理', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579' });
    expect(out.mode).toBe('new');
    expect(taskPosts).toHaveLength(1);
  });
});

describe('重新执行运维：不满足条件时明确拒绝', () => {
  test('拿不到后台密码 → 拒绝，不下发也不建任务', async () => {
    install({ authInfo: { password: null }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('NO_CREDENTIAL');
    expect(executed).toHaveLength(0);
    expect(taskPosts).toHaveLength(0);
  });

  test('当前账号没有就绪执行机 → 拒绝', async () => {
    install({ authInfo: { password: 'p' }, runtime: null });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('NO_RUNTIME');
    expect(executed).toHaveLength(0);
  });

  test('类型认不出 → 拒绝，而不是瞎跑一个', async () => {
    install({ authInfo: { password: 'p' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({
      row: { ...ROW, test_type: '健康检查' }, employeeId: '79579', mode: 'new',
    });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('UNKNOWN_TYPE');
    expect(executed).toHaveLength(0);
  });

  test('记录没有环境 IP → 拒绝', async () => {
    install({ authInfo: { password: 'p' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({
      row: { ...ROW, cluster_ip: null, env_name: null }, employeeId: '79579', mode: 'new',
    });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('NO_ENV');
  });

  test('记录不存在 → NOT_FOUND', async () => {
    install({ authInfo: { password: 'p' }, runtime: READY_RUNTIME });
    const out = await ops.rerunInspection({ row: null, employeeId: '79579' });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('NOT_FOUND');
  });

  test('下发失败 → 任务标记 failed，不谎报成功', async () => {
    install({ authInfo: { password: 'p' }, runtime: READY_RUNTIME });
    const aiSession = require('../../Service/dfx_platform/ai_session');
    aiSession.proxyToDevice.mockImplementation(async (daemon, path) => {
      if (path === '/api/v1/conversations') return { status: 500, json: { error: 'boom' } };
      return { status: 200, json: {} };
    });
    const out = await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(out.ok).toBe(false);
    expect(out.code).toBe('DISPATCH_FAILED');
    expect(statusPatches.length).toBeGreaterThan(0);
    expect(JSON.parse(statusPatches[0]).status).toBe('failed');
  });
});

describe('重新执行运维：只用当前账号自己的执行机', () => {
  test('查询运行时带上了当前工号，不借别人的机器', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(runtimeQueries).toHaveLength(1);
    expect(runtimeQueries[0].params).toContain('79579');
    // 不能出现 "OR 1=1" 这类把过滤绕掉的写法
    expect(runtimeQueries[0].sql).not.toMatch(/OR\s+1\s*=\s*1/i);
    expect(runtimeQueries[0].sql).toMatch(/r\.employee_id\s*=\s*\?/);
  });

  test('只接受 init_status=ok 且 daemon/目录都齐全的运行时', async () => {
    install({ authInfo: { password: 'p' }, runtime: READY_RUNTIME });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    const sql = runtimeQueries[0].sql.replace(/\s+/g, ' ');
    expect(sql).toContain("r.init_status = 'ok'");
    expect(sql).toMatch(/r\.daemon_id IS NOT NULL/);
    // 预置工作区优先（is_builtin 在 ops_workspace_agent 表上，需要 JOIN）
    expect(sql).toMatch(/LEFT JOIN ops_workspace_agent/);
    expect(sql).toMatch(/COALESCE\(t\.is_builtin, 0\) DESC/);
  });
});

describe('重新执行运维：会话名与定时任务一致', () => {
  test('会话按「环境IP + 时间」命名', async () => {
    install({ authInfo: { password: 'p', ssh_user: 'root' }, runtime: READY_RUNTIME });
    const aiSession = require('../../Service/dfx_platform/ai_session');
    const patches = [];
    const orig = aiSession.proxyToDevice.getMockImplementation();
    aiSession.proxyToDevice.mockImplementation(async (daemon, path, opts) => {
      if (opts?.method === 'PATCH') { patches.push(opts.body); return { status: 200, json: {} }; }
      return orig(daemon, path, opts);
    });
    await ops.rerunInspection({ row: ROW, employeeId: '79579', mode: 'new' });
    expect(patches).toHaveLength(1);
    expect(patches[0].title).toMatch(/^10\.103\.180\.40 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});

/**
 * 路由层：路径、方法、错误码映射。
 *
 * rerunInspection 的业务分支已在上面覆盖，这里只钉住"接口契约"——
 * 前端按这个路径与错误码做提示，改动了会静默失配。
 */
describe('rerun 接口契约', () => {
  const fs = require('fs');
  const path = require('path');
  const SRC = fs.readFileSync(
    path.join(__dirname, '../../Service/dfx_platform/testclaw.js'), 'utf8');

  test('路由是 POST /api/testclaw/results/:id/rerun', () => {
    expect(SRC).toContain("router.post('/api/testclaw/results/:id/rerun'");
  });

  test('不存在 → 404；凭据/运行时/类型问题是 400；下发失败 502', () => {
    const seg = SRC.slice(SRC.indexOf("router.post('/api/testclaw/results/:id/rerun'"));
    const body = seg.slice(0, seg.indexOf('router.get('));
    expect(body).toMatch(/NOT_FOUND.*404|404.*NOT_FOUND/);
    expect(body).toContain('DISPATCH_FAILED');
    expect(body).toContain('502');
  });

  test('mode 非 overwrite 一律按 new（不因错传值误删记录）', () => {
    expect(SRC).toContain("req.body?.mode === 'overwrite' ? 'overwrite' : 'new'");
  });

  test('错误分支用的是实例日志器（logger 是工厂函数，直接调 error 会崩进程）', () => {
    // 真实事故：路由里写了 logger.error(...)，而 logger 是 createLogger 的工厂，
    // 于是覆盖模式抛错时整个进程挂掉。这里钉住只能用 log.error。
    const seg = SRC.slice(SRC.indexOf("router.post('/api/testclaw/results/:id/rerun'"));
    const body = seg.slice(0, seg.indexOf('router.get('));
    expect(body).not.toMatch(/\blogger\.error\s*\(/);
    expect(body).toMatch(/\blog\.error\s*\(/);
  });

  test('覆盖模式的 UPDATE 只引用真实存在的列（mock 池测不出语法错）', () => {
    // 真实事故：SQL 里写了不存在的 env_status_detail，mock 池照单全收，
    // 上线后每次覆盖都 500。这里把 SQL 里的列名对一遍 schema 快照。
    const seg = SRC.slice(SRC.indexOf("router.post('/api/testclaw/results/:id/rerun'"));
    const opsSrc = require('fs').readFileSync(
      require('path').join(__dirname, '../../Service/dfx_platform/ops.js'), 'utf8');
    // 锚到 rerun 的 overwrite 分支，避免匹配到前面超时扫描的 UPDATE
    const overwriteSeg = opsSrc.slice(opsSrc.indexOf("if (mode === 'overwrite')"));
    const m = overwriteSeg.match(/`UPDATE testclaw_results_new\n\s+SET([\s\S]*?)WHERE result_id/);
    expect(m).toBeTruthy();
    // SQL 注释里会出现 revision=1 之类的字样，先剥掉再数列名
    const setClause = m[1].replace(/--[^\n]*/g, '');
    const assigned = [...setClause.matchAll(/(\w+)\s*=/g)].map(x => x[1])
        .filter(c => c !== 'SET');
    // 这些是 testclaw_results_new 的真实列（见 migrations/006 + 后续迁移）
    const KNOWN = new Set([
      'env_status', 'test_type', 'init_prompt', 'report_time', 'init_time',
      'total', 'pending', 'actionable_count', 'suspected_bug', 'known_bug',
      'known_non_bug', 'error_msg', 'raw_report', 'csc_raw_content',
      'codex_thread_id', 'ops_progress_stage', 'ops_progress_done',
      'ops_progress_total', 'ops_nudge_count', 'stop_reason', 'retry_of_run_id',
      'create_time', 'run_deadline', 'last_progress_at', 'last_runtime_contact_at',
      'report_hash', 'source_report_revision', 'machine_revision',
      'report_protocol_version', 'check_completeness', 'completion_source',
      'trigger_type',
    ]);
    const unknown = assigned.filter(c => !KNOWN.has(c));
    expect(unknown).toEqual([]);
    expect(assigned.length).toBeGreaterThan(10);
  });

  test('前端按钮已接到该接口', () => {
    const dir = path.join(__dirname, '../../frontend/src/modules/testclaw-detail');
    const modal = fs.readFileSync(path.join(dir, 'TestclawRerunModal.vue'), 'utf8');
    expect(modal).toContain("tcRequest('POST', tcResultPath(id, '/rerun'), tcRerunPayload(picked))");
    const page = fs.readFileSync(path.join(dir, 'TestclawDetailPage.vue'), 'utf8');
    expect(page).toContain('<TestclawRerunModal');
    expect(page).toContain('w.tcRerunInspection = openRerun;');
  });

  test('详情页按钮存在', () => {
    const page = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/modules/testclaw-detail/TestclawDetailPage.vue'), 'utf8');
    expect(page).toContain('@click="openRerun"');
    expect(page).toContain('重新执行运维');
  });
});

describe('异常描述截断 · 防 TEXT 撑爆', () => {
    const fsx = require('fs');
    const pathx = require('path');
    const root = pathx.join(__dirname, '../..');
    const src = fsx.readFileSync(pathx.join(root, 'Service/dfx_platform/report_ingest.js'), 'utf8');
    const yaml = fsx.readFileSync(pathx.join(root, 'config/report.yaml'), 'utf8');

    // 一条超长异常不能让整份报告入库失败
    test('按 UTF-8 字节截断，不是按字符', () => {
        expect(src).toContain('function truncateUtf8(text, maxBytes)');
        expect(src).toContain("Buffer.from(String(text), 'utf8')");
        // 截断后不能留下半个多字节字符
        expect(src).toContain('replace(');
        expect(src).toContain('FFFD');
    });

    test('超长时带可读提示，并指向 raw_data', () => {
        expect(src).toContain('function capDescription(description)');
        expect(src).toContain('描述超长已截断');
        expect(src).toContain('完整内容见 raw_data');
    });

    test('上限来自配置，缺省 60000 字节', () => {
        expect(src).toContain('cfg.loadReportConfig().anomaly_description_max_bytes');
        expect(src).toContain('|| 60000');
        expect(yaml).toContain('anomaly_description_max_bytes: 60000');
    });

    test('extractMachineFields 写库前必须过 capDescription', () => {
        // 关键：不能用裸的 (raw.all_descriptions||[])[0] 直接入库
        expect(src).toContain('const description = capDescription(');
    });

    test('上限低于 TEXT(65535)，留出余量', () => {
        const m = /anomaly_description_max_bytes:\s*(\d+)/.exec(yaml);
        expect(m).toBeTruthy();
        const max = Number(m[1]);
        expect(max).toBeGreaterThan(0);
        expect(max).toBeLessThan(65535);
    });
});
