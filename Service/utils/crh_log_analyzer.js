// CRH 用例日志获取 + 解析
// 参考 docs/specs/2026-07-26-ai-failure-analysis-design.md
//
// 职责：
// 1. getCaseLog：调 CRH 拿指定 case_id 的日志（先 group/cases 反查 case_report_id，再 case/log 拿日志）
// 2. parseLastStep：从日志里提取最后一个 CASE_STEP 行（file:line + desc）
// 3. parseTraceback：从日志里提取异常首行 + 最后一个堆栈帧
// 4. parseCaseMethod：从 case_id 反推测试方法名（前缀 test_）

const { crhRequest } = require('./crh');
const { createLogger } = require('./logger');
const log = createLogger('crh_log_analyzer');

const CRH_HOST = 'https://crh.sangfor.com';

/**
 * 从 build_urls 字段提取 build_id
 * build_urls 可能是 JSON 数组字符串、单个 url 字符串、空字符串
 */
function extractBuildId(buildUrls) {
  if (!buildUrls) return null;
  let urlStr = buildUrls;
  try {
    const parsed = JSON.parse(buildUrls);
    if (Array.isArray(parsed)) {
      urlStr = parsed[0] || '';
    } else if (typeof parsed === 'string') {
      urlStr = parsed;
    } else {
      urlStr = String(parsed);
    }
  } catch (e) {
    // 非 JSON，直接当 url 字符串处理
    urlStr = String(buildUrls);
  }
  const m = String(urlStr).match(/[?&]id=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * 调 CRH 拿 case 日志
 * @param {string} buildUrls - case_failure.build_urls 字段
 * @param {string} caseId - case_failure.case_id 字段
 * @returns {Promise<{logContent: string, caseMeta: Object}>}
 */
async function getCaseLog(buildUrls, caseId) {
  const buildId = extractBuildId(buildUrls);
  if (!buildId || !caseId) {
    throw new Error('Missing build_id or case_id');
  }

  // 1. 反查 case 在 build 里的元信息（拿 case_report_id）
  const groupRes = await crhRequest(CRH_HOST, {
    path: '/kong/build_man/v1/task/group/cases',
    method: 'POST',
    body: {
      object_id: buildId,
      case_base_info: { id_list: [], layer_list: [], level_list: [], tag: [], x_feature: [] },
      type: 'features'
    }
  });
  if (groupRes.status !== 200 || groupRes.data?.code !== 200) {
    throw new Error(`get_task_group_cases failed: status=${groupRes.status}`);
  }
  const caseList = groupRes.data.data || [];
  const matched = caseList.find(c => c.case_id === caseId || c.id === caseId);
  if (!matched) {
    throw new Error(`case_id ${caseId} not found in build ${buildId}`);
  }

  // 2. 拿日志
  const caseReportId = matched.case_report_id || matched.case_uuid || matched.id;
  const realCaseId = matched.case_id || matched.id;
  const logRes = await crhRequest(CRH_HOST, {
    path: `/kong/spy_man/data/case/log?build_id=${encodeURIComponent(buildId)}&case_id=${encodeURIComponent(realCaseId)}&case_uuid=${encodeURIComponent(caseReportId)}`
  });
  if (logRes.status !== 200 || logRes.data?.code !== 200) {
    throw new Error(`get_case_log failed: status=${logRes.status}`);
  }
  const logContent = logRes.data.data || '';
  log.info(`[crh_log_analyzer] got log build_id=${buildId} case_id=${caseId} length=${logContent.length}`);
  return { logContent, caseMeta: matched };
}

/**
 * 从日志提取最后一个 CASE_STEP 行
 * 格式：CASE_STEP <file>:<line> <desc>
 * @returns {{file, line, step_desc} | null}
 */
function parseLastStep(logContent) {
  if (!logContent) return null;
  const re = /CASE_STEP\s+(\S+\.py):(\d+)\s*([^\n]*)/g;
  const matches = [...logContent.matchAll(re)];
  if (matches.length === 0) return null;
  const m = matches[matches.length - 1];
  return {
    file: m[1],
    line: parseInt(m[2], 10),
    step_desc: (m[3] || '').trim()
  };
}

/**
 * 从日志提取异常首行 + 最后一个堆栈帧
 * @returns {{error_type, error_msg, file, line, func} | null}
 */
function parseTraceback(logContent) {
  if (!logContent) return null;
  const errMatch = logContent.match(/^(\w*(?:Error|Exception)):\s*(.+)$/m);
  if (!errMatch) return null;
  const frameRe = /File\s+"([^"]+)",\s+line\s+(\d+),\s+in\s+(\w+)/g;
  const frameMatches = [...logContent.matchAll(frameRe)];
  const lastFrame = frameMatches.length > 0 ? frameMatches[frameMatches.length - 1] : null;
  return {
    error_type: errMatch[1],
    error_msg: errMatch[2],
    file: lastFrame ? lastFrame[1] : null,
    line: lastFrame ? parseInt(lastFrame[2], 10) : null,
    func: lastFrame ? lastFrame[3] : null
  };
}

/**
 * 从 case_id 反推测试方法名（前缀 test_）
 * @param {string} caseId
 * @returns {string|null}
 */
function parseCaseMethod(caseId) {
  if (!caseId) return null;
  return `test_${caseId}`;
}

module.exports = { getCaseLog, parseLastStep, parseTraceback, parseCaseMethod, extractBuildId };
