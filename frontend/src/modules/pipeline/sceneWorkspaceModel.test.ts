import { describe, expect, it } from 'vitest';
import {
  ALL_WEEKDAYS,
  DEFAULT_SCENE_REPO_URL,
  DEFAULT_TIMED_TASK_REPO_URL,
  MAX_SUMMARY_ENVS,
  RING_CIRCUMFERENCE,
  addMinutesToTime,
  allCheckState,
  analyzeTimeRhythm,
  buildAddPipelineTree,
  buildCyclePreview,
  buildSceneCard,
  buildSceneTimedSummary,
  buildTimedBatchPayload,
  computeSceneStatus,
  createDefaultSchedule,
  deepCopyTask,
  defaultTimedTask,
  filterAddPipelineTree,
  formatRelativeTime,
  generateSceneTimedTasksPerEnv,
  getTypeName,
  groupTimedTasks,
  inferCycleHours,
  isDefaultSchedule,
  isValidHhmmss,
  normalizeExecEntries,
  normalizeScenes,
  normalizeTimedSummaries,
  parseEnvIpsInput,
  pipelineDetailUrl,
  quickGenerateCustomTasks,
  readCrhTokens,
  scheduleSummaryText,
  selectedAddableCount,
  summarizeBatchSubmit,
  toCrhTask,
  toggleAllPipelines,
  togglePipelineItem,
  togglePipelineType,
  togglePipelineVersion,
  typeCheckState,
  validateAllCustomSchedules,
  validateCustomScheduleTasks,
  versionCheckState,
  weekdayChecks,
  type EnvSchedule,
  type SceneRow,
  type TimedPipelineRef,
  type TimedTaskEntry,
} from './sceneWorkspaceModel';
import type { PipelineRow } from '../../api/pipeline';

