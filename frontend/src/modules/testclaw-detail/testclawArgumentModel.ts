/**
 * 异常详情弹窗左侧只读展示的纯数据模型。
 *
 * 职责：
 * - 迁移旧页 `Web_UI/pages/testclaw-detail.js` 中的论证解析/渲染数据提取
 *   （tcArgumentOf / tcArgText / tcArgRefs / tcArgSection / tcRenderWarrants /
 *   tcRenderArgEvidence / tcRenderHypotheses / tcRenderBoundary /
 *   tcArgDerivationSteps / tcRenderArgumentBlock / tcToggleArgDetails）。
 * - 迁移原始字段与经验信息的数据提取（getRawFields / renderRawDataFields）。
 * - 全部输出结构化 View 数据，不返回 DOM 字符串，不依赖 window / document / fetch；
 *   组件用 Vue 模板渲染，模板负责转义。
 *
 * 数据来源：`/api/testclaw/results/:id` 返回的异常条目（disposition_argument、
 * disposition_evidence、raw_data 等）。
 * 口径：与旧页保持一致——没有结构化论证时返回 null，调用方继续走旧版
 * 「诊断摘要 + 证据链罗列」；只有确实有内容才算有论证。
 */

import {
  TC_CONFIDENCE_LABELS,
  TC_HYPO_STATUS,
  TC_REASONING_LABELS,
  TC_WARRANT_STRENGTH,
  parseRaw,
  tcEvidenceList,
} from './testclawDetailModel';
import { asRec, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

/* ------------------------------ 通用小工具 ------------------------------ */

/** 普通对象（排除数组与 null）。 */
function plainObject(value: unknown): TcRec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as TcRec)
    : null;
}

function stringList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 纠正区块动作：与旧页全局函数一一对应。 */
export type TcCorrectionAction =
  | 'open'
  | 'redeliver'
  | 'dismiss'
  | 'requeue'
  | 'continue-chat';

/** 安全拼接时间字符串，兼容毫秒/秒时间戳与日期字符串。 */
export function tcFormatDateTime(value: unknown, fallback = '-'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const d =
    typeof value === 'number'
      ? new Date(value)
      : new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/* --------------------------- 旧版格式兼容辅助 --------------------------- */

/**
 * 旧页 `tcArgText`：论证里的条目可能是字符串，也可能是对象，统一取一行主文字。
 */
export function tcArgText(x: unknown): string {
  if (typeof x === 'string') return x.trim();
  if (x !== null && typeof x === 'object' && !Array.isArray(x)) {
    const rec = x as TcRec;
    return String(
      rec.fact || rec.statement || rec.text || rec.condition || rec.summary || '',
    ).trim();
  }
  return '';
}

/** 旧页 `tcArgRefs`：引用 id 列表（字符串去空白、过滤空值）。 */
export function tcArgRefs(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x || '').trim()).filter(Boolean);
}

/** 旧页 `tcArgSection`：正文为空时不生成小节；View 用对象描述标题与正文。 */
export interface TcArgSection<T> {
  title: string;
  body: T;
}

export function tcArgSection<T>(
  title: string,
  body: T | null | undefined,
): TcArgSection<T> | null {
  if (body === null || body === undefined || (body as unknown) === '') return null;
  if (Array.isArray(body) && body.length === 0) return null;
  return { title, body: body as T };
}

/** 旧页 `tcArgumentOf`：只有 JSON 字符串或对象且有内容时返回论证对象。 */
export function tcArgumentOf(item: TcRec | null | undefined): TcRec | null {
  if (!item) return null;
  let v: unknown = item.disposition_argument;
  if (typeof v === 'string') v = parseRaw(v);
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const rec = v as TcRec;
  const arr = (k: string): unknown[] => (Array.isArray(rec[k]) ? (rec[k] as unknown[]) : []);
  const cov = plainObject(rec.coverage) || {};
  const has =
    String(rec.claim || '').trim() ||
    arr('derivation').length ||
    arr('evidence').length ||
    arr('warrants').length ||
    arr('hypotheses').length ||
    arr('rebuttals').length ||
    (Array.isArray(cov.assumptions) && cov.assumptions.length) ||
    (Array.isArray(cov.gaps) && cov.gaps.length);
  return has ? rec : null;
}

/* ------------------------------ 论证 View 数据 ------------------------------ */

export interface TcArgChip {
  text: string;
  color: string;
  mix: number;
}

