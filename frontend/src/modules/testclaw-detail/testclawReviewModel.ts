/**
 * 异常详情弹窗右侧交互纯逻辑（tc-review 子任务）。
 *
 * 职责：把旧 Web_UI/pages/testclaw-detail.js 的右栏/草稿/用户提交/参数选择/
 * 产物编辑等纯计算部分抽成可单测函数，Vue 组件只做渲染与请求编排。
 * 来源：注释中的行号均指旧 testclaw-detail.js（UTF-8）。
 * 口径：与旧实现行为等价；不访问 DOM、不发起请求、不读写全局状态。
 */
import { asRec, asRecArray, asStr } from './tcTypes';
import { escHtml } from './tcTypes';
import {
  tcActionLabel,
  tcAnomalyBrief,
  tcStageActions,
  type TcRec,
  type TcReviewMap,
  type TcCorrectionMap,
} from './testclawDetailModel';

// ============== 常量（旧 2630–2669、3019–3074、3090–3122、5405–5418 行） ==============

/** 产物种类中文名（旧 5344 行） */
export const TC_ARTIFACT_KIND_LABELS: Record<string, string> = {
  issue: 'issue 草稿',
  experience: '经验草稿',
};

/** 参数面板多一个「提交前再复核」勾选框的动作（旧 3012 行） */
export const TC_REVIEW_CHECKBOX_ACTIONS: string[] = [
  'revise_then_submit_issue',
  'revise_then_submit_exp',
];

/** 后台是两条动作、页面合成一个「按我说的提交」入口（旧 3014 行） */
export const TC_USER_SUBMIT_KEYS: string[] = ['submit_user_issue', 'submit_user_exp'];

/** 临时经验有效时长档位（旧 2826 行），默认 2 周 */
export const TC_EXP_WEEK_OPTIONS: number[] = [1, 2, 3, 4, 6, 8, 12];
export const TC_EXP_DEFAULT_WEEKS = '2';

/** 方向分段按钮（旧 3036–3056 行）；空串值代表「不限方向」 */
export interface TcDispOption {
  value: string;
  label: string;
}
export const TC_DISP_OPTIONS: TcDispOption[] = [
  { value: 'product_issue', label: '产品问题' },
  { value: 'non_product_issue', label: '非产品问题' },
  { value: 'undetermined', label: '定不了，需要补信息' },
];

/** 「按我说的提交」下发提示词头（旧 2913 行） */
export const TC_USER_SUBMIT_HEADER =
  '【审核人指定内容·直接提交】不要重新诊断、不要复用旧草稿，按以下内容创建并提交：';

// ============== 接口错误文案（旧 4566–4584 行） ==============

/** 从接口失败响应里取具体原因 */
export function tcApiReason(data: unknown): string {
  const d = asRec(data);
  const det = d.detail;
  if (typeof det === 'string' && det.trim()) return det.trim();
  if (det && typeof det === 'object' && !Array.isArray(det)) {
    const detRec = asRec(det);
    for (const k of ['message', 'error', 'detail']) {
      if (typeof detRec[k] === 'string' && String(detRec[k]).trim()) {
        return String(detRec[k]).trim();
      }
    }
  }
  const msg = d.message || d.error;
  return typeof msg === 'string' ? msg.trim() : '';
}

/** 失败提示：摘要 + 具体原因（两者不同才拼接，避免重复） */
export function tcApiFailText(data: unknown, fallback: string): string {
  const d = asRec(data);
  const rawMsg = d.message || d.error;
  const msg = typeof rawMsg === 'string' && rawMsg ? rawMsg : fallback;
  const reason = tcApiReason(data);
  return reason && reason !== msg ? `${msg}：${reason}` : (msg || fallback);
}

// ============== 右栏阶段与数据视图（旧 2722–2735、1853–1870、5140–5160 行） ==============

/** 这条真实阶段：优先 item.item.stage，兜底按 diagnose_state 估（旧 _tcStageOf） */
export function tcReviewStageOf(item: TcRec | null): string {
  const it = asRec(item ? item.item : undefined);
  if (it.stage) return asStr(it.stage);
  return it.diagnose_state === 'settled'
    ? 'review_pending_diagnosed'
    : 'review_pending_undiagnosed';
}

/**
 * 右栏是否走「无需处理」面板（旧 tcIsNoReviewPane）。
 * 例外：重新诊断又产出待提交/失败草稿时不能按无需处理，否则草稿被藏起来。
 */
export function tcIsNoReviewPane(item: TcRec | null): boolean {
  if (!item) return false;
  const it = asRec(item.item);
  const hasPendingDraft = asRecArray(item.artifacts)
    .some(a => a.status === 'proposed' || a.status === 'failed');
  return it.process_state === 'none_needed' && !hasPendingDraft;
}

