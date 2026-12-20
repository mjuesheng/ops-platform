/**
 * 流水线同步「默认配置」弹窗纯数据模型。
 *
 * 职责：承载旧 Web_UI/pages/test-suite.js 中 pipelineSync* 系列纯逻辑，
 * 包括当前产品范围解析、版本/路径候选合并、规则草稿编辑、保存前校验与响应归一。
 * 数据来源：GET /api/pipeline-sync/config、GET /api/crh/product-tree、
 * GET /api/pipeline-sync/path-options、PUT /api/pipeline-sync/config。
 * 口径：规则按产品名大小写不敏感匹配当前工作区产品（scope），其它产品的规则原样带回；
 * 版本/路径候选顺序与旧实现一致（CRH 目录优先，已保存但候选里没有的值兜底可见）。
 */

export interface PipelineSyncRule {
  product: string;
  version: string;
  paths: string[];
}

export interface PipelineSyncConfigDraft {
  enabled: boolean;
  cron: string;
  rules: PipelineSyncRule[];
  versionsByProduct: Record<string, string[]>;
}

export interface PipelineSyncPathOptionCache {
  paths: string[];
  tree_paths: string[];
  error?: string;
}

export interface PipelineSyncSavePayload {
  enabled: boolean;
  cron: string;
  rules: PipelineSyncRule[];
}

export interface PipelineSyncLoadedConfig {
  draft: PipelineSyncConfigDraft;
  scope: string;
}

export interface SyncValidationResult {
  error: string;
  payload: PipelineSyncSavePayload | null;
}

export const DEFAULT_SYNC_CRON = '0 4 * * *';
export const DEFAULT_SYNC_SCOPE = 'HCI';

const PATH_KEY_SEPARATOR = '\u0000';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

/** 错误对象转可读文案；非 Error 兜底 String，避免吞掉旧实现展示的 message。 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 接口响应体里的 error 字段（旧接口失败口径），空串表示未携带错误。 */
export function responseErrorText(value: unknown): string {
  if (!isRecord(value)) return '';
  return toText(value.error);
}

/** 当前产品名：优先沿用规则里的写法，其次 CRH 产品目录里的键，最后按产品编码大写兜底。 */
export function resolvePipelineSyncScope(
  code: string,
  rules: readonly PipelineSyncRule[],
  productVersions: Record<string, string[]>,
): string {
  const upper = String(code || '').toUpperCase();
  const fromRules = rules.find((rule) => String(rule.product || '').toUpperCase() === upper);
  if (fromRules) return String(fromRules.product).toUpperCase();
  const byName = Object.keys(productVersions).find((name) => name.toUpperCase() === upper);
  if (byName) return byName;
  return upper || DEFAULT_SYNC_SCOPE;
}

export function isScopeProduct(product: string, scope: string): boolean {
  return String(product || '').toUpperCase() === String(scope || '').toUpperCase();
}

export function rulesOf(rules: readonly PipelineSyncRule[], scope: string): PipelineSyncRule[] {
  return rules.filter((rule) => isScopeProduct(rule.product, scope));
}

/** 版本候选：CRH 官方目录优先，其次已同步过的版本、当前规则里的版本和手动新增的版本。 */
export function versionOptions(
  versionsByProduct: Record<string, string[]>,
  productVersions: Record<string, string[]>,
  rules: readonly PipelineSyncRule[],
  scope: string,
  manualVersions: readonly string[],
): string[] {
  const synced = versionsByProduct[scope] || [];
  const fromCrh = productVersions[scope] || [];
  const current = rulesOf(rules, scope).map((rule) => rule.version);
  return Array.from(new Set([...fromCrh, ...synced, ...current, ...manualVersions]));
}

export function pathCacheKey(scope: string, version: string): string {
  return `${scope}${PATH_KEY_SEPARATOR}${version}`;
}

/** 路径候选：有流水线的路径 + 目录树路径 + 已保存但两处都没有的值（保证原值可见可改）。 */
export function pathCandidates(
  cached: PipelineSyncPathOptionCache | undefined,
  saved: readonly string[],
): string[] {
  const live = cached?.paths || [];
  const tree = cached?.tree_paths || [];
  const extra = saved.filter((value) => !live.includes(value) && !tree.includes(value));
  return [...live, ...tree, ...extra];
}

/** 配置里的规则归一为可编辑草稿（字段缺失时给空值，避免渲染报错）。 */
export function normalizeRules(raw: unknown): PipelineSyncRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: PipelineSyncRule[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    rules.push({
      product: typeof item.product === 'string' ? item.product : String(item.product ?? ''),
      version: typeof item.version === 'string' ? item.version : String(item.version ?? ''),
      paths: Array.isArray(item.paths) ? item.paths.map((path) => String(path)) : [],
    });
  }
  return rules;
}

