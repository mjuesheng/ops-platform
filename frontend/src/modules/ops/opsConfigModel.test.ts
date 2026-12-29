/**
 * opsConfigModel 单元测试：环境合并、AI 按钮三态、cron 推导、开关载荷、分组/筛选/分页口径。
 */
import { describe, expect, it, vi } from 'vitest';
import type { OpsEnvRow, TestclawEnvStatRow } from '../../api/ops';
import {
  aiButtonStyle,
  aiChannelField,
  aiChannelSuffix,
  aiChannelTitle,
  aiTypeOptions,
  applyCronSaved,
  applyToggleToRows,
  buildCronOpenPayload,
  buildGroups,
  buildTogglePayload,
  clearCronCache,
  CRON_NOT_STARTED_TOAST,
  cronButtonStyle,
  cronClearField,
  DEFAULT_CRON,
  describeAiButton,
  describeAiChannel,
  envDisplayIp,
  envIdOf,
  FALLBACK_HTTP_STATUS_MESSAGE,
  filterRows,
  findRowByEnvId,
  GROUP_DIMS_STORAGE_KEY,
  groupHeaderParts,
  groupInfoColor,
  groupInfoText,
  groupKeyOf,
  knownBugColor,
  lastResultColorOf,
  lastResultOf,
  LEGACY_AI_HINT,
  loadGroupDimensions,
  mergeEnvStats,
  nextViewMode,
  normalizeCronBundle,
  OPS_CONFIG_GROUP_DIMS,
  pageCount,
  paginateRows,
  pendingColor,
  productColor,
  productText,
  promptButtonStyle,
  quickFilterOptions,
  resolveCronInfo,
  rowKeyOf,
  saveGroupDimensions,
  summarizeRows,
  suspectedBugColor,
  switchButtonStyle,
  TOGGLE_FAILED_PREFIX,
  toggleErrorMessage,
  toggleFailureMessage,
  toggleGroupDimension,
  viewToggleLabel,
  type OpsConfigRow,
} from './opsConfigModel';

function makeEnv(overrides: Partial<OpsConfigRow> = {}): OpsConfigRow {
  return {
    env_key: 'cluster-192.0.2.41',
    env_ip: '192.0.2.41',
    cluster_ip: '192.0.2.41',
    env_type: 'CLUSTER',
    product: 'HCI',
    version: '8.0.0',
    arch: 'x86_64',
    group_info: '稳定性',
    user_info: '使用人甲',
    last_result: '未进行',
    suspected_bug: 0,
    known_bug: 0,
    pending: 0,
    ...overrides,
  };
}

describe('opsConfigModel 加载合并', () => {
  it('合并 env-stats：completed 成功、其它 truthy 异常、空未进行，bug 字段映射', () => {
    const envs: OpsEnvRow[] = [
      { env_key: 'cluster-192.0.2.41', cluster_ip: '192.0.2.41' },
      { env_key: 'cluster-192.0.2.42', cluster_ip: '192.0.2.42' },
      { env_key: 'cluster-192.0.2.43', cluster_ip: '192.0.2.43' },
    ];
    const stats: TestclawEnvStatRow[] = [
      { cluster_ip: '192.0.2.41', status: 'completed', suspected_bug: 2, bug: 1, pending: 3 },
      { cluster_ip: '192.0.2.42', status: 'failed' },
    ];
    const rows = mergeEnvStats(envs, stats);
    expect(rows[0].last_result).toBe('成功');
    expect(rows[0].suspected_bug).toBe(2);
    expect(rows[0].known_bug).toBe(1);
    expect(rows[0].pending).toBe(3);
    expect(rows[1].last_result).toBe('异常');
    expect(rows[1].suspected_bug).toBe(0);
    expect(rows[2].last_result).toBe('未进行');
    expect(rows[2].known_bug).toBe(0);
    expect(envs[0].last_result).toBeUndefined();
  });

  it('crons 响应归一化：默认 cron、env_key 缺失回落 env_ip、失败回落默认', () => {
    const bundle = normalizeCronBundle({
      success: true,
      defaultCron: '*/5 * * * *',
      data: [
        {
          env_key: 'cluster-192.0.2.41',
          env_ip: '192.0.2.41',
          stability_cron: '0 1 * * *',
          reliability_cron: '',
          csc_codex_stability_cron: '0 2 * * *',
        },
        { env_ip: '192.0.2.50' },
      ],
    });
    expect(bundle.defaultCron).toBe('*/5 * * * *');
    expect(bundle.map['cluster-192.0.2.41'].stability_cron).toBe('0 1 * * *');
    expect(bundle.map['cluster-192.0.2.41'].reliability_cron).toBeNull();
    expect(bundle.map['cluster-192.0.2.41'].csc_codex_stability_cron).toBe('0 2 * * *');
    expect(bundle.map['cluster-192.0.2.41'].csc_codex_reliability_cron).toBeNull();
    expect(bundle.map['192.0.2.50']).toBeDefined();
    expect(normalizeCronBundle({ success: false, defaultCron: '0 1 * * *' }).defaultCron).toBe(DEFAULT_CRON);
    expect(normalizeCronBundle(null)).toEqual({ defaultCron: DEFAULT_CRON, map: {} });
  });
});

