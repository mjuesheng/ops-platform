export interface MlField {
  name: string;
  type: string;
  required?: boolean;
  default?: unknown;
  description?: string;
  unit?: string;
  range?: string;
  example?: unknown;
}

export interface MlIo {
  name?: string;
  fields: MlField[];
}

export interface MlInterface {
  name: string;
  input?: MlIo | null;
  output?: MlIo | null;
}

export interface MlSpec {
  id: string;
  name: string;
  group?: string;
  products?: string[];
  search_terms?: string[];
  capability?: string;
  docstring?: string;
  script?: string;
  handler?: string;
  model_title?: string;
  interfaces: MlInterface[];
  [key: string]: unknown;
}

export interface MlModel {
  key: string;
  title: string;
  name?: string;
  description?: string;
  spec_count: number;
  specs: MlSpec[];
}

export interface MlCatalog {
  summary: { models: number; specs: number; interfaces: number };
  models: MlModel[];
  usage_scenarios?: { note?: string };
}

export const ML_API = '/api/testclaw/model-library';

export function mlNum(n: unknown): string {
  return Number(n || 0).toLocaleString('zh-CN');
}

export function mlFmtValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v === '' ? '""' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function mlSpecHit(model: MlModel, spec: MlSpec, q: string): boolean {
  if (`${model.title} ${model.name || ''}`.toLowerCase().includes(q)) return true;
  return (spec.search_terms || []).some((t) => String(t).toLowerCase().includes(q));
}

export function mlModelHit(model: MlModel, q: string): boolean {
  if (`${model.title} ${model.name || ''}`.toLowerCase().includes(q)) return true;
  return model.specs.some((s) => mlSpecHit(model, s, q));
}

export function mlVisibleModels(catalog: MlCatalog, filter: string, search: string): MlModel[] {
  const q = search.trim().toLowerCase();
  return catalog.models.filter((m) => {
    if (filter && !q && m.key !== filter) return false;
    if (q && !mlModelHit(m, q)) return false;
    return true;
  });
}

export function mlGroupsOf(model: MlModel, q: string): Map<string, MlSpec[]> {
  const groups = new Map<string, MlSpec[]>();
  for (const spec of model.specs) {
    if (q && !mlSpecHit(model, spec, q)) continue;
    const cat = spec.group || '未分类';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat)!.push(spec);
  }
  return groups;
}

export function mlCapabilityRows(capability: unknown): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  for (const line of String(capability || '').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    const m = s.match(/^(能力|影响|回滚|适用场景|底层模型|已知遗留|#\s*TODO|TODO)[:：]?\s*(.*)$/);
    if (m) {
      const label = m[1].replace(/^#\s*/, '') === 'TODO' ? '待办' : m[1];
      rows.push([label, m[2]]);
    } else if (rows.length) {
      rows[rows.length - 1][1] += `\n${s}`;
    } else {
      rows.push(['说明', s]);
    }
  }
  return rows;
}

export function mlFieldMeta(f: MlField): string {
  const meta: string[] = [];
  if (f.unit) meta.push(`单位 ${f.unit}`);
  if (f.range) meta.push(`范围 ${f.range}`);
  if (f.example !== null && f.example !== undefined && f.example !== '') {
    meta.push(`示例 ${mlFmtValue(f.example)}`);
  }
  return meta.join('；');
}

/** 旧实现自动选第一个有 spec 的模型，并跳过名称以 sample/demo 开头的首个 spec。 */
export function defaultSpecId(catalog: MlCatalog): string {
  const firstModel = catalog.models.find((m) => m.specs.length);
  const firstSpec = firstModel && (firstModel.specs.find((x) => !/^sample|demo/i.test(x.name)) || firstModel.specs[0]);
  return firstSpec?.id || '';
}