/** 右栏展示分支（旧 tcRenderDispSide 1825–1852 行） */
export type TcSideBranch =
  | 'closed'
  | 'ai_processing'
  | 'queued'
  | 'reject_fixing'
  | 'no_review'
  | 'undiagnosed'
  | 'disposition';

export function tcSideBranch(item: TcRec | null): TcSideBranch {
  const stage = tcReviewStageOf(item ? item : {});
  if (stage === 'closed') return 'closed';
  if (stage === 'ai_processing') return 'ai_processing';
  if (stage === 'queued') return 'queued';
  if (stage === 'reject_fixing') return 'reject_fixing';
  if (tcIsNoReviewPane(item)) return 'no_review';
  if (!item || !item.disposition) return 'undiagnosed';
  return 'disposition';
}

/** 无需处理组标题（旧 1896–1903 行） */
export function tcNoReviewTitle(verdict: unknown): string {
  const v = asStr(verdict);
  if (v === 'manual_processing') return '待人工处理';
  if (v === 'known_non_bug') return '已知非问题';
  if (v === 'known_bug') return '已知问题';
  return '无需处理';
}

/** 无需处理组说明（旧 1904–1918 行） */
export function tcNoReviewHint(verdict: unknown, vLabel: string): string {
  if (verdict === 'manual_processing') {
    return `AI 判断这种情况它定不了性，需要人工处理（${vLabel}）。`
      + '你自己处理即可，平台不追踪处理状态；如果觉得这个判断不合理，可以重新诊断。';
  }
  return `经验库已给出结论（${vLabel}），不需要人裁决。`
    + '你可以点开看看结论是怎么得出的；只有觉得不合理时才需要重新诊断。';
}

/** 活跃动作（过滤已撤销；旧多处 `.filter(x => x.state !== 'cancelled')`） */
export function tcActiveActions(item: TcRec | null): TcRec[] {
  const it = asRec(item ? item.item : undefined);
  return asRecArray(it.actions).filter(x => x.state !== 'cancelled');
}

/** queued 撤回条 / ai_processing 等回执的数据（旧 tcRenderRescindBar 2456–2481 行） */
export interface TcRescindInfo {
  kind: 'running' | 'queued' | 'none';
  runningLabels: string[];
  queuedLabels: string[];
  groups: string[];
  groupId: string | null;
}
export function tcRescindInfo(item: TcRec | null, catalog: TcRec | null): TcRescindInfo {
  const it = asRec(item ? item.item : undefined);
  const live = asRecArray(it.actions)
    .filter(x => x.state !== 'cancelled' && x.state !== 'done');
  const running = live.filter(x => x.state === 'running');
  const queued = live.filter(x => x.state === 'queued');
  const groups = Array.from(new Set(
    queued.map(x => asStr(x.group_id)).filter(Boolean),
  ));
  const base = { runningLabels: [], queuedLabels: [], groups, groupId: groups.length === 1 ? groups[0] : null };
  if (running.length) {
    return {
      ...base,
      kind: 'running',
      runningLabels: running.map(x => tcActionLabel(asStr(x.action), catalog)),
    };
  }
  if (!queued.length) return { ...base, kind: 'none' };
  return {
    ...base,
    kind: 'queued',
    queuedLabels: queued.map(x => tcActionLabel(asStr(x.action), catalog)),
  };
}

/** 执行机动作 chip（旧 tcRenderInFlightPane 2036 行） */
export interface TcActionChip {
  key: string;
  label: string;
  state: string;
}
export function tcActionChips(item: TcRec | null, catalog: TcRec | null): TcActionChip[] {
  return tcActiveActions(item).map(x => ({
    key: asStr(x.action),
    label: tcActionLabel(asStr(x.action), catalog),
    state: asStr(x.state),
  }));
}

/** 已选动作是否正好只有一个组（撤回入参） */
export function tcQueuedGroupId(item: TcRec | null): string | null {
  const it = asRec(item ? item.item : undefined);
  const queued = asRecArray(it.actions).filter(x => x.state === 'queued');
  const groups = Array.from(new Set(queued.map(x => asStr(x.group_id)).filter(Boolean)));
  return groups.length === 1 ? groups[0] : null;
}

/** 待提交/失败草稿卡（旧 2071–2136 行） */
export function tcQueuedDrafts(item: TcRec | null): TcRec[] {
  return asRecArray(item ? item.artifacts : undefined)
    .filter(a => a && a.status === 'proposed')
    .sort((x, y) => Number(y.id) - Number(x.id));
}
export function tcFailedDrafts(item: TcRec | null): TcRec[] {
  return asRecArray(item ? item.artifacts : undefined)
    .filter(a => a && a.status === 'failed')
    .sort((x, y) => Number(y.id) - Number(x.id));
}

