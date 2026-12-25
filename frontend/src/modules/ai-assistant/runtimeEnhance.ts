/**
 * 运行时会话消息的代码高亮与 Mermaid 渲染（对已渲染 Markdown DOM 做增强）。
 *
 * 依赖按需从 <base>/vendor 加载（highlight.min.js、mermaid.min.js），加载失败保持原始代码块。
 * Mermaid 配色在 initialize 时烘进 SVG，所以监听 documentElement 的 data-theme 变化后重新初始化并重画。
 */
import { escapeHtml } from './aiAssistantModel';

interface HljsLike {
  getLanguage: (name: string) => unknown;
  highlight: (code: string, opts: { language: string; ignoreIllegals?: boolean }) => { value: string };
  highlightAuto: (code: string) => { value: string; relevance: number };
}

interface MermaidLike {
  initialize: (cfg: Record<string, unknown>) => void;
  render: (id: string, src: string) => Promise<{ svg: string }>;
}

interface MermaidWrap extends HTMLElement {
  _aiMermaidSrc?: string;
}

function getHljs(): HljsLike | undefined {
  return (window as unknown as { hljs?: HljsLike }).hljs;
}

function getMermaid(): MermaidLike | undefined {
  return (window as unknown as { mermaid?: MermaidLike }).mermaid;
}

let hljsPromise: Promise<void> | null = null;
let mermaidPromise: Promise<void> | null = null;
let mermaidSeq = 0;
let lastTheme: string | null = null;
let themeObserver: MutationObserver | null = null;
let themeChangeHandler: (() => void) | null = null;

/** vendor 资源地址：带路径前缀部署时同样走 <base>/vendor */
function vendorUrl(name: string): string {
  const base = (window.__OPS_BASE__ || '').replace(/\/+$/, '');
  return `${base}/vendor/${name}`;
}

export function loadHljs(): Promise<void> {
  if (getHljs()) return Promise.resolve();
  if (!hljsPromise) {
    hljsPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = vendorUrl('highlight.min.js');
      script.onload = () => {
        if (!getHljs()) {
          hljsPromise = null;
          script.remove();
          reject(new Error('highlight 加载失败'));
          return;
        }
        resolve();
      };
      script.onerror = () => {
        hljsPromise = null;
        script.remove();
        reject(new Error('highlight 加载失败'));
      };
      document.head.appendChild(script);
    });
  }
  return hljsPromise;
}

export function highlightCode(body: HTMLElement): void {
  const blocks = Array.from(body.querySelectorAll('pre > code'))
    .filter((el) => !el.closest('.rt-mermaid') && !(el as HTMLElement).dataset.hlDone);
  if (!blocks.length) return;
  loadHljs().then(() => {
    const hljs = getHljs();
    if (!hljs) return;
    blocks.forEach((raw) => {
      const el = raw as HTMLElement;
      if (el.dataset.hlDone) return;
      const langMatch = Array.from(el.classList).find((c) => c.startsWith('lang-') || c.startsWith('language-'));
      const lang = langMatch ? langMatch.replace(/^lang(uage)?-/, '') : '';
      try {
        if (lang && hljs.getLanguage(lang)) {
          el.innerHTML = hljs.highlight(el.textContent || '', { language: lang, ignoreIllegals: true }).value;
          el.classList.add('hljs');
          el.dataset.hlDone = '1';
        } else {
          const res = hljs.highlightAuto(el.textContent || '');
          if (res.relevance >= 5) {
            el.innerHTML = res.value;
            el.classList.add('hljs');
            el.dataset.hlDone = '1';
          }
        }
      } catch {
        /* 高亮失败保留原文 */
      }
    });
  }).catch(() => {
    /* 资源加载失败保留原始代码块 */
  });
}

function mermaidThemeVariables(isLight: boolean): Record<string, string> {
  return isLight
    ? { background: '#ffffff', primaryColor: '#eef1f6', primaryTextColor: '#1f2328',
        primaryBorderColor: '#d0d7de', lineColor: '#57606a', textColor: '#1f2328' }
    : { background: '#0d1117', primaryColor: '#1c2128', primaryTextColor: '#e6edf3',
        primaryBorderColor: '#30363d', lineColor: '#8b949e', textColor: '#e6edf3' };
}

