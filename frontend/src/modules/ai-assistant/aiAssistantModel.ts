/**
 * AI 助手页面纯逻辑与模型。
 *
 * 数据与口径：
 *  - 助手对话存浏览器 localStorage（键经 aiProductStorageKey 按当前产品隔离），回复走 /api/ai/chat SSE；
 *  - CSC-Codex 运行时会话存执行机，平台只做代理；会话按 parentID 挂父子结构；
 *  - 维护跳转参数（src=el|sc、thread、prompt、anomaly）只消费一次并清掉；
 *  - Markdown：助手对话复用 vendor/marked + 白名单清洗；运行时会话用内置轻量渲染（先转义再替换）。
 *
 * 迁移前实现见 Web_UI/pages/ai-assistant.js、Web_UI/pages/ai-chat.js（已退役），对外行为保持一致。
 */
import type {
  AiConfig,
  AiQuickAction,
  AiSessionMessage,
  AiSessionMessagePart,
  AiSessionMessageResponse,
  AiSessionRecord,
  AiSessionsResponse,
} from '../../api/aiAssistant';

export type AiTab = 'runtime' | 'assistant';

export interface AssistantMessage {
  role: 'user' | 'assistant';
  content: string;
  time: string;
}

export const DEFAULT_QUICK_ACTIONS: AiQuickAction[] = [
  { icon: '📊', label: '分析巡检日志', prompt: '帮我分析最近的巡检日志，找出异常问题' },
  { icon: '❌', label: '分析失败用例', prompt: '查看最近失败的测试用例，分析失败原因' },
  { icon: '🖥️', label: '环境状态汇总', prompt: '汇总当前环境状态，找出需要关注的环境' },
  { icon: '💡', label: '排查建议', prompt: '提供常见运维问题的排查建议' },
];

export const SSE_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const AICHAT_PAGE_SIZE = 10;
export const RT_SIDEBAR_W_KEY = 'rt.sidebarWidth';
export const RT_SIDEBAR_MIN = 200;
export const AICHAT_RECONNECT_DELAY_MS = 3000;
export const AICHAT_CODEX_POLL_MS = 3000;
export const AICHAT_CODEX_POLL_MAX = 20;
export const EXPERIENCE_SESSION_TITLE = '运维经验修改';
export const SPECIAL_CHECK_SESSION_TITLE = '专项检查修改';

// ==================== 基础工具 ====================

export function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 剔除 csc 启动时注入的 WebFetch 禁用提示（云上机器无法直连 api.anthropic.com，会当正文透传） */
export function stripCscNoise(text: string): string {
  if (!text) return text;
  return text.replace(
    /WebFetch\s+has\s+been\s+disabled\s+because\s+the\s+network\s+connectivity\s+check\s+failed\.?\s+WebFetch\s+will\s+not\s+be\s+available\s+this\s+session\.?/gi,
    '',
  );
}

/** 从 baseUrl 中提取项目标识（https://ide.sangfor.com/code-00000/proxy/18789 → 00000） */
export function userDisplayName(baseUrl: string): string {
  const match = (baseUrl || '').match(/\/code-([^/]+)\/proxy\//);
  return match ? match[1] : '';
}

/** localStorage 键按当前产品隔离 */
export function aiProductStorageKey(key: string): string {
  const product = window.PlatformProduct?.current();
  return product ? `${key}:product:${product}` : key;
}

export function readCookie(name: string): string | null {
  const value = document.cookie.split('; ').find((row) => row.startsWith(`${name}=`));
  return value ? decodeURIComponent(value.split('=')[1]) : null;
}

export interface OpenClawConfig {
  baseUrl?: string;
  hookToken?: string;
  defaultAgent?: string;
  default_agent?: string;
}

export function getOpenClawConfig(): OpenClawConfig | null {
  const raw = readCookie('openclaw_ai_config');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as OpenClawConfig;
  } catch {
    return null;
  }
}

export interface CscConfig {
  cloudIp?: string;
  password?: string;
  pluginPath?: string;
}

