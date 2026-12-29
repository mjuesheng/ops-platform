/**
 * AI 运维详情页（testclaw-detail）纯逻辑模型。
 *
 * 职责：承载旧 `Web_UI/pages/testclaw-detail.js` 中不依赖 DOM / 全局状态的常量与纯函数，
 * 供 Vue 页面、组件与单测共用；旧文件不删除，仍作为迁移对照基线。
 *
 * 来源与口径：
 * - 常量与函数逐分支取自 `Web_UI/pages/testclaw-detail.js`：1–460 行（列定义、解析与格式化）、
 *   699–870 行（批量关闭判定）、3113–3650 行（处置/审核/动作目录/纠正计数）、
 *   4397–4432 行（预览裁决）、5031–5240 行（判定/阶段/状态标签与颜色）、5277–5304 行（在途动作状态）。
 * - 旧实现依赖模块级全局变量（`testclawDetailReviews` / `testclawDetailCorrections` /
 *   `tcActionCatalog` / `tcRows` / `tcSelectedProblems`），迁移后全部改为显式参数，行为与文案不变。
 * - 不迁移任何 `document` / `window` / `showToast` / `fetch` 依赖，也不迁移拼接 HTML 字符串的函数。
 *
 * 关键约定与与旧代码的显式差异（均为类型/纯函数化所需）：
 * 1. `parseRaw` 旧实现对非对象 JSON 原样返回；新签名固定 `TcRec`，非对象统一归一为 `{}`。
 *    `tcEvidenceList` 另行兼容 JSON 数组字符串（旧 `parseRaw` 能返回数组的唯一用途）。
 * 2. `tcStatusText` / `tcStageOf` 旧实现在缺失时返回 `null`；新签名返回 `''`（判真值等价）。
 * 3. `tcCanBulkClose` / `tcFollowupTag` / `tcPruneSelection` 旧实现读取全局审核映射；
 *    新实现在原参数后用可选参数 `reviews` 显式传入（不传时按无审核行处理），
 *    因此按旧签名单参数调用仍可编译，补充传入即得到逐分支等价行为。
 * 4. `tcCanCorrect(item, reviews, catalog)` 显式接收审核映射与动作目录；
 *    `tcReviewBuckets` / `tcReviewCounts` 显式接收异常列表、审核/纠正映射与 queuedV2Count。
 * 5. `tcSpecialCheckMeta(item, type)` 按新契约返回 `{ label, modify }`：
 *    label 取旧 `tcSpecialCheckMeta` 解析的「序号 + 名称」（缺失时退回 `#序号` / `专项检查`），
 *    modify 在 `type === '专项检查'` 或 `item.source === '专项检查'` 时为 true
 *    （旧页面按 `item.source === '专项检查'` 显示「修改该专项检查」按钮）。
 * 6. `tcVerdictOf(item)` 按新契约返回判定字符串：优先 `item.item.verdict`，缺失时回退顶层
 *    `item.verdict`（旧页面实际读取位置，例如详情弹窗 `_tcVerdictLabels[item.verdict]`）。
 *    旧 `tcVerdictOf(rv, acts)` 的「预览裁决文案+颜色」迁移为 `tcPreviewVerdict(rv, acts)`。
 * 7. `tcPruneSelection` 不修改入参 Set，返回新 Set；id 统一按字符串比对（兼容 number）。
 */

import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

export type { TcRec } from './tcTypes';

/** 列定义（与旧 TC_COLUMNS 结构一致） */
export interface TcColumn {
  key: string;
  label: string;
  width: string;
  sortable: boolean;
  filterable: boolean;
  filterType: string;
}

/** 审核映射：旧结构为 anomaly_id -> 审核行数组（取最后一条），也兼容直接给单条审核行 */
export type TcReviewMap = Record<string, TcRec | TcRec[] | null | undefined>;

/** 纠正映射：anomaly_id -> 最新纠正行 */
export type TcCorrectionMap = Record<string, TcRec | null | undefined>;

/** 预览裁决展示（旧 tcVerdictOf(rv, acts) 返回值） */
export interface TcPreviewVerdict {
  text: string;
  color: string;
}

/** 在途动作状态（旧 tcRenderInFlightPanel 的纯数据部分） */
export interface TcInFlightState {
  active: boolean;
  canUndo: boolean;
}

/** 判定分布计数 */
export interface TcVerdictCounts {
  suspected_bug: number;
  pending: number;
  known_bug: number;
  known_non_bug: number;
  manual_processing: number;
}

/** 三分类计数（待处理 / AI 处理中 / 已闭环） */
export interface TcReviewBuckets {
  pending: number;
  untouched: number;
  followup: number;
  queued: number;
  processing: number;
  done: number;
}

/** 审核/下发动作计数口径 */
export interface TcReviewCounts {
  pending: number;
  dispatchable: number;
  processing: number;
  done: number;
  closed: number;
  skipped: number;
  undelivered: number;
  corrections: number;
  v2: number;
}

/** 专项检查元信息 */
export interface TcSpecialCheckMeta {
  label: string;
  modify: boolean;
}

// ============== 页面常量（旧 1–460 行、3006 行、5031–5240 行） ==============