export interface TcArgStep {
  no: number;
  text: string;
}

export interface TcWarrantView {
  key: string;
  id: string;
  strength: string;
  refs: string[];
  text: string;
  basis: string;
  scope: string;
}

export interface TcEvidenceTag {
  text: string;
  color: string;
  mix: number;
}

export interface TcEvidenceView {
  key: string;
  id: string;
  fact: string;
  tags: TcEvidenceTag[];
  raw: string;
}

export interface TcHypothesisView {
  key: string;
  id: string;
  statusLabel: string;
  statusColor: string;
  text: string;
  meta: string;
  rejectReason: string;
  falsifyCondition: string;
}

export interface TcBoundaryBlock {
  key: string;
  title: string;
  color: string;
  rows: string[];
}

export interface TcBoundaryView {
  blocks: TcBoundaryBlock[];
  qualifier: string;
}

export interface TcArgumentView {
  boxId: string;
  hasClaim: boolean;
  claim: string;
  mode: string;
  steps: TcArgStep[];
  chips: TcArgChip[];
  warrants: TcWarrantView[];
  evidence: TcEvidenceView[];
  hypotheses: TcHypothesisView[];
  boundaryBlocks: TcBoundaryBlock[];
  boundaryQualifier: string;
  diagnosisNote: string;
  hasDetails: boolean;
}

/** 理论依据：结论成立所依赖的规则/理论，以及它的强度和适用范围。 */
export function tcArgWarrants(arg: TcRec): TcWarrantView[] {
  const ws = stringList(arg.warrants).filter((w): w is TcRec => {
    const rec = plainObject(w);
    return !!rec && !!tcArgText(rec);
  });
  return ws.map((w, i) => {
    const id = String(w.id || `W${i + 1}`);
    const rawStrength = asStr(w.strength) || (w.strength ? String(w.strength) : '');
    const strength = rawStrength
      ? TC_WARRANT_STRENGTH[rawStrength] || rawStrength
      : '';
    return {
      key: `${id}#${i}`,
      id,
      strength,
      refs: tcArgRefs(w.refs),
      text: tcArgText(w),
      basis: w.basis ? String(w.basis) : '',
      scope: w.scope ? String(w.scope) : '',
    };
  });
}

/** 事实依据：结构化证据优先，旧格式的字符串数组也能展示。 */
export function tcArgEvidenceViews(arg: TcRec, item: TcRec): TcEvidenceView[] {
  let evs: unknown[] = stringList(arg.evidence);
  if (!evs.length) evs = tcEvidenceList(item.disposition_evidence);
  return evs.map((ev, i) => {
    const e = plainObject(ev) || {};
    const id = String(e.id || `E${i + 1}`);
    const fact = tcArgText(ev) || '（空）';
    const tags: TcEvidenceTag[] = [];
    if (e.kind) tags.push({ text: String(e.kind), color: 'var(--t2)', mix: 14 });
    if (e.reliability) {
      tags.push({ text: `可靠性 ${String(e.reliability)}`, color: 'var(--b)', mix: 14 });
    }
    const sup = tcArgRefs(e.supports);
    if (sup.length) tags.push({ text: `支撑 ${sup.join('/')}`, color: 'var(--g)', mix: 14 });
    const ref = tcArgRefs(e.refutes);
    if (ref.length) tags.push({ text: `反驳 ${ref.join('/')}`, color: 'var(--r)', mix: 14 });
    if (e.gap) tags.push({ text: `缺口 ${String(e.gap)}`, color: 'var(--y)', mix: 16 });
    return {
      key: `${id}#${i}`,
      id,
      fact,
      tags,
      raw: e.raw ? String(e.raw) : '',
    };
  });
}

/** 假设与排除：采纳/排除/未验证，各自带支撑证据、判别证据与证伪条件。 */
export function tcArgHypothesisViews(arg: TcRec): TcHypothesisView[] {
  const hs = stringList(arg.hypotheses).filter((h): h is TcRec => {
    const rec = plainObject(h);
    return !!rec && !!tcArgText(rec);
  });
  return hs.map((h, i) => {
    const id = String(h.id || `H${i + 1}`);
    const statusKey = asStr(h.status);
    const st = TC_HYPO_STATUS[statusKey] || TC_HYPO_STATUS.unverified;
    const support = tcArgRefs(h.support);
    const via = tcArgRefs(h.via);
    const disc = tcArgRefs(h.discriminate);
    const meta: string[] = [];
    if (support.length) meta.push(`支撑：${support.join('/')}`);
    if (via.length) meta.push(`依据：${via.join('/')}`);
    if (disc.length) meta.push(`判别证据：${disc.join('/')}`);
    if (h.gap) meta.push(`缺口：${String(h.gap)}`);
    return {
      key: `${id}#${i}`,
      id,
      statusLabel: st.label,
      statusColor: st.color,
      text: tcArgText(h),
      meta: meta.join(' · '),
      rejectReason: h.reject_reason ? String(h.reject_reason) : '',
      falsifyCondition: h.falsify_condition ? String(h.falsify_condition) : '',
    };
  });
}

