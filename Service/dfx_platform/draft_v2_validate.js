/**
 * draft_v2_validate.js — experience-draft.v2 校验器（平台侧）
 *
 * 忠实移植技能侧 common/experience_core/validate.py，保持白名单同源，
 * 用于校验 AI 产出的草案，避免把非法内容交给 worker。
 *
 * 纯函数 `validateDraftV2(draft) -> { ok, errors, warnings }`，无 db/router 依赖。
 */

// 与契约同步（与技能侧 validate.py 一致）
const MATCH_FIELDS = new Set([
  'status', 'pod', 'error_analysis.error_context_lines', 'error_msg',
  'test_suite_type', 'error_code', 'type', 'description', 'check_type',
  'check_output', 'core_pattern', 'in_test_period'
]);
const OPERATORS = new Set(['equals', 'contains']);
const VERDICTS = new Set(['not_bug', 'known_bug', 'bug', 'pending', 'manual_processing']);
const KINDS = new Set(['simple', 'complex', 'temporary']);
const OPS_ITEMS = new Set(['alert', 'log', 'oplog', 'special']);

// skill 结论 → 平台展示值
const VERDICT_DISPLAY = {
  not_bug: 'known_non_bug',
  known_bug: 'known_bug',
  bug: 'suspected_bug',
  pending: 'pending',
  manual_processing: 'manual_processing'
};

const CRED_RE = /password|passwd|token|secret|credential|api[_-]?key/i;
const EXEC_RE = /\b(eval|exec)\s*\(|__import__|subprocess|os\.system/i;

/** 深度遍历 (path, key, value) */
function* walk(obj, path = '$') {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      yield [`${path}.${k}`, k, v];
      yield* walk(v, `${path}.${k}`);
    }
  } else if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      yield [`${path}[${i}]`, null, obj[i]];
      yield* walk(obj[i], `${path}[${i}]`);
    }
  }
}

/** 粗判 ISO-8601 是否含时区（Z 或 ±HH:MM） */
function hasTz(s) {
  if (typeof s !== 'string') return false;
  if (s.endsWith('Z')) return true;
  return /[+-]\d{2}:?\d{2}$/.test(s);
}

/**
 * 校验 experience-draft.v2
 * @param {object} draft
 * @returns {{ok:boolean, errors:string[], warnings:string[]}}
 */
function validateDraftV2(draft) {
  const errors = [];
  const warnings = [];

  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return { ok: false, errors: ['草案不是 JSON 对象'], warnings: [] };
  }

  if (draft.schema_version !== 'experience-draft.v2') {
    errors.push(`schema_version 必须为 experience-draft.v2，实际 ${JSON.stringify(draft.schema_version)}`);
  }

  const kind = draft.experience_kind;
  if (!KINDS.has(kind)) errors.push(`experience_kind 非法: ${JSON.stringify(kind)}`);

  const pv = draft.proposed_verdict;
  if (!VERDICTS.has(pv)) errors.push(`proposed_verdict 非法: ${JSON.stringify(pv)}`);

  // 匹配条件：白名单 + 操作符
  let conds = draft.match_conditions || [];
  if (!Array.isArray(conds)) { errors.push('match_conditions 必须是数组'); conds = []; }
  conds.forEach((c, i) => {
    if (!c || typeof c !== 'object') { errors.push(`match_conditions[${i}] 不是对象`); return; }
    if (!MATCH_FIELDS.has(c.field)) errors.push(`match_conditions[${i}].field 不在白名单: ${JSON.stringify(c.field)}`);
    if (!OPERATORS.has(c.operator)) errors.push(`match_conditions[${i}].operator 非法（仅 equals/contains）: ${JSON.stringify(c.operator)}`);
  });

  // 结论规则：v1 仅一条，verdict == proposed_verdict
  const rules = draft.conclusion_rules || [];
  if (!Array.isArray(rules)) {
    errors.push('conclusion_rules 必须是数组');
  } else {
    if (rules.length > 1) errors.push('conclusion_rules v1 仅允许一条');
    rules.forEach((r, i) => {
      if (r && typeof r === 'object') {
        if (!VERDICTS.has(r.verdict)) errors.push(`conclusion_rules[${i}].verdict 非法: ${JSON.stringify(r.verdict)}`);
        if (rules.length === 1 && r.verdict !== pv) {
          errors.push(`conclusion_rules[0].verdict(${JSON.stringify(r.verdict)}) 必须等于 proposed_verdict(${JSON.stringify(pv)})`);
        }
      }
    });
  }

  // scope：空数组 = 未知（不等于全部）
  const scope = draft.scope;
  if (scope && typeof scope === 'object' && !Array.isArray(scope)) {
    for (const [dim, vals] of Object.entries(scope)) {
      if (Array.isArray(vals) && vals.length === 0) {
        warnings.push(`scope.${dim} 为空 = 未知（不等于"全部"），须落 unconfirmed_items`);
      }
      if (Array.isArray(vals) && vals.includes('*')) {
        warnings.push(`scope.${dim} 含 "*"，须人工确认后方可采用`);
      }
    }
  } else if (scope !== undefined && scope !== null) {
    errors.push('scope 必须是对象');
  }

  // temporary 必须给到期时间（含时区）
  if (kind === 'temporary') {
    const exp = draft.expire_time;
    if (!exp) errors.push('temporary 经验必须提供 expire_time');
    else if (!hasTz(exp)) errors.push(`expire_time 必须含时区（如 +08:00）: ${JSON.stringify(exp)}`);
  }

  // 凭据 / 注入：整树扫描
  for (const [path, key, val] of walk(draft)) {
    if (key !== null && CRED_RE.test(String(key))) {
      errors.push(`${path} 命中凭据类键名，禁止进入草案: ${key}`);
    }
    if (typeof val === 'string' && CRED_RE.test(val) && val.includes('=')) {
      warnings.push(`${path} 值疑似含凭据，请确认已脱敏`);
    }
    if (typeof val === 'string' && EXEC_RE.test(val)) {
      errors.push(`${path} 命中可执行注入（eval/exec/import/subprocess）`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** skill 结论 → 平台展示值 */
function displayVerdict(v) {
  return VERDICT_DISPLAY[v];
}

module.exports = {
  validateDraftV2,
  displayVerdict,
  hasTz,
  MATCH_FIELDS,
  OPERATORS,
  VERDICTS,
  KINDS,
  OPS_ITEMS,
  VERDICT_DISPLAY
};