// 列定义（主键 + 配置）
export const TC_COLUMNS: TcColumn[] = [
  // 问题唯一 ID：页面、会话、回执、下发详情里都用它指代同一个异常，
  // 默认展示，方便人直接念这个号来对齐。
  { key: 'pid', label: '问题ID', width: '80px', sortable: true, filterable: true, filterType: 'text' },
  { key: 'source', label: '来源', width: '100px', sortable: true, filterable: true, filterType: 'select' },
  { key: 'type', label: '类型', width: '130px', sortable: true, filterable: true, filterType: 'select' },
  { key: 'object', label: '目标/对象', width: '160px', sortable: true, filterable: false, filterType: 'text' },
  { key: 'occurrence_count', label: '发生次数', width: '70px', sortable: true, filterable: false, filterType: 'text' },
  { key: 'description', label: '描述', width: '300px', sortable: false, filterable: false, filterType: 'text' },
  { key: 'verdict', label: '经验判定', width: '110px', sortable: true, filterable: true, filterType: 'select' },
  // 定性趋向：AI 排查后"倾向于是/不是产品问题"，和「判定」是两回事，必须并排看，
  // 否则人会以为判定被改了。只有排查过的条目才有值，没排查的是空。
  { key: 'disposition', label: '诊断结果', width: '120px', sortable: true, filterable: true, filterType: 'select' },
  // 状态：这条异常现在走到哪了。**只有这一列**。
  { key: 'status', label: '状态', width: '150px', sortable: true, filterable: true, filterType: 'select' },
  { key: 'uuid', label: 'UUID', width: '120px', sortable: false, filterable: false, filterType: 'text' },
  { key: 'affected_targets', label: '影响对象', width: '160px', sortable: false, filterable: false, filterType: 'text' },
  { key: 'match_percent', label: '匹配度', width: '70px', sortable: true, filterable: false, filterType: 'text' },
  { key: 'host', label: '主机', width: '120px', sortable: true, filterable: false, filterType: 'text' },
  { key: 'risk_level', label: '风险等级', width: '80px', sortable: true, filterable: false, filterType: 'select' },
];

// 默认展示的列（发生次数默认展示，UUID/影响对象/匹配度/主机/风险等级默认不展示）
// 定性趋向默认展示：这是新方案里人最需要先看的东西（是不是产品问题、审没审）。
export const TC_COLUMNS_DEFAULT: string[] = [
  'pid', 'source', 'type', 'object', 'occurrence_count', 'description', 'verdict', 'disposition', 'status',
];

// 与表格默认每页条数保持一致，首次加载和翻页用的是同一个值
export const TC_DETAIL_PAGE_SIZE = 20;

// 后端 SQL 能排序的列（与 Service/dfx_platform/testclaw.js 的 ANOMALY_SORT_SQL 一致）
export const ANOMALY_SERVER_SORTABLE: Record<string, boolean> = {
  pid: true, source: true, type: true, verdict: true, disposition: true, status: true,
};

export const USER_SUBMIT_KEYS: string[] = ['submit_user_issue', 'submit_user_exp'];

// 与后端 closeMany 放行条件一致：只有还在等人处理的阶段允许批量关闭
export const TC_BULK_CLOSE_STAGES: string[] = [
  'review_pending_undiagnosed', 'review_pending_diagnosed',
  'supplement', 'approve_pending', 'reject_fixing',
];

export const TC_VERDICT_LABELS: Record<string, string> = {
  'known_non_bug': '✅ 已知非BUG',
  'suspected_bug': '🔴 疑似BUG',
  'known_bug': '🐛 已知BUG',
  'pending': '⚠️ 待确认',
  'manual_processing': '🟠 待人工处理',
};

export const TC_VERDICT_COLORS: Record<string, string> = {
  suspected_bug: 'var(--r)', pending: 'var(--y)',
  known_bug: 'var(--b)', known_non_bug: 'var(--g)',
  manual_processing: 'var(--pl)',
};

// ============== 定性趋向 + 审核常量（旧 3139–3205 行） ==============

export const TC_DISPOSITION_LABELS: Record<string, string> = {
  product_issue: '产品问题',
  non_product_issue: '非产品问题',
  undetermined: '待定',
};

export const TC_DISPOSITION_COLORS: Record<string, string> = {
  product_issue: 'var(--r)',
  non_product_issue: 'var(--g)',
  undetermined: 'var(--y)',
};

// 处置路径：只有"非产品问题"走经验沉淀，其余（产品问题/待定）一律提 issue 让开发排查
export const TC_DISPOSITION_PATH: Record<string, string> = {
  product_issue: '提 issue',
  non_product_issue: '沉淀经验',
  undetermined: '提 issue',
};

export const TC_REVIEW_STATUS_LABELS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '已驳回',
  superseded: '已作废',
};

export const TC_REVIEW_STATUS_COLORS: Record<string, string> = {
  pending: 'var(--y)',
  approved: 'var(--g)',
  rejected: 'var(--r)',
  superseded: 'var(--t2)',
};

export const TC_CONFIDENCE_LABELS: Record<string, string> = {
  high: '高可信', medium: '中可信', low: '低可信',
};

// 结构化论证（disposition_argument）里的枚举。技能输出是英文，页面统一转中文，
// 未知值原样展示，不做猜测。
export const TC_REASONING_LABELS: Record<string, string> = {
  deduction: '演绎推理',
  abduction: '溯因推理',
  induction: '归纳推理',
};

export const TC_WARRANT_STRENGTH: Record<string, string> = {
  strong: '强', moderate: '中', weak: '弱',
};

export const TC_HYPO_STATUS: Record<string, { label: string; color: string }> = {
  adopted: { label: '✓ 采纳', color: 'var(--g)' },
  rejected: { label: '✗ 排除', color: 'var(--t2)' },
  unverified: { label: '? 未验证', color: 'var(--y)' },
};