/** 结论成立的边界：假设（未验证前提）/ 证据缺口 / 反证条件三块 + 可信度说明。 */
export function tcArgBoundary(arg: TcRec, item: TcRec): TcBoundaryView {
  const cov = plainObject(arg.coverage) || {};
  const assumptions = stringList(cov.assumptions)
    .map((a) => {
      const t = tcArgText(a);
      if (!t) return '';
      const rec = plainObject(a);
      return rec && rec.verified === false ? `${t}（未验证）` : t;
    })
    .filter(Boolean);
  const gaps = stringList(cov.gaps)
    .map((g) => {
      const t = tcArgText(g);
      if (!t) return '';
      const rec = plainObject(g);
      return rec && rec.impact ? `${t}；影响：${String(rec.impact)}` : t;
    })
    .filter(Boolean);
  const rebuttals = stringList(arg.rebuttals)
    .map((r) => {
      if (typeof r === 'string') return r.trim();
      const rec = plainObject(r);
      if (!rec) return '';
      const cond = String(rec.condition || rec.statement || '').trim();
      return cond ? (rec.then ? `${cond} → ${String(rec.then)}` : cond) : '';
    })
    .filter(Boolean);

  const blocks: TcBoundaryBlock[] = [];
  if (assumptions.length) {
    blocks.push({
      key: 'assumptions',
      title: '假设（未验证的前提）',
      color: 'var(--b)',
      rows: assumptions,
    });
  }
  if (gaps.length) {
    blocks.push({ key: 'gaps', title: '证据缺口', color: 'var(--y)', rows: gaps });
  }
  if (rebuttals.length) {
    blocks.push({
      key: 'rebuttals',
      title: '反证条件（出现即结论失效）',
      color: 'var(--r)',
      rows: rebuttals,
    });
  }
  if (!blocks.length) return { blocks, qualifier: '' };

  const q = plainObject(arg.qualifier);
  const level = (q && q.level) || item.disposition_confidence || '';
  let qualifier = '';
  if (level) {
    const levelText = asStr(level);
    qualifier = `可信度：${TC_CONFIDENCE_LABELS[levelText] || levelText}${
      q && q.rationale ? ` · ${String(q.rationale)}` : ''
    }`;
  }
  return { blocks, qualifier };
}

/** 推导简述：技能给了 derivation 就用；没给就从假设/证据里提炼，最多 4 步。 */
export function tcArgDerivationSteps(arg: TcRec, item: TcRec): string[] {
  const given = stringList(arg.derivation)
    .map((s) => tcArgText(s))
    .filter(Boolean);
  if (given.length) return given.slice(0, 5);

  const hs = stringList(arg.hypotheses)
    .map((h) => plainObject(h))
    .filter((h): h is TcRec => h !== null);
  const steps: string[] = [];
  hs.filter((h) => h.status === 'adopted')
    .slice(0, 2)
    .forEach((h) => {
      const ev = tcArgRefs(h.support);
      const via = tcArgRefs(h.via);
      const pre = [ev.length ? `证据 ${ev.join('/')}` : '', via.length ? `依据 ${via.join('/')}` : '']
        .filter(Boolean)
        .join(' + ');
      steps.push((pre ? `${pre} → ` : '') + tcArgText(h));
    });
  hs.filter((h) => h.status === 'rejected')
    .slice(0, 2)
    .forEach((h) => {
      const disc = tcArgRefs(h.discriminate);
      steps.push(`排除「${tcArgText(h)}」${disc.length ? `（判别证据 ${disc.join('/')}）` : ''}`);
    });
  if (!steps.length) {
    const evs =
      Array.isArray(arg.evidence) && arg.evidence.length
        ? arg.evidence
        : tcEvidenceList(item.disposition_evidence);
    evs.slice(0, 3).forEach((e, i) => {
      const t = tcArgText(e);
      if (!t) return;
      const rec = plainObject(e);
      const eid = rec ? rec.id : undefined;
      steps.push(`证据 ${asStr(eid) || `E${i + 1}`}：${t}`);
    });
  }
  return steps.slice(0, 4);
}

