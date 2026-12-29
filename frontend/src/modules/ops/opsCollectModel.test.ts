import { describe, expect, it } from 'vitest';
import type { CollectEnvConfigRow, CollectLogRow, OpsEnvRow } from '../../api/ops';
import {
  buildCollectConfigPayload,
  buildCollectRemarks,
  buildCollectToggleState,
  buildCollectTriggerPayload,
  collectConfigRowKey,
  collectDetailStatusDisplay,
  collectErrorMessage,
  collectProductTypeDisplay,
  collectStatusDisplay,
  COLLECT_CONFIG_PAGE_SIZE,
  COLLECT_LOGS_PAGE_SIZE,
  COPY_MANUAL_MESSAGE,
  COPY_SUCCESS_MESSAGE,
  defaultCollectRange,
  extractCollectEnvIpOptions,
  filterCollectConfigRows,
  findCollectLogRecord,
  formatCollectTime,
  formatDateTimeLocal,
  getCollectRemarkColor,
  paginateRows,
  parseDetailCoreFiles,
  sortCollectConfigRows,
  summarizeCollectedCoreFiles,
  summarizeLogCoreFiles,
  validateCollectForm,
} from './opsCollectModel';

describe('采集配置备注与颜色', () => {
  it('正常密码且无错误时备注为 -，颜色为次要色', () => {
    const row: CollectEnvConfigRow = { password: 'secret' };
    expect(buildCollectRemarks(row)).toBe('-');
    expect(getCollectRemarkColor(row)).toBe('var(--t2)');
  });

  it('密码为空或占位文案时提示密码获取失败并标红', () => {
    expect(buildCollectRemarks({ password: null })).toBe('密码获取失败');
    expect(buildCollectRemarks({ password: '' })).toBe('密码获取失败');
    expect(buildCollectRemarks({ password: '(未找到密码)' })).toBe('密码获取失败');
    expect(buildCollectRemarks({ password: '(获取失败)' })).toBe('密码获取失败');
    expect(getCollectRemarkColor({ password: '(获取失败)' })).toBe('var(--r)');
  });

  it('collect_error 与今日采集失败一并拼接且标红', () => {
    const row: CollectEnvConfigRow = {
      password: null,
      collect_error: '连接超时',
      last_collect_status: 'failed',
    };
    expect(buildCollectRemarks(row)).toBe('密码获取失败；连接超时；今日采集失败');
    expect(getCollectRemarkColor(row)).toBe('var(--r)');
    expect(buildCollectRemarks({ password: 'ok', collect_error: 'SSH 拒绝' })).toBe('SSH 拒绝');
    expect(getCollectRemarkColor({ password: 'ok', last_collect_status: 'failed' })).toBe('var(--r)');
  });
});

describe('采集状态与产品类型展示', () => {
  it('列表状态映射覆盖成功/失败/超时/进行中/未知', () => {
    expect(collectStatusDisplay('success')).toEqual({ text: '✓ 成功', color: 'var(--g)' });
    expect(collectStatusDisplay('failed')).toEqual({ text: '✗ 失败', color: 'var(--r)' });
    expect(collectStatusDisplay('timeout')).toEqual({ text: '⏱ 超时', color: 'var(--y)' });
    expect(collectStatusDisplay('running')).toEqual({ text: '⏳ 进行中', color: 'var(--c)' });
    expect(collectStatusDisplay('weird')).toEqual({ text: 'weird', color: 'var(--t2)' });
    expect(collectStatusDisplay(undefined)).toEqual({ text: '-', color: 'var(--t2)' });
  });

  it('详情状态只有成功/失败/进行中', () => {
    expect(collectDetailStatusDisplay('success')).toEqual({ text: '成功', color: 'var(--g)' });
    expect(collectDetailStatusDisplay('failed')).toEqual({ text: '失败', color: 'var(--r)' });
    expect(collectDetailStatusDisplay('running')).toEqual({ text: '进行中', color: 'var(--c)' });
    expect(collectDetailStatusDisplay('timeout')).toEqual({ text: '进行中', color: 'var(--c)' });
  });

  it('产品类型默认 hci 大写，scp 用紫色', () => {
    expect(collectProductTypeDisplay(undefined)).toEqual({ text: 'HCI', color: 'var(--g)' });
    expect(collectProductTypeDisplay('scp')).toEqual({ text: 'SCP', color: 'var(--p)' });
    expect(collectProductTypeDisplay('hci')).toEqual({ text: 'HCI', color: 'var(--g)' });
  });
});

