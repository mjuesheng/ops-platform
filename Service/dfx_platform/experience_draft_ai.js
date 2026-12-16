/**
 * experience_draft_ai.js —— 平台侧用「用户运行时 AI」生成经验草案（experience-draft.v2）
 *
 * 链路：读 anomaly + 发起人 → 组 prompt → 调用户运行时 AI（复用 shenma.js token +
 * ai_session.proxyToDevice 设备 cloud proxy）→ 提取 JSON → 校验 v2 → 写 ops_ai_action.result_json。
 * 失败写动作 failed + error_code，草案 failed（不静默）。
 *
 * worker 零改动：claimResponse 会把 result_json.draft_content 并入 claim.input.draft_content。
 */

const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const log = logger.createLogger('experience_draft_ai');
const { loadShenmaConfig } = require('../../config');
const shenma = require('./shenma');
const { proxyToDevice } = require('./ai_session');
const { recordSession } = require('./ai-product-scope');
const { validateDraftV2 } = require('./draft_v2_validate');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** 经验草案会话的固定名称（从「DFX环境运维经验库」页面触发的经验修改都用它） */
const EXPERIENCE_SESSION_TITLE = '运维经验修改';

/** 安全 JSON.parse */
function safeJson(s, dflt) {
  if (s == null) return dflt;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (_) { return dflt; }
}

/** 读取 system prompt（缓存） */
let _promptCache = null;
function loadSystemPrompt() {
  if (_promptCache) return _promptCache;
  const cfg = loadShenmaConfig();
  const file = path.isAbsolute(cfg.ai_prompt_file)
    ? cfg.ai_prompt_file
    : path.join(REPO_ROOT, cfg.ai_prompt_file);
  try {
    _promptCache = fs.readFileSync(file, 'utf8');
  } catch (err) {
    log.warn(`读取 prompt 文件失败(${file}): ${err.message}，使用内置兜底`);
    _promptCache = '把给定异常转换为 experience-draft.v2 JSON，只输出 JSON 对象。';
  }
  return _promptCache;
}

const CRED_RE = /password|passwd|token|secret|credential|api[_-]?key/i;

/** 递归剔除凭据键名 */
function stripCredentials(obj) {
  if (Array.isArray(obj)) return obj.map(stripCredentials);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (CRED_RE.test(k)) continue;
      out[k] = stripCredentials(v);
    }
    return out;
  }
  return obj;
}

/**
 * 由 anomaly 组装 user prompt
 * @param {object} anomaly
 * @returns {string}
 */
function buildAnomalyPrompt(anomaly) {
  const cfg = loadShenmaConfig();
  const raw = stripCredentials(safeJson(anomaly.raw_data, {}));
  const pick = ['error_msg', 'check_output', 'error_code', 'test_suite_type', 'check_type', 'core_pattern', 'in_test_period'];
  const extracted = {};
  for (const k of pick) if (raw[k] !== undefined) extracted[k] = raw[k];

  let rawStr = JSON.stringify(raw, null, 0);
  if (rawStr.length > cfg.ai_max_context_chars) {
    rawStr = rawStr.slice(0, cfg.ai_max_context_chars) + '...(已截断)';
  }

  const lines = [
    '请把以下异常转换为一条 experience-draft.v2 经验草案，只输出 JSON。',
    '',
    `anomaly_id: ${anomaly.id}`,
    `type: ${anomaly.type || ''}`,
    `description: ${anomaly.description || ''}`,
    `verdict: ${anomaly.verdict || ''} (${anomaly.verdict_label || ''})`,
    `is_actionable: ${anomaly.is_actionable}`,
    '',
    '关键字段:',
    JSON.stringify(extracted, null, 1),
    '',
    'raw_data(已脱敏/截断):',
    rawStr
  ];
  return lines.join('\n');
}

/**
 * 从模型文本中提取 JSON 对象
 * @returns {{ok:true, value:object}|{ok:false, error:string}}
 */
function extractJsonFromText(text) {
  if (!text || typeof text !== 'string') return { ok: false, error: 'AI_JSON_PARSE_FAILED' };
  let s = text.trim();
  // 1. 剥 ```json ... ``` 围栏
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  // 2. 整体 parse
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v };
  } catch (_) { /* fallthrough */ }
  // 3. 括号配对截取首个 { ... }
  const start = s.indexOf('{');
  if (start >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(s.slice(start, i + 1));
            if (v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v };
          } catch (_) { /* continue scanning */ }
          break;
        }
      }
    }
  }
  return { ok: false, error: 'AI_JSON_PARSE_FAILED' };
}