/** 组装论证区块渲染数据；没有论证返回 null（调用方走旧版罗列）。 */
export function buildArgumentView(item: TcRec): TcArgumentView | null {
  const arg = tcArgumentOf(item);
  if (!arg) return null;

  const boxId = `tc-arg-details-${asStr(item.id)}`;
  const claim =
    String(arg.claim || '').trim() ||
    String(item.diagnosis_note || '')
      .split(/[。\n]/)[0]
      .slice(0, 160)
      .trim();
  const mode = TC_REASONING_LABELS[asStr(arg.reasoning_mode)] || '';
  const steps: TcArgStep[] = tcArgDerivationSteps(arg, item).map((text, i) => ({
    no: i + 1,
    text,
  }));

  const cov = plainObject(arg.coverage) || {};
  const hypothesesRaw = stringList(arg.hypotheses);
  const assumptions =
    stringList(cov.assumptions).length +
    hypothesesRaw.filter((h) => {
      const rec = plainObject(h);
      return !!rec && rec.status === 'unverified';
    }).length;
  const gaps = stringList(cov.gaps).length;
  const rebuttals = stringList(arg.rebuttals).length;
  const warrants = stringList(arg.warrants).length;
  const evidence = (
    Array.isArray(arg.evidence) && arg.evidence.length
      ? arg.evidence
      : tcEvidenceList(item.disposition_evidence)
  ).length;
  const q = plainObject(arg.qualifier);
  const level = (q && q.level) || item.disposition_confidence || '';

  const chips: TcArgChip[] = [];
  if (warrants) chips.push({ text: `理论 ${warrants}`, color: 'var(--p)', mix: 14 });
  if (evidence) chips.push({ text: `证据 ${evidence}`, color: 'var(--c)', mix: 14 });
  if (assumptions) chips.push({ text: `假设 ${assumptions}`, color: 'var(--b)', mix: 14 });
  if (gaps) chips.push({ text: `缺口 ${gaps}`, color: 'var(--y)', mix: 14 });
  if (rebuttals) chips.push({ text: `反证 ${rebuttals}`, color: 'var(--r)', mix: 14 });
  if (level) {
    const levelText = asStr(level);
    const short = (TC_CONFIDENCE_LABELS[levelText] || levelText).replace('可信', '');
    chips.push({ text: `可信度 ${short}`, color: 'var(--t2)', mix: 14 });
  }

  const warrantViews = tcArgWarrants(arg);
  const evidenceViews = tcArgEvidenceViews(arg, item);
  const hypothesisViews = tcArgHypothesisViews(arg);
  const boundary = tcArgBoundary(arg, item);
  const diagnosisNote = String(item.diagnosis_note || '');

  const hasDetails =
    warrantViews.length > 0 ||
    evidenceViews.length > 0 ||
    hypothesisViews.length > 0 ||
    boundary.blocks.length > 0 ||
    !!item.diagnosis_note;

  return {
    boxId,
    hasClaim: Boolean(claim),
    claim,
    mode,
    steps,
    chips,
    warrants: warrantViews,
    evidence: evidenceViews,
    hypotheses: hypothesisViews,
    boundaryBlocks: boundary.blocks,
    boundaryQualifier: boundary.qualifier,
    diagnosisNote,
    hasDetails,
  };
}

/* ------------------------------ 原始字段模型 ------------------------------ */

export interface TcRawField {
  label: string;
  value: unknown;
}

export interface TcExperienceView {
  hasDesc: boolean;
  hasConclusion: boolean;
  hasBasis: boolean;
  desc: string;
  conclusion: string;
  basis: string;
  copyText: string;
}

export interface TcLogExcerpts {
  head: string;
  tail: string;
  errorLines: string;
}