describe('时间格式与默认采集区间', () => {
  it('formatDateTimeLocal 生成 yyyy-MM-ddTHH:mm', () => {
    expect(formatDateTimeLocal(new Date(2026, 0, 2, 3, 4))).toBe('2026-01-02T03:04');
  });

  it('defaultCollectRange 为昨天同刻到现在，跨年正确', () => {
    const range = defaultCollectRange(new Date(2026, 0, 1, 9, 5));
    expect(range).toEqual({ start: '2025-12-31T09:05', end: '2026-01-01T09:05' });
  });

  it('formatCollectTime 处理空值与 zh-CN 格式', () => {
    const iso = '2026-12-28T02:00:00Z';
    expect(formatCollectTime(iso)).toBe(new Date(iso).toLocaleString('zh-CN'));
    expect(formatCollectTime(null)).toBe('-');
    expect(formatCollectTime('')).toBe('-');
  });
});

describe('core 文件解析与摘要', () => {
  it('已采集日志：数组取前 3 个文件、标题为全部文件换行', () => {
    const summary = summarizeCollectedCoreFiles({
      core_files: JSON.stringify(['a.core', 'b.core', 'c.core', 'd.core']),
    });
    expect(summary.text).toBe('a.core, b.core, c.core...(+1)');
    expect(summary.title).toBe('a.core\nb.core\nc.core\nd.core');
    expect(summary.color).toBe('var(--c)');
  });

  it('已采集日志：对象 app_core/kernel_core 展平', () => {
    const summary = summarizeCollectedCoreFiles({
      core_files: JSON.stringify({
        app_core: { node1: ['app-1.core', 'app-2.core'] },
        kernel_core: { node2: ['kern-1.core'] },
      }),
    });
    expect(summary.text).toBe('app-1.core, app-2.core, kern-1.core');
    expect(summary.title.split('\n')).toHaveLength(3);
    expect(summary.color).toBe('var(--c)');
  });

  it('已采集日志：core_files 为空或解析异常时按 collect_core/collect_kernel_core 兜底', () => {
    expect(
      summarizeCollectedCoreFiles({
        core_files: '',
        collect_core: true,
        collect_kernel_core: true,
      }).text,
    ).toBe('应用,内核core');
    expect(summarizeCollectedCoreFiles({ collect_core: true }).text).toBe('应用core');
    expect(summarizeCollectedCoreFiles({ core_files: '{bad', collect_kernel_core: true }).text).toBe(
      '内核core',
    );
    expect(summarizeCollectedCoreFiles({ core_files: '{bad' })).toEqual({
      text: '-',
      color: '',
      title: '',
    });
  });

  it('采集记录列表：core 数量可点击，兜底为「有core」，无则 -', () => {
    expect(summarizeLogCoreFiles({ core_files: JSON.stringify(['a.core', 'b.core']) })).toEqual({
      kind: 'detail',
      count: 2,
      text: '2个core',
      color: 'var(--c)',
    });
    expect(
      summarizeLogCoreFiles({
        core_files: JSON.stringify({ app_core: { n: ['a.core'] }, kernel_core: { n: ['b.core'] } }),
      }),
    ).toMatchObject({ kind: 'detail', count: 2, text: '2个core' });
    expect(summarizeLogCoreFiles({ core_files: '{bad', collect_kernel_core: true })).toEqual({
      kind: 'has',
      count: 0,
      text: '有core',
      color: 'var(--y)',
    });
    expect(summarizeLogCoreFiles({})).toEqual({ kind: 'none', count: 0, text: '-', color: '' });
  });

  it('详情 core 文件解析：类型标签、节点兜底、重复项 key 唯一、异常返回空', () => {
    const entries = parseDetailCoreFiles(
      JSON.stringify([
        { filename: 'a.core', hostname: 'node1', type: 'kernel' },
        { filename: 'b.core', type: 'app' },
        { filename: 'a.core', hostname: 'node1', type: 'kernel' },
      ]),
    );
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ filename: 'a.core', hostname: 'node1', typeLabel: '内核' });
    expect(entries[1]).toMatchObject({ filename: 'b.core', hostname: '-', typeLabel: '应用' });
    expect(entries[0]?.key).not.toBe(entries[2]?.key);
    expect(parseDetailCoreFiles('{bad')).toEqual([]);
    expect(parseDetailCoreFiles({ app_core: {} })).toEqual([]);
  });
});