// 审核裁决之后，执行机处理到哪一步。和审核状态严格分开：
// status 是"人怎么判的"，processing 是"判完之后 AI 干完没有"。
export const TC_PROCESS_LABELS: Record<string, string> = {
  not_required: '未下发',
  pending: '待下发',
  processing: 'AI 处理中',
  done: '已处理',
  failed: '处理失败',
};

export const TC_PROCESS_COLORS: Record<string, string> = {
  not_required: 'var(--t2)',
  pending: 'var(--y)',
  processing: 'var(--c)',
  done: 'var(--g)',
  failed: 'var(--r)',
};

export const TC_BATCH_STATUS_LABELS: Record<string, string> = {
  pending: '待下发',
  processing: 'AI 处理中',
  completed: '已完成',
  partial_failed: '部分失败',
  cancelled: '已取消',
};

// ============== 动作目录与标签常量（旧 3388–3398 行、5062–5088 行） ==============

export const TC_ACTION_LABELS_FALLBACK: Record<string, string> = {
  diagnose: '让AI重新诊断',
  gen_issue_draft: '按现状生成 issue 草稿',
  gen_exp_draft: '手动输入生成经验草稿',
  revise_then_submit_issue: '修改后提交 issue',
  revise_then_submit_exp: '修改后提交经验',
  submit_issue: '直接提交 issue',
  submit_exp: '直接提交经验',
  change_disposition: '改定性趋向',
  close_ignore: '直接关闭',
};

/**
 * 动作状态 → 人话。与后端 `item_action.STATE` 一一对应。
 *
 * 为什么页面自己写一份：后端的 STATE 是机器词汇（`issue_draft_ready`），
 * 直接显示给人看等于把内部枚举漏出去。这里只做翻译，不改语义——
 * 阶段本身仍然完全由后端 `stage` 决定，页面不参与推导。
 */
export const TC_ACTION_STATE_LABELS: Record<string, string> = {
  queued: '待下发',
  running: '执行中',
  diagnosed: '已诊断',
  issue_draft_ready: 'issue 草稿就绪',
  exp_draft_ready: '经验草稿就绪',
  disposition_changed: '已改定性',
  issue_valid: 'issue 已提交',
  issue_invalid: 'issue 无效',
  exp_submitted: '经验已提交',
  ignored: '已忽略',
  failed: '执行失败',
  diverged: '结论不符',
  cancelled: '已撤销',
};

// 动作状态配色：只有"要人管"的两种标红/黄，其余保持中性，避免整片红绿噪音
export const TC_ACTION_STATE_COLORS: Record<string, string> = {
  failed: 'var(--r)',
  diverged: 'var(--y)',
  issue_valid: 'var(--g)',
  exp_submitted: 'var(--g)',
  diagnosed: 'var(--c)',
  issue_draft_ready: 'var(--c)',
  exp_draft_ready: 'var(--c)',
  disposition_changed: 'var(--c)',
};

export const TC_CORRECTION_STATUS_LABELS: Record<string, string> = {
  pending: '待下发', dispatched: '已下达', resolved: '已重查', dismissed: '已撤回',
};

export const TC_CORRECTION_STATUS_COLORS: Record<string, string> = {
  pending: 'var(--y)', dispatched: 'var(--c)', resolved: 'var(--g)', dismissed: 'var(--t2)',
};

// ============== 状态/阶段常量（旧 5106–5240 行） ==============

/**
 * 状态 = 两个维度组合（用户定的表达方式）：
 *   维度一 process_state  待处理 / 无需处理   —— 要不要人管
 *   维度二 diagnose_state 未诊断 / 诊断有结论 / 诊断无结论 —— 诊断到什么程度
 *
 * 页面上显示「待处理 · 诊断有结论」这种组合，而不是一个拼好的枚举。
 * 注意：TC_PROCESS_LABELS 已存在（审核裁决后的执行机处理状态），语义不同，
 * 这里用 TC_PHASE_* 前缀，避免覆盖。
 */
export const TC_PHASE_LABELS: Record<string, string> = {
  pending: '待处理', none_needed: '无需处理',
};

export const TC_DIAG_LABELS: Record<string, string> = {
  none: '未诊断', settled: '诊断有结论', undetermined: '诊断无结论',
};

/** 阶段的中文名。**页面上唯一一处把 stage 枚举翻成人话的地方。** */
export const TC_STAGE_LABELS: Record<string, string> = {
  supplement: '可补充处理',
  queued: '待下发',
  ai_processing: 'AI 处理中',
  reject_fixing: '需重新指示',
  closed: '已闭环',
};

/**
 * 执行中/已结束的阶段：这些直接显示阶段名，不再叠两个维度。
 *
 * `approve_pending` 故意不在这里：它是"诊断刚出了草稿"，不是另一个流程，
 * 页面必须显示成「待处理 · 诊断有结论」，和重新诊断前一样走审核裁决。
 */
export const TC_STAGE_OVERRIDES: Set<string> = new Set([
  'queued', 'ai_processing', 'reject_fixing', 'closed',
]);

/**
 * 列表筛选用的标签表：筛选器的 key 是单元格里显示的**文字**。
 *
 * 执行态各一条，加上两个维度的全部组合（2 × 3）。
 * supplement 和"待处理 · 未诊断"文字不同但同属尚未决定，放在一张表里
 * 只会让人多一层猜测，所以筛选项按用户看到的东西生成。
 */