/** 从设备消息列表中提取最后一条 assistant 文本 */
function extractLastAssistantText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const role = (m.info && m.info.role) || m.role || m.type;
    if (role && role !== 'assistant') continue;
    let text = '';
    if (Array.isArray(m.parts)) {
      text = m.parts.filter(p => !p.type || p.type === 'text').map(p => p.text || '').filter(Boolean).join('\n');
    } else {
      text = m.content || m.text || '';
    }
    if (text) return text;
  }
  return '';
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * 调用户运行时 AI 生成草案
 * @param {number} employeeId
 * @param {object} anomaly
 * @returns {Promise<{ok:true,draft:object,warnings:string[]}|{ok:false,error:string,detail?:string}>}
 */
async function generateDraftViaAI(dbPool, employeeId, anomaly, product) {
  const cfg = loadShenmaConfig();
  let vt;
  try {
    vt = await shenma.getValidToken(dbPool, employeeId);
  } catch (err) {
    return { ok: false, error: 'AI_RUNTIME_UNBOUND', detail: err.message };
  }
  if (!vt || !vt.token) return { ok: false, error: 'AI_RUNTIME_UNBOUND' };

  // daemon 与目录都来自"预置工作区在我的执行机上的绑定"，token 同一行
  const wa = require('./workspace_agent');
  const builtin = await wa.getBuiltinTemplate();
  const mine = builtin ? await wa.getMyRuntime(Number(builtin.id), String(employeeId)) : null;
  if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
    return { ok: false, error: 'AI_RUNTIME_UNBOUND' };
  }
  vt = { token: vt.token, baseUrl: vt.baseUrl, daemonId: mine.daemon_id, row: mine };

  const base = vt.baseUrl;
  const token = vt.token;
  const directory = (vt.row && vt.row.workspace_path) || undefined;

  // 1. 建会话
  let cid;
  try {
    const r = await proxyToDevice(vt.daemonId, '/api/v1/conversations', {
      method: 'POST', token, base_url: base, body: { directory }
    });
    if ((r.status !== 200 && r.status !== 201) || !r.json || !r.json.id) {
      return { ok: false, error: 'AI_SESSION_CREATE_FAILED', detail: JSON.stringify(r.json || r.text).slice(0, 300) };
    }
    cid = r.json.id;
    await recordSession(dbPool, employeeId, 'device:' + vt.daemonId, cid, product);
    // 经验草案的会话固定叫「运维经验修改」，一眼能和巡检会话区分开。
    // 设备建会话时不认 title（实测被忽略），只能建完 PATCH；改名失败不影响草案生成。
    try {
      const t = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(cid)}`, {
        method: 'PATCH', token, base_url: base, body: { title: EXPERIENCE_SESSION_TITLE }
      });
      if (t.status !== 200) log.warn(`[AI草案] 会话 ${cid} 改名失败 HTTP ${t.status}`);
    } catch (e) {
      log.warn(`[AI草案] 会话 ${cid} 改名异常: ${e.message}`);
    }
  } catch (err) {
    return { ok: false, error: 'AI_SESSION_CREATE_FAILED', detail: err.message };
  }
  log.info(`[AI草案] 建会话 cid=${cid} employee=${employeeId} device=${vt.daemonId}`);

  // 2. 组装 prompt 并发送
  const systemPrompt = loadSystemPrompt();
  const userPrompt = buildAnomalyPrompt(anomaly);
  const fullPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}`;
  try {
    const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(cid)}/prompt/async`, {
      method: 'POST', token, base_url: base,
      body: { parts: [{ type: 'text', text: fullPrompt }], agent: cfg.ai_agent }
    });
    if (!(r.status === 200 || r.status === 202)) {
      return { ok: false, error: 'AI_PROMPT_REJECTED', detail: JSON.stringify(r.json || r.text).slice(0, 300) };
    }
  } catch (err) {
    return { ok: false, error: 'AI_PROMPT_REJECTED', detail: err.message };
  }

  // 3. 轮询消息直到可解析出合法 JSON 或超时
  const startedAt = Date.now();
  for (let i = 0; i < cfg.ai_poll_max_attempts; i++) {
    if (Date.now() - startedAt > cfg.ai_prompt_timeout_ms) break;
    await sleep(cfg.ai_poll_interval_ms);
    let messages = [];
    try {
      const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(cid)}/messages`, {
        token, base_url: base
      });
      messages = Array.isArray(r.json) ? r.json : (r.json && (r.json.messages || r.json.data)) || [];
    } catch (_) { continue; }
    const text = extractLastAssistantText(messages);
    if (!text) continue;
    const parsed = extractJsonFromText(text);
    if (!parsed.ok) continue;
    const v = validateDraftV2(parsed.value);
    if (!v.ok) {
      return { ok: false, error: 'AI_DRAFT_INVALID', detail: v.errors.join('; ').slice(0, 500) };
    }
    return { ok: true, draft: parsed.value, warnings: v.warnings, sessionId: cid };
  }
  return { ok: false, error: 'AI_TIMEOUT', detail: `超过 ${cfg.ai_prompt_timeout_ms}ms 未获得合法草案 (cid=${cid})` };
}

