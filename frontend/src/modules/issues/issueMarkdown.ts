/**
 * 问题描述 Markdown 渲染。
 * 复用 AI 运行时会话的轻量 Markdown 渲染（先 HTML 转义再替换，避免 XSS），
 * 输出 HTML 字符串，由组件通过 innerHTML / v-html 渲染。
 */
import { runtimeMarkdown } from '../ai-assistant/aiAssistantModel';

export function renderIssueMarkdown(text: string | null | undefined): string {
  const value = typeof text === 'string' ? text : '';
  return value.trim() ? runtimeMarkdown(value) : '';
}