// ============== 动作分组与参数面板（旧 2310–2455、2737–2784、3011–3112 行） ==============

export interface TcActionGroups {
  issue: string[];
  experience: string[];
  diagnose: string[];
  userSubmit: string[];
  other: string[];
}

/** 按后端目录的 group 给阶段动作分组（保留原顺序） */
export function tcActionGroupsForStage(keys: string[], catalog: TcRec | null): TcActionGroups {
  const byKey: Record<string, TcRec> = {};
  for (const a of asRecArray(catalog ? catalog.actions : undefined)) {
    byKey[asStr(a.key)] = a;
  }
  const groupOf = (k: string): string => {
    const a = byKey[k];
    return a ? asStr(a.group) || 'other' : '';
  };
  const issue: string[] = [];
  const experience: string[] = [];
  const diagnose: string[] = [];
  const userSubmit: string[] = [];
  const other: string[] = [];
  for (const k of keys) {
    if (TC_USER_SUBMIT_KEYS.includes(k)) {
      userSubmit.push(k);
      continue;
    }
    if (!byKey[k]) continue;
    const g = groupOf(k);
    if (g === 'issue') issue.push(k);
    else if (g === 'experience') experience.push(k);
    else if (g === 'diagnose') diagnose.push(k);
    else if (g === 'other') other.push(k);
  }
  return { issue, experience, diagnose, userSubmit, other };
}

/** 某阶段是否需要展示「修改该专项检查」 */
export function tcHasSpecialCheckModify(item: TcRec | null): boolean {
  return asStr(item ? item.source : '') === '专项检查';
}

export interface TcDraftPanePlan {
  kind: 'issue' | 'experience';
  label: string;
  art: TcRec;
}
export interface TcPanelPlan {
  stage: string;
  keys: string[];
  groups: TcActionGroups;
  /** 下段按钮的 key 顺序：other + diagnose（旧 lowerBtns 拼法） */
  lowerKeys: string[];
  panes: TcDraftPanePlan[];
  autoCheck: boolean;
  both: boolean;
  hasFailed: boolean;
  hasLower: boolean;
  specialModify: boolean;
  userSubmit: boolean;
}
export function tcPanelPlan(item: TcRec | null, catalog: TcRec | null): TcPanelPlan {
  const stage = tcReviewStageOf(item);
  const keys = tcStageActions(stage, catalog);
  const groups = tcActionGroupsForStage(keys, catalog);
  const artifacts = asRecArray(item ? item.artifacts : undefined);
  const hasDraft = (kind: string): boolean =>
    artifacts.some(a => a.kind === kind && a.status === 'proposed');
  const latest = (kind: string): TcRec | null => {
    const list = artifacts
      .filter(a => a.kind === kind && a.status === 'proposed')
      .sort((x, y) => Number(y.id) - Number(x.id));
    return list.length ? list[0] : null;
  };
  const panes: TcDraftPanePlan[] = [];
  if (groups.issue.length && hasDraft('issue')) {
    const art = latest('issue');
    if (art) panes.push({ kind: 'issue', label: 'issue 草稿', art });
  }
  if (groups.experience.length && hasDraft('experience')) {
    const art = latest('experience');
    if (art) panes.push({ kind: 'experience', label: '经验草稿', art });
  }
  const lowerKeys = [...groups.other, ...groups.diagnose];
  return {
    stage,
    keys,
    groups,
    lowerKeys,
    panes,
    autoCheck: panes.length === 1,
    both: panes.length > 1,
    hasFailed: tcFailedDrafts(item).length > 0,
    hasLower: groups.userSubmit.length > 0 || lowerKeys.length > 0 || tcHasSpecialCheckModify(item),
    specialModify: tcHasSpecialCheckModify(item),
    userSubmit: groups.userSubmit.length > 0,
  };
}

/** 动作目录里的一条元信息（旧 byKey[k]） */
export function tcActionMeta(key: string, catalog: TcRec | null): TcRec {
  const hit = asRecArray(catalog ? catalog.actions : undefined)
    .find(a => asStr(a.key) === key);
  return hit || {};
}

/** 点动作按钮是否需要先弹参数面板（旧 if (meta.need || meta.optionalTarget)） */
export function tcActionNeedsParam(meta: TcRec): boolean {
  return Boolean(meta.need) || Boolean(meta.optionalTarget);
}

/** 参数面板标题（旧 tcReviewAct 2746 行） */
export function tcActionParamTitle(label: string, key: string): string {
  return `${label || key}：补一个信息`;
}

/** 参数面板里的方向选项：选填时多一个「不限方向」 */
export function tcDispOptions(optional: boolean): TcDispOption[] {
  return optional ? [{ value: '', label: '不限方向' }, ...TC_DISP_OPTIONS] : TC_DISP_OPTIONS;
}

