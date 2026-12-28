import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SYNC_CRON,
  DEFAULT_SYNC_SCOPE,
  buildLoadedConfig,
  errorText,
  isLoadedConfig,
  isScopeProduct,
  normalizeRules,
  normalizeSyncProduct,
  resolveSupportedScope,
  normalizeVersionsByProduct,
  parsePathOptions,
  pathCacheKey,
  pathCandidates,
  productVersionsFromTree,
  replaceRulePaths,
  resolvePipelineSyncScope,
  responseErrorText,
  rulesOf,
  syncVersions,
  validateNewVersion,
  validateSyncDraft,
  versionOptions,
  type PipelineSyncConfigDraft,
  type PipelineSyncRule,
} from './pipelineConfigModel';

function draftOf(overrides: Partial<PipelineSyncConfigDraft> = {}): PipelineSyncConfigDraft {
  return {
    enabled: true,
    cron: '0 4 * * *',
    rules: [],
    versionsByProduct: {},
    ...overrides,
  };
}

describe('pipelineConfigModel · 错误文案与响应归一', () => {
  it('errorText 取 Error.message，非 Error 用 String 兜底', () => {
    expect(errorText(new Error('网络断开'))).toBe('网络断开');
    expect(errorText('直接字符串')).toBe('直接字符串');
    expect(errorText(null)).toBe('null');
  });

  it('responseErrorText 只读取字符串 error 字段', () => {
    expect(responseErrorText({ error: '无权限' })).toBe('无权限');
    expect(responseErrorText({ error: '' })).toBe('');
    expect(responseErrorText({ error: 500 })).toBe('');
    expect(responseErrorText({})).toBe('');
    expect(responseErrorText('str')).toBe('');
    expect(responseErrorText(null)).toBe('');
  });

  it('isLoadedConfig 要求对象且带 rules/cron/products，拒绝数组与缺字段响应', () => {
    const ok = { enabled: true, cron: '0 4 * * *', rules: [], products: [] };
    expect(isLoadedConfig(ok)).toBe(true);
    expect(isLoadedConfig({})).toBe(false);
    expect(isLoadedConfig([])).toBe(false);
    expect(isLoadedConfig(null)).toBe(false);
    expect(isLoadedConfig({ cron: '0 4 * * *', rules: [], products: [] })).toBe(true);
    expect(isLoadedConfig({ cron: '0 4 * * *', rules: [], products: {} })).toBe(false);
    expect(isLoadedConfig({ cron: 4, rules: [], products: [] })).toBe(false);
    expect(isLoadedConfig({ cron: '0 4 * * *', rules: null, products: [] })).toBe(false);
    expect(isLoadedConfig({ cron: '0 4 * * *', products: [] })).toBe(false);
  });
});

describe('pipelineConfigModel · 产品范围', () => {
  it('resolvePipelineSyncScope 优先沿用规则里的产品名（大写），其次 CRH 目录，最后按编码大写兜底', () => {
    const rules: PipelineSyncRule[] = [{ product: 'hci', version: '7.0.0', paths: ['/a'] }];
    expect(resolvePipelineSyncScope('hci', rules, {})).toBe('HCI');
    expect(resolvePipelineSyncScope('scp', [{ product: 'SCP', version: '5.0.0', paths: [] }], {})).toBe('SCP');
    expect(resolvePipelineSyncScope('acg', [], { acg: ['1.0'] })).toBe('acg');
    expect(resolvePipelineSyncScope('', [], {})).toBe(DEFAULT_SYNC_SCOPE);
    expect(resolvePipelineSyncScope('scp', [], {})).toBe('SCP');
  });

  it('isScopeProduct 忽略大小写并按后端别名归一比较产品名', () => {
    expect(isScopeProduct('hci', 'HCI')).toBe(true);
    expect(isScopeProduct('SCP', 'scp')).toBe(true);
    expect(isScopeProduct('SCP', 'HCI')).toBe(true);
    expect(isScopeProduct('ske', 'hci')).toBe(false);
    expect(isScopeProduct('ske_business', 'SKE')).toBe(false);
    expect(isScopeProduct('ACG', 'HCI')).toBe(false);
    expect(isScopeProduct('unknown', 'HCI')).toBe(false);
  });

  it('normalizeSyncProduct 把后端别名归一为 SYNC_RULE_PRODUCTS，未知产品返回空串', () => {
    expect(normalizeSyncProduct('scp')).toBe('HCI');
    expect(normalizeSyncProduct('hci_sec')).toBe('HCI');
    expect(normalizeSyncProduct('acg')).toBe('ACG');
    expect(normalizeSyncProduct('ske')).toBe('');
    expect(normalizeSyncProduct('ske_business')).toBe('');
    expect(normalizeSyncProduct('hosted_cloud')).toBe('');
    expect(normalizeSyncProduct('')).toBe('');
  });

  it('resolveSupportedScope 按后端产品清单映射 scope，不在清单内视为不支持', () => {
    const products = [
      { code: 'hci', name: 'HCI' },
      { code: 'scp', name: 'SCP' },
      { code: 'acg', name: 'ACG' },
    ];
    expect(resolveSupportedScope('hci', products)).toEqual({ scope: 'HCI', supported: true });
    expect(resolveSupportedScope('ACG', products)).toEqual({ scope: 'ACG', supported: true });
    expect(resolveSupportedScope('hosted_cloud', products)).toEqual({
      scope: '',
      supported: false,
    });
    expect(resolveSupportedScope('hci', null)).toEqual({ scope: '', supported: false });
    expect(resolveSupportedScope('', products)).toEqual({ scope: '', supported: false });
  });

  it('rulesOf 只返回当前产品规则并保持原对象引用', () => {
    const first: PipelineSyncRule = { product: 'hci', version: '7.0.0', paths: ['/a'] };
    const other: PipelineSyncRule = { product: 'ACG', version: '5.0.0', paths: ['/b'] };
    const result = rulesOf([first, other], 'HCI');
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(first);
  });
});