describe('配置勾选与保存 payload', () => {
  it('buildCollectToggleState 按 env_key/env_ip 初始化，保存时未渲染行沿用原值', () => {
    const rows: CollectEnvConfigRow[] = [
      { env_key: 'k1', env_ip: '10.0.0.1', collect_enabled: 1, inspect_enabled: 0, notify_enabled: 1 },
      { env_key: 'k2', env_ip: '10.0.0.2', collect_enabled: 0, inspect_enabled: 1, notify_enabled: 0 },
      { env_ip: '10.0.0.3' },
    ];
    expect(collectConfigRowKey(rows[0]!)).toBe('k1');
    expect(collectConfigRowKey(rows[2]!)).toBe('10.0.0.3');
    const state = buildCollectToggleState(rows);
    expect(state.k1).toEqual({ collect_enabled: true, inspect_enabled: false, notify_enabled: true });
    expect(state.k2).toEqual({ collect_enabled: false, inspect_enabled: true, notify_enabled: false });
    expect(state['10.0.0.3']).toEqual({
      collect_enabled: false,
      inspect_enabled: false,
      notify_enabled: false,
    });
    state.k1 = { collect_enabled: true, inspect_enabled: true, notify_enabled: false };
    delete state.k2;
    const payload = buildCollectConfigPayload(rows, state);
    expect(payload).toEqual([
      { env_ip: '10.0.0.1', collect_enabled: 1, inspect_enabled: 1, notify_enabled: 0 },
      { env_ip: '10.0.0.2', collect_enabled: 0, inspect_enabled: 1, notify_enabled: 0 },
      { env_ip: '10.0.0.3', collect_enabled: 0, inspect_enabled: 0, notify_enabled: 0 },
    ]);
    expect(payload[0]).not.toHaveProperty('env_key');
  });
});

describe('配置筛选、排序与分页', () => {
  const rows: CollectEnvConfigRow[] = [
    { env_ip: '10.0.0.2', product_type: 'scp', version: 'V6', password: 'ok', ssh_port: 22345 },
    { env_ip: '10.0.0.1', product_type: 'hci', version: 'V5', password: null, ssh_port: 22 },
    { env_ip: '10.0.0.3', version: 'v6', password: 'ok' },
  ];

  it('筛选按环境IP/类型/版本/备注包含匹配且忽略大小写', () => {
    expect(filterCollectConfigRows(rows, { env_ip: '10.0.0.1' })).toHaveLength(1);
    expect(filterCollectConfigRows(rows, { product_type: 'scp' })[0]?.env_ip).toBe('10.0.0.2');
    expect(filterCollectConfigRows(rows, { version: 'v6' }).map((r) => r.env_ip)).toEqual([
      '10.0.0.2',
      '10.0.0.3',
    ]);
    expect(filterCollectConfigRows(rows, { remarks: '密码' })).toHaveLength(1);
    expect(filterCollectConfigRows(rows, { env_ip: '  ' })).toHaveLength(3);
  });

  it('排序支持 env_ip、数值 ssh_port 与升降序', () => {
    expect(sortCollectConfigRows(rows, 'env_ip', 'asc').map((r) => r.env_ip)).toEqual([
      '10.0.0.1',
      '10.0.0.2',
      '10.0.0.3',
    ]);
    expect(sortCollectConfigRows(rows, 'env_ip', 'desc').map((r) => r.env_ip)).toEqual([
      '10.0.0.3',
      '10.0.0.2',
      '10.0.0.1',
    ]);
    expect(sortCollectConfigRows(rows, 'ssh_port', 'asc').map((r) => r.ssh_port ?? 22)).toEqual([
      22,
      22,
      22345,
    ]);
    expect(sortCollectConfigRows(rows, 'ssh_port', 'desc')[0]?.ssh_port).toBe(22345);
    expect(sortCollectConfigRows(rows, null, 'asc')).toBe(rows);
  });

  it('分页按 50/20 切分并钳制页号', () => {
    expect(COLLECT_CONFIG_PAGE_SIZE).toBe(50);
    expect(COLLECT_LOGS_PAGE_SIZE).toBe(20);
    const list = Array.from({ length: 51 }, (_, index) => ({ id: index + 1 }));
    const page1 = paginateRows(list, 1, 50);
    expect(page1.rows).toHaveLength(50);
    expect(page1.totalPages).toBe(2);
    expect(page1.total).toBe(51);
    const page2 = paginateRows(list, 2, 50);
    expect(page2.rows).toEqual([{ id: 51 }]);
    expect(paginateRows(list, 99, 50).page).toBe(2);
    expect(paginateRows(list, 0, 50).page).toBe(1);
    expect(paginateRows([], 5, 50)).toEqual({ rows: [], page: 1, totalPages: 1, total: 0 });
  });
});