/** 方向默认值：必填方向时默认「产品问题」，否则 null（不限） */
export function tcDefaultTargetDisp(need: unknown): string | null {
  return need === 'disposition' ? 'product_issue' : null;
}

/** 参数面板是否显示方向分段（旧 showDisp） */
export function tcParamShowDisp(o: { need?: unknown; optionalTarget?: unknown }): boolean {
  return o.need === 'disposition' || Boolean(o.optionalTarget);
}

export interface TcActionParamResult {
  note: string | null;
  review_before_submit: boolean;
  target_disposition: string | null;
}

/** 参数面板确认校验：只有无方向框的动作才要求说明必填（旧 tcConfirmParam） */
export function tcParamConfirm(
  showDisp: boolean,
  noteRaw: string,
  targetDisp: string | null,
  reviewBeforeSubmit: boolean,
): { ok: boolean; error?: string; result?: TcActionParamResult } {
  const note = noteRaw.trim();
  if (!showDisp && !note) {
    return { ok: false, error: '这个动作需要写清要改什么' };
  }
  return {
    ok: true,
    result: {
      note: note || null,
      review_before_submit: reviewBeforeSubmit,
      target_disposition: showDisp ? (targetDisp || null) : null,
    },
  };
}

/** 单动作裁决载荷（旧 tcReviewAct 2759–2783 行） */
export interface TcDecidePayload {
  status: 'approved' | 'rejected';
  stage?: string;
  note: string | null;
  action: {
    action: string[];
    note: string | null;
    target_disposition?: string | null;
    target_verdict?: string | null;
    review_before_submit: boolean;
  };
}
export function tcReviewActDecide(
  key: string,
  stage: string,
  picked: TcActionParamResult | null,
): TcDecidePayload {
  const isDiagnose = key === 'diagnose';
  return {
    status: isDiagnose ? 'rejected' : 'approved',
    stage: stage || undefined,
    note: (picked && picked.note) || null,
    action: {
      action: [key],
      note: (picked && picked.note) || null,
      target_disposition: (picked && picked.target_disposition) || null,
      review_before_submit: Boolean(picked && picked.review_before_submit),
    },
  };
}

/** 批量提交模式 → 动作映射（旧 2623 行） */
export function tcBatchActions(mode: 'submit' | 'revise', kinds: string[]): string[] {
  const map: Record<'submit' | 'revise', Record<string, string>> = {
    submit: { issue: 'submit_issue', experience: 'submit_exp' },
    revise: { issue: 'revise_then_submit_issue', experience: 'revise_then_submit_exp' },
  };
  return kinds.map(k => map[mode][k]).filter((x): x is string => Boolean(x));
}

/** 批量裁决载荷（旧 tcReviewActBatch 2664–2676 行） */
export function tcBatchDecide(
  mode: 'submit' | 'revise',
  kinds: string[],
  stage: string,
  note: string | null,
  reviewBeforeSubmit: boolean,
): TcDecidePayload {
  const actions = tcBatchActions(mode, kinds);
  const isDiagnose = actions.some(a => a === 'diagnose');
  return {
    status: isDiagnose ? 'rejected' : 'approved',
    stage: stage || undefined,
    note: note || null,
    action: {
      action: actions,
      note: note || null,
      review_before_submit: reviewBeforeSubmit,
    },
  };
}

// ============== 草稿展示（旧 2482–2573、2630–2677 行） ==============

export interface TcDraftContent {
  title: string;
  paras: string[];
}
/** 草稿正文按空行分段，纯文本（旧 tcDraftBodyHtml） */
export function tcDraftContent(art: TcRec): TcDraftContent {
  const p = asRec(art.payload);
  const title = asStr(p.title);
  const body = asStr(p.body_md);
  const paras = body.split(/\n{2,}/).filter(Boolean);
  return { title, paras };
}

/** 经验草稿操作类型：只有显式 update 才算修改（旧 tcDraftOperation） */
export function tcDraftOperation(art: TcRec): 'create' | 'update' {
  const p = asRec(art.payload);
  return art.kind === 'experience' && p.operation === 'update' ? 'update' : 'create';
}

/** 经验草稿新增/修改标签（旧 tcDraftOperationBadge） */
export function tcDraftOperationLabel(art: TcRec): string {
  if (art.kind !== 'experience') return '';
  return tcDraftOperation(art) === 'update' ? '修改' : '新增';
}