describe('opsConfigModel 行展示与按钮样式', () => {
  it('环境 IP / 产品 / 巡检类型 / 颜色口径', () => {
    expect(envDisplayIp(makeEnv())).toBe('192.0.2.41');
    expect(envDisplayIp(makeEnv({ cluster_ip: '', env_type: 'SINGLE', display_name: '单节点甲' }))).toBe('单节点甲');
    expect(envDisplayIp(makeEnv({ cluster_ip: '', env_type: 'SINGLE', display_name: '', manage_ip: '10.0.0.9' }))).toBe('10.0.0.9');
    expect(envDisplayIp(makeEnv({ cluster_ip: '', env_type: 'SINGLE', display_name: '', manage_ip: '', env_name: '节点乙' }))).toBe('节点乙');
    expect(envDisplayIp(makeEnv({ cluster_ip: '', env_type: 'SINGLE', display_name: '', manage_ip: '', env_name: '', env_id: 9 }))).toBe('单节点 #9');
    expect(envDisplayIp(makeEnv({ cluster_ip: '', env_type: 'CLUSTER' }))).toBe('-');
    expect(productText(makeEnv({ product: 'scp' }))).toBe('SCP');
    expect(productText(makeEnv({ product: '' }))).toBe('-');
    expect(productColor(makeEnv({ product: 'scp' }))).toBe('var(--p)');
    expect(productColor(makeEnv({ product: 'hci' }))).toBe('var(--g)');
    expect(groupInfoText(makeEnv({ group_info: '' }))).toBe('未配置');
    expect(groupInfoColor(makeEnv({ group_info: '稳定性' }))).toBe('#4f8fcf');
    expect(groupInfoColor(makeEnv({ group_info: '可靠性' }))).toBe('#06b6d4');
    expect(groupInfoColor(makeEnv({ group_info: '性能' }))).toBe('var(--t2)');
    expect(lastResultColorOf('成功')).toBe('var(--g)');
    expect(lastResultColorOf('异常')).toBe('var(--r)');
    expect(lastResultColorOf('未进行')).toBe('var(--t2)');
    expect(suspectedBugColor(1)).toBe('var(--r)');
    expect(suspectedBugColor(0)).toBe('var(--t2)');
    expect(knownBugColor(2)).toBe('var(--o)');
    expect(pendingColor(0)).toBe('var(--t2)');
    expect(lastResultOf(makeEnv({ last_result: '异常' }))).toBe('异常');
    expect(lastResultOf(makeEnv({}))).toBe('未进行');
    expect(promptButtonStyle().color).toBe('var(--t2)');
  });

  it('envId / rowKey 与按 envId 查行', () => {
    const env = makeEnv();
    expect(envIdOf(env)).toBe('cluster-192.0.2.41');
    expect(rowKeyOf(env)).toBe('cluster-192.0.2.41');
    expect(rowKeyOf(makeEnv({ env_key: '', env_id: 7 }))).toBe('192.0.2.41');
    expect(rowKeyOf({ env_type: 'SINGLE', env_id: 7 })).toBe('env-7');
    expect(findRowByEnvId([env], 'cluster-192.0.2.41')).toBe(env);
    expect(findRowByEnvId([env], '192.0.2.41')).toBe(env);
    expect(findRowByEnvId([env], '192.0.2.99')).toBeUndefined();
  });

  it('AI 巡检按钮三态：启用绿 / 仅 legacy 橙带提示 / 空闲灰', () => {
    const enabled = describeAiButton(makeEnv({
      csc_codex_stability_enabled: 1,
      csc_codex_reliability_enabled: 1,
    }));
    expect(enabled.tone).toBe('enabled');
    expect(enabled.text).toBe('AI巡检(CSC-Codex稳定性/CSC-Codex可靠性)');
    expect(enabled.title).toBe('');
    const enabledStyle = aiButtonStyle(enabled);
    expect(enabledStyle.background).toBe('rgba(16,185,129,0.15)');
    expect(enabledStyle.color).toBe('var(--g)');

    const legacy = describeAiButton(makeEnv({
      testclaw_stability_enabled: 1,
      csc_stability_enabled: 1,
      testclaw_reliability_enabled: 1,
      csc_reliability_enabled: 1,
    }));
    expect(legacy.tone).toBe('legacy');
    expect(legacy.legacyLabels).toEqual(['TestClaw稳定性', 'CSC稳定性', 'TestClaw可靠性', 'CSC可靠性']);
    expect(legacy.suffix).toBe('(旧通道已停用:TestClaw稳定性/CSC稳定性/TestClaw可靠性/CSC可靠性)');
    expect(legacy.text).toBe(`AI巡检${legacy.suffix}`);
    expect(legacy.title).toBe(LEGACY_AI_HINT);
    const legacyStyle = aiButtonStyle(legacy);
    expect(legacyStyle.background).toBe('rgba(245,158,11,0.15)');
    expect(legacyStyle.color).toBe('#f59e0b');

    const idle = describeAiButton(makeEnv());
    expect(idle.tone).toBe('idle');
    expect(idle.text).toBe('AI巡检');
    expect(idle.suffix).toBe('');
    expect(aiButtonStyle(idle).color).toBe('var(--t2)');
    expect(aiButtonStyle(idle).background).toBeUndefined();

    const mixed = describeAiButton(makeEnv({ csc_codex_stability_enabled: 1, testclaw_reliability_enabled: 1 }));
    expect(mixed.tone).toBe('enabled');
    expect(mixed.text).toBe('AI巡检(CSC-Codex稳定性)');
    expect(mixed.title).toBe(LEGACY_AI_HINT);
  });

  it('开关按钮样式与 AI 通道映射/标题/类型列表', () => {
    expect(switchButtonStyle(true)).toMatchObject({ background: 'rgba(16,185,129,0.15)', color: 'var(--g)' });
    expect(switchButtonStyle(false)).toMatchObject({ color: 'var(--t2)' });
    expect(switchButtonStyle(false).background).toBeUndefined();
    expect(aiChannelField('csc_codex', 'stability')).toBe('csc_codex_stability_enabled');
    expect(aiChannelField('csc_codex', 'reliability')).toBe('csc_codex_reliability_enabled');
    expect(aiChannelField('testclaw', 'stability')).toBe('testclaw_stability_enabled');
    expect(aiChannelField('csc', 'reliability')).toBe('csc_reliability_enabled');
    expect(aiChannelTitle('csc_codex')).toBe('☁️ CSC-Codex');
    expect(aiChannelTitle('testclaw')).toBe('⏰ TestClaw（已下线）');
    expect(aiChannelTitle('csc')).toBe('🖥️ CSC（SSH，已下线）');
    expect(aiTypeOptions(false).map((item) => item.label)).toEqual(['稳定性', '可靠性']);
    expect(aiTypeOptions(true).map((item) => item.key)).toEqual(['stability']);
    const channel = describeAiChannel(
      makeEnv({ csc_codex_stability_enabled: 1 }),
      'csc_codex',
      false,
    );
    expect(channel).toEqual({ count: 1, labels: ['稳定性'] });
    expect(aiChannelSuffix(channel)).toBe(' (稳定性)');
    expect(aiChannelSuffix({ count: 0, labels: [] })).toBe('');
    expect(describeAiChannel(null, 'csc_codex', false)).toEqual({ count: 0, labels: [] });
    expect(describeAiChannel(
      makeEnv({ csc_codex_reliability_enabled: 1 }),
      'csc_codex',
      true,
    ).count).toBe(0);
  });
});

