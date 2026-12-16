'use strict';

const request = require('supertest');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 节点执行层全部打桩：真实实现会走 ssh，测试里只关心下发了什么命令、返回怎么被解析
jest.mock('../../Service/api_server/modules/ssh', () => ({
  execCommandOnHost: jest.fn(),
  execCommand: jest.fn(),
  uploadFile: jest.fn(),
  writeRemoteFile: jest.fn(),
  testConnection: jest.fn(),
  isScpProduct: jest.fn().mockReturnValue(false),
  shellQuote: s => `'${String(s).replace(/'/g, `'\\''`)}'`
}));

jest.mock('../../Service/export_service/hardware_db', () => ({
  getClusterAuthInfo: jest.fn(),
  getClusterNodeIps: jest.fn()
}));

const ssh = require('../../Service/api_server/modules/ssh');
const hardwareDb = require('../../Service/export_service/hardware_db');
const mysqlMonitor = require('../../Service/dfx_platform/mysql_monitor');

const { parseHitsInWindow, parseLogTs, setPoolForTest, setScriptCacheForTest } = mysqlMonitor._internal;

const STATUS_RUNNING = '状态：运行中：pid=12345\n累计命中记录：3 条\n';
const STATUS_STOPPED = '状态：未运行\n';

/**
 * 模拟节点命令。systemd 模式（默认）下：
 *   - 探测 systemd 可用性 → SYSTEMD_OK
 *   - systemctl is-active → active / inactive
 *   - 探针 status 子命令 → 仅用于统计命中数
 */
function mockNodeExec({
  systemd = true,
  active = true,
  running = true,
  jsonl = '',
  onMkdirFail = null
} = {}) {
  ssh.execCommandOnHost.mockImplementation(async (host, user, pwd, cmd) => {
    if (onMkdirFail && /mkdir -p/.test(cmd) && onMkdirFail(host)) {
      return { code: 1, output: '', error: 'Permission denied' };
    }
    if (/SYSTEMD_OK/.test(cmd)) {
      return { code: 0, output: systemd ? 'SYSTEMD_OK' : 'NO_SYSTEMD', error: null };
    }
    if (/systemctl is-active/.test(cmd)) {
      return { code: 0, output: active ? 'active' : 'inactive', error: null };
    }
    if (/proc_watch\.py status/.test(cmd)) {
      const out = systemd
        ? (active ? '' : '未运行（无 pid 文件）') + '\n累计命中记录：3 条\n'
        : (running ? STATUS_RUNNING : STATUS_STOPPED);
      return { code: 0, output: out, error: null };
    }
    if (/cat /.test(cmd)) return { code: 0, output: jsonl, error: null };
    return { code: 0, output: '', error: null };
  });
}

function makeFakePool(overrides = {}) {
  const calls = [];
  const query = jest.fn(async (sql, params) => {
    calls.push({ sql, params });
    const s = String(sql);
    if (overrides.query) {
      const r = overrides.query(s, params, calls);
      if (r !== undefined) return r;
    }
    if (/mysql_proc_monitor_target/.test(s) && /^\s*SELECT/i.test(s)) return [[]];
    if (/MAX\(run_at\)/.test(s)) return [[{ run_at: null }]];
    if (/^\s*SELECT/i.test(s)) return [[]];
    return [{ affectedRows: 1 }];
  });
  return { query, calls };
}

function buildApp(pool) {
  mysqlMonitor.init(pool);
  const app = express();
  app.use(express.json());
  app.use(mysqlMonitor.router);
  return app;
}

function tsString(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

beforeEach(() => {
  jest.clearAllMocks();
  setPoolForTest(null);
  setScriptCacheForTest('# fake probe\n');
  hardwareDb.getClusterAuthInfo.mockResolvedValue({ password: '<REDACTED>', productType: 'hci', ssh_user: 'root', ssh_port: 22 });
  hardwareDb.getClusterNodeIps.mockResolvedValue('198.51.100.145,198.51.100.167');
  ssh.execCommandOnHost.mockResolvedValue({ code: 0, output: '', error: null });
});

describe('parseLogTs / parseHitsInWindow', () => {
  test('parseLogTs 把本地时间字符串解析成本地时间', () => {
    const ms = parseLogTs('2026-11-03 05:00:00');
    const expected = new Date(2026, 10, 3, 5, 0, 0).getTime();
    expect(ms).toBe(expected);
  });

  test('parseLogTs 兼容 T 分隔符与非法输入', () => {
    expect(parseLogTs('2026-11-03T05:00:00')).toBe(new Date(2026, 10, 3, 5, 0, 0).getTime());
    expect(parseLogTs('')).toBeNull();
    expect(parseLogTs('not-a-time')).toBeNull();
    expect(parseLogTs('2026-11-03')).toBeNull();
  });

  test('只统计时间窗内的命中，且取第一条命中样本', () => {
    const now = Date.now();
    const lines = [
      { ts: tsString(now - 30 * 3600 * 1000), output: ['pid=1 comm=mysql old'] },   // 窗外
      { ts: tsString(now - 60 * 1000), output: ['pid=92855 comm=mysql /usr/sbin/mysql --defaults-file=/etc/my.cnf'] },
      { ts: tsString(now - 10 * 1000), output: ['pid=2 comm=mysql new'] },
      'garbage-line',
      { ts: 'bad-ts', output: ['ignored'] }
    ].map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n');

    const windowStart = now - 24 * 3600 * 1000;
    const { hits, sample } = parseHitsInWindow(lines, windowStart);
    expect(hits).toBe(2);
    expect(sample).toBe('pid=92855 comm=mysql /usr/sbin/mysql --defaults-file=/etc/my.cnf');
  });

  test('空日志没有命中', () => {
    expect(parseHitsInWindow('', Date.now())).toEqual({ hits: 0, sample: null });
    expect(parseHitsInWindow(null, Date.now())).toEqual({ hits: 0, sample: null });
  });

  test('每个 tick 的命中都计数（探针按秒记录）', () => {
    const now = Date.now();
    const lines = Array.from({ length: 4 }, (_, i) => ({
      ts: tsString(now - (60 - i * 10) * 1000),
      match_count: 1,
      output: [`pid=${i + 1} comm=mysql`]
    })).map(l => JSON.stringify(l)).join('\n');

    const { hits, sample } = parseHitsInWindow(lines, now - 24 * 3600 * 1000);
    expect(hits).toBe(4);
    expect(sample).toBe('pid=1 comm=mysql');
  });
});

describe('POST /api/mysql-monitor/deploy', () => {
  test('缺少 env_ips 返回 400', async () => {
    const app = buildApp(makeFakePool());
    const res = await request(app).post('/api/mysql-monitor/deploy').send({});
    expect(res.status).toBe(400);
    expect(ssh.execCommandOnHost).not.toHaveBeenCalled();
  });

  test('每个节点都下发脚本、写 systemd unit 并 enable，且记录目标环境', async () => {
    const pool = makeFakePool();
    const app = buildApp(pool);
    mockNodeExec();

    const res = await request(app).post('/api/mysql-monitor/deploy').send({
      env_ips: ['198.51.100.12'],
      env_metas: [{ cluster_ip: '198.51.100.12', env_key: '1001', name: 'golden-env', arch: 'ARM' }]
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.remote_dir).toBe('/sf/data/local/ops_mysql');
    expect(res.body.success_count).toBe(1);
    expect(res.body.results[0].status).toBe('success');
    expect(res.body.results[0].nodes).toHaveLength(2);
    expect(res.body.results[0].nodes[0].managed).toBe(true);
    expect(res.body.results[0].nodes[0].service).toBe('proc-watch-mysql');

    const nodes = ssh.execCommandOnHost.mock.calls.map(c => c[0]);
    expect(nodes).toEqual(expect.arrayContaining(['198.51.100.145', '198.51.100.167']));

    const cmds = ssh.execCommandOnHost.mock.calls.map(c => c[3]);
    expect(cmds.some(c => /mkdir -p '\/sf\/data\/local\/ops_mysql'/.test(c))).toBe(true);
    expect(cmds.some(c => /base64 -d > '\/sf\/data\/local\/ops_mysql\/proc_watch\.py'/.test(c))).toBe(true);
    expect(cmds.some(c => /chmod 755/.test(c))).toBe(true);
    // 先停旧实例（含历史裸进程），避免两个探针同时写日志
    expect(cmds.some(c => /proc_watch\.py stop/.test(c))).toBe(true);
    // 清空历史命中日志，避免旧脚本口径的记录被当成当前命中
    const clearCmd = cmds.find(c => /: > .*proc_watch\.jsonl/.test(c));
    expect(clearCmd).toBeDefined();
    expect(clearCmd).toMatch(/: > '\/sf\/data\/local\/ops_mysql\/report\/log\/proc_watch\.log'/);
    // systemd unit 落到 /etc/systemd/system，且 run 参数完整
    const unitWrite = cmds.find(c => /base64 -d > '\/etc\/systemd\/system\/proc-watch-mysql\.service'/.test(c));
    expect(unitWrite).toBeDefined();
    const unit = Buffer.from((unitWrite.match(/'([A-Za-z0-9+/=]+)'/) || [])[1], 'base64').toString('utf8');
    expect(unit).toContain('ExecStart=/usr/bin/env python3 /sf/data/local/ops_mysql/proc_watch.py run');
    expect(unit).not.toContain('--extra-proc');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=multi-user.target');
    // daemon-reload + enable + restart
    expect(cmds.some(c => /systemctl daemon-reload/.test(c) && /systemctl enable/.test(c) && /systemctl restart/.test(c))).toBe(true);
    // systemd 模式不再走裸进程 start
    expect(cmds.some(c => /proc_watch\.py start/.test(c))).toBe(false);

    const upsert = pool.calls.find(c => /INSERT INTO mysql_proc_monitor_target/.test(c.sql));
    expect(upsert).toBeDefined();
    expect(upsert.params[0]).toBe('198.51.100.12');
    expect(upsert.params[1]).toBe('1001');
    expect(upsert.params[3]).toBe('ARM');
    expect(upsert.params[4]).toBe('198.51.100.145,198.51.100.167');
    expect(upsert.params[5]).toBe('success');
  });

  test('节点无 systemd 时明确报失败，不静默降级', async () => {
    const app = buildApp(makeFakePool());
    mockNodeExec({ systemd: false });

    const res = await request(app).post('/api/mysql-monitor/deploy').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.success_count).toBe(0);
    expect(res.body.results[0].status).toBe('failed');
    expect(res.body.results[0].nodes[0].error).toContain('不支持 systemd');
  });

  test('systemctl restart 后服务未 active 视为失败', async () => {
    const app = buildApp(makeFakePool());
    mockNodeExec({ active: false });

    const res = await request(app).post('/api/mysql-monitor/deploy').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.success_count).toBe(0);
    expect(res.body.results[0].status).toBe('failed');
  });

  test('部分节点失败时环境标记 partial 并带上失败节点原因', async () => {
    const app = buildApp(makeFakePool());
    mockNodeExec({ onMkdirFail: host => host === '198.51.100.167' });

    const res = await request(app).post('/api/mysql-monitor/deploy').send({ env_ips: ['198.51.100.12'] });
    expect(res.status).toBe(200);
    expect(res.body.success_count).toBe(0);
    expect(res.body.results[0].status).toBe('partial');
    expect(res.body.results[0].error).toContain('198.51.100.167');
    expect(res.body.results[0].error).toContain('Permission denied');
  });

  test('关闭 systemd 时退回裸进程 start，不写 unit', async () => {
    const config = require('../../config');
    const orig = config.loadMysqlMonitorConfig;
    config.loadMysqlMonitorConfig = () => ({
      ...orig(),
      systemd: { enabled: false, service_name: 'proc-watch-mysql', restart_sec: 10 }
    });
    try {
      const app = buildApp(makeFakePool());
      mockNodeExec({ systemd: false, running: true });

      const res = await request(app).post('/api/mysql-monitor/deploy').send({ env_ips: ['198.51.100.12'] });
      expect(res.body.success_count).toBe(1);
      expect(res.body.results[0].nodes[0].managed).toBe(false);

      const cmds = ssh.execCommandOnHost.mock.calls.map(c => c[3]);
      expect(cmds.some(c => /proc_watch\.py start/.test(c))).toBe(true);
      expect(cmds.some(c => /--extra-proc/.test(c))).toBe(false);
      expect(cmds.some(c => /\/etc\/systemd\/system\//.test(c))).toBe(false);
    } finally {
      config.loadMysqlMonitorConfig = orig;
    }
  });

  test('拿不到认证信息时不执行任何节点命令', async () => {
    const pool = makeFakePool();
    const app = buildApp(pool);
    hardwareDb.getClusterAuthInfo.mockResolvedValue({});

    const res = await request(app).post('/api/mysql-monitor/deploy').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.results[0].status).toBe('failed');
    expect(res.body.results[0].error).toContain('认证信息');
    expect(ssh.execCommandOnHost).not.toHaveBeenCalled();
    expect(pool.calls.some(c => /INSERT INTO mysql_proc_monitor_target/.test(c.sql))).toBe(false);
  });
});

describe('POST /api/mysql-monitor/check', () => {
  // systemd 托管时「是否在跑」由 systemctl is-active 决定
  const mockNodes = opts => mockNodeExec(opts);

  test('有命中节点的环境判定为 ok，并逐节点落库', async () => {
    const pool = makeFakePool();
    const app = buildApp(pool);
    const recent = tsString(Date.now() - 60 * 1000);
    mockNodes({
      jsonl: [
        JSON.stringify({ ts: recent, output: ['pid=92855 comm=mysql /usr/sbin/mysql --defaults-file=/etc/my.cnf'] })
      ].join('\n')
    });

    const res = await request(app).post('/api/mysql-monitor/check').send({ env_ips: ['198.51.100.12'] });

    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({ total: 1, hit: 1, absent: 0, unknown: 0, error: 0 });
    expect(res.body.results[0].status).toBe('ok');

    const inserts = pool.calls.filter(c => /INSERT INTO mysql_proc_check_result/.test(c.sql));
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params[0]).toBe('198.51.100.12');
    expect(inserts[0].params[3]).toBe(1); // run_type = 手动
  });

  test('探针在跑但窗口内无命中判定为 absent', async () => {
    const app = buildApp(makeFakePool());
    mockNodes({ jsonl: '' });

    const res = await request(app).post('/api/mysql-monitor/check').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.summary.absent).toBe(1);
    expect(res.body.results[0].status).toBe('absent');
  });

  test('窗口外的历史命中不算数', async () => {
    const app = buildApp(makeFakePool());
    mockNodes({
      jsonl: JSON.stringify({ ts: tsString(Date.now() - 72 * 3600 * 1000), output: ['pid=1 comm=mysql'] })
    });

    const res = await request(app).post('/api/mysql-monitor/check').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.results[0].status).toBe('absent');
  });

  test('服务未 active 判定为 unknown', async () => {
    const app = buildApp(makeFakePool());
    mockNodes({ active: false });

    const res = await request(app).post('/api/mysql-monitor/check').send({ env_ips: ['198.51.100.12'] });
    expect(res.body.summary.unknown).toBe(1);
    expect(res.body.results[0].status).toBe('unknown');
    expect(res.body.results[0].nodes[0].error_msg).toContain('探针未运行');
  });

  test('未传 env_ips 时按已部署目标环境检查', async () => {
    const pool = makeFakePool({
      query: (sql) => {
        if (/FROM mysql_proc_monitor_target WHERE deploy_status <> 'failed'/.test(sql)) {
          return [[{ cluster_ip: '198.51.100.162' }]];
        }
        return undefined;
      }
    });
    const app = buildApp(pool);
    mockNodes({ jsonl: '' });

    const res = await request(app).post('/api/mysql-monitor/check').send({});
    expect(res.status).toBe(200);
    expect(res.body.summary.total).toBe(1);
    expect(res.body.results[0].env_ip).toBe('198.51.100.162');
  });
});

describe('定时任务 runDailyCheck', () => {
  test('未初始化数据库时跳过', async () => {
    setPoolForTest(null);
    await expect(mysqlMonitor.runDailyCheck()).resolves.toBeNull();
  });

  test('只检查已部署成功的环境', async () => {
    const pool = makeFakePool({
      query: (sql) => {
        if (/SELECT cluster_ip FROM mysql_proc_monitor_target WHERE deploy_status IN/.test(sql)) {
          return [[{ cluster_ip: '198.51.100.12' }]];
        }
        return undefined;
      }
    });
    setPoolForTest(pool);
    mockNodeExec();

    const result = await mysqlMonitor.runDailyCheck();
    expect(result.summary.total).toBe(1);
    const inserts = pool.calls.filter(c => /INSERT INTO mysql_proc_check_result/.test(c.sql));
    expect(inserts.length).toBe(2);
    expect(inserts[0].params[3]).toBe(0); // run_type = 定时
  });

  test('没有目标环境时不打任何节点', async () => {
    const pool = makeFakePool();
    setPoolForTest(pool);
    await expect(mysqlMonitor.runDailyCheck()).resolves.toBeNull();
    expect(ssh.execCommandOnHost).not.toHaveBeenCalled();
  });
});

describe('GET /api/mysql-monitor/overview', () => {
  test('没有检查记录时返回空列表', async () => {
    const app = buildApp(makeFakePool());
    const res = await request(app).get('/api/mysql-monitor/overview');
    expect(res.status).toBe(200);
    expect(res.body.run_at).toBeNull();
    expect(res.body.envs).toEqual([]);
  });

  test('按环境聚合命中/未就绪节点', async () => {
    const runAt = new Date(2026, 10, 3, 5, 0, 0);
    const pool = makeFakePool({
      query: (sql) => {
        if (/MAX\(run_at\)/.test(sql)) return [[{ run_at: runAt }]];
        if (/FROM mysql_proc_check_result r/.test(sql)) {
          return [[
            { cluster_ip: '198.51.100.12', node_ip: '198.51.100.145', status: 'ok', hits: 5, sample: 'pid=92855 comm=mysql', error_msg: null, run_type: 0, run_at: runAt, env_name: 'env1', arch: 'ARM', deploy_status: 'success', last_deploy_at: runAt },
            { cluster_ip: '198.51.100.12', node_ip: '198.51.100.167', status: 'unknown', hits: 0, sample: null, error_msg: '探针未运行', run_type: 0, run_at: runAt, env_name: 'env1', arch: 'ARM', deploy_status: 'success', last_deploy_at: runAt }
          ]];
        }
        if (/FROM mysql_proc_monitor_target ORDER BY id/.test(sql)) {
          return [[{ cluster_ip: '198.51.100.12', env_name: 'env1', arch: 'ARM', node_ips: '198.51.100.145,198.51.100.167', deploy_status: 'success', deploy_msg: null, last_deploy_at: runAt }]];
        }
        return undefined;
      }
    });
    const app = buildApp(pool);

    const res = await request(app).get('/api/mysql-monitor/overview');
    expect(res.status).toBe(200);
    expect(res.body.envs).toHaveLength(1);
    const env = res.body.envs[0];
    expect(env.status).toBe('ok');
    expect(env.total_nodes).toBe(2);
    expect(env.hit_nodes).toEqual(['198.51.100.145']);
    expect(env.unknown_nodes).toEqual(['198.51.100.167']);
    expect(res.body.targets).toHaveLength(1);
  });
});

describe('GET /api/mysql-monitor/history', () => {
  test('缺少 cluster_ip 返回 400', async () => {
    const app = buildApp(makeFakePool());
    const res = await request(app).get('/api/mysql-monitor/history');
    expect(res.status).toBe(400);
  });

  test('limit 被夹在 1~200 之间', async () => {
    const pool = makeFakePool();
    const app = buildApp(pool);
    await request(app).get('/api/mysql-monitor/history').query({ cluster_ip: '198.51.100.12', limit: 9999 });
    const q = pool.calls.find(c => /FROM mysql_proc_check_result/.test(c.sql));
    expect(q.params[1]).toBe(200);

    await request(app).get('/api/mysql-monitor/history').query({ cluster_ip: '198.51.100.12', limit: 0 });
    const q2 = pool.calls.filter(c => /FROM mysql_proc_check_result/.test(c.sql))[1];
    expect(q2.params[1]).toBe(20);
  });
});

describe('脚本分发', () => {
  test('部署前会读取仓库内的探针脚本', () => {
    setScriptCacheForTest(null);
    // 走真实读取路径：确认配置里的脚本在本机存在且可编译前的语法无明显问题
    const p = path.join(__dirname, '..', '..', 'scripts', 'mysql_monitor', 'proc_watch.py');
    expect(fs.existsSync(p)).toBe(true);
    const content = fs.readFileSync(p, 'utf8');
    // 只认字面量 mysql 进程，不再识别 goldendb_engine 等额外进程名
    expect(content).not.toContain('--extra-proc');
    expect(content).not.toContain('goldendb');
    expect(content).toContain('MYSQL_PROC_NAMES = {"mysql"}');
    // 保持原脚本行为：每个 tick 命中都写一行
    expect(content).not.toContain('_rotate_if_large');
    // stop 前校验 pid 身份，避免 pid 复用误杀无关进程
    expect(content).toContain('_is_our_run_process');
  });
});