export function getCSCConfig(): CscConfig | null {
  const raw = readCookie('csc_ai_config');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CscConfig;
  } catch {
    return null;
  }
}

/** 默认 agent：后端配置查询值，配置未返回时退回平台内置助手 */
export function normalizeAiConfig(config: AiConfig | undefined): {
  agents: { id: string; name: string; description: string; backend: string | null }[];
  quickActions: AiQuickAction[];
  defaultAgent: string;
} {
  const agents = Object.entries(config?.agents || {}).map(([id, info]) => ({
    id,
    name: info?.name || id,
    description: info?.description || '',
    backend: info?.backend || null,
  }));
  const quickActions = config?.quick_actions && config.quick_actions.length > 0
    ? config.quick_actions
    : DEFAULT_QUICK_ACTIONS;
  const defaultAgent = config?.openclaw?.default_agent || 'platform_builtin';
  return { agents, quickActions, defaultAgent };
}

// ==================== 助手对话 Markdown / 清洗 ====================

interface MarkedLike {
  setOptions?: (opts: Record<string, unknown>) => void;
  parse: (text: string) => string;
}

function getMarked(): MarkedLike | undefined {
  return (window as unknown as { marked?: MarkedLike }).marked;
}

let markedLoading: Promise<void> | null = null;

/** 懒加载 vendor/marked.umd.js；加载失败保持 undefined，由 formatMessageContent 走简化回退 */
export function ensureMarked(): Promise<void> {
  const existing = getMarked();
  if (existing) {
    try {
      existing.setOptions?.({ gfm: true, breaks: true });
    } catch {
      /* 第三方库内部异常不阻塞页面 */
    }
    return Promise.resolve();
  }
  if (!markedLoading) {
    markedLoading = new Promise<void>((resolve) => {
      const script = document.createElement('script');
      script.src = 'vendor/marked.umd.js';
      script.onload = () => {
        try {
          getMarked()?.setOptions?.({ gfm: true, breaks: true });
        } catch {
          /* 配置失败时仍按默认选项解析 */
        }
        resolve();
      };
      script.onerror = () => {
        console.error('[AI] failed to load vendor/marked.umd.js, trying fallback...');
        resolve();
      };
      document.head.appendChild(script);
    });
  }
  return markedLoading;
}

// 白名单标签：不合法标签用其文本替换，危险属性移除
const SAFE_TAGS = new Set([
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'br', 'hr', 'p', 'div', 'span',
  'strong', 'b', 'em', 'i', 'u', 's', 'pre', 'code', 'blockquote', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'details', 'summary', 'del', 'ins',
]);

function isSafeRelativeLink(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('#')) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  return /\.md$/i.test(value.split('#')[0].split('?')[0]);
}

/** 白名单清洗：移除脚本类标签与 on 事件、style、href、src 危险属性；相对链接按需放行 */
export function sanitizeHtml(html: string, allowRelativeLinks = false): string {
  if (!html) return '';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const clean = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (!SAFE_TAGS.has(tag)) {
        // 不允许的标签，用其文本替换
        const text = el.textContent || '';
        el.parentNode?.replaceChild(document.createTextNode(text), el);
        return;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name === 'href' || name === 'src') {
          const val = attr.value || '';
          if (allowRelativeLinks && name === 'href' && isSafeRelativeLink(val)) continue;
          if (!val || !val.match(/^(https?:\/\/|mailto:|\/)/)) el.removeAttribute(name);
          continue;
        }
        if (name === 'style' || name === 'action' || name === 'formaction' || name.startsWith('on')) {
          el.removeAttribute(name);
        }
      }
    }
    for (const child of Array.from(node.childNodes)) clean(child);
  };
  clean(tmp);
  return tmp.innerHTML;
}

