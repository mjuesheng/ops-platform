import { beforeEach, describe, expect, it } from 'vitest';
import {
  MONITOR_COLUMNS_DEFAULT,
  NETWORK_COLUMNS_DEFAULT,
  capacityBar,
  enhanceMonitorData,
  formatMonitorDuration,
  metricQueries,
  processCpuExpr,
  readVisibleColumns,
  shortName,
  sshStatusCell,
  summarizeCollectors,
  templateEntries,
  templateLineText,
  writeVisibleColumns,
} from './monitorModel';

describe('monitorModel 采集器整理', () => {
  it('enhanceMonitorData 计算展示 IP 与节点/进程 exporter 状态', () => {
    const rows = enhanceMonitorData([
      {
        cluster_ip: '10.0.0.1',
        collect_ips: '10.0.0.9,10.0.0.10',
        monitor_nodes: {
          nodes: {
            '10.0.0.9': { nodeExporter: 'ok', processExporter: 'ok' },
            '10.0.0.10': { nodeExporter: 'ok', processExporter: 'failed' },
          },
        },
      },
      {
        cluster_ip: '10.0.0.2',
        monitor_nodes: JSON.stringify({
          nodes: {
            '10.0.0.2': { nodeExporter: 'ok', processExporter: 'skipped' },
          },
        }),
      },
      { cluster_ip: '10.0.0.3', monitor_nodes: { nodes: {} } },
    ]);
    expect(rows[0].display_ip).toBe('10.0.0.9');
    expect(rows[0].monitor_status).toBe('node 2/2 | proc 1/2 异常');
    expect(rows[0].monitor_status_color).toBe('var(--r)');
    expect(rows[1].monitor_status).toBe('node 1/1 | proc 0/0 正常');
    expect(rows[1].monitor_status_color).toBe('var(--g)');
    expect(rows[2].monitor_status).toBe('未配置节点');
  });

  it('sshStatusCell 按 nodeExporter 计数给 ❌/✅/⚠️', () => {
    expect(
      sshStatusCell({
        monitor_nodes: {
          nodes: { a: { nodeExporter: 'ok' }, b: { nodeExporter: 'failed-timeout' } },
        },
      }),
    ).toEqual({ text: '❌ 1', color: 'var(--r)' });
    expect(
      sshStatusCell({
        monitor_nodes: { nodes: { a: { nodeExporter: 'ok' } } },
      }),
    ).toEqual({ text: '✅', color: 'var(--g)' });
    expect(
      sshStatusCell({
        monitor_nodes: { nodes: { a: { nodeExporter: 'pending' } } },
      }),
    ).toEqual({ text: '⚠️', color: 'var(--o)' });
  });

  it('summarizeCollectors 统计启用/异常/超时/未启用', () => {
    const now = Date.now();
    const summary = summarizeCollectors(
      [
        {
          monitor_enabled: 1,
          last_metric_time: new Date(now - 1000).toISOString(),
          monitor_nodes: { nodes: { a: { nodeExporter: 'ok' } } },
        },
        {
          monitor_enabled: '0',
          monitor_nodes: { nodes: { a: { nodeExporter: 'failed' } } },
        },
        { monitor_enabled: '1' },
      ],
      now,
    );
    expect(summary.enabledCount).toBe(2);
    expect(summary.nodeExporterFail).toBe(1);
    expect(summary.notEnabled).toBe(1);
    expect(summary.collectTimeout).toBe(1);
  });

  it('capacityBar 计算进度与颜色', () => {
    expect(capacityBar({ used: 1, max: 10, remaining: 9, percent: 10, prometheus_status: 'ok' })).toEqual({
      percent: 10,
      width: 10,
      color: 'var(--g)',
      promStatus: '🟢',
    });
    expect(capacityBar({ used: 9, max: 10, remaining: 1, percent: 90, prometheus_status: 'error' })).toEqual({
      percent: 90,
      width: 90,
      color: 'var(--o)',
      promStatus: '🔴',
    });
    expect(capacityBar({ used: 10, max: 10, remaining: 0, percent: 100 })).toEqual({
      percent: 100,
      width: 100,
      color: 'var(--r)',
      promStatus: '🟡',
    });
  });

  it('formatMonitorDuration 与 shortName 输出文案', () => {
    const past = (ms: number) => new Date(Date.now() - ms).toISOString();
    expect(formatMonitorDuration(undefined)).toBe('-');
    expect(formatMonitorDuration(past(30 * 60 * 1000))).toBe('<1小时');
    expect(formatMonitorDuration(past(3 * 3600 * 1000))).toBe('3小时');
    expect(formatMonitorDuration(past(25 * 3600 * 1000))).toBe('1天1小时');
    expect(shortName('/usr/sbin/nginx')).toBe('nginx');
  });
});

describe('monitorModel 指标与模板工具', () => {
  it('metricQueries 使用节点 IP 与端口生成 PromQL', () => {
    const queries = metricQueries('10.0.0.1', 9100);
    expect(Object.keys(queries)).toEqual(
      expect.arrayContaining(['cpu', 'mem', 'disk', 'net_in', 'net_out', 'disk_io', 'load', 'tcp']),
    );
    expect(queries.cpu).toContain('instance="10.0.0.1:9100"');
    expect(queries.tcp).toBe('node_netstat_tcp_CurrentEstablishes{instance="10.0.0.1:9100"}');
    expect(processCpuExpr('10.0.0.1', 9256)).toContain('instance="10.0.0.1:9256"');
  });

  it('templateEntries 兼容字符串与对象条目', () => {
    const entries = templateEntries(['/usr/bin/a', { name: '/usr/bin/b', note: '可选' }, { note: '无名称' }]);
    expect(entries).toEqual([
      { name: '/usr/bin/a', note: '' },
      { name: '/usr/bin/b', note: '可选' },
    ]);
    expect(templateLineText(['/usr/bin/a', { name: '/usr/bin/b', note: '可选' }])).toBe(
      '/usr/bin/a\n/usr/bin/b',
    );
  });

  it('可见列读取/写入使用 {visible, known} 格式', () => {
    writeVisibleColumns('test_monitor_columns', ['cluster_ip', 'version'], MONITOR_COLUMNS_DEFAULT);
    const raw = JSON.parse(localStorage.getItem('test_monitor_columns') || '{}');
    expect(raw.known).toEqual(MONITOR_COLUMNS_DEFAULT);
    expect(readVisibleColumns('test_monitor_columns', MONITOR_COLUMNS_DEFAULT, MONITOR_COLUMNS_DEFAULT)).toEqual(
      ['cluster_ip', 'version'],
    );
  });

  it('可见列损坏时回退默认列', () => {
    localStorage.setItem('test_monitor_columns', '{bad json');
    expect(
      readVisibleColumns('test_monitor_columns', NETWORK_COLUMNS_DEFAULT, ['ip', 'rxErr']),
    ).toEqual(['ip', 'rxErr']);
  });
});

beforeEach(() => {
  localStorage.clear();
});
