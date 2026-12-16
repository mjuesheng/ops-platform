// LLM 调用客户端 — 失败根因分析
// 参考 docs/specs/2026-07-26-ai-failure-analysis-design.md
//
// 职责：
// 1. analyzeRootCause：调 OpenClaw LLM 输出结构化根因（suspected_root_cause + fix_status）
// 2. LLM 不可用或返回非 JSON 时走规则回退（基于 commit diff 关键字）

const { createLogger } = require('./logger');
const log = createLogger('llm_client');

function buildPrompt({ failureReason, logTail, commitDiff }) {
  return `你是一个测试失败根因分析助手。基于以下信息判断失败根因和修复状态。

【失败原因】
${failureReason}

【用例日志末尾 2000 字】
${logTail || ''}

【git 修复 commit diff】（如有）
${commitDiff || '（未找到修复 commit）'}

请输出严格的 JSON（不要其他文字）：
{
  "suspected_root_cause": "一句话描述根因",
  "fix_status": "fixed" | "unfixed" | "unknown",
  "fix_commit_confidence": "high" | "medium" | "low"
}`;
}

function ruleBasedFallback({ failureReason, commitDiff }) {
  if (!commitDiff) {
    return {
      suspected_root_cause: '未找到修复 commit，无法判断根因',
      fix_status: 'unknown',
      fix_commit_confidence: 'low'
    };
  }
  const fixKeywords = ['isinstance', 'try:', 'except', 'fix', '修复', 'fixme'];
  const isFix = fixKeywords.some(k => commitDiff.toLowerCase().includes(k.toLowerCase()));
  return {
    suspected_root_cause: `基于规则匹配：${isFix ? '已修复（diff 含修复关键字）' : '未知（diff 不含修复关键字）'}`,
    fix_status: isFix ? 'fixed' : 'unknown',
    fix_commit_confidence: 'low'
  };
}

function extractJson(text) {
  if (!text) return null;
  // 优先匹配 ```json ... ``` 代码块
  const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (codeBlock) {
    try { return JSON.parse(codeBlock[1]); } catch (e) { /* fall through */ }
  }
  // 退化匹配首个 {...} 块
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch (e) { /* fall through */ }
  }
  return null;
}

async function analyzeRootCause({ failureReason, logTail, commitDiff }) {
  const prompt = buildPrompt({ failureReason, logTail, commitDiff });

  let openclaw;
  try {
    openclaw = require('../export_service/openclaw');
  } catch (e) {
    log.warn(`[llm_client] openclaw 模块加载失败: ${e.message}，走规则回退`);
    return ruleBasedFallback({ failureReason, commitDiff });
  }

  const cfg = openclaw.getConfig();
  const baseUrl = cfg?.openclaw?.base_url;
  const hookToken = cfg?.openclaw?.hook_token;
  if (!baseUrl || !hookToken) {
    log.info('[llm_client] OpenClaw 未配置，走规则回退');
    return ruleBasedFallback({ failureReason, commitDiff });
  }

  try {
    const result = await openclaw.chat({
      message: prompt,
      stream: false,
      baseUrl,
      hookToken
    });
    const content = result?.content || '';
    const parsed = extractJson(content);
    if (parsed && parsed.suspected_root_cause && ['fixed', 'unfixed', 'unknown'].includes(parsed.fix_status)) {
      return {
        suspected_root_cause: parsed.suspected_root_cause,
        fix_status: parsed.fix_status,
        fix_commit_confidence: parsed.fix_commit_confidence || 'medium',
        llm_raw_response: content
      };
    }
    log.warn('[llm_client] LLM 返回非 JSON，走规则回退');
    return ruleBasedFallback({ failureReason, commitDiff });
  } catch (e) {
    log.warn(`[llm_client] LLM 调用失败: ${e.message}，走规则回退`);
    return ruleBasedFallback({ failureReason, commitDiff });
  }
}

module.exports = { analyzeRootCause, buildPrompt, ruleBasedFallback, extractJson };