describe('opsConfigModel cron 推导', () => {
  it('暂未启用展示未启动，cron 表取 env_key 或 cluster_ip', () => {
    const info = resolveCronInfo(makeEnv(), { 'cluster-192.0.2.41': { csc_codex_stability_cron: '0 1 * * *' } }, '0 3 * * *');
    expect(info.enabled).toBe(false);
    expect(info.effectiveCron).toBeNull();
    expect(info.display).toBe('未启动');
    expect(info.active).toBe(false);
    expect(buildCronOpenPayload(makeEnv(), {}, '0 3 * * *')).toBeNull();
  });

  it('codex 开关决定 testType/cronKey/默认 cron 回退与描述', () => {
    const stab = resolveCronInfo(makeEnv({ csc_codex_stability_enabled: 1 }), {}, '0 3 * * *');
    expect(stab.testType).toBe('csc-codex-stab');
    expect(stab.cronKey).toBe('csc_codex_stability_cron');
    expect(stab.display).toBe('每天 03:00 执行');
    expect(stab.effectiveCron).toBe('0 3 * * *');
    expect(cronButtonStyle(stab.display).color).toBe('var(--c)');
    expect(cronButtonStyle('未启动').color).toBe('var(--t2)');

    const reli = resolveCronInfo(
      makeEnv({ csc_codex_stability_enabled: 0, csc_codex_reliability_enabled: 1 }),
      { '192.0.2.41': { csc_codex_reliability_cron: '*/5 * * * *' } },
      '0 3 * * *',
    );
    expect(reli.testType).toBe('csc-codex-reli');
    expect(reli.cronKey).toBe('csc_codex_reliability_cron');
    expect(reli.effectiveCron).toBe('*/5 * * * *');
    expect(reli.display).toBe('每 5 分钟执行');

    const both = resolveCronInfo(
      makeEnv({ csc_codex_stability_enabled: 1, csc_codex_reliability_enabled: 1 }),
      {},
      '0 3 * * *',
    );
    expect(both.testType).toBe('csc-codex-stab');
    expect(both.cronKey).toBe('csc_codex_stability_cron');
  });

  it('定时弹窗载荷：envId/displayIp/cronExpr/defaultCron', () => {
    const row = makeEnv({ csc_codex_stability_enabled: 1 });
    const payload = buildCronOpenPayload(
      row,
      { 'cluster-192.0.2.41': { csc_codex_stability_cron: '0 2 * * *' } },
      '0 4 * * *',
    );
    expect(payload).toEqual({
      envId: 'cluster-192.0.2.41',
      displayIp: '192.0.2.41',
      testType: 'csc-codex-stab',
      cronKey: 'csc_codex_stability_cron',
      defaultCron: '0 4 * * *',
      cronExpr: '0 2 * * *',
    });
    const single = buildCronOpenPayload(
      { env_key: 'single-7', env_type: 'SINGLE', env_id: 7, csc_codex_stability_enabled: 1 },
      {},
      '0 3 * * *',
    );
    expect(single?.displayIp).toBe('单节点 #7');
    expect(single?.cronExpr).toBeNull();
    const scp = buildCronOpenPayload(
      makeEnv({ product: 'scp', csc_codex_stability_enabled: 1 }),
      {},
      '0 3 * * *',
    );
    expect(scp?.testType).toBe('csc-codex-stab');
    expect(buildCronOpenPayload(
      makeEnv({ product: 'scp', csc_codex_stability_enabled: 0, csc_codex_reliability_enabled: 1 }),
      {},
      '0 3 * * *',
    )?.testType).toBe('');
    expect(CRON_NOT_STARTED_TOAST).toBe('该巡检功能未启动，请先在「配置」列开启');
  });

  it('保存回写不修改原表，关闭开关清 cron 缓存只清映射字段', () => {
    const prev = { 'cluster-192.0.2.41': { csc_codex_stability_cron: null as string | null } };
    const next = applyCronSaved(prev, {
      envId: 'cluster-192.0.2.41',
      cronKey: 'csc_codex_stability_cron',
      cron: '0 5 * * *',
    });
    expect(next['cluster-192.0.2.41'].csc_codex_stability_cron).toBe('0 5 * * *');
    expect(prev['cluster-192.0.2.41'].csc_codex_stability_cron).toBeNull();

    const cache = {
      'cluster-192.0.2.41': {
        csc_codex_stability_cron: '0 5 * * *',
        csc_codex_reliability_cron: '0 6 * * *',
      },
    };
    const cleared = clearCronCache(cache, 'cluster-192.0.2.41', 'csc_codex_stability_enabled');
    expect(cleared['cluster-192.0.2.41'].csc_codex_stability_cron).toBeNull();
    expect(cleared['cluster-192.0.2.41'].csc_codex_reliability_cron).toBe('0 6 * * *');
    expect(cache['cluster-192.0.2.41'].csc_codex_stability_cron).toBe('0 5 * * *');
    expect(clearCronCache(cache, 'cluster-192.0.2.41', 'collect_enabled')).toBe(cache);
    expect(clearCronCache(cache, 'missing', 'inspect_enabled')).toBe(cache);
    expect(cronClearField('inspect_enabled')).toBeNull();
    expect(cronClearField('csc_codex_reliability_enabled')).toBe('csc_codex_reliability_cron');
  });
});