describe('pipelineConfigModel · 版本与路径候选', () => {
  it('versionOptions 按 CRH 目录、已同步版本、当前规则、手动新增的顺序去重', () => {
    const rules: PipelineSyncRule[] = [
      { product: 'HCI', version: '7.1.0', paths: [] },
      { product: 'ACG', version: '5.0.0', paths: [] },
      { product: 'HCI', version: '7.2.0', paths: [] },
    ];
    const options = versionOptions(
      { HCI: ['7.0.0', '6.0.0'] },
      { HCI: ['7.1.0', '7.0.0'] },
      rules,
      'HCI',
      ['7.3.0', '7.0.0'],
    );
    expect(options).toEqual(['7.1.0', '7.0.0', '6.0.0', '7.2.0', '7.3.0']);
  });

  it('pathCacheKey 拼接产品与版本且互不串键', () => {
    expect(pathCacheKey('HCI', '7.0.0')).toBe('HCI\u00007.0.0');
    expect(pathCacheKey('HCI', '7.0.0')).not.toBe(pathCacheKey('SCP', '7.0.0'));
    expect(pathCacheKey('HCI', '7.0.0')).not.toBe(pathCacheKey('HCI', '8.0.0'));
  });

  it('pathCandidates 合并有流水线路径、目录树路径与已保存但候选缺失的值', () => {
    const cached = { paths: ['live'], tree_paths: ['tree'] };
    expect(pathCandidates(cached, ['tree', 'saved', 'live', 'saved2'])).toEqual([
      'live',
      'tree',
      'saved',
      'saved2',
    ]);
    expect(pathCandidates(undefined, ['only'])).toEqual(['only']);
    expect(pathCandidates({ paths: [], tree_paths: [] }, [])).toEqual([]);
  });
});