export interface TcChangePoints {
  show: boolean;
  title: string;
  points: string[];
  missing: boolean;
}
/** 修改点（旧 tcDraftChangePointsHtml） */
export function tcDraftChangePoints(art: TcRec): TcChangePoints {
  const empty: TcChangePoints = { show: false, title: '', points: [], missing: false };
  if (art.kind !== 'experience' || tcDraftOperation(art) !== 'update') return empty;
  const p = asRec(art.payload);
  const points = Array.isArray(p.change_points)
    ? p.change_points.map(x => String(x).trim()).filter(Boolean)
    : [];
  const target = asStr(p.target_experience_id || p.experience_id);
  const title = '修改点' + (target ? `（目标经验 ${target}）` : '');
  return { show: true, title, points, missing: points.length === 0 };
}

/** 仓库短名：「群组/项目」或末两段（旧 tcRepoShortName） */
export function tcRepoShortName(repo: unknown): string {
  let r = repo;
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    const rec = asRec(r);
    if (rec.name) return String(rec.name);
    r = rec.project || '';
  }
  if (!r) return '';
  const parts = String(r).replace(/^https?:\/\/[^/]+\//, '').replace(/\/+$/, '').split('/');
  return parts.slice(-2).join('/');
}

/** payload.repo 可能是对象或字符串（旧 tcDraftRepoName） */
export function tcDraftRepoName(p: TcRec | null): string {
  const r = p ? p.repo : undefined;
  if (!r) return '';
  if (typeof r === 'string') return r;
  const rec = asRec(r);
  return asStr(rec.project || rec.name);
}

/** 草稿卡底部元信息（旧 tcDraftMetaText） */
export function tcDraftMetaText(art: TcRec): string {
  const p = asRec(art.payload);
  if (art.kind === 'issue') {
    const parts: string[] = [];
    if (Array.isArray(p.labels) && p.labels.length) {
      parts.push('标签：' + p.labels.map(x => String(x)).join(', '));
    }
    const repoName = asStr(art.repoName)
      || (p.repo && typeof p.repo === 'object' && !Array.isArray(p.repo)
        ? (asStr(asRec(p.repo).name) || tcRepoShortName(asRec(p.repo).project))
        : tcRepoShortName(p.repo));
    if (repoName) parts.push('仓库：' + repoName);
    if (p.assignee_override) parts.push('指派人：' + asStr(p.assignee_override));
    else if (art.assignee) parts.push('指派人：' + asStr(art.assignee) + '（默认）');
    return parts.join(' · ') || '未指定标签/仓库';
  }
  const parts: string[] = [];
  if (p.applicable_scenario) parts.push('适用：' + asStr(p.applicable_scenario));
  if (p.trigger_condition) parts.push('触发：' + asStr(p.trigger_condition));
  return parts.join(' · ') || '经验草稿';
}

/** issue 草稿来源行的纯文本部分（旧 tcDraftSourceHtml） */
export function tcDraftSourceLine(anomaly: TcRec | null, resultId: string | number): string {
  const a = anomaly || {};
  const brief = tcAnomalyBrief(a);
  const parts: string[] = [];
  if (resultId !== '' && resultId !== null && resultId !== undefined) {
    parts.push(`巡检 #${resultId}`);
  }
  if (a.id) parts.push(`异常 #${asStr(a.id)}`);
  const tail = brief ? ` · ${brief}` : '';
  return `来源：${parts.join(' · ') || '本巡检'}${tail}`;
}

/** issue 草稿来源链接的巡检编号（旧链接 href=/@testclaw-detail?id=） */
export function tcDraftSourceResultId(resultId: string | number): string {
  return resultId === '' || resultId === null || resultId === undefined ? '' : String(resultId);
}

export interface TcDraftSelectState {
  allChecked: boolean;
  any: boolean;
  disabled: boolean;
  hint: string;
}
/** 勾选状态 → 提示与批量按钮可用性（旧 tcUpdateBatchHint） */
export function tcDraftSelectState(allKinds: string[], selectedKinds: string[]): TcDraftSelectState {
  const any = selectedKinds.length > 0;
  const names = selectedKinds.map(k => TC_ARTIFACT_KIND_LABELS[k] || k);
  return {
    allChecked: allKinds.length > 0 && selectedKinds.length === allKinds.length,
    any,
    disabled: !any,
    hint: any
      ? `将处理：${names.join(' + ')}`
      : '勾选上面的草稿后，这里的按钮才会生效',
  };
}

// ============== 产物编辑（旧 5426–5687、5822–5868 行） ==============

