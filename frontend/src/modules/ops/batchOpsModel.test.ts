import { describe, expect, it } from 'vitest';
import type { EnvRecord } from '../../api/environments';
import {
  buildEnvTooltip,
  buildExecuteResultRow,
  buildPendingUploadRow,
  buildUploadResultRow,
  envIp,
  envTotalNodes,
  executeRowKey,
  executeStatusView,
  extractVersion,
  filterEnvs,
  formatVmStates,
  groupVmsByKeyword,
  isFailedResult,
  mysqlEnvItems,
  nonHciScpIps,
  nonScpIps,
  normalizeArch,
  renderVmCleanResult,
  scpCommand,
  selectedCounts,
  selectedEnvIps,
  typeOptions,
  versionOptions,
} from './batchOpsModel';

function env(partial: Partial<EnvRecord> & Record<string, unknown>): EnvRecord {
  return partial as EnvRecord;
}

describe('批量操作环境筛选与计数模型', () => {
  const envs = [
    env({ cluster_ip: '10.0.0.1', product: 'hci', version: '6.7.0_B0701', group_info: 'A', node_count: 3 }),
    env({ cluster_ip: '10.0.0.2', product: 'SCP', version: '6.7.0', group_info: 'B', node_count: 1 }),
    env({ env_key: '10.0.0.3', product: 'acg', version: '3.0.0_B', group_info: '', node_count: 0 }),
  ];

  it('环境标识优先 cluster_ip，退回 env_key', () => {
    expect(envIp(envs[0])).toBe('10.0.0.1');
    expect(envIp(envs[2])).toBe('10.0.0.3');
  });

  it('节点数缺失或非法时按 1 处理', () => {
    expect(envTotalNodes(envs[0])).toBe(3);
    expect(envTotalNodes(envs[2])).toBe(1);
    expect(envTotalNodes(undefined)).toBe(1);
  });

  it('版本提取仅取数字版本段，选项去重排序', () => {
    expect(extractVersion('6.7.0_B0701')).toBe('6.7.0');
    expect(extractVersion('abc')).toBe('');
    expect(extractVersion(undefined)).toBe('');
    expect(versionOptions(envs)).toEqual(['3.0.0', '6.7.0']);
  });

  it('类型选项按分组去重并兜底未分组', () => {
    expect(typeOptions(envs)).toEqual(['A', 'B', '未分组']);
  });

  it('按产品/版本/类型筛选', () => {
    expect(filterEnvs(envs, { product: '', version: '', type: '' })).toHaveLength(3);
    expect(filterEnvs(envs, { product: 'hci', version: '', type: '' })).toHaveLength(1);
    expect(filterEnvs(envs, { product: '', version: '6.7.0', type: '' })).toHaveLength(2);
    expect(filterEnvs(envs, { product: '', version: '', type: '未分组' })).toHaveLength(1);
    expect(filterEnvs(envs, { product: 'scp', version: '6.7.0', type: 'B' })).toHaveLength(1);
  });

  it('选中计数按执行目标区分：控制器/所有节点', () => {
    expect(selectedCounts(['10.0.0.1', '10.0.0.2'], envs, 'controller')).toEqual({ clusters: 2, nodes: 2 });
    expect(selectedCounts(['10.0.0.1', '10.0.0.2'], envs, 'all_nodes')).toEqual({ clusters: 2, nodes: 4 });
    expect(selectedCounts([], envs, 'all_nodes')).toEqual({ clusters: 0, nodes: 0 });
  });

  it('环境 tooltip 按执行目标展示主控/节点/mysql-master', () => {
    const withNodes = env({
      cluster_ip: '10.0.0.1',
      nodes: [{ manage_ip: '10.0.0.1' }, { manage_ip: '10.0.0.9' }],
    });
    expect(buildEnvTooltip(withNodes, 'controller')).toBe('主控: 10.0.0.1');
    expect(buildEnvTooltip(withNodes, 'all_nodes')).toBe('主控: 10.0.0.1\n节点: 10.0.0.9');
    expect(buildEnvTooltip(withNodes, 'mysql_master')).toBe('主控: 10.0.0.1\n执行: mysql-master');
  });

  it('架构归一与 mysql 环境过滤', () => {
    expect(normalizeArch('aarch64')).toBe('ARM');
    expect(normalizeArch('x86_64')).toBe('C86');
    expect(normalizeArch('Intel')).toBe('C86');
    expect(normalizeArch('mips')).toBe('');
    const items = mysqlEnvItems([
      env({ cluster_ip: '10.0.0.1', arch: 'ARM' }),
      env({ cluster_ip: '10.0.0.2', arch: 'x86_64' }),
      env({ cluster_ip: '10.0.0.3', arch: 'unknown' }),
    ]);
    expect(items.map((item) => item.ip)).toEqual(['10.0.0.1', '10.0.0.2']);
    expect(items.map((item) => item.arch)).toEqual(['ARM', 'C86']);
  });

  it('SCP 命令与非 SCP/非 HCI-SCP 环境筛选', () => {
    expect(scpCommand('develop')).toBe('auto_upgrade.py -auto 1 -branch develop -reboot 1');
    expect(nonScpIps(envs)).toEqual(['10.0.0.1', '10.0.0.3']);
    expect(nonHciScpIps(envs)).toEqual(['10.0.0.3']);
  });
});