export const TC_STATUS_LABELS: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  // 键必须是单元格里显示的中文：筛选器拿 getRowValue 的返回值去比，
  // 用 stage 枚举当键会出现"选了但一行都过滤不出来"
  for (const s of TC_STAGE_OVERRIDES) out[TC_STAGE_LABELS[s]] = TC_STAGE_LABELS[s];
  out[TC_STAGE_LABELS.supplement] = TC_STAGE_LABELS.supplement;
  out['待人工处理'] = '待人工处理';
  for (const p of ['pending', 'none_needed']) {
    for (const d of ['none', 'settled', 'undetermined']) {
      const text = `${TC_PHASE_LABELS[p]} · ${TC_DIAG_LABELS[d]}`;
      out[text] = text;
    }
  }
  return out;
})();

/** 阶段 → 颜色。等人决定橙，排队黄，执行中蓝，出错红，闭环绿。 */
export const TC_STAGE_COLORS: Record<string, string> = {
  reject_fixing: '#e05252',
  queued: 'var(--p)',
  ai_processing: '#2f7fd6',
  approve_pending: '#e08a2e', // 与 review_pending_diagnosed 同色：它就是"诊断有结论"
  supplement: '#e08a2e',
  review_pending_undiagnosed: '#e08a2e',
  review_pending_diagnosed: '#e08a2e',
  closed: '#2f9e5f',
};

/** 这句话在告诉人"现在该谁动手"。悬停用。 */
export const TC_STAGE_OWNER: Record<string, string> = {
  review_pending_undiagnosed: '还没排查。可以按现有判定直接裁决，也可以先让 AI 诊断。',
  review_pending_diagnosed: 'AI 有结论了，等你看完点通过或驳回。',
  supplement: '你可以给这条选动作（看病、出草稿、直接关闭）。',
  queued: '你已经选好动作，等「下发整批」送到执行机。',
  ai_processing: '已经下发给执行机，等回执。此时不用你操作。',
  reject_fixing: '执行机没做成，需要你给下一步指示。',
  closed: '这条已经结束。',
};

/** 两个维度各自的悬停说明，组合显示时拼起来用 */
export const TC_PROCESS_OWNER: Record<string, string> = {
  pending: '机器判不了，需要人处理',
  none_needed: '已知问题或已知非问题，不需要人裁决；不同意可以主动纠正',
};

export const TC_DIAG_OWNER: Record<string, string> = {
  none: '还没有 AI 诊断结论',
  settled: 'AI 已给出确定趋向',
  undetermined: 'AI 诊断过但定不了性，需要补充信息',
};

// ============== 内部小工具 ==============

function isRecord(value: unknown): value is TcRec {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 依次取第一个真值并转字符串（对应旧代码 `a || b || ''` 的取值口径） */
function firstTruthyString(...values: unknown[]): string {
  for (const value of values) {
    if (value) return String(value);
  }
  return '';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

// ============== 解析与格式化纯函数（旧 198–262、381–431 行） ==============

/** 解析 raw_data；非法 JSON / 非对象统一返回空对象（旧实现见文件头差异 1） */
export function parseRaw(raw: unknown): TcRec {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isRecord(raw) ? raw : {};
}

/** 从 anomaly 提取类型（新格式 type 在 raw_data 内部） */
export function getAnomalyType(item: TcRec): string {
  if (!item) return '';
  if (item.type) return asStr(item.type);
  const raw = parseRaw(item.raw_data);
  const innerRaw = asRec(raw.raw_log || raw.raw_alert || raw.raw_check || raw);
  const src = item.source ? asStr(item.source) : '';
  // SCP 的 /ulogs 没有 type：操作名在 action，对象类型在 object_type；ACG 控制台日志用 api_type
  if (src === '操作日志') {
    return firstTruthyString(
      innerRaw.type, innerRaw.otype, innerRaw.alert_type,
      innerRaw.action, innerRaw.api_type, innerRaw.object_type,
    );
  }
  if (src === '前台告警') {
    return firstTruthyString(innerRaw.type, innerRaw.alert_type, innerRaw.object_type);
  }
  if (src === '专项检查') {
    return firstTruthyString(innerRaw['名称'], innerRaw.name);
  }
  return '';
}

/** 从 anomaly 提取描述（新格式 description 在 raw_data 内部） */
export function getAnomalyDesc(item: TcRec): string {
  if (!item) return '';
  if (item.description) return asStr(item.description);
  const raw = parseRaw(item.raw_data);
  const descriptions = raw.all_descriptions;
  let first: unknown;
  if (Array.isArray(descriptions)) first = descriptions[0];
  else if (typeof descriptions === 'string') first = descriptions[0];
  else first = undefined;
  return first ? asStr(first) : firstTruthyString(raw.description);
}

/**
 * 专项检查的 description 是每个失败节点整段输出的拼接（生产上有 1 万字符），
 * 直接当标题/列表摘要没人看得下去。统一生成一行人能读的短句。
 */
export function tcAnomalyBrief(item: TcRec, maxLen?: number): string {
  const limit = maxLen || 120;
  if (!item) return '';
  const raw = parseRaw(item.raw_data);
  if ((item.source ? asStr(item.source) : '') === '专项检查') {
    const ck = raw.raw_check ? asRec(raw.raw_check) : raw;
    const name = firstTruthyString(ck['名称'], getAnomalyType(item), '专项检查');
    const nodes: unknown[] = Array.isArray(ck.nodes) ? ck.nodes : [];
    const failed = nodes.filter(
      n => n !== null && typeof n === 'object' && (n as TcRec).passed === false,
    ).length;
    const hasSeq = ck['序号'] !== undefined && ck['序号'] !== null && ck['序号'] !== '';
    const stat = nodes.length ? ` · ${failed}/${nodes.length} 节点未通过` : '';
    return `${hasSeq ? `#${asStr(ck['序号'])} ` : ''}${name}${stat}`.slice(0, limit);
  }
  const text = String(getAnomalyDesc(item) || '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 数组/对象/标量统一转成一行人能读的文本（数组用 / 分隔，对象用「键 值」） */
export function tcFactText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.filter(x => x !== null && x !== undefined && x !== '').join(' / ');
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, x]) => `${k} ${typeof x === 'string' ? x : JSON.stringify(x)}`)
      .join('；');
  }
  return value === null || value === undefined ? '' : String(value);
}