describe('opsConfigModel 开关保存载荷与文案', () => {
  it('env_key/env_ip 兜底与只带当前字段', () => {
    const env = makeEnv();
    expect(buildTogglePayload('cluster-192.0.2.41', 'collect_enabled', 1, env)).toEqual({
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      collect_enabled: 1,
    });
    expect(buildTogglePayload('cluster-192.0.2.55', 'inspect_enabled', 0)).toEqual({
      env_key: 'cluster-192.0.2.55',
      env_ip: '192.0.2.55',
      inspect_enabled: 0,
    });
    expect(buildTogglePayload('192.0.2.60', 'notify_enabled', 1)).toEqual({
      env_key: undefined,
      env_ip: '192.0.2.60',
      notify_enabled: 1,
    });
    const single = buildTogglePayload('single-9', 'csc_codex_stability_enabled', 1);
    expect(single.env_key).toBeUndefined();
    expect(single.env_ip).toBe('single-9');
    expect(single.csc_codex_stability_enabled).toBe(1);
  });

  it('本地行更新与失败文案', () => {
    const rows = mergeEnvStats([makeEnv(), makeEnv({ env_key: 'cluster-192.0.2.42', cluster_ip: '192.0.2.42' })], []);
    const updated = applyToggleToRows(rows, 'cluster-192.0.2.41', 'collect_enabled', 1);
    expect(updated[0].collect_enabled).toBe(1);
    expect(rows[0].collect_enabled).toBeUndefined();
    expect(updated[1]).toBe(rows[1]);
    expect(toggleFailureMessage({ error: '字段错误', message: '消息' })).toBe('字段错误');
    expect(toggleFailureMessage({ message: '保存失败' })).toBe('保存失败');
    expect(toggleFailureMessage({})).toBe(FALLBACK_HTTP_STATUS_MESSAGE);
    expect(FALLBACK_HTTP_STATUS_MESSAGE).toBe('HTTP status');
    expect(TOGGLE_FAILED_PREFIX).toBe('切换配置失败：');
    expect(toggleErrorMessage(new Error('boom'))).toBe('boom');
    expect(toggleErrorMessage('oops')).toBe('oops');
  });
});

