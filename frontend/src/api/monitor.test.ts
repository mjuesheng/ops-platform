/**
 * 监控中心（legacy /api/monitor/*、/api/mysql-monitor/*）API 层测试：
 * 保证 URL、请求方法、参数名、请求体与错误文案口径与旧 Web_UI/common/api.js 一致。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addLeakExcludedProcess,
  addLeakKnownAnnotation,
  checkMysqlMonitor,
  copyProcessTemplate,
  createCustomEnvEnv,
  deleteProcessTemplate,
  disableMonitor,
  enableMonitor,
  getAllPrometheusProcesses,
  getLeakExcludedProcesses,
  getLeakKnownAnnotations,
  getLeakList,
  getMonitorCapacity,
  getMonitorList,
  getMonitorMetrics,
  getMonitorProcessesConfig,
  getMonitorProductTypes,
  getMonitorStats,
  getMonitorStatus,
  getMysqlMonitorOverview,
  getNetworkOverview,
  getNodeProcessCount,
  getProcessTemplates,
  getResourceLeakCheck,
  getStorageOverview,
  queryMonitorMetrics,
  removeLeakExcludedProcess,
  removeLeakKnownAnnotation,
  restartMonitor,
  saveMonitorMetrics,
  saveMonitorProcessesConfig,
  saveProcessTemplate,
  updateLeakKnownAnnotation,
} from './monitor';

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let calls: FetchCall[] = [];

function installFetch(body: unknown, ok = true, status = 200): void {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      calls.push({ url: input, init });
      return Promise.resolve({ ok, status, json: async () => body });
    }),
  );
}

beforeEach(() => {
  installFetch({ code: 0, msg: 'ok', data: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function lastCall(): FetchCall {
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1];
}

function parsedBody(call: FetchCall): unknown {
  return JSON.parse(String(call.init?.body ?? '{}'));
}

describe('监控环境接口', () => {
  it('getMonitorCapacity / getMonitorList 走 GET 且不带多余参数', async () => {
    await getMonitorCapacity();
    expect(lastCall().url).toBe('/api/monitor/capacity');
    expect(lastCall().init?.method ?? 'GET').toBe('GET');

    await getMonitorList();
    expect(lastCall().url).toBe('/api/monitor/list');
  });

  it('enableMonitor 传 clusterIp/monitor_port/monitor_processes，端口缺省 9100', async () => {
    await enableMonitor('10.0.0.1', undefined, '/sf/a,/sf/b');
    const call = lastCall();
    expect(call.url).toBe('/api/monitor/enable');
    expect(call.init?.method).toBe('POST');
    expect(parsedBody(call)).toEqual({
      clusterIp: '10.0.0.1',
      monitor_port: 9100,
      monitor_processes: '/sf/a,/sf/b',
    });
  });

  it('disableMonitor / restartMonitor 以 clusterIp 为请求体 POST', async () => {
    await disableMonitor('10.0.0.1');
    expect(lastCall().url).toBe('/api/monitor/disable');
    expect(parsedBody(lastCall())).toEqual({ clusterIp: '10.0.0.1' });

    await restartMonitor('10.0.0.1');
    expect(lastCall().url).toBe('/api/monitor/restart');
    expect(parsedBody(lastCall())).toEqual({ clusterIp: '10.0.0.1' });
  });
});

describe('监控详情接口', () => {
  it('status/stats/metrics 路径包含编码后的 clusterIp', async () => {
    await getMonitorStatus('10.0.0.1');
    expect(lastCall().url).toBe('/api/monitor/status/10.0.0.1');

    await getMonitorStats('10.0.0.1');
    expect(lastCall().url).toBe('/api/monitor/stats/10.0.0.1');

    await getMonitorMetrics('10.0.0.1');
    expect(lastCall().url).toBe('/api/monitor/metrics/10.0.0.1');
  });

  it('queryMonitorMetrics 把 clusterIp 与 expr 放入查询串', async () => {
    await queryMonitorMetrics('10.0.0.1', 'node_load1{instance="10.0.0.1:9100"}');
    const url = decodeURIComponent(lastCall().url);
    expect(url).toContain('/api/monitor/query?');
    expect(url).toContain('clusterIp=10.0.0.1');
    expect(url).toContain('expr=node_load1{instance="10.0.0.1:9100"}');
  });

  it('saveMonitorMetrics 用 PUT 并把 metrics 数组（或 null）包在 body 中', async () => {
    await saveMonitorMetrics('10.0.0.1', ['cpu', 'mem']);
    expect(lastCall().url).toBe('/api/monitor/metrics/10.0.0.1');
    expect(lastCall().init?.method).toBe('PUT');
    expect(parsedBody(lastCall())).toEqual({ metrics: ['cpu', 'mem'] });

    await saveMonitorMetrics('10.0.0.1', null);
    expect(parsedBody(lastCall())).toEqual({ metrics: null });
  });
});

describe('进程配置与模板接口', () => {
  it('getMonitorProcessesConfig 用 POST 请求体传 clusterIp 与扫描参数（含 custom_nodes）', async () => {
    await getMonitorProcessesConfig('10.0.0.1', { page: 1, pageSize: 2000, groupBy: 'all', custom_nodes: '[{"nodeIp":"10.0.0.2"}]' });
    const call = lastCall();
    expect(call.url).toBe('/api/monitor/processes/config/scan');
    expect(call.init?.method).toBe('POST');
    expect(parsedBody(call)).toEqual({
      clusterIp: '10.0.0.1',
      page: 1,
      pageSize: 2000,
      groupBy: 'all',
      custom_nodes: '[{"nodeIp":"10.0.0.2"}]',
    });
    expect(call.url).not.toContain('custom_nodes');
  });

  it('saveMonitorProcessesConfig POST clusterIp/monitor_processes/monitor_port', async () => {
    await saveMonitorProcessesConfig('10.0.0.1', '/sf/a', 9254);
    const call = lastCall();
    expect(call.url).toBe('/api/monitor/processes/config');
    expect(call.init?.method).toBe('POST');
    expect(parsedBody(call)).toEqual({
      clusterIp: '10.0.0.1',
      monitor_processes: '/sf/a',
      monitor_port: 9254,
    });
  });

  it('createCustomEnvEnv POST /api/monitor/custom-env 原样传 body', async () => {
    const body = { cluster_ip: '10.0.0.1', product: 'hci', nodes: [], monitor_port: 9100, monitor_processes: '/sf/a' };
    await createCustomEnvEnv(body);
    expect(lastCall().url).toBe('/api/monitor/custom-env');
    expect(parsedBody(lastCall())).toEqual(body);
  });

  it('模板列表/保存/复制/删除 路径与方法正确', async () => {
    await getProcessTemplates();
    expect(lastCall().url).toBe('/api/monitor/processes/templates');

    await saveProcessTemplate('hci', '6.12.0', { description: 'd', essential: ['/sf/a'], optional: [] });
    expect(lastCall().url).toBe('/api/monitor/processes/templates');
    expect(lastCall().init?.method).toBe('POST');
    expect(parsedBody(lastCall())).toEqual({
      product: 'hci',
      name: '6.12.0',
      description: 'd',
      essential: ['/sf/a'],
      optional: [],
    });

    await copyProcessTemplate('hci', '6.12.0', '6.12.0-copy');
    expect(lastCall().url).toBe('/api/monitor/processes/templates/copy');
    expect(lastCall().init?.method).toBe('POST');
    expect(parsedBody(lastCall())).toEqual({ product: 'hci', sourceName: '6.12.0', targetName: '6.12.0-copy' });

    await deleteProcessTemplate('hci', '6.12.0');
    expect(lastCall().url).toContain('/api/monitor/processes/templates?');
    expect(lastCall().init?.method).toBe('DELETE');
    expect(decodeURIComponent(lastCall().url)).toContain('product=hci');
    expect(decodeURIComponent(lastCall().url)).toContain('name=6.12.0');
  });

  it('产品类型/存储/网络总览 走 GET', async () => {
    await getMonitorProductTypes();
    expect(lastCall().url).toBe('/api/monitor/product-types');
    await getStorageOverview();
    expect(lastCall().url).toBe('/api/monitor/storage-overview');
    await getNetworkOverview();
    expect(lastCall().url).toBe('/api/monitor/network-overview');
  });
});

describe('泄露检测接口', () => {
  it('getLeakList 省略空 clusterIp 与 type=all，阈值映射到 minAnnualRise/minTotalRise', async () => {
    await getLeakList({ type: 'all', threshold: 0.9, annualRise: 0.5, totalRise: 0.05 });
    let url = decodeURIComponent(lastCall().url);
    expect(url).toContain('/api/monitor/leak-list?');
    expect(url).toContain('threshold=0.9');
    expect(url).toContain('minAnnualRise=0.5');
    expect(url).toContain('minTotalRise=0.05');
    expect(url).not.toContain('clusterIp=');
    expect(url).not.toContain('type=');
  });

  it('getLeakList 传入 clusterIp 与 memory 类型时携带对应参数', async () => {
    await getLeakList({ clusterIp: '10.0.0.1', type: 'memory', threshold: 0.8, dailyRise: 0.01 });
    const url = decodeURIComponent(lastCall().url);
    expect(url).toContain('clusterIp=10.0.0.1');
    expect(url).toContain('type=memory');
    expect(url).toContain('threshold=0.8');
    expect(url).toContain('minDailyRise=0.01');
  });

  it('getResourceLeakCheck / getNodeProcessCount 查询参数正确', async () => {
    await getResourceLeakCheck('10.0.0.1', 7);
    const url = decodeURIComponent(lastCall().url);
    expect(url).toContain('/api/monitor/resource-leak-check?');
    expect(url).toContain('clusterIp=10.0.0.1');
    expect(url).toContain('days=7');

    await getNodeProcessCount('10.0.0.2');
    const countUrl = decodeURIComponent(lastCall().url);
    expect(countUrl).toContain('/api/monitor/node-process-count?');
    expect(countUrl).toContain('nodeIp=10.0.0.2');
  });

  it('排除进程增删查：POST body / DELETE query / GET 列表', async () => {
    await getAllPrometheusProcesses();
    expect(lastCall().url).toBe('/api/monitor/processes/all');

    await getLeakExcludedProcesses();
    expect(lastCall().url).toBe('/api/monitor/leak-excluded-processes');

    await addLeakExcludedProcess('G2H', '业务常驻');
    expect(lastCall().url).toBe('/api/monitor/leak-excluded-processes');
    expect(lastCall().init?.method).toBe('POST');
    expect(parsedBody(lastCall())).toEqual({ pattern: 'G2H', reason: '业务常驻' });

    await removeLeakExcludedProcess('G2H');
    expect(lastCall().url).toContain('/api/monitor/leak-excluded-processes?');
    expect(lastCall().init?.method).toBe('DELETE');
    expect(decodeURIComponent(lastCall().url)).toContain('pattern=G2H');
  });

  it('已知标注增删改查：POST/PUT body 含 td_id，DELETE query', async () => {
    await getLeakKnownAnnotations();
    expect(lastCall().url).toBe('/api/monitor/leak-known-annotations');

    await addLeakKnownAnnotation('G2H', '常驻', 'TD123');
    expect(lastCall().init?.method).toBe('POST');
    expect(parsedBody(lastCall())).toEqual({ pattern: 'G2H', reason: '常驻', td_id: 'TD123' });

    await updateLeakKnownAnnotation('G2H', '常驻2', 'TD456');
    expect(lastCall().init?.method).toBe('PUT');
    expect(parsedBody(lastCall())).toEqual({ pattern: 'G2H', reason: '常驻2', td_id: 'TD456' });

    await removeLeakKnownAnnotation('G2H');
    expect(lastCall().init?.method).toBe('DELETE');
    expect(decodeURIComponent(lastCall().url)).toContain('pattern=G2H');
  });
});

describe('MySQL 进程监控接口', () => {
  it('overview 返回原始对象；check 用 POST 空 body', async () => {
    installFetch({ run_at: '2026-12-18 05:00', envs: [], targets: [] });
    const overview = await getMysqlMonitorOverview();
    expect(lastCall().url).toBe('/api/mysql-monitor/overview');
    expect(overview.run_at).toBe('2026-12-18 05:00');

    installFetch({ summary: { total: 1, hit: 0 } });
    await checkMysqlMonitor();
    expect(lastCall().url).toBe('/api/mysql-monitor/check');
    expect(lastCall().init?.method).toBe('POST');
    expect(parsedBody(lastCall())).toEqual({});
  });

  it('失败时按 HTTP 状态与 error 字段抛出可读文案', async () => {
    installFetch({ error: '未授权' }, false, 403);
    await expect(getMysqlMonitorOverview()).rejects.toThrow('未授权');

    installFetch({}, false, 502);
    await expect(getMysqlMonitorOverview()).rejects.toThrow('HTTP 502');
  });
});
