/**
 * 各业务域 API 模块测试：保证 URL/请求方法/请求头/请求体与错误文案口径与迁移前一致。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getSpecialCheckItem,
  getSpecialChecks,
  syncSpecialChecks,
} from './specialCheck';
import {
  getProductLibraryCard,
  getProductLibraryCards,
  getProductLibraryOverview,
} from './productLibrary';
import { getModelCatalog, getModelSpec } from './modelLibrary';
import {
  describeElError,
  getExperienceCommits,
  getExperienceFile,
  getExperienceFiles,
  getExperienceIds,
  getExperienceStats,
  searchExperience,
} from './knowledgeLibrary';
import { acgUpgradeApi, upgradeApi, uploadUpgradePackage } from './upgrades';
import {
  ackMonitorAlert,
  getMonitorAlertHistory,
  getMonitorAlerts,
  getMonitorHostDashboard,
  getMonitorInventory,
  getMonitorOnboardingOverview,
  getMonitorOverview,
  submitMonitorOnboarding,
} from './monitoring';
import { getPlanGrid, savePlanGrid } from './testPlan';
import { DASHBOARD_SOURCES, DASHBOARD_TIMEOUT_MS, getDashboardSource } from './dashboard';
import { PERSONNEL_ENDPOINTS, fetchPersonnelResource } from './personnel';
import {
  getOwnershipAssignments,
  getSystemInfo,
  syncOwnershipAssignments,
  updateOwnershipAssignment,
} from './system';
import { fetchResourcePoolList, postUpgradeCheckVms } from './environments';
import { validateCrhToken } from './settings';
import { deleteAiSession, getSessionPermissions } from './aiAssistant';

interface Reply {
  body: unknown;
  ok?: boolean;
  status?: number;
}

interface FetchCall {
  url: string;
  init?: RequestInit;
}

let calls: FetchCall[] = [];

function installFetch(handler: (url: string, init?: RequestInit) => Reply) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    const reply = handler(input, init);
    return Promise.resolve({
      ok: reply.ok ?? true,
      status: reply.status ?? 200,
      json: async () => reply.body,
    });
  }));
}

beforeEach(() => {
  delete window.__OPS_BASE__;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete window.__OPS_BASE__;
});

describe('specialCheck 域', () => {
  it('列表/同步/详情 URL 与方法正确，凭据 same-origin', async () => {
    installFetch((url) => {
      if (url.endsWith('/sync')) return { body: { success: true, stale: false } };
      if (url === '/api/testclaw/special-checks') {
        return { body: { success: true, items: [{ id: 'SC-01' }], revision: 'abc1234' } };
      }
      return { body: { success: true, item: { id: 'SC 01' } } };
    });

    await expect(getSpecialChecks()).resolves.toMatchObject({ revision: 'abc1234' });
    await expect(syncSpecialChecks()).resolves.toMatchObject({ stale: false });
    await expect(getSpecialCheckItem('SC 01')).resolves.toMatchObject({ item: { id: 'SC 01' } });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/testclaw/special-checks',
      '/api/testclaw/special-checks/sync',
      '/api/testclaw/special-checks/SC%2001',
    ]);
    expect(calls[0].init?.credentials).toBe('same-origin');
    expect(calls[1].init?.method).toBe('POST');
    expect(calls[2].init?.method).toBeUndefined();
  });

  it('错误文案 message || error || HTTP status（非 JSON 回退 {} 后仍按状态报错）', async () => {
    installFetch(() => ({ body: { success: false, message: 'm', error: 'e' }, ok: false, status: 500 }));
    await expect(getSpecialChecks()).rejects.toMatchObject({ message: 'm', status: 500 });

    installFetch(() => ({ body: { success: false, error: 'e' } }));
    await expect(getSpecialChecks()).rejects.toMatchObject({ message: 'e', status: 200 });

    installFetch(() => ({ body: {}, ok: true }));
    await expect(getSpecialChecks()).rejects.toMatchObject({ message: 'HTTP 200', status: 200 });
  });
});

describe('productLibrary 域', () => {
  it('overview/cards/card 的 URL 与错误口径', async () => {
    installFetch((url) => {
      if (url === '/api/testclaw/product-library/overview') return { body: { success: true, revision: 'r1' } };
      if (url.startsWith('/api/testclaw/product-library/cards?')) return { body: { success: true, data: [], total: 0 } };
      return { body: { success: true, card: { knowledge_id: 'K 1' } } };
    });
    const query = new URLSearchParams({ page: '2', limit: '50', search: 'x' });

    await expect(getProductLibraryOverview()).resolves.toMatchObject({ revision: 'r1' });
    await expect(getProductLibraryCards(query)).resolves.toMatchObject({ total: 0 });
    await expect(getProductLibraryCard('K 1')).resolves.toMatchObject({ card: { knowledge_id: 'K 1' } });
    expect(calls.map((c) => c.url)).toEqual([
      '/api/testclaw/product-library/overview',
      '/api/testclaw/product-library/cards?page=2&limit=50&search=x',
      '/api/testclaw/product-library/cards/K%201',
    ]);

    installFetch(() => ({ body: { success: false, detail: 'd', error: 'e' }, ok: false, status: 503 }));
    await expect(getProductLibraryOverview()).rejects.toMatchObject({ message: 'd', status: 503 });

    installFetch(() => ({ body: { success: false, error: 'e' }, status: 200 }));
    await expect(getProductLibraryOverview()).rejects.toMatchObject({ message: 'e', status: 200 });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(getProductLibraryOverview()).rejects.toMatchObject({ message: 'HTTP 500', status: 500 });
  });
});

describe('modelLibrary 域', () => {
  it('目录与 spec：Accept 头、signal 透传、URL 编码', async () => {
    const catalog = { summary: { models: 1, specs: 1, interfaces: 0 }, models: [] };
    installFetch((url) => {
      if (url === '/api/testclaw/model-library') return { body: { success: true, data: catalog } };
      return { body: { success: true, data: { id: 'net/ping', name: 'Ping' } } };
    });
    const controller = new AbortController();

    await expect(getModelCatalog(controller.signal)).resolves.toEqual(catalog);
    await expect(getModelSpec('net/ping', controller.signal)).resolves.toMatchObject({ name: 'Ping' });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/testclaw/model-library',
      '/api/testclaw/model-library/spec?id=net%2Fping',
    ]);
    expect(calls[0].init?.headers).toEqual({ Accept: 'application/json' });
    expect(calls[0].init?.signal).toBe(controller.signal);
  });

  it('目录结构不完整与错误文案保持旧口径', async () => {
    installFetch(() => ({ body: { success: true, data: { summary: { models: 1 } } } }));
    await expect(getModelCatalog()).rejects.toThrow('服务返回的模型目录不完整，请刷新重试。');

    installFetch(() => ({ body: { success: false, message: 'boom' }, ok: false, status: 500 }));
    await expect(getModelCatalog()).rejects.toMatchObject({ message: 'boom', status: 500 });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(getModelSpec('x')).rejects.toMatchObject({ message: 'HTTP 500', status: 500 });
  });
});

describe('knowledgeLibrary 域', () => {
  it('错误码翻译成人话，未知码原样返回，缺省未知错误', () => {
    expect(describeElError('REPO_UNAVAILABLE')).toBe('经验仓库暂不可用');
    expect(describeElError('REVIEW_AUTH_BYPASS_MOCK')).toContain('内网免登录白名单');
    expect(describeElError('CUSTOM_CODE')).toBe('CUSTOM_CODE');
    expect(describeElError(undefined)).toBe('未知错误');
  });

  it('files/file/search/stats/commits 的 URL 与编码保持旧口径', async () => {
    installFetch((url) => {
      if (url.endsWith('/files')) return { body: { success: true, files: [{ path: 'a.md' }], branch: 'main' } };
      if (url.includes('/files/')) return { body: { success: true, content: '# 标题' } };
      if (url.includes('/search?')) return { body: { success: true, hits: [{ path: 'a.md' }] } };
      if (url.endsWith('/stats')) return { body: { success: true, total: 2 } };
      return { body: { success: true, commits: [], limit: 20 } };
    });

    await expect(getExperienceFiles()).resolves.toMatchObject({ branch: 'main' });
    await expect(getExperienceFile('HCI/节点 经验.md')).resolves.toMatchObject({ content: '# 标题' });
    await expect(searchExperience('节点', 1)).resolves.toMatchObject({ hits: [{ path: 'a.md' }] });
    await expect(searchExperience('节点')).resolves.toMatchObject({ hits: [{ path: 'a.md' }] });
    await expect(getExperienceStats()).resolves.toMatchObject({ total: 2 });
    await expect(getExperienceCommits()).resolves.toMatchObject({ limit: 20 });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/testclaw/experience-library/files',
      '/api/testclaw/experience-library/files/HCI/%E8%8A%82%E7%82%B9%20%E7%BB%8F%E9%AA%8C.md',
      `/api/testclaw/experience-library/search?q=${encodeURIComponent('节点')}&limit=1`,
      `/api/testclaw/experience-library/search?q=${encodeURIComponent('节点')}`,
      '/api/testclaw/experience-library/stats',
      '/api/testclaw/experience-library/commits?limit=20',
    ]);
  });

  it('ids 索引只认 success/ids，非 2xx 或失败时返回空对象或抛错交调用方兜底', async () => {
    installFetch(() => ({ body: { success: true, ids: { abcd1234: 'a.md' } } }));
    await expect(getExperienceIds()).resolves.toEqual({ abcd1234: 'a.md' });

    installFetch(() => ({ body: { success: false }, ok: false, status: 503 }));
    await expect(getExperienceIds()).resolves.toEqual({});
  });

  it('files/search/stats/commits 按 describeElError 翻译错误码，单文件错误不翻译', async () => {
    installFetch(() => ({ body: { success: false, error: 'REPO_UNAVAILABLE' }, ok: false, status: 503 }));
    await expect(getExperienceFiles()).rejects.toMatchObject({ message: '经验仓库暂不可用', status: 503 });
    await expect(searchExperience('x')).rejects.toMatchObject({ message: '经验仓库暂不可用' });
    await expect(getExperienceStats()).rejects.toMatchObject({ message: '经验仓库暂不可用' });
    await expect(getExperienceCommits()).rejects.toMatchObject({ message: '经验仓库暂不可用' });

    installFetch(() => ({ body: { success: false, error: 'FILE_NOT_FOUND' } }));
    await expect(getExperienceFile('a.md')).rejects.toMatchObject({ message: 'FILE_NOT_FOUND' });

    installFetch(() => ({ body: { success: false } }));
    await expect(getExperienceFile('a.md')).rejects.toMatchObject({ message: '读取失败' });

    installFetch(() => ({ body: { success: false } }));
    await expect(getExperienceFiles()).rejects.toMatchObject({ message: '未知错误' });
  });
});

describe('upgrades 域', () => {
  it('HCI 风格接口：msg 优先、兜底升级请求失败；返回 data 并带产品请求头', async () => {
    installFetch(() => ({ body: { code: 0, data: { role: 'admin' } } }));
    await expect(upgradeApi<{ role: string }>('hci', '/overview')).resolves.toEqual({ role: 'admin' });
    expect(calls[0].url).toBe('/api/platform-upgrade/overview');
    expect(calls[0].init?.headers).toEqual({
      'Content-Type': 'application/json',
      'x-platform-product': 'hci',
    });

    installFetch(() => ({ body: { code: 1, msg: 'm', error: 'e' }, ok: false, status: 500 }));
    await expect(upgradeApi('hci', '/overview')).rejects.toMatchObject({ message: 'm', status: 500 });

    installFetch(() => ({ body: { code: 1, error: 'e' }, ok: false, status: 500 }));
    await expect(upgradeApi('hci', '/overview')).rejects.toMatchObject({ message: 'e' });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(upgradeApi('hci', '/overview')).rejects.toMatchObject({ message: '升级请求失败' });
  });

  it('ACG 风格接口：error 优先、兜底请求失败（HTTP status），非 JSON 响应也走中文兜底', async () => {
    installFetch((url, init) => {
      expect(url).toBe('/api/platform-upgrade/acg-upgrade/batches');
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe('{"name":"批次"}');
      return { body: { code: 0, data: { id: 'b1' } } };
    });
    await expect(
      acgUpgradeApi<{ id: string }>('acg', '/acg-upgrade/batches', 'POST', { name: '批次' }),
    ).resolves.toEqual({ id: 'b1' });

    installFetch(() => ({ body: { code: 1, error: 'e', msg: 'm' }, ok: false, status: 500 }));
    await expect(acgUpgradeApi('acg', '/overview')).rejects.toMatchObject({ message: 'e', status: 500 });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(acgUpgradeApi('acg', '/overview')).rejects.toMatchObject({
      message: '请求失败（HTTP 500）',
      status: 500,
    });

    // 非 JSON 响应（如网关 502 HTML）旧实现 json().catch(() => ({})) 后按中文兜底提示
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: false,
      status: 502,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    })));
    await expect(acgUpgradeApi('acg', '/overview')).rejects.toMatchObject({
      message: '请求失败（HTTP 502）',
      status: 502,
    });
  });

  it('上传升级包：POST FormData（file/version），不带 JSON Content-Type', async () => {
    installFetch(() => ({ body: { code: 0, data: null } }));
    const file = new File(['pkg'], 'pkg.bin', { type: 'application/octet-stream' });
    await uploadUpgradePackage('acg', file, '7.0.3');

    expect(calls[0].url).toBe('/api/platform-upgrade/packages/upload');
    const init = calls[0].init as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'x-platform-product': 'acg' });
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get('version')).toBe('7.0.3');
    expect((form.get('file') as File).name).toBe('pkg.bin');

    installFetch(() => ({ body: { code: 1, error: 'e' }, ok: false, status: 500 }));
    await expect(uploadUpgradePackage('acg', file, '7.0.3')).rejects.toMatchObject({ message: 'e' });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(uploadUpgradePackage('acg', file, '7.0.3')).rejects.toMatchObject({ message: '上传失败' });
  });
});

describe('monitoring 域', () => {
  it('看板/告警/主机看板/接入清单与弹窗的 URL、方法和请求头', async () => {
    installFetch((url) => {
      if (url === '/api/platform-monitor') return { body: { items: [], attempts: [] } };
      if (url === '/api/platform-monitor/alerts') return { body: [] };
      if (url.startsWith('/api/platform-monitor/alerts/history')) return { body: [] };
      if (url === '/api/platform-monitor/alerts/ack') return { body: { key: 'alert-key', acked: true } };
      if (url.includes('/host-dashboard/')) return { body: { panels: [] } };
      return { body: { attempt_id: 'a1' } };
    });
    const signal = new AbortController().signal;

    await getMonitorOverview(signal);
    await getMonitorAlerts(signal);
    await getMonitorHostDashboard(7, '100', '200', signal);
    await getMonitorInventory('hci', signal);
    await getMonitorOnboardingOverview('hci');
    await expect(submitMonitorOnboarding('hci', 'onboard', { env_id: 3 })).resolves.toEqual({ attempt_id: 'a1' });
    await expect(getMonitorAlertHistory(1700000000, 1700086400, signal)).resolves.toEqual([]);
    await expect(ackMonitorAlert('alert-key')).resolves.toEqual({ key: 'alert-key', acked: true });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/platform-monitor',
      '/api/platform-monitor/alerts',
      '/api/platform-monitor/host-dashboard/7?start=100&end=200',
      '/api/platform-monitor',
      '/api/platform-monitor',
      '/api/platform-monitor/onboard',
      '/api/platform-monitor/alerts/history?start=1700000000&end=1700086400',
      '/api/platform-monitor/alerts/ack',
    ]);
    expect(calls[3].init?.headers).toEqual({ 'x-platform-product': 'hci' });
    expect(calls[4].init?.method).toBe('GET');
    expect(calls[4].init?.headers).toEqual({
      'x-platform-product': 'hci',
      'Content-Type': 'application/json',
    });
    expect(calls[5].init?.method).toBe('POST');
    expect(calls[5].init?.body).toBe('{"env_id":3}');
    expect(calls[7].init?.method).toBe('POST');
    expect(calls[7].init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(calls[7].init?.body).toBe('{"key":"alert-key"}');
  });

  it('错误文案取 error 字段，缺失时按接口兜底', async () => {
    installFetch(() => ({ body: { error: '上游不可用' }, ok: false, status: 502 }));
    await expect(getMonitorOverview(new AbortController().signal)).rejects.toMatchObject({ message: '上游不可用' });

    installFetch(() => ({ body: {}, ok: false, status: 503 }));
    await expect(getMonitorAlerts(new AbortController().signal)).rejects.toMatchObject({ message: '监控查询失败' });
    await expect(getMonitorInventory('hci', new AbortController().signal)).rejects.toMatchObject({
      message: '读取接入清单失败',
    });
    await expect(getMonitorOnboardingOverview('hci')).rejects.toMatchObject({ message: '监控平台请求失败' });
    await expect(
      getMonitorAlertHistory(1700000000, 1700086400, new AbortController().signal),
    ).rejects.toMatchObject({ message: '监控查询失败' });
    await expect(ackMonitorAlert('alert-key')).rejects.toMatchObject({ message: '告警确认失败' });
  });
});

describe('testPlan 域', () => {
  it('读取按年份带查询串，保存 PUT JSON 载荷', async () => {
    installFetch(() => ({ body: { success: true, year: 2026, grid: null } }));
    await getPlanGrid(2026);
    expect(calls[0].url).toBe('/api/test-plan/grid?year=2026');
    expect(calls[0].init?.headers).toEqual({ Accept: 'application/json' });

    installFetch(() => ({ body: { success: true, year: 2027, grid: { rowCount: 1 } } }));
    await savePlanGrid(2027, { rowCount: 1 });
    expect(calls[0].url).toBe('/api/test-plan/grid');
    expect(calls[0].init?.method).toBe('PUT');
    expect(calls[0].init?.body).toBe('{"year":2027,"grid":{"rowCount":1}}');
    expect(calls[0].init?.headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    });
  });

  it('错误文案 detail || error || HTTP status', async () => {
    installFetch(() => ({ body: { success: false, detail: '读取失败' }, ok: false, status: 500 }));
    await expect(getPlanGrid(2026)).rejects.toMatchObject({ message: '读取失败', status: 500 });

    installFetch(() => ({ body: { success: false, error: '保存失败' }, ok: false, status: 500 }));
    await expect(savePlanGrid(2026, {})).rejects.toMatchObject({ message: '保存失败' });

    installFetch(() => ({ body: {}, ok: false, status: 503 }));
    await expect(getPlanGrid(2026)).rejects.toMatchObject({ message: 'HTTP 503' });
  });
});

describe('dashboard 域', () => {
  it('7 个统计接口路径与单请求 10 秒超时配置保持不变', async () => {
    expect(DASHBOARD_TIMEOUT_MS).toBe(10_000);
    expect(DASHBOARD_SOURCES.map(([key]) => key)).toEqual([
      'monitor', 'health', 'ops', 'pipelineStats', 'testclaw', 'anomalies', 'envStats',
    ]);
    installFetch(() => ({ body: { suite: { total: 1 } } }));
    const signal = new AbortController().signal;
    await expect(getDashboardSource('/api/dashboard/summary', signal)).resolves.toEqual({ suite: { total: 1 } });
    const init = calls[0].init as RequestInit;
    expect(calls[0].url).toBe('/api/dashboard/summary');
    expect(init.credentials).toBe('same-origin');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal).not.toBe(signal);
  });

  it('非 2xx、非对象、带 error 或 success=false 按原口径报错', async () => {
    installFetch(() => ({ body: { error: 'x' }, ok: false, status: 503 }));
    await expect(getDashboardSource('/api/dashboard/summary')).rejects.toMatchObject({ message: 'HTTP 503' });

    installFetch(() => ({ body: [] }));
    await expect(getDashboardSource('/api/dashboard/summary')).rejects.toMatchObject({ message: '读取统计失败' });

    installFetch(() => ({ body: { error: 'oops' } }));
    await expect(getDashboardSource('/api/dashboard/summary')).rejects.toMatchObject({ message: '读取统计失败' });

    installFetch(() => ({ body: { success: false } }));
    await expect(getDashboardSource('/api/dashboard/summary')).rejects.toMatchObject({ message: '读取统计失败' });
  });
});

describe('personnel 域', () => {
  it('默认取数成功返回 JSON，HTTP 失败记 console.error 并返回 null', async () => {
    installFetch(() => ({ body: { data: [{ id: 1 }] } }));
    await expect(fetchPersonnelResource(PERSONNEL_ENDPOINTS.pipelines)).resolves.toEqual({ data: [{ id: 1 }] });
    expect(calls[0].url).toBe('/api/pipelines?limit=1000');
    expect(Object.values(PERSONNEL_ENDPOINTS)).toEqual([
      '/api/pipelines?limit=1000',
      '/api/ops/overview-stats',
    ]);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    installFetch(() => ({ body: {}, ok: false, status: 503 }));
    await expect(fetchPersonnelResource(PERSONNEL_ENDPOINTS.overviewStats)).resolves.toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('system 域', () => {
  it('system-info 不因非 2xx 抛错；归属接口 GET/PUT/POST 口径不变', async () => {
    installFetch(() => ({ body: { isProduction: false }, ok: false, status: 500 }));
    await expect(getSystemInfo()).resolves.toEqual({ isProduction: false });
    expect(calls[0].url).toBe('/api/system-info');

    calls = [];
    vi.stubGlobal('fetch', vi.fn((input: string) => {
      calls.push({ url: input });
      return Promise.resolve({
        ok: false,
        status: 502,
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      });
    }));
    await expect(getSystemInfo()).resolves.toEqual({});
    expect(calls.map((c) => c.url)).toEqual(['/api/system-info']);

    installFetch((_url, init) => {
      if (init?.method === 'PUT') return { body: { code: 'hci' } };
      if (init?.method === 'POST') return { body: { assigned: 2, remaining: 1 } };
      return { body: { items: [] } };
    });
    await expect(getOwnershipAssignments()).resolves.toEqual({ items: [] });
    await expect(updateOwnershipAssignment(5, 'hci', 'scp')).resolves.toEqual({ code: 'hci' });
    await expect(syncOwnershipAssignments()).resolves.toEqual({ assigned: 2, remaining: 1 });

    expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET /api/platform-products/assignments',
      'PUT /api/platform-products/assignments/5',
      'POST /api/platform-products/sync',
    ]);
    expect(calls[1].init?.body).toBe('{"code":"hci","previous":"scp"}');
    expect(calls[2].init?.body).toBe('{}');

    installFetch(() => ({ body: { error: '无权限' }, ok: false, status: 403 }));
    await expect(getOwnershipAssignments()).rejects.toMatchObject({ message: '无权限', status: 403 });

    installFetch(() => ({ body: {}, ok: false, status: 500 }));
    await expect(syncOwnershipAssignments()).rejects.toMatchObject({ message: '请求失败', status: 500 });
  });
});

describe('敏感参数不进 URL：资源池 / 令牌 / 虚拟机预检 / 运行时工作区', () => {
  it('资源池筛选参数只做一次 JSON 编码', async () => {
    installFetch(() => ({ body: { data: [], total: 0 } }));
    const filter = { keyword: 'a&b=c', page: 1 };
    await fetchResourcePoolList(filter);
    expect(calls).toHaveLength(1);
    const url = calls[0].url;
    expect(url.startsWith('/api/resource-pool/list?filter=')).toBe(true);
    const raw = url.slice(url.indexOf('filter=') + 'filter='.length);
    expect(raw).not.toContain('%25');
    expect(JSON.parse(decodeURIComponent(raw))).toEqual(filter);
  });

  it('CRH 令牌校验走 POST 请求体，URL 不携带令牌', async () => {
    installFetch(() => ({ body: { code: 0, data: { valid: true } } }));
    await validateCrhToken('ipd-token-123', 'Bearer abc');
    expect(calls[0].url).toBe('/api/crh/validate-token');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBe('{"ipd_token":"ipd-token-123","authorization":"Bearer abc"}');
  });

  it('升级前虚拟机预检走 POST 请求体，密码不进 URL', async () => {
    installFetch(() => ({ body: {} }));
    const res = await postUpgradeCheckVms('10.0.0.1', 'root', 'secret-pass');
    expect(res.ok).toBe(true);
    expect(calls[0].url).toBe('/api/upgrade/check-vms');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBe('{"clusterIp":"10.0.0.1","username":"root","password":"secret-pass"}');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(calls[0].init?.credentials).toBe('same-origin');
    expect(calls[0].url).not.toContain('secret-pass');
  });

  it('会话权限与会话删除按当前工作区带 workspace_agent_id，且 cid 正确编码', async () => {
    installFetch((url) => ({ body: url.includes('/permissions') ? { permissions: [] } : {} }));
    await getSessionPermissions('c 1', 6);
    await deleteAiSession('c 1', '6');
    await getSessionPermissions('c2');
    expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET /api/ai/sessions/c%201/permissions?workspace_agent_id=6',
      'DELETE /api/ai/sessions/c%201?workspace_agent_id=6',
      'GET /api/ai/sessions/c2/permissions',
    ]);
  });
});