/** 旧页 `getRawFields`：按来源提取原始字段（保持旧字段顺序、标签与空值过滤口径）。 */
export function getRawFields(src: string, raw: TcRec, item: TcRec): TcRawField[] {
  const fields: TcRawField[] = [];
  const add = (label: string, value: unknown): void => {
    if (value === null || value === undefined || value === '') return;
    if (Array.isArray(value) && value.length === 0) return;
    fields.push({ label, value });
  };

  add('UUID', raw.uuid);
  add('发生次数', raw.occurrence_count);
  add(
    '影响对象',
    Array.isArray(raw.affected_targets) ? raw.affected_targets.join(', ') : undefined,
  );
  const tr = asRec(raw.time_range);
  if (raw.time_range) {
    const t = (v: unknown): unknown => {
      if (!v) return null;
      if (typeof v === 'string' && v.length > 11) return v;
      return new Date(Number(v) * 1000).toLocaleString('zh-CN');
    };
    add('首次发生', t(tr.first));
    add('最近发生', t(tr.last));
  }
  add('状态', raw.status_text);
  add('错误码', raw.error_code);
  add(
    '描述列表',
    Array.isArray(raw.all_descriptions) ? raw.all_descriptions.join('\n') : undefined,
  );

  const innerRaw = asRec(raw.raw_log || raw.raw_alert || raw.raw_check || raw);

  if (src === '操作日志') {
    const lr = asRec(raw.raw_log || innerRaw);
    const statusMap: Record<string, string> = { 0: '未知', 1: '进行中', 2: '已完成', 3: '失败' };
    add('主机', lr.host || lr.hostname || raw.host);
    add('操作用户', lr.user || raw.user);
    add('对象类型', lr.object_type || raw.object_type);
    add('虚拟机ID', lr.vm || raw.vm);
    add('对象名称', lr.object_name || raw.object_name);
    add(
      '操作类型',
      lr.type || lr.otype || lr.action || raw.otype || raw.action || raw.api_type,
    );
    add(
      '状态',
      lr.status !== undefined
        ? statusMap[String(lr.status)] ?? lr.status
        : raw.status_text || null,
    );
    add('风险等级', lr.risk_level || raw.risk_level);
    add('错误码', lr.errcode_tracing || raw.errcode_tracing || raw.error_code);
    add(
      '执行时间',
      lr.start
        ? new Date(Number(lr.start) * 1000).toLocaleString('zh-CN')
        : tr.first || null,
    );
    add(
      '结束时间',
      lr.end ? new Date(Number(lr.end) * 1000).toLocaleString('zh-CN') : tr.last || null,
    );
    add('PID', lr.pid || raw.pid);
    add('日志ID', lr.log_id || raw.log_id);
    add('请求ID', lr.request_id || raw.request_id);
    add('主机ID', lr.hostid || raw.hostid);
    add('目标主机', lr.dest_host || raw.dest_host);
  } else if (src === '前台告警') {
    const al = asRec(raw.raw_alert || innerRaw);
    const statusMap: Record<string, string> = { 1: '进行中', 2: '已完成', 3: '失败' };
    add('主机', al.hostname || raw.hostname);
    add('对象类型', al.object_type || raw.object_type);
    add(
      '紧急程度',
      al.urgent_type === '1'
        ? '紧急'
        : al.urgent_type === '2'
          ? '重要'
          : al.urgent_type || null,
    );
    add(
      '状态',
      al.status !== undefined
        ? statusMap[String(al.status)] ?? al.status
        : raw.status_text || null,
    );
    add(
      '发生时间',
      al.start ? new Date(Number(al.start) * 1000).toLocaleString('zh-CN') : tr.first || null,
    );
    add(
      '结束时间',
      al.end ? new Date(Number(al.end) * 1000).toLocaleString('zh-CN') : tr.last || null,
    );
    if (raw.analysis) {
      const a = asRec(raw.analysis);
      add('分析-已知', a.is_known !== undefined ? (a.is_known ? '是' : '否') : null);
      add('分析-严重程度', a.severity);
      add('分析-建议动作', a.suggested_action);
      add('分析-备注', Array.isArray(a.notes) && a.notes.length ? a.notes.join('\n') : null);
    }
  } else if (src === '专项检查') {
    const ck = asRec(raw.raw_check || innerRaw);
    const joinOrValue = (v: unknown): unknown =>
      Array.isArray(v) ? v.join(', ') : v;
    add('序号', ck['序号']);
    add(
      '检查时间',
      ck.check_time ? tcFormatDateTime(ck.check_time) : tr.first || null,
    );
    add('检查结果', ck.all_passed ? '✅ 全部通过' : raw.status_text || '❌ 有失败');
    add('检查命令', ck['执行指令'] || ck.check_command);
    add('工具依赖', joinOrValue(ck['工具依赖']));
    add('测试类型', joinOrValue(ck['测试类型']));
    add('环境类型', joinOrValue(ck['环境类型']));
    add(
      '通过条件',
      typeof ck['通过条件'] === 'object'
        ? JSON.stringify(ck['通过条件'])
        : ck['通过条件'],
    );
  } else if (src === '测试日志') {
    const sm = asRec(raw.summary);
    const smRange = asRec(sm.time_range);
    add('日志文件', raw.log_path);
    add('文件大小', sm.file_size ? `${String(sm.file_size)} B` : null);
    add('行数', sm.line_count);
    add(
      '开始时间',
      smRange.head ? `${String(smRange.head).substring(0, 40)}...` : null,
    );
    add(
      '结束时间',
      smRange.tail ? `${String(smRange.tail).substring(0, 40)}...` : null,
    );
    add('二进制结果', raw.binary_result);
    add(
      '需关注',
      raw.needs_attention !== undefined ? (raw.needs_attention ? '是' : '否') : null,
    );
    add(
      '结束标记',
      raw.end_marker_found !== undefined ? (raw.end_marker_found ? '有' : '无') : null,
    );
    if (raw.error_analysis) {
      const ea = asRec(raw.error_analysis);
      add('错误数量', ea.error_count);
      add(
        '错误上下文',
        Array.isArray(ea.error_context_lines)
          ? ea.error_context_lines.slice(0, 3).join('\n')
          : undefined,
      );
    }
  }

  const matchResult = item.match_result || raw.match_result;
  if (matchResult) {
    const mr = asRec(matchResult);
    add(
      '匹配度',
      mr.match_percent != null ? `${String(mr.match_percent)}%` : null,
    );
    add('经验ID', mr.experience_id);
    add('经验描述', mr['经验描述']);
    add('经验依据', mr['经验依据']);
    add('结论描述', mr['结论描述']);
    add('结论类型', mr['结论类型']);
    add('已匹配', mr.matched !== undefined ? (mr.matched ? '是' : '否') : null);
    add('判定', item.verdict || raw.verdict || '');
  }

  return fields;
}