/** 节点输出第一行作为摘要；空输出也要区分“通过”和“没回内容” */
export function tcNodeFirstLine(n: unknown): string {
  const node = isRecord(n) ? n : null;
  const text = String((node && (node.error || node.output)) || '').trim();
  if (!text) return node && node.passed === false ? '无输出' : '通过';
  const line = text.split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
}

/** 后端没返回 stats 时的兜底，规则与 testclaw.js 的 computeVerdictStats 一致 */
export function tcCountVerdicts(anomalies: TcRec[] | null | undefined): TcVerdictCounts {
  const out: TcVerdictCounts = {
    suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
  };
  (anomalies || []).forEach(a => {
    if (!a) return;
    const v = a.verdict ? asStr(a.verdict) : '';
    if (v === 'suspected_bug') out.suspected_bug += 1;
    else if (v === 'known_bug') out.known_bug += 1;
    else if (v === 'known_non_bug') out.known_non_bug += 1;
    else if (v === 'manual_processing') out.manual_processing += 1;
    else out.pending += 1;
  });
  return out;
}

/** 节点最多展示 3 个，再多只报总数——整行写 10 个 IP 会把环境行撑成两行 */
export function tcFormatNodes(nodes: unknown): string {
  if (!Array.isArray(nodes) || !nodes.length) return '';
  const shown = nodes.slice(0, 3).join('、');
  return nodes.length > 3 ? `${shown} 等 ${nodes.length} 个` : shown;
}

export function tcFormatVersion(d: TcRec, ctx?: TcRec | null): string {
  // 真实报告写 ctx.version；早期/mock 数据放在 ctx.product_version，
  // 两个都兜住，否则版本列在有数据的记录上显示成空。
  const c = asRec(ctx);
  return firstTruthyString(d ? d.product_version : '', c.version, c.product_version);
}

// 首屏横向空间有限：时间压成「MM-DD HH:mm」；构建号保留到秒但去掉年份，
// 完整值放在 title 里
export function tcFmtShortTime(v: unknown): string {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function tcFmtBuildTime(v: unknown): string {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function tcSuiteRunningText(tr: unknown): string {
  if (!tr || typeof tr !== 'object') return '';
  const t = asRec(tr);
  return (t.vstone_running || t.vstone_runc_running) ? '运行中' : '未运行';
}

// ============== 批量关闭判定（旧 699–724 行） ==============

export function tcCanBulkClose(item: TcRec, reviews: TcReviewMap = {}): boolean {
  if (!item) return false;
  const stage = asStr(asRec(item.item).stage);
  // 待人工处理（no_review + manual_processing）是唯一能直接收口的无需处理项，
  // 与后端 closeMany 的放行条件保持一致；普通 no_review 仍然不能批量关。
  const manualDone = stage === 'no_review' && item.verdict === 'manual_processing';
  if (!TC_BULK_CLOSE_STAGES.includes(stage) && !manualDone) return false;
  const rv = tcReviewOf(item.id, reviews);
  // 审核行正在处理也算有活在执行机那边
  if (rv && rv.processing_state === 'processing') return false;
  return true;
}

/** 数据换了以后清掉已不可关闭的勾选，避免按钮数字和实际不符（返回新 Set，不改入参） */
export function tcPruneSelection(
  selected: Set<string | number>,
  rows: TcRec[],
  reviews: TcReviewMap = {},
): Set<string | number> {
  const out = new Set<string | number>(selected);
  if (!out.size) return out;
  const source = rows || [];
  const seen = new Set(source.map(a => String(a.id)));
  const ok = new Set(source.filter(a => tcCanBulkClose(a, reviews)).map(a => String(a.id)));
  for (const id of [...out]) {
    // 不在本轮可见数据里的（别的页）不能判死：勾选本来就跨页保留，
    // 真正关闭时后端逐条校验
    if (!seen.has(String(id))) continue;
    if (!ok.has(String(id))) out.delete(id);
  }
  return out;
}

// ============== 审核/纠正/动作目录纯函数（旧 3209–3622 行） ==============

/** 本结果的审核记录：同一异常可能有多条（驳回后重审），取最新那条有效记录 */
export function tcReviewOf(anomalyId: unknown, reviews: TcReviewMap): TcRec | null {
  const entry = reviews[String(anomalyId)];
  if (Array.isArray(entry)) {
    if (!entry.length) return null;
    // 后端已按 pending 优先、id 升序返回；最新一条在最后
    const last: unknown = entry[entry.length - 1];
    return isRecord(last) ? last : null;
  }
  return isRecord(entry) ? entry : null;
}

/** 证据链统一成数组：DB 的 JSON 列取出来是字符串，报告里是数组，两种都要吃 */
export function tcEvidenceList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v) {
    try {
      const parsed: unknown = JSON.parse(v);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function tcCorrectionOf(anomalyId: unknown, corrections: TcCorrectionMap): TcRec | null {
  const entry = corrections[String(anomalyId)];
  return isRecord(entry) ? entry : null;
}

/** 处理状态的悬停说明：失败要说清原因，完成要说清产出了什么 */
export function tcProcessTip(rv: TcRec): string {
  if (!rv) return '';
  const ps = rv.processing_state;
  if (ps === 'failed') return `处理失败：${asStr(rv.process_error) || '未知原因'}`;
  if (ps === 'done') {
    return `已处理完成${rv.processed_at ? '\n完成时间：' + asStr(rv.processed_at) : ''}${rv.result_summary ? '\n产出：\n' + asStr(rv.result_summary) : ''}`;
  }
  if (ps === 'processing') return '执行机正在按处置路径处理，完成后会自动更新';
  if (ps === 'pending') return '已裁决，等待随批次下发给执行机';
  return '';
}

/** 专项检查异常对应的检查项序号/名称，按新契约返回展示标签与是否可修改 */
export function tcSpecialCheckMeta(item: TcRec, type: string): TcSpecialCheckMeta {
  const raw = parseRaw(item ? item.raw_data : undefined);
  // 旧实现按 raw_check → raw_log → raw_alert → raw 取节点数据
  const ck = raw.raw_check ? asRec(raw.raw_check)
    : raw.raw_log ? asRec(raw.raw_log)
      : raw.raw_alert ? asRec(raw.raw_alert) : raw;
  const seq = ck['序号'] != null ? ck['序号'] : (ck.id != null ? ck.id : '');
  const name = firstTruthyString(ck['名称'], ck.name);
  const seqText = seq !== '' ? `#${asStr(seq)}` : '';
  const label = [seqText, name].filter(Boolean).join(' ') || '专项检查';
  const modify = type === '专项检查' || (item ? item.source === '专项检查' : false);
  return { label, modify };
}

/** 某阶段可选动作（唯一来源是后端 stageActions） */
export function tcStageActions(stage: string, catalog: TcRec | null): string[] {
  const m = asRec(catalog ? catalog.stageActions : undefined);
  const list = m[stage];
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is string => typeof x === 'string');
}

/** 动作的中文名：以后端目录为准，拉不到才用内置兜底 */
export function tcActionLabel(key: string, catalog: TcRec | null): string {
  const list = asRecArray(catalog ? catalog.actions : undefined);
  const hit = list.find(a => a.key === key);
  return (hit && hit.label ? asStr(hit.label) : '') || TC_ACTION_LABELS_FALLBACK[key] || key;
}

/**
 * 把一个（或一串）动作翻译成人看得懂的文案。
 *
 * 后端存的是 JSON 数组（有序），旧数据是单个字符串。前端也做兼容解析，
 * 不能因为拿到的不是数组就显示空白——那是"已存的指令凭空消失"。
 */
export function tcParseActions(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return raw.filter((x): x is string => typeof x === 'string' && x !== '');
  }
  const s = String(raw).trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    try {
      const v: unknown = JSON.parse(s);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
    } catch {
      return [];
    }
  }
  return [s];
}