describe('pipelineConfigModel · 配置读取归一', () => {
  it('normalizeRules 丢弃非法项并把字段归一为可编辑结构', () => {
    expect(normalizeRules(null)).toEqual([]);
    expect(normalizeRules('x')).toEqual([]);
    expect(
      normalizeRules([
        null,
        'bad',
        { product: 'HCI', version: '7.0.0', paths: ['/a', 1] },
        { product: 123, version: null, paths: 'oops' },
        { product: 'SCP', version: '5.0.0' },
      ]),
    ).toEqual([
      { product: 'HCI', version: '7.0.0', paths: ['/a', '1'] },
      { product: '123', version: '', paths: [] },
      { product: 'HCI', version: '5.0.0', paths: [] },
    ]);
  });

  it('normalizeVersionsByProduct 只接受对象并过滤非数组值', () => {
    expect(normalizeVersionsByProduct(null)).toEqual({});
    expect(normalizeVersionsByProduct(['HCI'])).toEqual({});
    expect(normalizeVersionsByProduct({ HCI: ['7.0.0', 8], SCP: 'bad' })).toEqual({
      HCI: ['7.0.0', '8'],
      SCP: [],
    });
  });

  it('productVersionsFromTree 成功时按产品名收集版本，失败时返回失败文案', () => {
    const ok = productVersionsFromTree({
      data: [
        { name: 'HCI', versions: ['7.0.0', '7.1.0'] },
        { name: '', versions: ['x'] },
        { name: 'SCP' },
        null,
      ],
    });
    expect(ok.error).toBe('');
    expect(ok.productVersions).toEqual({ HCI: ['7.0.0', '7.1.0'], SCP: [] });

    const failed = productVersionsFromTree({ error: '目录无权限' });
    expect(failed.error).toBe('目录无权限');
    expect(failed.productVersions).toEqual({});

    const unknown = productVersionsFromTree({ success: false });
    expect(unknown.error).toBe('未知错误');
    expect(unknown.productVersions).toEqual({});
  });

  it('buildLoadedConfig 组装草稿并补齐默认值', () => {
    const loaded = buildLoadedConfig(
      {
        rules: [{ product: 'HCI', version: '7.0.0', paths: ['/sf/a'] }],
        versions_by_product: { HCI: ['7.0.0'] },
      },
      'hci',
      {},
    );
    expect(loaded.scope).toBe('HCI');
    expect(loaded.draft).toEqual({
      enabled: true,
      cron: DEFAULT_SYNC_CRON,
      rules: [{ product: 'HCI', version: '7.0.0', paths: ['/sf/a'] }],
      versionsByProduct: { HCI: ['7.0.0'] },
    });

    const disabled = buildLoadedConfig({ enabled: false, cron: '' }, 'scp', {});
    expect(disabled.scope).toBe('SCP');
    expect(disabled.draft.enabled).toBe(false);
    expect(disabled.draft.cron).toBe(DEFAULT_SYNC_CRON);
    expect(disabled.draft.rules).toEqual([]);
    expect(disabled.draft.versionsByProduct).toEqual({});
  });

  it('parsePathOptions 成功时归一候选，响应带 error 时返回错误缓存', () => {
    const ok = parsePathOptions({ paths: ['/sf/a', 2], tree_paths: ['/sf/b'] });
    expect(ok.error).toBe('');
    expect(ok.cache).toEqual({ paths: ['/sf/a', '2'], tree_paths: ['/sf/b'] });

    const empty = parsePathOptions({});
    expect(empty.error).toBe('');
    expect(empty.cache).toEqual({ paths: [], tree_paths: [] });

    const failed = parsePathOptions({ error: '产品不存在' });
    expect(failed.error).toBe('产品不存在');
    expect(failed.cache).toEqual({ paths: [], tree_paths: [], error: '产品不存在' });
  });
});

describe('pipelineConfigModel · 规则编辑', () => {
  it('syncVersions 保留已有版本规则引用、新版本从空路径开始，并移除取消的版本', () => {
    const existing: PipelineSyncRule = { product: 'HCI', version: '7.0.0', paths: ['/sf/a'] };
    const other: PipelineSyncRule = { product: 'ACG', version: '5.0.0', paths: ['/acg/x'] };
    const next = syncVersions([existing, other], 'HCI', ['7.0.0', '8.0.0']);
    expect(next).toHaveLength(3);
    expect(next[0]).toBe(other);
    expect(next[1]).toBe(existing);
    expect(next[2]).toEqual({ product: 'HCI', version: '8.0.0', paths: [] });

    const removed = syncVersions([existing, other], 'HCI', ['8.0.0']);
    expect(removed).toHaveLength(2);
    expect(removed[0]).toBe(other);
    expect(removed[1]).toEqual({ product: 'HCI', version: '8.0.0', paths: [] });
  });

  it('replaceRulePaths 只按对象身份替换目标规则，不改动原规则与新对象', () => {
    const target: PipelineSyncRule = { product: 'HCI', version: '7.0.0', paths: ['/sf/a'] };
    const clone: PipelineSyncRule = { product: 'HCI', version: '7.0.0', paths: ['/sf/a'] };
    const other: PipelineSyncRule = { product: 'SCP', version: '5.0.0', paths: ['/scp/x'] };
    const rules = [target, other];
    const next = replaceRulePaths(rules, clone, ['/sf/b']);
    expect(next[0]).toBe(target);
    expect(next[1]).toBe(other);

    const replaced = replaceRulePaths(rules, target, ['/sf/b']);
    expect(replaced[0]).not.toBe(target);
    expect(replaced[0]).toEqual({ product: 'HCI', version: '7.0.0', paths: ['/sf/b'] });
    expect(target.paths).toEqual(['/sf/a']);
    expect(replaced[1]).toBe(other);
  });

  it('validateNewVersion 校验空值、重复与首尾空格', () => {
    expect(validateNewVersion('', ['7.0.0'])).toEqual({ version: '', error: '请输入版本号' });
    expect(validateNewVersion('   ', ['7.0.0'])).toEqual({ version: '', error: '请输入版本号' });
    expect(validateNewVersion('7.0.0', ['7.0.0'])).toEqual({
      version: '',
      error: '版本 7.0.0 已在列表里',
    });
    expect(validateNewVersion(' 7.2.0 ', ['7.0.0'])).toEqual({ version: '7.2.0', error: '' });
  });
});