/** 原始字段值转展示文本（对象/数组走 JSON 序列化）。 */
export function rawFieldValueText(value: unknown): string {
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** 经验信息区数据；没有任何经验信息时返回 null。 */
export function buildExperienceInfo(item: TcRec, raw: TcRec): TcExperienceView | null {
  const mrData = asRec(item.match_result || raw.match_result);
  const hasExpDesc = Boolean(item.experience_desc || mrData['经验描述']);
  const hasExpBasis = Boolean(item.experience_basis || mrData['经验依据']);
  const hasExpConclusion = Boolean(mrData['结论描述']);
  if (!hasExpDesc && !hasExpBasis && !hasExpConclusion) return null;
  const desc = asStr(item.experience_desc || mrData['经验描述']) || '-';
  const basis = asStr(item.experience_basis || mrData['经验依据']);
  const conclusion = asStr(mrData['结论描述']);
  const copyText = `【经验描述】${desc}${
    conclusion ? `\n【经验结论】${conclusion}` : ''
  }${basis ? `\n【经验依据】${basis}` : ''}`;
  return {
    hasDesc: hasExpDesc,
    hasConclusion: hasExpConclusion,
    hasBasis: hasExpBasis,
    desc,
    conclusion,
    basis,
    copyText,
  };
}

/** 原始 JSON 复制文本：优先原始 raw_data 字符串。 */
export function rawJsonCopyText(item: TcRec, raw: TcRec): string {
  return typeof item.raw_data === 'string' ? item.raw_data : JSON.stringify(raw, null, 2);
}

/** 测试日志开头/结尾/错误上下文摘录。 */
export function buildLogExcerpts(raw: TcRec): TcLogExcerpts {
  if (!raw.summary) return { head: '', tail: '', errorLines: '' };
  const sm = asRec(raw.summary);
  const smRange = asRec(sm.time_range);
  const head = smRange.head ? String(smRange.head) : '';
  const tail = smRange.tail ? String(smRange.tail) : '';
  const ea = asRec(raw.error_analysis);
  const lines = Array.isArray(ea.error_context_lines) ? ea.error_context_lines : [];
  const errorLines = lines.length > 0 ? lines.slice(0, 10).join('\n') : '';
  return { head, tail, errorLines };
}