describe('批量操作结果行模型', () => {
  it('结果行 key 将点号替换为横线，节点行带节点 IP', () => {
    expect(executeRowKey('10.0.0.1')).toBe('10-0-0-1');
    expect(executeRowKey('10.0.0.1', '10.0.0.9')).toBe('10-0-0-1-10-0-0-9');
  });

  it('执行状态展示', () => {
    expect(executeStatusView('success')).toEqual({ statusText: '✓', statusColor: 'var(--g)' });
    expect(executeStatusView('timeout')).toEqual({ statusText: '⏰超时', statusColor: 'var(--y)' });
    expect(executeStatusView('failed')).toEqual({ statusText: '✗', statusColor: 'var(--r)' });
  });

  it('构造执行结果行：成功显示输出，失败显示错误', () => {
    const ok = buildExecuteResultRow({
      env_ip: '10.0.0.1',
      node_ip: '10.0.0.9',
      status: 'success',
      output: 'hello',
      duration_seconds: 3,
    });
    expect(ok.key).toBe('10-0-0-1-10-0-0-9');
    expect(ok.displayIp).toBe('10.0.0.9');
    expect(ok.statusText).toBe('✓');
    expect(ok.durationText).toBe('3秒');
    expect(ok.outputText).toBe('hello');
    expect(ok.outputColor).toBe('var(--g)');

    const empty = buildExecuteResultRow({ env_ip: '10.0.0.1', status: 'success', output: '' });
    expect(empty.outputText).toBe('(无输出)');

    const failed = buildExecuteResultRow({ env_ip: '10.0.0.2', status: 'failed', error: 'boom' });
    expect(failed.outputText).toBe('boom');
    expect(failed.outputColor).toBe('var(--r)');
    expect(failed.statusText).toBe('✗');
  });

  it('上传待处理行与上传结果行状态文案', () => {
    const pending = buildPendingUploadRow('10.0.0.1');
    expect(pending.key).toBe('10-0-0-1');
    expect(pending.statusText).toBe('⏳ 上传');
    expect(pending.statusColor).toBe('var(--y)');

    const uploaded = buildUploadResultRow({ env_ip: '10.0.0.1', status: 'success' }, false);
    expect(uploaded.statusText).toBe('✓');
    expect(uploaded.outputText).toBe('上传成功');
    expect(uploaded.outputColor).toBe('var(--g)');

    const ranOk = buildUploadResultRow(
      { env_ip: '10.0.0.1', status: 'success', exec_result: { status: 'success', output: 'done' } },
      true,
    );
    expect(ranOk.statusText).toBe('✓ 已执行');
    expect(ranOk.outputText).toBe('done');

    const ranFail = buildUploadResultRow(
      { env_ip: '10.0.0.1', status: 'success', exec_result: { status: 'failed', error: 'bad' } },
      true,
    );
    expect(ranFail.statusText).toBe('✓ 已上传');
    expect(ranFail.outputText).toBe('bad');
    expect(ranFail.outputColor).toBe('var(--y)');

    const failed = buildUploadResultRow({ env_ip: '10.0.0.2', status: 'failed', upload_error: 'scp 失败' }, false);
    expect(failed.statusText).toBe('✗ 失败');
    expect(failed.outputText).toBe('scp 失败');
  });

  it('失败判定与勾选去重 env_ip', () => {
    const rows = [
      buildExecuteResultRow({ env_ip: '10.0.0.1', node_ip: '10.0.0.9', status: 'failed', error: 'x' }),
      buildExecuteResultRow({ env_ip: '10.0.0.1', node_ip: '10.0.0.8', status: 'success', output: 'y' }),
      buildExecuteResultRow({ env_ip: '10.0.0.2', node_ip: '10.0.0.7', status: 'timeout', error: 'z' }),
    ];
    expect(rows.map(isFailedResult)).toEqual([true, false, true]);
    expect(selectedEnvIps(rows, [rows[0].key, rows[1].key, rows[2].key])).toEqual(['10.0.0.1', '10.0.0.2']);
  });
});

describe('批量虚拟机清理结果模型', () => {
  it('按关键字分组统计状态与文案', () => {
    const groups = groupVmsByKeyword(
      [
        { name: 'rd_中文', status: 'running' },
        { name: 'rd_er', status: 'stopped' },
        { name: 'other', status: 'running' },
      ],
      ['rd_', 'other'],
      false,
    );
    expect(groups).toEqual([
      { keyword: 'rd_', total: 2, states: { running: 1, stopped: 1 } },
      { keyword: 'other', total: 1, states: { running: 1 } },
    ]);
    expect(formatVmStates({ running: 1, stopped: 2 })).toBe('运行中 1 台、已关闭 2 台');
    expect(formatVmStates({})).toBe('0 台');
  });

  it('渲染清理结果文本（预览/执行/失败与跳过计数）', () => {
    const text = renderVmCleanResult(
      {
        mode: 'execute',
        total: 2,
        matched_count: 3,
        deleted_count: 2,
        failed_count: 1,
        results: [
          {
            env_ip: '10.0.0.1',
            status: 'success',
            matched_count: 2,
            total: 5,
            deleted_count: 1,
            purged_count: 2,
            power_off_skipped: 3,
            purge_skipped: 4,
            vms: [{ name: 'rd_1', status: 'running' }],
          },
          { env_ip: '10.0.0.2', status: 'failed', error: '超时', purge_error: '清除失败原因' },
        ],
      },
      ['rd_'],
      false,
    );
    expect(text).toContain('模式: 执行');
    expect(text).toContain('环境数: 2');
    expect(text).toContain('命中: 3');
    expect(text).toContain('已删除: 2');
    expect(text).toContain('失败环境: 1');
    expect(text).toContain('【10.0.0.1】success　命中 2 台　（环境共 5 台）　删除 1 台　回收站清除 2 台　关机超时跳过删除 3 台　未进回收站跳过 4 台');
    expect(text).toContain('【rd_】1 台　（运行中 1 台）');
    expect(text).toContain('错误: 超时');
    expect(text).toContain('清除失败: 清除失败原因');
  });
});