/**
 * 动作用于展示：单个直接给名字，多个带序号 → 「1) 补充采集日志 → 2) 重跑该检查项」。
 * 序号不是装饰：执行机按这个顺序干活，人也得能一眼看出自己排的链。
 */
export function tcDescribeActions(raw: unknown, catalog: TcRec | null): string {
  const acts = tcParseActions(raw);
  if (!acts.length) return '-';
  const list = asRecArray(catalog ? catalog.actions : undefined);
  const label = (k: string): string => {
    const a = list.find(x => x.key === k);
    return a ? asStr(a.label) : k;
  };
  if (acts.length === 1) return label(acts[0]);
  return acts.map((k, i) => `${i + 1}) ${label(k)}`).join(' → ');
}

/**
 * 能不能纠正：看**进没进过诊断层**，不是看 verdict 的字面值。
 *
 * 这一点跟前端判断"要不要走审核"是同一枚硬币的两面，两边必须一致，
 * 否则会出现按钮能点但后端 409、或者该能点却没按钮。
 */
export function tcCanCorrect(item: TcRec, reviews: TcReviewMap, catalog: TcRec | null): boolean {
  const cat = catalog;
  if (!item) return false;
  const rawV = item.verdict;
  const v = rawV ? rawV : null;
  const reviewVerdict = cat && cat.reviewVerdict ? asStr(cat.reviewVerdict) : 'pending';
  const isReviewVerdict = v === reviewVerdict;
  if (isReviewVerdict) {
    // 无趋向 = 经验匹配挑不出结论就交了，现场没查过 → 可纠正
    if (!tcHasDisposition(item)) return true;
    const rv = tcReviewOf(item.id, reviews);
    // 有趋向但还没有审核行 → 这个结论**没人看过**，重查是正当出口。
    // 原来这里走 tcReviewSettled(null) 得到 false，于是纠正一次之后
    // 这条就再也提不了纠正（既没审核行也就没有裁决可"推翻"），
    // 审核和纠正两条路同时关着——#234 就是这样变成死路的。
    if (!rv) return true;
    // 有趋向且审核已完结 → 裁决不等于结论正确，允许推翻重查
    return tcReviewSettled(rv);
  }
  // 清单没拉到时按后端默认值走，不至于所有按钮都消失
  const correctable = cat ? cat.correctableVerdicts : undefined;
  const allowed: unknown[] = (Array.isArray(correctable) && correctable.length)
    ? correctable
    : ['suspected_bug', 'known_non_bug', 'known_bug', 'manual_processing'];
  return allowed.includes(v);
}