export interface TcRepoOption {
  project: string;
  name: string;
  defaultAssignee: string;
}
export interface TcGitlabConfig {
  repos: TcRepoOption[];
  defaultProject: string;
  defaultLabels: string[];
}
/** 归一化 GitLab 配置响应（旧 tcLoadGitlabIssueRepos） */
export function tcGitlabConfigFrom(data: unknown): TcGitlabConfig {
  const d = asRec(data);
  const g = asRec(d.default_gitlab);
  const repos = asRecArray(d.issue_repos).map(r => ({
    project: asStr(r.project),
    name: asStr(r.name),
    defaultAssignee: asStr(r.default_assignee),
  }));
  return {
    repos,
    defaultProject: asStr(g.project),
    defaultLabels: Array.isArray(g.labels) ? g.labels.map(x => String(x)) : [],
  };
}

const normRepo = (s: unknown): string => String(s || '').trim().replace(/\/+$/, '').toLowerCase();
const shortOfRepo = (s: unknown): string => {
  const parts = normRepo(s).split('/').filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join('/') : normRepo(s);
};

export interface TcArtifactForm {
  isIssue: boolean;
  title: string;
  bodyMd: string;
  labelsText: string;
  labelsPlaceholder: string;
  repo: string;
  assignee: string;
  options: { value: string; label: string; assignee: string; title?: string }[];
  defaultRepo: string;
  defaultRepoAssignee: string;
  defaultAssignee: string;
  assigneePlaceholder: string;
  assigneeHint: string;
}
/** 打开原地编辑表单时的初值（旧 tcBeginEditArtifact 5426–5577 行） */
export function tcArtifactEditInitial(art: TcRec, cfg: TcGitlabConfig): TcArtifactForm {
  const p = asRec(art.payload);
  const isIssue = art.kind === 'issue';
  const labels = Array.isArray(p.labels) ? p.labels.map(x => String(x)) : [];
  const curRepo = tcDraftRepoName(p);
  let labelsPlaceholder = '用逗号分隔';
  let options: TcArtifactForm['options'] = [];
  let defaultRepo = '';
  let defaultRepoAssignee = '';
  let defaultAssignee = '';
  let repo = '';
  if (isIssue) {
    if (cfg.defaultLabels.length) {
      labelsPlaceholder = `用逗号分隔，例如：${cfg.defaultLabels.join(', ')}`;
    }
    const repoLike = curRepo || cfg.defaultProject || '';
    const hit = cfg.repos.find(r => normRepo(r.project) === normRepo(repoLike)
      || normRepo(r.name) === normRepo(repoLike)
      || shortOfRepo(r.project) === shortOfRepo(repoLike));
    const defHit = cfg.repos.find(r => normRepo(r.project) === normRepo(cfg.defaultProject)
      || normRepo(r.name) === normRepo(cfg.defaultProject)
      || shortOfRepo(r.project) === shortOfRepo(cfg.defaultProject));
    defaultRepo = cfg.defaultProject || '';
    defaultRepoAssignee = defHit ? defHit.defaultAssignee : '';
    options.push({
      value: '',
      label: `默认仓库${cfg.defaultProject ? '（' + cfg.defaultProject + '）' : ''}`,
      assignee: defaultRepoAssignee,
    });
    if (curRepo && !hit) {
      options.push({ value: curRepo, label: `${curRepo}（不在白名单，提交会被拒）`, assignee: '' });
    }
    for (const r of cfg.repos) {
      options.push({
        value: r.project,
        label: r.name || r.project,
        assignee: r.defaultAssignee,
        title: r.project,
      });
    }
    repo = hit ? hit.project : (curRepo && !hit ? curRepo : '');
    defaultAssignee = hit ? hit.defaultAssignee : '';
  }
  return {
    isIssue,
    title: asStr(p.title),
    bodyMd: asStr(p.body_md),
    labelsText: labels.join(', '),
    labelsPlaceholder,
    repo,
    assignee: asStr(p.assignee_override),
    options,
    defaultRepo,
    defaultRepoAssignee,
    defaultAssignee,
    assigneePlaceholder: defaultAssignee
      ? `搜索姓名或工号；留空用仓库默认：${defaultAssignee}`
      : '搜索姓名或工号；留空不指派',
    assigneeHint: defaultAssignee
      ? `默认指派人：${defaultAssignee}（留空时使用）`
      : '这个仓库没有默认指派人（留空则不指派）',
  };
}

/** 指派人搜索按哪个仓库查（旧 tcAssigneeRepo） */
export function tcAssigneeRepo(selectedRepo: string, defaultRepo: string): string {
  return String(selectedRepo || '').trim() || String(defaultRepo || '').trim();
}

/** 切仓库时默认指派人的带入规则（旧 tcUserSubmitRepoChange） */
export function tcRepoChangeAssignee(
  current: string,
  auto: boolean,
  defaultAssignee: string,
): { value: string; auto: boolean } {
  if (!current.trim() || auto) return { value: defaultAssignee, auto: true };
  return { value: current, auto };
}

/** 标签输入解析（旧 tcSaveArtifactEdit） */
export function tcParseLabels(raw: string): string[] {
  return raw.split(/[,，]/).map(x => x.trim()).filter(Boolean);
}