describe('sceneWorkspaceModel 基础工具', () => {
  it('getTypeName 映射套件类型并回退原值或短横线', () => {
    expect(getTypeName('stability')).toBe('稳定性');
    expect(getTypeName('performance')).toBe('性能');
    expect(getTypeName('reliability')).toBe('可靠性');
    expect(getTypeName('custom')).toBe('custom');
    expect(getTypeName(undefined)).toBe('-');
  });

  it('formatRelativeTime 按时间差输出中文相对时间', () => {
    const now = new Date('2026-12-20T12:00:00+08:00').getTime();
    expect(formatRelativeTime('', now)).toBe('');
    expect(formatRelativeTime('not-a-date', now)).toBe('not-a-date');
    expect(formatRelativeTime(new Date(now - 10_000).toISOString(), now)).toBe('刚刚');
    expect(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 分钟前');
    expect(formatRelativeTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 小时前');
    expect(formatRelativeTime(new Date(now - 4 * 86_400_000).toISOString(), now)).toBe('4 天前');
    const old = new Date(now - 60 * 86_400_000);
    expect(formatRelativeTime(old.toISOString(), now)).toBe(old.toLocaleDateString('zh-CN'));
  });

  it('parseEnvIpsInput 支持逗号/空格/分号/换行分隔并去空', () => {
    expect(parseEnvIpsInput('198.51.100.67,198.51.100.56\n 198.51.100.10;198.51.100.11，198.51.100.12')).toEqual([
      '198.51.100.67',
      '198.51.100.56',
      '198.51.100.10',
      '198.51.100.11',
      '198.51.100.12',
    ]);
    expect(parseEnvIpsInput('')).toEqual([]);
    expect(parseEnvIpsInput(undefined)).toEqual([]);
  });

  it('parseEnvIpsInput 按出现顺序去重，重复 IP 只保留一次', () => {
    expect(parseEnvIpsInput('10.0.0.1, 10.0.0.1\n10.0.0.2 10.0.0.1')).toEqual(['10.0.0.1', '10.0.0.2']);
  });

  it('readCrhTokens 从 Cookie 字符串读取并解码令牌', () => {
    expect(readCrhTokens('crh_token=abc%20d; crh_authorization=xyz')).toEqual({
      crhToken: 'abc d',
      crhAuth: 'xyz',
    });
    expect(readCrhTokens('other=1')).toEqual({ crhToken: '', crhAuth: '' });
    expect(readCrhTokens('crh_token=%E0%A4%A')).toEqual({ crhToken: '%E0%A4%A', crhAuth: '' });
  });

  it('normalize* 仅在 data 为数组时返回数据', () => {
    expect(normalizeScenes({ data: [{ id: 1 }] })).toEqual([{ id: 1 }]);
    expect(normalizeScenes(null)).toEqual([]);
    expect(normalizeScenes({ data: 'x' })).toEqual([]);
    expect(normalizeExecEntries({ data: [{ scene_id: 1 }] })).toEqual([{ scene_id: 1 }]);
    expect(normalizeExecEntries({})).toEqual([]);
    expect(normalizeTimedSummaries({ data: [{ scene_id: 2 }] })).toEqual([{ scene_id: 2 }]);
    expect(normalizeTimedSummaries(undefined)).toEqual([]);
  });

  it('addMinutesToTime 跨天取模', () => {
    expect(addMinutesToTime('23:50:00', 20)).toBe('00:10:00');
    expect(addMinutesToTime('18:00:00', 5)).toBe('18:05:00');
    expect(addMinutesToTime('00:00:00', -10)).toBe('23:50:00');
  });

  it('pipelineDetailUrl 保留 pathname/search 并拼接详情锚点', () => {
    expect(pipelineDetailUrl('/test/app.html', '?platform_product=hci', 101)).toBe(
      '/test/app.html?platform_product=hci#pipeline-detail?pipeline_id=101',
    );
  });
});

describe('sceneWorkspaceModel 场景卡片视图', () => {
  it('computeSceneStatus 覆盖无流水线/全启用/全禁用/部分启用', () => {
    expect(computeSceneStatus([])).toBe('no_pipelines');
    expect(computeSceneStatus([{ pipeline_id: 1, is_active: 1 }, { pipeline_id: 2 }])).toBe('enabled');
    expect(computeSceneStatus([{ pipeline_id: 1, is_active: 0 }, { pipeline_id: 2, is_active: 0 }])).toBe('disabled');
    expect(computeSceneStatus([{ pipeline_id: 1, is_active: 1 }, { pipeline_id: 2, is_active: 0 }])).toBe('partial');
  });

  it('buildSceneTimedSummary 区分未配置与已配置并截断环境列表', () => {
    expect(buildSceneTimedSummary(undefined)).toBeNull();
    const empty = buildSceneTimedSummary({ scene_id: 1, task_count: 0, envs: [] });
    expect(empty).toMatchObject({ configured: false, envCount: 0, shownEnvs: [], restCount: 0 });
    const envs = ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'];
    const view = buildSceneTimedSummary({ scene_id: 1, task_count: 4, envs, cycle_text: '每 6 小时' });
    expect(view).toMatchObject({
      configured: true,
      cycleText: '每 6 小时',
      envCount: 4,
      shownEnvs: envs.slice(0, MAX_SUMMARY_ENVS),
      restCount: 1,
      restTitle: '4.4.4.4',
    });
  });

  it('buildSceneCard 生成统计环、问题数、状态与动作标签', () => {
    const scene: SceneRow = {
      id: 1,
      name: '验收测试场景',
      pipelines: [
        { pipeline_id: 101, pipeline_info_id: 1001, name: 'A', is_active: 1, issue_count: 3 },
        { pipeline_id: 102, pipeline_info_id: 1002, name: 'B', is_active: 1, issue_count: 1 },
      ],
    };
    const card = buildSceneCard(
      scene,
      [
        {
          scene_id: 1,
          last_execution_time: 'not-a-date',
          stats: { total: 10, pass: 8, fail: 2, running: 0, pending: 0, passRate: 80 },
        },
      ],
      [{ scene_id: 1, task_count: 1, cycle_text: '每 6 小时', envs: ['1.1.1.1'] }],
    );
    expect(card).toMatchObject({
      id: 1,
      name: '验收测试场景',
      icon: '🎯',
      description: '暂无描述',
      pipelineCount: 2,
      totalIssueCount: 4,
      status: 'enabled',
      statusLabel: '已启用',
      statusTone: 'ok',
      nextActionValue: 'disable',
      nextActionLabel: '禁用场景',
      nextActionIcon: '⏸',
      toggleTitle: '禁用场景所有流水线',
      canToggle: true,
      lastExecText: 'not-a-date',
      timedSummary: { configured: true, envCount: 1, cycleText: '每 6 小时' },
    });
    expect(card.stats).toMatchObject({
      total: 10,
      pass: 8,
      fail: 2,
      running: 0,
      pending: 0,
      passRate: 80,
      hasStats: true,
      passRateText: '80%',
      tone: 'ok',
      lowPassRate: false,
    });
    expect(card.stats.ringOffset).toBeCloseTo(RING_CIRCUMFERENCE - 0.8 * RING_CIRCUMFERENCE);
  });

  it('buildSceneCard 低通过率标记与未执行/未配置态', () => {
    const scene: SceneRow = { id: 2, name: '未配置场景', pipelines: [] };
    const card = buildSceneCard(scene, [], []);
    expect(card).toMatchObject({
      status: 'no_pipelines',
      statusLabel: '未配置流水线',
      nextActionLabel: '启用场景',
      nextActionIcon: '▶',
      canToggle: false,
      lastExecText: '未执行',
      timedSummary: null,
    });
    expect(card.stats).toMatchObject({ hasStats: false, passRateText: '—', tone: 'muted', lowPassRate: false });
    expect(card.stats.ringOffset).toBeCloseTo(RING_CIRCUMFERENCE);

    const low = buildSceneCard(
      { id: 3, name: '低通过率', pipelines: [{ pipeline_id: 1, is_active: 0 }] },
      [{ scene_id: 3, stats: { total: 5, pass: 2, fail: 3, running: 0, pending: 0, passRate: 40 } }],
      [],
    );
    expect(low.status).toBe('disabled');
    expect(low.stats.lowPassRate).toBe(true);
    expect(low.stats.tone).toBe('bad');

    const warn = buildSceneCard(
      { id: 4, name: '中等', pipelines: [{ pipeline_id: 1, is_active: 1 }, { pipeline_id: 2, is_active: 0 }] },
      [{ scene_id: 4, stats: { total: 2, pass: 1, fail: 1, running: 0, pending: 0, passRate: 50 } }],
      [],
    );
    expect(warn.status).toBe('partial');
    expect(warn.stats.tone).toBe('warn');
    expect(warn.stats.lowPassRate).toBe(false);
  });
});

describe('sceneWorkspaceModel 添加流水线树', () => {
  const pipelines: PipelineRow[] = [
    { pipeline_id: 10, name: '稳定性A', version: 'v1', suite_type: 'stability' },
    { pipeline_id: 11, name: '性能B', version: 'v1', suite_type: 'performance' },
    { pipeline_id: 12, name: '可靠性C', version: 'v2', suite_type: 'reliability' },
    { pipeline_id: 13, name: '未知D' },
  ];

  it('buildAddPipelineTree 按版本→类型分组并标记已关联', () => {
    const tree = buildAddPipelineTree(pipelines, new Set(['10']));
    expect(tree.map((v) => v.version)).toEqual(['v1', 'v2', '未分类版本']);
    const v1 = tree[0];
    expect(v1.types.map((t) => t.type)).toEqual(['性能', '稳定性']);
    expect(v1.availableCount).toBe(1);
    expect(v1.totalCount).toBe(2);
    const stability = v1.types.find((t) => t.type === '稳定性')!;
    expect(stability.items).toEqual([{ pipeline_id: '10', name: '稳定性A', existing: true }]);
    expect(tree[2].types[0].type).toBe('未分类类型');
    expect(tree[2].types[0].items[0]).toEqual({ pipeline_id: '13', name: '未知D', existing: false });
  });

  it('filterAddPipelineTree 按名称忽略大小写过滤并丢弃空分组', () => {
    const tree = buildAddPipelineTree(pipelines, new Set());
    const filtered = filterAddPipelineTree(tree, '未知d');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].version).toBe('未分类版本');
    expect(filtered[0].types[0].items).toHaveLength(1);
    expect(filterAddPipelineTree(tree, '  ')).toBe(tree);
    expect(filterAddPipelineTree(tree, '不存在')).toEqual([]);
  });

  it('勾选状态与批量切换忽略已关联项', () => {
    const tree = buildAddPipelineTree(pipelines, new Set(['10']));
    const allItems = tree.flatMap((v) => v.types.flatMap((t) => t.items));
    const item10 = allItems.find((i) => i.pipeline_id === '10')!;
    const item11 = allItems.find((i) => i.pipeline_id === '11')!;
    const v1 = tree[0];
    const perfType = v1.types.find((t) => t.type === '性能')!;

    expect(allCheckState(tree, new Set())).toEqual({ checked: false, indeterminate: false });
    expect(allCheckState(tree, new Set(['11']))).toEqual({ checked: false, indeterminate: true });
    expect(selectedAddableCount(tree, new Set(['10', '11']))).toBe(1);

    const ignored = togglePipelineItem(new Set(), item10, true);
    expect([...ignored]).toEqual([]);
    expect([...togglePipelineItem(new Set(), item11, true)]).toEqual(['11']);
    expect([...togglePipelineItem(new Set(['11']), item11, false)]).toEqual([]);

    expect([...togglePipelineType(new Set(), perfType, true)]).toEqual(['11']);
    expect([...togglePipelineVersion(new Set(), v1, true)].sort()).toEqual(['11']);
    expect([...togglePipelineVersion(new Set(['11', '12']), v1, false)].sort()).toEqual(['12']);
    expect([...toggleAllPipelines(new Set(), tree, true)].sort()).toEqual(['11', '12', '13']);
    expect([...toggleAllPipelines(new Set(['11', '12', '13']), tree, false)]).toEqual([]);

    expect(typeCheckState(perfType, new Set(['11']))).toEqual({ checked: true, indeterminate: false });
    expect(versionCheckState(v1, new Set(['11']))).toEqual({ checked: true, indeterminate: false });
    expect(versionCheckState(v1, new Set())).toEqual({ checked: false, indeterminate: false });
    expect(allCheckState(tree, new Set(['11', '12', '13']))).toEqual({ checked: true, indeterminate: false });
  });
});