describe('采集表单校验与 payload', () => {
  it('空环境/空时间/开始大于结束分别给出对应提示', () => {
    expect(validateCollectForm('', '2026-12-27T00:00', '2026-12-28T00:00')).toBe(
      '请输入或选择环境IP',
    );
    expect(validateCollectForm('  ', '2026-12-27T00:00', '2026-12-28T00:00')).toBe(
      '请输入或选择环境IP',
    );
    expect(validateCollectForm('10.0.0.1', '', '2026-12-28T00:00')).toBe('请选择开始时间和结束时间');
    expect(validateCollectForm('10.0.0.1', '2026-12-27T00:00', '')).toBe('请选择开始时间和结束时间');
    expect(validateCollectForm('10.0.0.1', '2026-12-28T10:00', '2026-12-27T10:00')).toBe(
      '开始时间不能大于结束时间',
    );
    expect(validateCollectForm('10.0.0.1', '2026-12-27T10:00', '2026-12-28T10:00')).toBeNull();
  });

  it('buildCollectTriggerPayload 转换 T 为空格并去除环境IP首尾空白', () => {
    expect(buildCollectTriggerPayload(' 10.0.0.9 ', '2026-12-27T00:00', '2026-12-28T00:00')).toEqual(
      {
        env_ip: '10.0.0.9',
        start_date: '2026-12-27 00:00',
        end_date: '2026-12-28 00:00',
      },
    );
  });
});

describe('环境列表、详情查找与错误文案', () => {
  it('环境选项按 cluster_ip||manage_ip 去重并过滤空值', () => {
    const rows: OpsEnvRow[] = [
      { cluster_ip: '10.1.1.1' },
      { manage_ip: '10.1.1.2' },
      { cluster_ip: '10.1.1.1', manage_ip: 'ignored' },
      { cluster_ip: null, manage_ip: '10.1.1.3' },
      { cluster_ip: '', manage_ip: '' },
    ];
    expect(extractCollectEnvIpOptions(rows)).toEqual(['10.1.1.1', '10.1.1.2', '10.1.1.3']);
    expect(extractCollectEnvIpOptions([])).toEqual([]);
  });

  it('详情查找先查采集记录列表再查已采集日志，支持数字/字符串 id', () => {
    const list: CollectLogRow[] = [{ id: 1, env_ip: '10.0.0.1' }];
    const collected: CollectLogRow[] = [{ id: 2, env_ip: '10.0.0.2' }];
    expect(findCollectLogRecord(list, collected, 1)?.env_ip).toBe('10.0.0.1');
    expect(findCollectLogRecord(list, collected, '2')?.env_ip).toBe('10.0.0.2');
    expect(findCollectLogRecord(list, collected, 9)).toBeNull();
    expect(findCollectLogRecord(list, collected, undefined)).toBeNull();
  });

  it('错误信息与复制提示常量保持旧文案', () => {
    expect(collectErrorMessage(new Error('网络错误'))).toBe('网络错误');
    expect(collectErrorMessage('失败')).toBe('失败');
    expect(COPY_SUCCESS_MESSAGE).toBe('链接已复制到剪贴板');
    expect(COPY_MANUAL_MESSAGE).toBe('复制失败，请手动复制');
  });
});