function fallbackInline(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

/** 助手对话正文：marked 渲染 + 清洗；marked 未就绪时退回简化转义 */
export function formatMessageContent(content: string, opts?: { allowRelativeLinks?: boolean }): string {
  if (!content) return '';
  const text = stripCscNoise(content);
  const marked = getMarked();
  if (!marked) return fallbackInline(text);
  try {
    return sanitizeHtml(marked.parse(text), opts?.allowRelativeLinks);
  } catch (e) {
    console.error('[AI] marked parse error:', e);
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  }
}

// ==================== 运行时会话消息 Markdown ====================

const inlineStore: string[] = [];

function inlineMarkdown(escaped: string): string {
  return escaped
    .replace(/`([^`\n]+)`/g, (_, code: string) => {
      inlineStore.push(code);
      return `\u0000IC${inlineStore.length - 1}\u0000`;
    })
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, text: string, url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`)
    .replace(/\u0000IC(\d+)\u0000/g, (_, i: string) => `<code>${inlineStore[Number(i)]}</code>`);
}

/** Markdown 渲染输出的通用标签包裹（渲染结果字符串，不是页面手写表格） */
function el(name: string, inner = ''): string {
  return `<${name}>${inner}</${name}>`;
}

/** 将已转义文本渲染为运行时消息 HTML（标题降两级，段落用 <br> 保留换行） */
export function runtimeMarkdownRaw(escaped: string): string {
  inlineStore.length = 0;
  const lines = escaped.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 行首是三反引号即视为代码围栏：带语言标识（如 ```c#、```js title=x）或四个反引号的
    // 围栏行也算，避免落到段落分支后 i 不前进导致死循环。
    const fence = line.match(/^```+\s*(.*)$/);
    if (fence) {
      const info = fence[1].trim();
      const lang = info.split(/\s+/)[0] || '';
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```+\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : '';
      const attr = lang ? ` data-lang="${escapeHtml(lang)}"` : '';
      out.push(`<pre${attr}><code${cls}>${buf.join('\n')}</code></pre>`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const lv = Math.min(heading[1].length + 2, 6);
      out.push(`<h${lv}>${inlineMarkdown(heading[2])}</h${lv}>`);
      i++;
      continue;
    }

    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    if (/^&gt;\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^&gt;\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${runtimeMarkdownRaw(buf.join('\n'))}</blockquote>`);
      continue;
    }

    if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const rows: string[] = [];
      const head = line;
      i += 2;
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) {
        rows.push(lines[i]);
        i++;
      }
      const cells = (r: string) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
      const th = cells(head).map((c) => el('th', inlineMarkdown(c))).join('');
      const tb = rows.map((r) => el('tr', cells(r).map((c) => el('td', inlineMarkdown(c))).join(''))).join('');
      out.push(el('table', el('thead', el('tr', th)) + el('tbody', tb)));
      continue;
    }

    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const ordered = !!ol;
      const items: string[] = [];
      while (i < lines.length) {
        const m = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push(`<li>${inlineMarkdown(m[1])}</li>`);
        i++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim()
      && !/^```/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i])
      && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])
      && !/^&gt;\s?/.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    // 兜底保证主循环前进：段落一行都没吃下时按普通段落消费当前行，避免 i 不前进的死循环
    if (!para.length) {
      para.push(line);
      i++;
    }
    out.push(`<p>${inlineMarkdown(para.join('<br>'))}</p>`);
  }
  return out.join('');
}

/** 运行时消息正文：纯文本先转义再渲染，避免 XSS */
export function runtimeMarkdown(text: string): string {
  return runtimeMarkdownRaw(escapeHtml(text));
}