describe('sceneWorkspaceModel 定时任务模型', () => {
  it('analyzeTimeRhythm 识别空/自定义/整点/每 N 小时/间隔/自定义分布', () => {
    expect(analyzeTimeRhythm([])).toEqual({ type: 'empty', summary: '无' });
    expect(analyzeTimeRhythm(['abc'])).toEqual({ type: 'unknown', summary: '自定义' });
    expect(analyzeTimeRhythm(['18:00:00'])).toEqual({ type: 'custom', summary: '⏰ 每天 1 次' });
    const hourly24 = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00:00`);
    expect(analyzeTimeRhythm(hourly24)).toEqual({ type: 'hourly', summary: '⏰ 每小时 · 24 次/天' });
    expect(analyzeTimeRhythm(['00:00:00', '01:00:00', '02:00:00'])).toEqual({
      type: 'hourly',
      summary: '⏰ 每小时 · 3 次/天',
    });
    expect(analyzeTimeRhythm(['00:00:00', '02:00:00', '04:00:00'])).toEqual({
      type: 'every-n-hours',
      summary: '⏰ 每 2 小时 · 3 次/天',
    });
    expect(analyzeTimeRhythm(['00:00:00', '00:20:00', '00:40:00'])).toEqual({
      type: 'interval',
      summary: '⏰ 每隔 20 分钟 · 3 次/天',
    });
    expect(analyzeTimeRhythm(['00:00:00', '00:15:00'])).toEqual({
      type: 'interval',
      summary: '⏰ 每隔 15 分钟 · 2 次/天',
    });
    expect(analyzeTimeRhythm(['01:00:00', '03:30:00'])).toEqual({
      type: 'interval',
      summary: '⏰ 每隔 150 分钟 · 2 次/天',
    });
    expect(analyzeTimeRhythm(['01:00:00', '03:30:00', '05:00:00'])).toEqual({
      type: 'custom',
      summary: '⏰ 每天 3 次',
    });
  });

  it('inferCycleHours 映射到支持的周期选项', () => {
    expect(inferCycleHours({ type: 'hourly', summary: 'x' })).toBe(1);
    expect(inferCycleHours({ type: 'every-n-hours', summary: '⏰ 每 4 小时 · 6 次/天' })).toBe(4);
    expect(inferCycleHours({ type: 'every-n-hours', summary: '⏰ 每 5 小时 · 4 次/天' })).toBeNull();
    expect(inferCycleHours({ type: 'interval', summary: 'x' })).toBeNull();
  });

  it('defaultTimedTask 与 deepCopyTask 保持独立副本', () => {
    const task = defaultTimedTask();
    expect(task).toEqual({
      repo_url: DEFAULT_TIMED_TASK_REPO_URL,
      branch: 'master',
      trigger_time: '18:00:00',
      trigger_date: [...ALL_WEEKDAYS],
      variables: [{ name: 'ENV_VERSION', value: '' }],
      tag: '',
      is_active: true,
    });
    const copy = deepCopyTask(task);
    copy.trigger_date.push(9);
    copy.variables[0].value = 'x';
    expect(task.trigger_date).toEqual([...ALL_WEEKDAYS]);
    expect(task.variables[0].value).toBe('');
  });

  it('createDefaultSchedule 默认 6h @00:00:00 且带一条默认任务', () => {
    const sched = createDefaultSchedule();
    expect(sched.mode).toBe('cycle');
    expect(sched.cycleHours).toBe(6);
    expect(sched.startTime).toBe('00:00:00');
    expect(sched.customTasks).toHaveLength(1);
    expect(sched.customTasks[0].trigger_time).toBe('18:00:00');
  });

  it('generateSceneTimedTasksPerEnv 周期模式按流水线错峰并按环境偏移秒位', () => {
    const pipelines: TimedPipelineRef[] = [
      { pipeline_id: 'p1', name: 'A', env_ips: ['e1', 'e2'] },
      { pipeline_id: 'p2', name: 'B', env_ips: ['e1', 'e2'] },
    ];
    const schedules: Record<string, EnvSchedule> = {
      e1: createDefaultSchedule(),
      e2: createDefaultSchedule(),
    };
    const result = generateSceneTimedTasksPerEnv(pipelines, schedules);
    const p1 = result.tasksByPipeline['p1'];
    const p2 = result.tasksByPipeline['p2'];
    expect(p1).toHaveLength(8);
    expect(p2).toHaveLength(8);
    expect(result.skipped).toEqual([]);
    expect(p1.slice(0, 4).map((t) => t.trigger_time)).toEqual([
      '00:00:00',
      '06:00:00',
      '12:00:00',
      '18:00:00',
    ]);
    expect(p1.slice(4).map((t) => t.trigger_time)).toEqual([
      '00:00:01',
      '06:00:01',
      '12:00:01',
      '18:00:01',
    ]);
    expect(p2[0].trigger_time).toBe('03:00:00');
    expect(p2[4].trigger_time).toBe('03:00:01');
    expect(p1[0]).toEqual({
      trigger_date: [...ALL_WEEKDAYS],
      trigger_time: '00:00:00',
      ENV_VERSION: 'e1',
      custom_tag: 'e1',
    });
  });

  it('generateSceneTimedTasksPerEnv 自定义模式拆分时间、跨环境加秒并跳过同流水线重复', () => {
    const pipelines: TimedPipelineRef[] = [{ pipeline_id: 'p1', name: 'A', env_ips: ['e1', 'e2'] }];
    const custom = (times: string[]): EnvSchedule => ({
      mode: 'custom',
      cycleHours: 6,
      startTime: '00:00:00',
      customTasks: times.map((trigger_time) => ({
        repo_url: DEFAULT_TIMED_TASK_REPO_URL,
        branch: 'master',
        trigger_time,
        trigger_date: [...ALL_WEEKDAYS],
        variables: [],
        tag: '',
        is_active: true,
      })),
    });
    const result = generateSceneTimedTasksPerEnv(pipelines, { e1: custom(['18:00,22:00']), e2: custom(['18:00,22:00']) });
    expect(result.tasksByPipeline['p1'].map((t) => `${t.ENV_VERSION}@${t.trigger_time}`)).toEqual([
      'e1@18:00:00',
      'e1@22:00:00',
      'e2@18:00:01',
      'e2@22:00:01',
    ]);
    expect(result.skipped).toEqual([]);

    const duplicate = generateSceneTimedTasksPerEnv(
      [{ pipeline_id: 'p1', name: 'A', env_ips: ['e1'] }],
      { e1: custom(['18:00', '18:00']) },
    );
    expect(duplicate.tasksByPipeline['p1'].map((t) => t.trigger_time)).toEqual(['18:00:00']);
    expect(duplicate.skipped).toEqual([
      { name: 'A', env: 'e1', trigger_time: '18:00:00', reason: '同一流水线 trigger_time 重复' },
    ]);
  });

  it('generateSceneTimedTasksPerEnv 无流水线抛错', () => {
    expect(() => generateSceneTimedTasksPerEnv([], {})).toThrow('场景下没有流水线');
  });

  it('groupTimedTasks 空列表回退默认任务，公共字段相同的合并为展开卡片', () => {
    expect(groupTimedTasks([])).toHaveLength(1);
    expect(groupTimedTasks(null)[0].trigger_time).toBe('18:00:00');

    const single: TimedTaskEntry = {
      repo_url: 'repo-single',
      branch: 'dev',
      trigger_time: '18:00:00',
      trigger_date: [1, 2],
      variables: [{ name: 'ENV_VERSION', value: 'e1' }],
      tag: 'e1',
      is_active: true,
    };
    const pairA: TimedTaskEntry = {
      repo_url: 'repo-pair',
      branch: 'master',
      trigger_time: '10:00:00',
      trigger_date: [0, 1, 2, 3, 4, 5, 6],
      variables: [{ name: 'ENV_VERSION', value: 'e2' }],
      tag: 'e2',
      is_active: true,
    };
    const pairB: TimedTaskEntry = { ...pairA, trigger_time: '09:00:00' };
    const grouped = groupTimedTasks([single, pairA, pairB]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({
      repo_url: 'repo-single',
      trigger_time: '18:00:00',
      _group_id: null,
      _original_index: 1,
    });
    expect(grouped[1]).toMatchObject({
      repo_url: 'repo-pair',
      trigger_time: '09:00:00,10:00:00',
      _group_id: 'group-2',
      _trigger_times: ['09:00:00', '10:00:00'],
      _expanded: false,
    });
    expect(grouped[1]._original_members?.map((m) => m.trigger_time)).toEqual(['09:00:00', '10:00:00']);
    expect(grouped[1]._original_index).toBe(3);
    expect(grouped[1].trigger_date).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('quickGenerateCustomTasks 校验时间与日期', () => {
    expect(quickGenerateCustomTasks('e1', [], '', [1])).toEqual({ ok: false, error: '请填写触发时间' });
    expect(quickGenerateCustomTasks('e1', [], '18:00', [])).toEqual({ ok: false, error: '请至少选择一天' });
    expect(quickGenerateCustomTasks('e1', [], 'abc', [1])).toEqual({
      ok: false,
      error: '触发时间 "abc" 格式错误，应为 HH:MM 或 HH:MM:SS',
    });
    expect(quickGenerateCustomTasks('e1', [], '25:00', [1])).toEqual({
      ok: false,
      error: '触发时间 "25:00:00" 格式错误，应为 HH:MM 或 HH:MM:SS',
    });
    expect(quickGenerateCustomTasks('e1', [], '09:99', [1])).toEqual({
      ok: false,
      error: '触发时间 "09:99:00" 格式错误，应为 HH:MM 或 HH:MM:SS',
    });
  });

  it('isValidHhmmss 校验形如 HH:MM:SS 的时/分/秒取值范围', () => {
    expect(isValidHhmmss('00:00:00')).toBe(true);
    expect(isValidHhmmss('23:59:59')).toBe(true);
    expect(isValidHhmmss('24:00:00')).toBe(false);
    expect(isValidHhmmss('23:60:00')).toBe(false);
    expect(isValidHhmmss('23:59:60')).toBe(false);
    expect(isValidHhmmss('9:00:00')).toBe(false);
    expect(isValidHhmmss('abc')).toBe(false);
  });

  it('quickGenerateCustomTasks 生成任务并与现有任务合并/跳过冲突', () => {
    const success = quickGenerateCustomTasks('e1', [], '18:00, 22:00', [1, 3]);
    expect(success.ok).toBe(true);
    expect(success.acceptedCount).toBe(2);
    expect(success.conflicts).toEqual([]);
    expect(success.customTasks).toHaveLength(1);
    expect(success.customTasks![0].trigger_time).toBe('18:00:00,22:00:00');
    expect(success.customTasks![0].tag).toBe('e1');
    expect(success.customTasks![0].trigger_date).toEqual([1, 3]);
    expect(success.customTasks![0].variables).toEqual([
      { name: 'ENV_VERSION', value: 'e1' },
      { name: 'custom_tag', value: 'e1' },
    ]);
    expect(success.toastType).toBe('success');
    expect(success.toastMessage).toBe('已为环境 e1 追加 2 条定时任务（共 1）');
    expect(success.countHint).toBe('已追加 2 条，共 1 条（环境 e1）');

    const existing = defaultTimedTask();
    const partial = quickGenerateCustomTasks('e1', [existing], '18:00,22:00', [0]);
    expect(partial.ok).toBe(true);
    expect(partial.acceptedCount).toBe(1);
    expect(partial.conflicts).toEqual(['18:00:00']);
    expect(partial.customTasks).toHaveLength(2);
    expect(partial.toastType).toBe('info');
    expect(partial.toastMessage).toBe('追加 1 条（共 2），跳过 1 条冲突：18:00:00');
    expect(partial.countHint).toBe('已追加 1 条，共 2 条（环境 e1）');

    const allConflict = quickGenerateCustomTasks('e1', [existing], '18:00', [0]);
    expect(allConflict).toEqual({
      ok: false,
      error: '所有 1 条均与现有 trigger_time 冲突，已全部跳过：18:00:00',
    });
  });

  it('scheduleSummaryText 与 isDefaultSchedule', () => {
    expect(scheduleSummaryText(undefined)).toBe('');
    expect(scheduleSummaryText(createDefaultSchedule())).toBe('周期: 每6h @00:00:00');
    expect(isDefaultSchedule(createDefaultSchedule())).toBe(true);
    expect(isDefaultSchedule({ mode: 'cycle', cycleHours: 6, startTime: '01:00:00', customTasks: [] })).toBe(false);
    const custom: EnvSchedule = {
      mode: 'custom',
      cycleHours: 6,
      startTime: '00:00:00',
      customTasks: [
        { ...defaultTimedTask(), trigger_time: '10:00:00,11:00:00' },
        { ...defaultTimedTask(), trigger_time: '12:00:00' },
      ],
    };
    expect(scheduleSummaryText(custom)).toBe('自定义 · 3 条');
    expect(isDefaultSchedule(custom)).toBe(false);
  });

  it('validateCustomScheduleTasks 逐条校验时间格式与日期', () => {
    const base = defaultTimedTask();
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_time: '' }])).toBe(
      '环境 e1: #1: 触发时间不能为空',
    );
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_time: '9:00' }])).toBe(
      '环境 e1: #1: 触发时间 "9:00" 格式错误',
    );
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_time: '25:00:00' }])).toBe(
      '环境 e1: #1: 触发时间 "25:00:00" 格式错误',
    );
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_time: '23:60:00' }])).toBe(
      '环境 e1: #1: 触发时间 "23:60:00" 格式错误',
    );
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_time: '23:59:60' }])).toBe(
      '环境 e1: #1: 触发时间 "23:59:60" 格式错误',
    );
    expect(validateCustomScheduleTasks('e1', [{ ...base, trigger_date: [] }])).toBe('环境 e1: #1: 请至少选择一天');
    expect(validateCustomScheduleTasks('e1', [base, { ...base, trigger_time: '10:00:00,11:00:00' }])).toBeNull();
    expect(validateCustomScheduleTasks('e1', [])).toBeNull();

    const envs = ['e1', 'e2'];
    const schedules: Record<string, EnvSchedule> = {
      e1: createDefaultSchedule(),
      e2: {
        mode: 'custom',
        cycleHours: 6,
        startTime: '00:00:00',
        customTasks: [{ ...base, trigger_time: 'bad-time' }],
      },
    };
    expect(validateAllCustomSchedules(envs, schedules)).toBe('环境 e2: #1: 触发时间 "bad-time" 格式错误');
    expect(validateAllCustomSchedules(['e1'], schedules)).toBeNull();
    expect(
      validateAllCustomSchedules(['e1'], { e1: { ...createDefaultSchedule(), startTime: 'abc' } }),
    ).toBe('环境 e1: 起始时间格式应为 HH:MM 或 HH:MM:SS');
    expect(
      validateAllCustomSchedules(['e1'], { e1: { ...createDefaultSchedule(), startTime: '25:00' } }),
    ).toBe('环境 e1: 起始时间 "25:00" 超出有效范围');
    expect(
      validateAllCustomSchedules(['e1'], { e1: { ...createDefaultSchedule(), startTime: '24:00:00' } }),
    ).toBe('环境 e1: 起始时间 "24:00:00" 超出有效范围');
    expect(
      validateAllCustomSchedules(['e1'], { e1: { ...createDefaultSchedule(), startTime: '12:30' } }),
    ).toBeNull();
  });

  it('buildCyclePreview 生成指标、时间轴点与格式错误提示', () => {
    const pipelines: TimedPipelineRef[] = [{ pipeline_id: 'p1', name: 'A', env_ips: ['e1'] }];
    const preview = buildCyclePreview(
      pipelines,
      { mode: 'cycle', cycleHours: 1, startTime: '00:00', customTasks: [] },
      'e1',
    );
    expect(preview.ok).toBe(true);
    expect(preview.totalTasks).toBe(24);
    expect(preview.pipelineIntervalText).toBe('60.0');
    expect(preview.densityText).toBe('~1');
    expect(preview.dots).toHaveLength(24);
    expect(preview.dots[0]).toEqual({ leftPct: '0%', title: 'A · 00:00:00' });
    expect(preview.dots[23]).toEqual({ leftPct: '95.83333333333334%', title: 'A · 23:00:00' });

    const bad = buildCyclePreview(pipelines, { ...createDefaultSchedule(), startTime: 'abc' }, 'e1');
    expect(bad).toMatchObject({ ok: false, error: '起始时间格式应为 HH:MM 或 HH:MM:SS', totalTasks: 0, dots: [] });
    const outOfRange = buildCyclePreview(pipelines, { ...createDefaultSchedule(), startTime: '25:99' }, 'e1');
    expect(outOfRange).toMatchObject({
      ok: false,
      error: '起始时间格式应为 HH:MM 或 HH:MM:SS',
      totalTasks: 0,
      dots: [],
    });
    const badMinute = buildCyclePreview(pipelines, { ...createDefaultSchedule(), startTime: '24:00:00' }, 'e1');
    expect(badMinute.ok).toBe(false);
  });

  it('weekdayChecks 输出周标签与勾选状态', () => {
    const checks = weekdayChecks([0, 2, 6]);
    expect(checks.map((c) => c.label)).toEqual(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
    expect(checks.map((c) => c.checked)).toEqual([true, false, true, false, false, false, true]);
  });

  it('toCrhTask 组装 CRH 定时任务载荷与默认值回退', () => {
    const task = {
      trigger_date: [1, 2],
      trigger_time: '18:00:00',
      ENV_VERSION: 'e1',
      custom_tag: 'e1',
    };
    expect(toCrhTask(task, '', '')).toEqual({
      branch: 'master',
      tag: 'e1',
      repo_url: DEFAULT_SCENE_REPO_URL,
      is_active: true,
      trigger_datetime_type: 'week',
      trigger_datetime: { trigger_date: [1, 2], trigger_time: '18:00:00' },
      variables: [
        { name: 'ENV_VERSION', value: 'e1' },
        { name: 'custom_tag', value: 'e1' },
      ],
    });
    const noEnv = toCrhTask({ ...task, ENV_VERSION: '', custom_tag: '' }, 'repo-x', 'dev');
    expect(noEnv).toMatchObject({ branch: 'dev', tag: '', repo_url: 'repo-x', variables: [] });
  });

  it('buildTimedBatchPayload 跳过缺 pipeline_info_id 与无任务流水线', () => {
    const task = { trigger_date: [0], trigger_time: '18:00:00', ENV_VERSION: 'e1', custom_tag: 'e1' };
    const payload = buildTimedBatchPayload(
      [
        { pipeline_id: 'p1', name: '缺字段' },
        { pipeline_id: 'p2', pipeline_info_id: 22, name: '正常' },
        { pipeline_id: 'p3', pipeline_info_id: 33, name: '空任务' },
      ],
      { p1: [task], p2: [task], p3: [] },
      'repo',
      'main',
    );
    expect(payload.failed).toEqual([
      { name: '缺字段', error: '缺少 pipeline_info_id，无法定位流水线（接口可能未返回该字段）' },
    ]);
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toMatchObject({
      pipeline_info_id: 22,
      name: '正常',
      timed_tasks: [{ branch: 'main', tag: 'e1', repo_url: 'repo' }],
    });
  });

  it('summarizeBatchSubmit 生成成功与失败汇总文案', () => {
    const ok = summarizeBatchSubmit({ results: { success: [{ name: 'A' }], failed: [] } }, 1000, 3500, []);
    expect(ok).toMatchObject({
      ok: true,
      succ: 1,
      fail: 0,
      durationSeconds: '2.5',
      toastType: 'success',
      message: '场景定时任务配置完成：成功 1 条流水线（耗时 2.5s）',
    });

    const fail = summarizeBatchSubmit(
      { results: { success: [{ name: 'A' }], failed: [{ name: 'B', error: '权限不足' }] } },
      1000,
      3500,
      [{ name: 'C', error: '缺少 pipeline_info_id' }],
    );
    expect(fail).toMatchObject({ ok: false, succ: 1, fail: 1, toastType: 'error' });
    expect(fail.message).toBe(
      '成功 1 条，失败 1 条（耗时 2.5s）\n• C: 缺少 pipeline_info_id\n• B: 权限不足',
    );
    expect(fail.failedList).toEqual([
      { name: 'C', error: '缺少 pipeline_info_id' },
      { name: 'B', error: '权限不足' },
    ]);

    expect(() => summarizeBatchSubmit({ error: 'CRH 失败' }, 0, 1000, [])).toThrow('CRH 失败');
    expect(() => summarizeBatchSubmit({}, 0, 1000, [])).toThrow('接口返回异常');
  });
});