function initMermaid(): void {
  const mermaid = getMermaid();
  if (!mermaid) return;
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: isLight ? 'default' : 'dark',
      themeVariables: mermaidThemeVariables(isLight),
      fontFamily: 'inherit',
    });
  } catch {
    /* 主题初始化异常时沿用库默认配置 */
  }
}

export function loadMermaid(): Promise<void> {
  if (getMermaid()) return Promise.resolve();
  if (!mermaidPromise) {
    mermaidPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = vendorUrl('mermaid.min.js');
      script.onload = () => {
        if (!getMermaid()) {
          mermaidPromise = null;
          script.remove();
          reject(new Error('mermaid 加载失败'));
          return;
        }
        initMermaid();
        resolve();
      };
      script.onerror = () => {
        mermaidPromise = null;
        script.remove();
        reject(new Error('mermaid 加载失败'));
      };
      document.head.appendChild(script);
    });
  }
  return mermaidPromise;
}

function mermaidFallback(wrap: HTMLElement, src: string, err: unknown): void {
  const msg = (err instanceof Error && err.message) || '图渲染失败';
  wrap.classList.add('is-error');
  wrap.innerHTML = `<div class="rt-mermaid-err">图表渲染失败：${escapeHtml(msg)}</div>`
    + `<pre><code>${escapeHtml(src)}</code></pre>`;
}

export function drawMermaid(wrap: HTMLElement, src: string): void {
  const holder = wrap.querySelector('.rt-mermaid-graph');
  const mermaid = getMermaid();
  if (!holder || !mermaid) return;
  const id = `rtMermaid${++mermaidSeq}`;
  try {
    mermaid.render(id, src).then(({ svg }) => {
      holder.innerHTML = svg;
    }).catch((err: unknown) => mermaidFallback(wrap, src, err));
  } catch (err) {
    mermaidFallback(wrap, src, err);
  }
}

/** 把 body 里所有 ```mermaid 代码块渲染成图（幂等，已渲染跳过） */
export function renderMermaid(body: HTMLElement): void {
  const blocks = Array.from(body.querySelectorAll('pre > code.lang-mermaid'));
  if (!blocks.length) return;
  loadMermaid().then(() => {
    blocks.forEach((raw) => {
      const codeEl = raw as HTMLElement;
      if (codeEl.closest('.rt-mermaid') || codeEl.dataset.mermaidDone) return;
      const pre = codeEl.parentElement;
      if (!pre) return;
      const src = codeEl.textContent || '';
      const wrap = document.createElement('div') as MermaidWrap;
      wrap.className = 'rt-mermaid';
      wrap._aiMermaidSrc = src;
      const graph = document.createElement('div');
      graph.className = 'rt-mermaid-graph';
      wrap.appendChild(graph);
      pre.replaceWith(wrap);
      codeEl.dataset.mermaidDone = '1';
      drawMermaid(wrap, src);
    });
  }).catch(() => {
    /* 库加载失败保持代码块原样 */
  });
}

/** 监听主题切换，重建已渲染的 Mermaid 图；返回取消函数。 */
export function watchMermaidTheme(): () => void {
  if (themeObserver) return () => undefined;
  lastTheme = document.documentElement.getAttribute('data-theme');
  themeChangeHandler = () => {
    const now = document.documentElement.getAttribute('data-theme');
    if (now === lastTheme) return;
    lastTheme = now;
    if (!getMermaid()) return;
    initMermaid();
    document.querySelectorAll('.rt-mermaid').forEach((raw) => {
      const wrap = raw as MermaidWrap;
      const src = wrap._aiMermaidSrc;
      if (!src) return;
      wrap.classList.remove('is-error');
      wrap.innerHTML = '<div class="rt-mermaid-graph"></div>';
      drawMermaid(wrap, src);
    });
  };
  if (typeof MutationObserver === 'undefined') return () => undefined;
  themeObserver = new MutationObserver(themeChangeHandler);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => {
    themeObserver?.disconnect();
    themeObserver = null;
    themeChangeHandler = null;
    lastTheme = null;
  };
}