/**
 * 审核是否已完结：人裁过了，且执行机那步要么不用做要么做完了。
 *
 * 必须和后端 REVIEW_SETTLED_* 一致，否则会出现"按钮能点但 409"或
 * "该能点却没按钮"。failed 不算完结（那轮没落地），superseded 也不算
 * （被取代不是"有结论"）。
 */
export function tcReviewSettled(rv: TcRec | null): boolean {
  if (!rv) return false;
  const settledProc = ['not_required', 'done'];
  return (rv.status === 'approved' || rv.status === 'rejected')
    && settledProc.includes(asStr(rv.processing_state));
}

/** 有没有定性趋向（诊断层跑过就会写，哪怕值是 undetermined） */
export function tcHasDisposition(item: TcRec): boolean {
  return !!(item && item.disposition && String(item.disposition).trim());
}

/**
 * 三分类计数：待处理 / AI处理中 / 已闭环。
 *
 * 与列表页那份（后端 Service/dfx_platform/result_stage.js computeStageCounts）
 * 保持同一口径，这样「AI运维历史」表里的数字和详情页顶部对得上。区别只有
 * 一处：这里把 queued（无审核行）和「已裁决未入批」算作待处理，保证
 * 三数之和 = 异常总数，页面上能和"共 N 条"对上账。
 *
 * tcReviewCounts() 另有 dispatchable / undelivered / v2 / corrections 等口径，
 * 那些服务于下发按钮，不要和这里混。
 */