/**
 * 编排：读 anomaly + 动作 → 调 AI → 写 result_json 或标 failed
 * @param {object} dbPool
 * @param {number} anomalyId
 * @param {number} actionId
 */
async function runGenerateDraft(dbPool, anomalyId, actionId, product) {
  try {
    const [aRows] = await dbPool.query('SELECT * FROM testclaw_anomalies WHERE id = ? LIMIT 1', [anomalyId]);
    const anomaly = aRows && aRows[0];
    if (!anomaly) {
      await markFailed(dbPool, actionId, anomalyId, 'AI_ANOMALY_NOT_FOUND', '异常不存在');
      return;
    }
    const [actRows] = await dbPool.query('SELECT requested_by FROM ops_ai_action WHERE id = ? LIMIT 1', [actionId]);
    const employeeId = actRows && actRows[0] && actRows[0].requested_by;
    if (!employeeId) {
      await markFailed(dbPool, actionId, anomalyId, 'AI_RUNTIME_UNBOUND', '动作缺少发起人');
      return;
    }

    const result = await generateDraftViaAI(dbPool, employeeId, anomaly, product);
    if (!result.ok) {
      log.warn(`[AI草案] 生成失败 anomaly=${anomalyId} action=${actionId} ${result.error} ${result.detail || ''}`);
      await markFailed(dbPool, actionId, anomalyId, result.error, result.detail);
      return;
    }

    // 写 result_json（供 claimResponse 注入 input.draft_content）
    await dbPool.query(
      'UPDATE ops_ai_action SET result_json = ?, updated_at = NOW() WHERE id = ?',
      [JSON.stringify({
        draft_content: result.draft,
        verification_required: result.draft.verification_required === true,
        warnings: result.warnings || [],
        session_id: result.sessionId || null
      }), actionId]
    );
    log.info(`[AI草案] 生成成功 anomaly=${anomalyId} action=${actionId} kind=${result.draft.experience_kind} session=${result.sessionId}`);
  } catch (err) {
    log.error(`[AI草案] runGenerateDraft 异常 anomaly=${anomalyId}: ${err.message}`);
    await markFailed(dbPool, actionId, anomalyId, 'AI_REQUEST_FAILED', err.message);
  }
}

/** 失败：动作 failed + 草案 failed */
async function markFailed(dbPool, actionId, anomalyId, code, detail) {
  try {
    await dbPool.query(
      'UPDATE ops_ai_action SET status = ?, error_code = ?, error_message = ?, updated_at = NOW() WHERE id = ?',
      ['failed', code, detail ? String(detail).slice(0, 500) : null, actionId]
    );
  } catch (err) {
    log.warn(`[AI草案] 标记动作失败出错: ${err.message}`);
  }
  if (anomalyId) {
    try {
      await dbPool.query(
        'UPDATE anomaly_experience_draft SET status = ?, last_error_code = ?, last_error_message = ?, updated_at = NOW() WHERE anomaly_id = ? AND status = ?',
        ['failed', code, detail ? String(detail).slice(0, 500) : null, anomalyId, 'generating']
      );
    } catch (err) {
      log.warn(`[AI草案] 标记草案失败出错: ${err.message}`);
    }
  }
}

module.exports = {
  runGenerateDraft,
  generateDraftViaAI,
  buildAnomalyPrompt,
  extractJsonFromText,
  extractLastAssistantText,
  stripCredentials,
  loadSystemPrompt
};