export function normalizeVersionsByProduct(raw: unknown): Record<string, string[]> {
  if (!isRecord(raw) || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    out[key] = toStringArray(value);
  }
  return out;
}

/** CRH 产品目录响应归一：成功时返回产品名 -> 版本列表，失败时返回错误文案。 */
export function productVersionsFromTree(tree: unknown): {
  productVersions: Record<string, string[]>;
  error: string;
} {
  if (isRecord(tree) && Array.isArray(tree.data)) {
    const productVersions: Record<string, string[]> = {};
    for (const item of tree.data) {
      if (isRecord(item) && typeof item.name === 'string' && item.name !== '') {
        productVersions[item.name] = toStringArray(item.versions);
      }
    }
    return { productVersions, error: '' };
  }
  return { productVersions: {}, error: responseErrorText(tree) || '未知错误' };
}

/** 配置响应归一为弹窗草稿；scope 解析结果一并返回。 */
export function buildLoadedConfig(
  cfg: Record<string, unknown>,
  productCode: string,
  productVersions: Record<string, string[]>,
): PipelineSyncLoadedConfig {
  const rules = normalizeRules(cfg.rules);
  const scope = resolvePipelineSyncScope(productCode, rules, productVersions);
  const cron = typeof cfg.cron === 'string' && cfg.cron ? cfg.cron : DEFAULT_SYNC_CRON;
  return {
    scope,
    draft: {
      enabled: cfg.enabled !== false,
      cron,
      rules,
      versionsByProduct: normalizeVersionsByProduct(cfg.versions_by_product),
    },
  };
}

/** 路径候选响应归一；响应体带 error 时返回错误，由调用方缓存并提示重试。 */
export function parsePathOptions(raw: unknown): {
  cache: PipelineSyncPathOptionCache;
  error: string;
} {
  const error = responseErrorText(raw);
  if (error) {
    return { cache: { paths: [], tree_paths: [], error }, error };
  }
  const source = isRecord(raw) ? raw : {};
  return {
    cache: {
      paths: toStringArray(source.paths),
      tree_paths: toStringArray(source.tree_paths),
    },
    error: '',
  };
}

/** 版本多选：新选的版本从空路径开始（不复制其它版本的路径），取消的版本连同路径一起移除。 */
export function syncVersions(
  rules: readonly PipelineSyncRule[],
  scope: string,
  versions: readonly string[],
): PipelineSyncRule[] {
  const existing = rulesOf(rules, scope);
  const next = versions.map(
    (version) =>
      existing.find((rule) => rule.version === version) || {
        product: scope,
        version,
        paths: [],
      },
  );
  return [...rules.filter((rule) => !isScopeProduct(rule.product, scope)), ...next];
}

/** 按规则对象身份替换路径（草稿采用整对象替换，保持 shallowRef 可响应）。 */
export function replaceRulePaths(
  rules: readonly PipelineSyncRule[],
  target: PipelineSyncRule,
  paths: readonly string[],
): PipelineSyncRule[] {
  return rules.map((rule) => (rule === target ? { ...rule, paths: [...paths] } : rule));
}

/** 手输新增版本校验：空值、已存在都给与旧实现一致的提示。 */
export function validateNewVersion(
  input: string,
  currentVersions: readonly string[],
): { version: string; error: string } {
  const version = input.trim();
  if (!version) return { version: '', error: '请输入版本号' };
  if (currentVersions.includes(version)) {
    return { version: '', error: `版本 ${version} 已在列表里` };
  }
  return { version, error: '' };
}

/** 保存前校验并拼装请求体：错误文案、字段裁剪与旧 saveConfig 保持一致。 */
export function validateSyncDraft(
  draft: PipelineSyncConfigDraft | null,
  scope: string,
): SyncValidationResult {
  if (!draft) {
    return { error: '同步配置尚未加载完成，请稍后再试', payload: null };
  }
  const cron = draft.cron.trim();
  if (!cron) {
    return { error: '执行时间（cron）不能为空', payload: null };
  }
  const mine = rulesOf(draft.rules, scope).map((rule) => ({
    product: scope,
    version: String(rule.version || '').trim(),
    paths: (rule.paths || [])
      .map((path) => String(path).trim())
      .filter((path) => path !== ''),
  }));
  const empty = mine.find((rule) => rule.paths.length === 0);
  if (empty) {
    return { error: `${empty.version} 至少要选一个路径前缀`, payload: null };
  }
  const others = draft.rules.filter((rule) => !isScopeProduct(rule.product, scope));
  return {
    error: '',
    payload: {
      enabled: draft.enabled,
      cron,
      rules: [...others, ...mine],
    },
  };
}