export function tcReviewBuckets(
  anomalies: TcRec[],
  reviews: TcReviewMap,
): TcReviewBuckets {
  const c: TcReviewBuckets = { pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 0 };
  for (const a of anomalies || []) {
    if (!a) continue;
    const rv = tcReviewOf(a.id, reviews);
    const stage = asStr(asRec(a.item).stage);
    // 和 result_stage.classifyStage 同一口径：是否有下发动作是分界线。
    // 没下发过的第一次待办是「未处理」，下发过又回到人工环节才是「待跟进」。
    const dispatched = !!a.dispatched;
    if (stage === 'closed') { c.done++; continue; }
    if (stage === 'ai_processing' || (rv && rv.processing_state === 'processing')) {
      c.processing++;
      continue;
    }
    if (stage === 'no_review') {
      // 非人工类是终态；待人工处理按是否下发过拆成未处理/待跟进
      if (a.verdict !== 'manual_processing') { c.done++; continue; }
      c.pending++;
      if (dispatched) c.followup++;
      else c.untouched++;
      continue;
    }
    if (stage === 'queued') { c.pending++; c.queued++; continue; }
    // 已裁决未入批：人已经审过，只是在等下批下发，不算"从没处理过"
    if (stage === 'review_pending_diagnosed' && rv
      && (rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
      c.pending++;
      c.queued++;
      continue;
    }
    c.pending++;
    if (!dispatched) { c.untouched++; continue; }
    c.followup++;
  }
  return c;
}

export function tcReviewCounts(
  anomalies: TcRec[],
  reviews: TcReviewMap,
  corrections: TcCorrectionMap,
  queuedV2Count: number,
): TcReviewCounts {
  const list = anomalies || [];
  const c: TcReviewCounts = {
    pending: 0, dispatchable: 0, processing: 0, done: 0, closed: 0, skipped: 0,
    undelivered: 0, corrections: 0, v2: 0,
  };
  for (const a of list) {
    if (!a) continue;
    const rv = tcReviewOf(a.id, reviews);
    // 阶段最先判：已闭环 / 无需处理的条目没有活要干，**哪一类都不算**。
    //
    // 这一条必须在 status==='pending' 之前。`manual_processing` 归入
    // 无需处理组后，条目阶段已是 no_review，但身上可能还留着一行规则
    // 生效前建的 pending 审核记录；先判 pending 就会把它算进「待审核」，
    // 按钮写「逐条审核（4）」而面板里只有 3 条。
    // 「直接关闭」是同一类问题的另一个方向：审核行 approved、
    // processing_state 停在 pending，只按审核行判会被算成待下发。
    const stage = asStr(asRec(a.item).stage);
    // done 保留合计；closed 走过流程，skipped 是 no_review（一开始就无需处理）
    if (stage === 'closed') { c.done++; c.closed++; continue; }
    if (stage === 'no_review') { c.done++; c.skipped++; continue; }
    // 新动作流没有审核行，按条目阶段计数。
    if (!rv) {
      if (stage === 'ai_processing') c.processing++;
      else if (stage === 'queued') { /* 待下发由 c.v2 统一计 */ }
      else c.pending++; // 未诊断 / 待重新指示 / 待提交产物 / 补充处理：都要人看
      continue;
    }
    if (rv.status === 'pending') { c.pending++; continue; }
    if (rv.processing_state === 'done') { c.done++; continue; }
    if (rv.processing_state === 'processing') { c.processing++; continue; }
    // 已下发的条目算「处理中」，不算「已裁决待执行」。
    if (stage === 'ai_processing') { c.processing++; continue; }
    // 已裁决、未处理、未挂批次 → 可以下发。
    // 这里允许和 c.v2 重叠计数：c.dispatchable 回答「已裁决待执行的有几条」，
    // c.v2 回答「选好动作的不重复条目有几条」，两者都是**口径**，不是行数。
    if ((rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
      c.dispatchable++;
      if (rv.delivery_status === 'failed') c.undelivered++;
    }
  }
  // 纠正（status='pending'、未挂批次）跟审核条目同一批下发，计数要合在一起：
  // 分开显示会出现"按钮说 3 条、实际发出去 5 条"。
  for (const a of list) {
    if (!a) continue;
    const corr = tcCorrectionOf(a.id, corrections);
    if (corr && corr.status === 'pending' && !corr.batch_id) c.corrections++;
  }
  // 新动作流（重新诊断/提交草稿）的待下发条目
  c.v2 = queuedV2Count;
  return c;
}

// ============== 状态/阶段辅助（旧 4397–4413、5159–5232 行） ==============

/**
 * 一条异常该显示什么状态文字。
 *
 * 两个 review_pending_* 阶段现在只是"还没人做决定"的内部表示，
 * 对外一律换成「待处理/无需处理 · 诊断程度」的组合。
 */
export function tcStatusText(item: TcRec): string {
  const it = item ? asRec(item.item) : {};
  if (!it.stage) return '';
  const stage = asStr(it.stage);
  if (TC_STAGE_OVERRIDES.has(stage)) return TC_STAGE_LABELS[stage] || stage;
  // 待人工处理落在 no_review，但不是"无需处理"——它本身就是个待办，
  // 写成「无需处理」再挂「未处理」标签会自相矛盾。
  if (item.verdict === 'manual_processing' && stage === 'no_review') return '待人工处理';
  const proc = TC_PHASE_LABELS[asStr(it.process_state)] || TC_PHASE_LABELS.pending;
  const diag = TC_DIAG_LABELS[asStr(it.diagnose_state)] || TC_DIAG_LABELS.none;
  return `${proc} · ${diag}`;
}

/** 一条异常的 stage；后端没给 item 时返回空串（旧实现返回 null，判真值等价） */
export function tcStageOf(item: TcRec): string {
  const stage = item && item.item ? asRec(item.item).stage : undefined;
  return stage ? asStr(stage) : '';
}

/**
 * 列表「状态」单元格的追标签文字（行渲染的纯数据部分）。
 *
 * 只在原始状态看不出"要人继续"时才加标签：
 * 「待处理 · 未诊断」已经说明没处理过，「可补充处理 / 需重新指示 / 待下发」
 * 也已经说明下一步，不再重复挂标签。
 * 分界线是**有没有下发过**：没下发过的第一次待办标「未处理」，
 * 下发过又回到人工环节才标「待跟进」。
 */
export function tcFollowupTag(item: TcRec, reviews: TcReviewMap = {}): string {
  const itRaw = item ? item.item : undefined;
  if (!itRaw) return '';
  const it = asRec(itRaw);
  const stage = it.stage ? asStr(it.stage) : '';
  const dispatched = !!item.dispatched;
  if (item.verdict === 'manual_processing' && stage === 'no_review') {
    return dispatched ? '待跟进' : '未处理';
  }
  if (stage === 'review_pending_diagnosed' || stage === 'approve_pending') {
    const rv = tcReviewOf(item.id, reviews);
    if (stage === 'review_pending_diagnosed' && rv
      && (rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
      return '待下发';
    }
    return dispatched ? '待跟进' : '未处理';
  }
  return '';
}

/** 判定字符串：优先 item.item.verdict，缺失时回退顶层 item.verdict（见文件头差异 6） */
export function tcVerdictOf(item: TcRec): string {
  if (!item) return '';
  const nested = asRec(item.item).verdict;
  if (nested) return asStr(nested);
  return item.verdict ? asStr(item.verdict) : '';
}

/**
 * 预览每一行的「裁决」：只有三种值，且必须是同一维度（人决定了什么）。
 * 旧函数名为 tcVerdictOf(rv, acts)，新契约的 tcVerdictOf 已改作判定枚举访问器，故改名保留。
 */
export function tcPreviewVerdict(rv: TcRec | null, acts?: TcRec[] | null): TcPreviewVerdict {
  if (!rv) return { text: '未裁决', color: 'var(--t2)' };
  if (rv.status === 'rejected') return { text: '驳回·重查', color: 'var(--r)' };
  const keys = asRecArray(acts).map(x => asStr(x.action));
  if (keys.includes('diagnose') || keys.includes('diagnose_with_target')) {
    return { text: '通过·重查', color: 'var(--y)' };
  }
  const issue = keys.some(k => /issue/.test(k));
  const exp = keys.some(k => /exp/.test(k));
  if (issue && exp) return { text: '通过·提 issue+经验', color: 'var(--g)' };
  if (issue) return { text: '通过·提 issue', color: 'var(--g)' };
  if (exp) return { text: '通过·沉淀经验', color: 'var(--g)' };
  // 没有 queued 动作可看时退回定性
  if (rv.disposition === 'non_product_issue') return { text: '通过·沉淀经验', color: 'var(--g)' };
  if (rv.disposition === 'product_issue') return { text: '通过·提 issue', color: 'var(--g)' };
  return { text: '通过·无需处理', color: 'var(--t2)' };
}

/**
 * 在途动作状态（旧 tcRenderInFlightPanel 的纯数据部分）：
 * 取未撤销动作里第一条 queued/running，queued 可撤回、running 不可。
 */
export function tcInFlightState(item: TcRec): TcInFlightState {
  const it = asRec(item ? item.item : undefined);
  if (!it.stage) return { active: false, canUndo: false };
  const live = asRecArray(it.actions).filter(x => x.state !== 'cancelled');
  const inFlight = live.find(x => x.state === 'queued' || x.state === 'running');
  if (!inFlight) return { active: false, canUndo: false };
  return { active: true, canUndo: inFlight.state === 'queued' };
}