/** 保存编辑的 PATCH 载荷与空值校验（旧 tcSaveArtifactEdit） */
export function tcArtifactEditPatch(
  form: TcArtifactForm,
): { ok: boolean; error?: string; patch?: Record<string, unknown> } {
  const title = form.title.trim();
  const body = form.bodyMd;
  if (!title && !body.trim()) {
    return { ok: false, error: '标题和正文不能都为空' };
  }
  const patch: Record<string, unknown> = { title, body_md: body };
  if (form.isIssue) {
    patch.labels = tcParseLabels(form.labelsText);
    patch.repo = form.repo;
    patch.assignee_override = form.assignee.trim();
  }
  return { ok: true, patch };
}

// ============== 按我说的提交（旧 2785–2958 行） ==============

export interface TcUserSubmitState {
  expOn: boolean;
  issueOn: boolean;
  expTemp: boolean;
  weeks: string;
  expEnv: boolean;
  expDesc: string;
  issueRepo: string;
  issueAssignee: string;
  issueDesc: string;
}
export function tcUserSubmitDefault(repos: TcRepoOption[] = []): TcUserSubmitState {
  return {
    expOn: false,
    issueOn: false,
    expTemp: false,
    weeks: TC_EXP_DEFAULT_WEEKS,
    expEnv: true,
    expDesc: '',
    issueRepo: repos.length ? repos[0].project : '',
    issueAssignee: repos.length ? repos[0].defaultAssignee : '',
    issueDesc: '',
  };
}

/** 校验提交内容与顺序（旧 tcUserSubmitConfirm 2896–2958 行） */
export function tcValidateUserSubmit(s: TcUserSubmitState): { ok: boolean; error?: string } {
  if (!s.expOn && !s.issueOn) {
    return { ok: false, error: '至少选择"提交经验"或"提交 issue"其中之一' };
  }
  const expDesc = s.expDesc.trim();
  const issueDesc = s.issueDesc.trim();
  if (s.expOn && !expDesc) return { ok: false, error: '请填写经验说明' };
  if (s.issueOn && !issueDesc) return { ok: false, error: '请填写 issue 说明' };
  if (s.issueOn && !s.issueRepo) return { ok: false, error: '请选择 issue 仓库' };
  return { ok: true };
}

/** 拼下发给执行机的指令文本（旧 2913–2943 行） */
export function tcBuildUserSubmitNote(s: TcUserSubmitState): string {
  const parts: string[] = [TC_USER_SUBMIT_HEADER];
  if (s.issueOn) {
    const assignee = s.issueAssignee.trim();
    parts.push('[issue]');
    parts.push(`仓库：${s.issueRepo}`);
    parts.push(`指派人：${assignee || '未指定（使用仓库默认指派人）'}`);
    parts.push('说明：');
    parts.push(s.issueDesc.trim());
  }
  if (s.expOn) {
    const weeks = s.weeks || TC_EXP_DEFAULT_WEEKS;
    parts.push('[经验]');
    parts.push(`临时经验：${s.expTemp ? `是（有效期 ${weeks} 周）` : '否'}`);
    parts.push(`适用范围：${s.expEnv ? '仅当前相关环境' : '不限环境'}`);
    parts.push('说明：');
    parts.push(s.expDesc.trim());
  }
  return parts.join('\n');
}

/** 用户提交的裁决载荷（旧 2938–2950 行） */
export function tcUserSubmitDecide(s: TcUserSubmitState, stage: string): {
  actions: string[];
  note: string;
  payload: TcDecidePayload;
} {
  const actions: string[] = [];
  if (s.issueOn) actions.push('submit_user_issue');
  if (s.expOn) actions.push('submit_user_exp');
  const note = tcBuildUserSubmitNote(s);
  return {
    actions,
    note,
    payload: {
      status: 'approved',
      stage: stage || undefined,
      note,
      action: { action: actions, note, review_before_submit: false },
    },
  };
}

/** 提交成功时关闭弹窗、失败时恢复按钮：纯状态转换 */
export function tcUserSubmitOutcome(ok: boolean): 'close' | 'restore' {
  return ok ? 'close' : 'restore';
}

// ============== 审核记录 / 纠正记录归并（旧 3260–3305 行） ==============

/** 审核记录归并：跳过 superseded，同异常取最新一条有效记录 */
export function tcMergeReviewRows(rows: unknown): Record<string, TcRec> {
  const out: Record<string, TcRec> = {};
  for (const r of asRecArray(rows)) {
    if (r.status === 'superseded') continue;
    const id = asStr(r.anomaly_id);
    if (!id) continue;
    out[id] = r;
  }
  return out;
}