describe('pipelineConfigModel · 保存校验与请求体', () => {
  it('草稿为空或 cron 为空时返回与旧实现一致的错误', () => {
    expect(validateSyncDraft(null, 'HCI')).toEqual({
      error: '同步配置尚未加载完成，请稍后再试',
      payload: null,
    });
    expect(validateSyncDraft(draftOf({ cron: '   ' }), 'HCI')).toEqual({
      error: '执行时间（cron）不能为空',
      payload: null,
    });
  });

  it('存在空路径规则时提示版本至少要选一个路径前缀', () => {
    const draft = draftOf({
      rules: [{ product: 'HCI', version: '7.0.0', paths: ['  '] }],
    });
    expect(validateSyncDraft(draft, 'HCI')).toEqual({
      error: '7.0.0 至少要选一个路径前缀',
      payload: null,
    });
  });

  it('保存体保留其它产品规则在前、当前产品规则裁剪后在后', () => {
    const draft = draftOf({
      enabled: false,
      cron: ' 0 6 * * * ',
      rules: [
        { product: 'HCI', version: '7.0.0', paths: [' /sf/a ', '', ' /sf/b'] },
        { product: 'ACG', version: '5.0.0', paths: ['/acg/x'] },
      ],
    });
    expect(validateSyncDraft(draft, 'HCI')).toEqual({
      error: '',
      payload: {
        enabled: false,
        cron: '0 6 * * *',
        rules: [
          { product: 'ACG', version: '5.0.0', paths: ['/acg/x'] },
          { product: 'HCI', version: '7.0.0', paths: ['/sf/a', '/sf/b'] },
        ],
      },
    });

    const noRules = validateSyncDraft(draftOf({ rules: [{ product: 'ACG', version: '5.0.0', paths: ['/x'] }] }), 'HCI');
    expect(noRules).toEqual({
      error: '',
      payload: {
        enabled: true,
        cron: '0 4 * * *',
        rules: [{ product: 'ACG', version: '5.0.0', paths: ['/x'] }],
      },
    });
  });

  it('历史 SCP 规则按别名归一为当前 scope，且与 HCI 同版本重复时拒绝保存', () => {
    const draft = draftOf({
      rules: [{ product: 'SCP', version: '5.0.0', paths: ['/sf/a'] }],
    });
    expect(validateSyncDraft(draft, 'HCI')).toEqual({
      error: '',
      payload: {
        enabled: true,
        cron: '0 4 * * *',
        rules: [{ product: 'HCI', version: '5.0.0', paths: ['/sf/a'] }],
      },
    });

    const dup = draftOf({
      rules: [
        { product: 'HCI', version: '7.0.0', paths: ['/sf/a'] },
        { product: 'SCP', version: '7.0.0', paths: ['/sf/b'] },
      ],
    });
    expect(validateSyncDraft(dup, 'HCI')).toEqual({
      error: 'HCI 7.0.0 重复配置',
      payload: null,
    });
  });

  it('当前产品规则的产品字段统一改写为 scope', () => {
    const draft = draftOf({
      rules: [{ product: 'hci', version: ' 7.0.0 ', paths: ['/sf/a'] }],
    });
    expect(validateSyncDraft(draft, 'HCI')).toEqual({
      error: '',
      payload: {
        enabled: true,
        cron: '0 4 * * *',
        rules: [{ product: 'HCI', version: '7.0.0', paths: ['/sf/a'] }],
      },
    });
  });
});