export function formatTimeShort(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function formatTimeFull(iso: string | number | Date | undefined | null): string {
  if (iso === undefined || iso === null || iso === '') return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

// ==================== 会话集合 / 分组 / 搜索 ====================

export function normalizeSessions(data: unknown): AiSessionRecord[] {
  if (Array.isArray(data)) return data as AiSessionRecord[];
  if (!data || typeof data !== 'object') return [];
  const record = data as AiSessionsResponse & Record<string, unknown>;
  const wrapped = record.conversations || record.sessions;
  if (Array.isArray(wrapped)) return wrapped;
  return Object.keys(record)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => record[k])
    .filter((s): s is AiSessionRecord => !!s && typeof s === 'object');
}

export function sessionCid(s: AiSessionRecord | null | undefined): string {
  if (!s) return '';
  return String(s.id || s.session_id || s.cid || '');
}

export function sessionTitle(s: AiSessionRecord): string {
  const cid = sessionCid(s);
  return s.title || s.name || s.directory || cid;
}

export function sessionActiveAt(s: AiSessionRecord): number {
  return s.last_active_at || (s.time && (s.time.updated || s.time.created)) || 0;
}

export function sessionMatchesQuery(s: AiSessionRecord, q: string): boolean {
  if (!q) return true;
  const text = [sessionTitle(s), sessionCid(s), s.directory || s.cwd || '']
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return text.includes(q);
}

export interface SessionGroup {
  session: AiSessionRecord;
  children: AiSessionRecord[];
  headMatch?: boolean;
  matched?: boolean;
}

/** 按 parentID 把子会话挂到主会话下；父不在当前列表（换工作区/已删除）时子会话平铺到顶层 */
export function groupSessions(ordered: AiSessionRecord[]): SessionGroup[] {
  const byId = new Map<string, AiSessionRecord>();
  ordered.forEach((s) => {
    const cid = sessionCid(s);
    if (cid) byId.set(cid, s);
  });
  const childrenOf = new Map<string, AiSessionRecord[]>();
  ordered.forEach((s) => {
    const parent = s.parentID || s.parent_id;
    if (parent && parent !== sessionCid(s) && byId.has(parent)) {
      if (!childrenOf.has(parent)) childrenOf.set(parent, []);
      childrenOf.get(parent)?.push(s);
    }
  });
  return ordered
    .filter((s) => {
      const parent = s.parentID || s.parent_id;
      return !(parent && parent !== sessionCid(s) && byId.has(parent));
    })
    .map((s) => ({ session: s, children: childrenOf.get(sessionCid(s)) || [] }));
}

/** 按搜索词过滤分组：父命中保留整组；仅子命中时只留命中的子会话（模板会强制展开） */
export function filterGroups(groups: SessionGroup[], q: string): SessionGroup[] {
  if (!q) return groups;
  return groups
    .map((g) => {
      const headMatch = sessionMatchesQuery(g.session, q);
      const children = headMatch ? g.children : g.children.filter((c) => sessionMatchesQuery(c, q));
      return { session: g.session, children, headMatch, matched: headMatch || children.length > 0 };
    })
    .filter((g) => g.matched);
}

export function orderSessions(list: AiSessionRecord[], pinnedCid: string | null): AiSessionRecord[] {
  return [...list].sort((a, b) => {
    const pa = sessionCid(a) === pinnedCid ? 1 : 0;
    const pb = sessionCid(b) === pinnedCid ? 1 : 0;
    if (pa !== pb) return pb - pa;
    return sessionActiveAt(b) - sessionActiveAt(a);
  });
}

export function filteredSessions(
  sessions: AiSessionRecord[],
  query: string,
  pinnedCid: string | null,
): AiSessionRecord[] {
  const q = (query || '').trim().toLowerCase();
  const groups = filterGroups(groupSessions(orderSessions(sessions, pinnedCid)), q);
  const out: AiSessionRecord[] = [];
  for (const g of groups) {
    out.push(g.session, ...g.children);
  }
  return out;
}

export function parentIdOf(s: AiSessionRecord | null | undefined): string {
  const p = s && (s.parentID || s.parent_id);
  return p && p !== sessionCid(s) ? p : '';
}

/** 子会话标题是 spawn 时的整段指令，取「】」之后的一段作名字，超长截断 */
export function childLabel(s: AiSessionRecord): string {
  const raw = sessionTitle(s) || '';
  const m = raw.match(/【子 ?Session[^】]*】\s*([\s\S]*)$/);
  const text = m && m[1] && m[1].trim() ? m[1].trim() : raw;
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

// ==================== 维护跳转参数 ====================

export interface PendingJump {
  threadId: string | null;
  text: string;
  anomalyId: string | null;
  label: string;
  source: 'el' | 'sc' | null;
}

/**
 * 读页面参数里的会话/提示词参数；没有返回 null。
 * src=el|sc 读完即从 params 里摘掉，避免切标签写回 hash 时再次被当成维护跳转。
 */
export function pendingFromParams(params: Record<string, string> | undefined | null): PendingJump | null {
  const p = params || {};
  const threadId = p.thread || null;
  const text = p.prompt || '';
  const source = p.src === 'el' ? 'el' : (p.src === 'sc' ? 'sc' : null);
  if (source) delete p.src;
  if (!threadId && !text && !source) return null;
  return {
    threadId,
    text,
    anomalyId: p.anomaly || null,
    label: p.anomaly ? `审核异常 #${p.anomaly}` : '',
    source,
  };
}

/**
 * 从 hash 摘掉 thread/prompt/anomaly/src 并补 tab（默认 runtime）。
 * 没有待清理参数时返回 null，调用方不应改写地址。
 */
export function stripPendingHash(hash: string): string | null {
  const normalized = (hash || '').replace(/^#\//, '#');
  if (!normalized.startsWith('#ai-assistant')) return null;
  const [base, query] = normalized.split('?');
  const q = new URLSearchParams(query || '');
  if (!q.has('thread') && !q.has('prompt') && !q.has('anomaly') && !q.has('src')) return null;
  q.delete('thread');
  q.delete('prompt');
  q.delete('anomaly');
  q.delete('src');
  if (!q.get('tab')) q.set('tab', 'runtime');
  return `${base}?${q.toString()}`;
}

/** 聊天流式一行 JSON 的解析（data: 前缀由调用方切掉） */
export function parseChatStreamLine(line: string): {
  content?: string;
  error?: string;
  done?: boolean;
  session_id?: string | null;
} | null {
  if (!line.startsWith('data: ')) return null;
  const payload = line.slice(6).trim();
  if (!payload || payload === '{"done":true}') return null;
  try {
    return JSON.parse(payload) as {
      content?: string; error?: string; done?: boolean; session_id?: string | null;
    };
  } catch {
    return null;
  }
}

// ==================== 运行时消息标准化 ====================

export function normalizeMessages(data: unknown): AiSessionMessage[] {
  if (Array.isArray(data)) return data as AiSessionMessage[];
  if (!data || typeof data !== 'object') return [];
  const record = data as AiSessionMessageResponse & Record<string, unknown>;
  if (Array.isArray(record.messages)) return record.messages;
  if (Array.isArray(record.data)) return record.data;
  return Object.keys(record)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => record[k])
    .filter((m): m is AiSessionMessage => !!m && typeof m === 'object');
}

export function messageId(m: AiSessionMessage): string {
  return String(m.info?.id || m.id || '');
}

export function messageRole(m: AiSessionMessage): string {
  return String(m.info?.role || m.role || m.type || 'assistant');
}

export function messageText(m: AiSessionMessage): string {
  if (Array.isArray(m.parts)) {
    return m.parts
      .filter((p) => !p.type || p.type === 'text')
      .map((p) => p.text || '')
      .filter(Boolean)
      .join('\n');
  }
  return String(m.content || m.text || '');
}

export function toolPartsOf(m: AiSessionMessage): AiSessionMessagePart[] {
  return (m.parts || []).filter((p): p is AiSessionMessagePart => !!p && p.type === 'tool');
}

export function messageHasCompleted(m: AiSessionMessage): boolean {
  return !!m.info?.time?.completed;
}

// 旧 ai-assistant.js 是经典脚本，formatMessageContent / aiProductStorageKey 曾是全局函数；
// 经验库 Markdown 与运维页消息队列（尚未迁移）仍按全局调用，模块加载即恢复
if (typeof window !== 'undefined') {
  window.formatMessageContent = formatMessageContent;
  window.aiProductStorageKey = aiProductStorageKey;
}