describe('opsConfigModel 分组、筛选与分页', () => {
  it('分组键与版本正则：user_info 缺省无、version 取 x.y.z 否则原值/未知、巡检类型/最近执行兜底', () => {
    const rowA = makeEnv({ user_info: '', version: '8.0.0.123', group_info: '', last_result: '成功' });
    const rowB = makeEnv({ user_info: '乙', version: 'abc', group_info: '可靠性', last_result: '异常' });
    expect(groupKeyOf(rowA, ['user_info'])).toBe('无');
    expect(groupKeyOf(rowA, ['version'])).toBe('8.0.0');
    expect(groupKeyOf(rowB, ['version'])).toBe('abc');
    expect(groupKeyOf(makeEnv({ version: '' }), ['version'])).toBe('未知版本');
    expect(groupKeyOf(rowA, ['group_info'])).toBe('未配置');
    expect(groupKeyOf(rowA, ['last_result'])).toBe('成功');
    expect(groupKeyOf(makeEnv({ last_result: undefined }), ['last_result'])).toBe('未进行');
    expect(groupKeyOf(rowA, ['user_info', 'group_info'])).toBe('无||未配置');
    expect(OPS_CONFIG_GROUP_DIMS.map((dim) => dim.key)).toEqual(['user_info', 'version', 'group_info', 'last_result']);
  });

  it('分组聚合计数与排序；组头胶囊颜色；维度多选切换', () => {
    const rows = [
      ...mergeEnvStats([
        makeEnv({ user_info: '甲', version: '8.0.0', csc_codex_stability_enabled: 1 }),
        makeEnv({ env_key: 'cluster-192.0.2.42', cluster_ip: '192.0.2.42', user_info: '甲', version: '9.1.0' }),
        makeEnv({ env_key: 'cluster-192.0.2.43', cluster_ip: '192.0.2.43', user_info: '', version: '' }),
      ], [
        { cluster_ip: '192.0.2.41', status: 'completed' },
        { cluster_ip: '192.0.2.42', status: 'failed' },
      ]),
    ];
    const groups = buildGroups(rows, ['user_info']);
    expect(groups.map((group) => group.key)).toEqual(['甲', '无']);
    expect(groups[0].items).toHaveLength(2);
    expect(groups[0].successCount).toBe(1);
    expect(groups[0].abnormalCount).toBe(1);
    expect(groups[0].pendingCount).toBe(0);
    expect(groups[1].pendingCount).toBe(1);

    const versionGroups = buildGroups(rows, ['version']);
    expect(versionGroups.map((group) => group.key)).toEqual(['9.1.0', '8.0.0', '未知版本']);

    const multi = buildGroups(rows, ['user_info', 'version']);
    expect(multi[0].key).toBe('甲||9.1.0');
    expect(multi[0].dims).toEqual(['user_info', 'version']);
    const parts = groupHeaderParts(multi[0]);
    expect(parts[0]).toMatchObject({ key: 'user_info', label: '使用人', value: '甲', color: 'var(--t)' });
    expect(parts[1]).toMatchObject({ key: 'version', label: '版本', value: '9.1.0', color: 'var(--t)' });

    const typeGroup = buildGroups(
      mergeEnvStats([makeEnv({ group_info: '稳定性', last_result: '成功' })], [
        { cluster_ip: '192.0.2.41', status: 'completed' },
      ]),
      ['group_info', 'last_result'],
    );
    expect(groupHeaderParts(typeGroup[0])[0].color).toBe('#4f8fcf');
    expect(groupHeaderParts(typeGroup[0])[1].color).toBe('var(--g)');

    expect(toggleGroupDimension(['user_info'], 'version')).toEqual(['user_info', 'version']);
    expect(toggleGroupDimension(['user_info', 'version'], 'user_info')).toEqual(['version']);
    expect(buildGroups(rows, [])).toEqual([]);
  });

  it('快捷筛选选项/过滤、汇总、分页与视图切换文案', () => {
    const rows = mergeEnvStats([
      makeEnv({ product: 'HCI', group_info: '稳定性' }),
      makeEnv({ env_key: 'cluster-192.0.2.42', cluster_ip: '192.0.2.42', product: 'scp', group_info: '' }),
    ], [
      { cluster_ip: '192.0.2.41', status: 'completed' },
      { cluster_ip: '192.0.2.42', status: 'failed' },
    ]);
    const products = quickFilterOptions(rows, 'product');
    expect(products).toHaveLength(2);
    expect(products).toEqual(expect.arrayContaining(['HCI', 'scp']));
    const groupInfos = quickFilterOptions(rows, 'group_info');
    expect(groupInfos).toEqual(expect.arrayContaining(['稳定性', '未配置']));
    const results = quickFilterOptions(rows, 'last_result');
    expect(results).toHaveLength(2);
    expect(results).toEqual(expect.arrayContaining(['成功', '异常']));

    expect(filterRows(rows, { product: '', group_info: '', last_result: '' })).toHaveLength(2);
    expect(filterRows(rows, { product: 'scp', group_info: '', last_result: '' })).toHaveLength(1);
    expect(filterRows(rows, { product: '', group_info: '未配置', last_result: '' })[0].cluster_ip).toBe('192.0.2.42');
    expect(filterRows(rows, { product: '', group_info: '', last_result: '成功' })[0].cluster_ip).toBe('192.0.2.41');
    expect(filterRows(rows, { product: 'HCI', group_info: '', last_result: '异常' })).toHaveLength(0);

    expect(summarizeRows(rows)).toEqual({ total: 2, success: 1, abnormal: 1, pending: 0 });
    expect(filterRows(rows, { product: '', group_info: '', last_result: '未进行' })).toHaveLength(0);

    const many = Array.from({ length: 45 }, (_, index) => index);
    expect(paginateRows(many, 1)).toHaveLength(20);
    expect(paginateRows(many, 3)).toHaveLength(5);
    expect(paginateRows(many, 2)[0]).toBe(20);
    expect(paginateRows(many, 0)[0]).toBe(0);
    expect(pageCount(0)).toBe(1);
    expect(pageCount(20)).toBe(1);
    expect(pageCount(21)).toBe(2);
    expect(nextViewMode('list')).toBe('group');
    expect(nextViewMode('group')).toBe('list');
    expect(viewToggleLabel('list')).toBe('🗂️ 分组');
    expect(viewToggleLabel('group')).toBe('📋 列表');
  });

  it('分组维度本地存储：默认 user_info、过滤非法值、损坏 JSON 回落默认', () => {
    expect(loadGroupDimensions(null)).toEqual(['user_info']);
    expect(loadGroupDimensions({ getItem: () => null })).toEqual(['user_info']);
    expect(loadGroupDimensions({ getItem: () => '{bad json' })).toEqual(['user_info']);
    expect(loadGroupDimensions({
      getItem: (key) => (key === GROUP_DIMS_STORAGE_KEY ? JSON.stringify(['version', 'bad', 'group_info']) : null),
    })).toEqual(['version', 'group_info']);
    const setItem = vi.fn();
    expect(saveGroupDimensions({ setItem }, ['version'])).toBe(true);
    expect(setItem).toHaveBeenCalledWith(GROUP_DIMS_STORAGE_KEY, JSON.stringify(['version']));
    expect(saveGroupDimensions(null, ['version'])).toBe(false);
  });
});