/** 纠正记录归并：同异常只留最新（接口按 id DESC，先到先得） */
export function tcMergeCorrectionRows(rows: unknown): Record<string, TcRec> {
  const out: Record<string, TcRec> = {};
  for (const c of asRecArray(rows)) {
    const id = asStr(c.anomaly_id);
    if (!id || out[id]) continue;
    out[id] = c;
  }
  return out;
}

/** 会话条视图（旧 tcFillReviewSessionBar 3113–3140 行） */
export type TcSessionView =
  | { kind: 'reused'; threadId: string }
  | { kind: 'none' }
  | { kind: 'error'; message: string };
export function tcSessionView(data: unknown): TcSessionView {
  const s = asRec(data);
  if (s.reused) return { kind: 'reused', threadId: asStr(s.threadId) };
  return { kind: 'none' };
}

// ============== 经验 ID 链接（旧 5996–6093 行） ==============

const EXP_ID_RE = /^[0-9a-f]{8}$/;
/** 是否白名单 8 位 hex 经验 ID */
export function tcIsExpId(v: unknown): boolean {
  return EXP_ID_RE.test(asStr(v).trim().toLowerCase());
}
/** 异常上自带的经验 ID（旧 tcItemExperienceIds） */
export function tcItemExperienceIds(item: TcRec | null): string[] {
  const out = new Set<string>();
  if (!item) return [];
  const add = (v: unknown): void => {
    const s = asStr(v).trim().toLowerCase();
    if (EXP_ID_RE.test(s)) out.add(s);
  };
  add(item.experience_id);
  add(asRec(item.match_result).experience_id);
  return [...out];
}
/** 文本中可包裹的经验 ID（去重、小写，按出现顺序；用于单测与预检） */
export function tcTextExpIds(text: string, known: Set<string>): string[] {
  const out: string[] = [];
  const re = /\b([0-9a-f]{8})\b/gi;
  let m: RegExpExecArray | null = re.exec(text);
  while (m) {
    const id = m[1].toLowerCase();
    if (known.has(id)) out.push(id);
    m = re.exec(text);
  }
  return out;
}

/** 经验跳转 URL（旧 tcOpenExperienceDetail 6087–6093 行） */
export function tcExperienceUrl(baseHref: string, id: string): string {
  const expId = id.trim().toLowerCase();
  if (!EXP_ID_RE.test(expId)) return '';
  const base = baseHref.split('#')[0];
  return `${base}#experience-library?expId=${encodeURIComponent(expId)}`;
}

/** 继续追问 URL（旧 tcContinueReviewInChat 5020 行） */
export function tcContinueChatUrl(
  origin: string,
  pathname: string,
  threadId: string | null,
  promptUsed: string | null,
  anomalyId: string | number,
): string {
  const params = new URLSearchParams({ tab: 'runtime' });
  if (threadId) params.set('thread', threadId);
  if (promptUsed) params.set('prompt', promptUsed);
  params.set('anomaly', String(anomalyId));
  return `${origin}${pathname}#ai-assistant?${params.toString()}`;
}

// ============== 其它纯展示辅助 ==============

/** 动作状态标签（旧 TC_ACTION_STATE_LABELS 兜底原值） */
export function tcActionStateLabel(state: unknown, table: Record<string, string>): string {
  const s = asStr(state);
  return table[s] || s;
}

/** 执行结果动作记录里 evidence 条目的展示文本 */
export function tcEvidenceText(e: unknown): string {
  return typeof e === 'string' ? e : JSON.stringify(e);
}

/** 模板里安全显示 HTML 转义（测试用；Vue 模板默认转义） */
export function tcDraftBodyHtml(art: TcRec): string {
  const { title, paras } = tcDraftContent(art);
  const body = paras.map(seg => `<div class="tc-na-draft-p">${escHtml(seg)}</div>`).join('');
  return `<div class="tc-na-draft-t">${escHtml(title)}</div>${body || '<div class="tc-na-draft-p">（无正文）</div>'}`;
}

/** 纠正/审核记录辅助：列表里被置为作废的审核行不参与展示 */
export function tcActiveReviewOf(id: string | number, reviews: TcReviewMap): TcRec | null {
  const entry = reviews[String(id)];
  if (Array.isArray(entry)) {
    const live = entry.filter(x => x && x.status !== 'superseded');
    return live.length ? live[live.length - 1] : null;
  }
  return entry && entry.status !== 'superseded' ? entry : null;
}

/** 纠正记录查表（与 core tcCorrectionOf 同口径的显式类型包装） */
export function tcCorrectionRecord(
  id: string | number,
  corrections: TcCorrectionMap,
): TcRec | null {
  const entry = corrections[String(id)];
  return entry ? asRec(entry) : null;
}
