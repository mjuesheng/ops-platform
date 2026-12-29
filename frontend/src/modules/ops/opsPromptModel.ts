/**
 * AI 巡检提示词模板弹窗纯逻辑（移植自 Web_UI/pages/ops.js:2229–2370）。
 *
 * 职责：tab 类型、环境标签文案等无副作用逻辑与常量；接口调用编排在 OpsPromptModal.vue。
 */
export type PromptTab = 'common' | 'env';

export const PROMPT_ENV_PLACEHOLDER = '留空使用公共模板';

/** 环境标签文案：有环境 IP 时显示「环境：<ip>」，否则留空（与旧源码一致）。 */
export function promptEnvLabel(envIp: string): string {
  return envIp ? `环境：${envIp}` : '';
}
