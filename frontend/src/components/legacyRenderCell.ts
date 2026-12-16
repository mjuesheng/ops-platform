import { defineComponent, h, type VNode } from 'vue';

/**
 * 旧 renderCell 协议的适配器。
 *
 * 存量 24 处配置都写成 `(row, col, idx) => '<td>...</td>'`，
 * 返回**带 td 标签的 HTML 字符串**。Vue 渲染层只需要格子内容，所以这里：
 *
 *   1. 剥掉最外层 <td ...> 和 </td>
 *   2. 把剩下的 HTML 用 v-html 渲染
 *
 * 这样存量配置不用改就能跑到新渲染层上。逐页迁移时再把该页换成
 * 返回 VNode 的新协议（那样就没有 innerHTML 了）。
 *
 * 为什么不做成"自动检测"：显式适配器更清楚 —— 一眼能看出哪些页面
 * 还在走旧协议，迁移进度可量化（grep legacyRenderCell 就知道还剩几处）。
 */

/** 剥掉最外层 <td ...>...</td>；没有就原样返回 */
export function stripTdWrapper(html: string): string {
  const s = String(html ?? '');
  const m = s.match(/^\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*$/i);
  return m ? m[1] : s;
}

/** 用 v-html 渲染一段 HTML 字符串的轻量组件 */
const HtmlCell = defineComponent({
  props: { html: { type: String, required: true } },
  setup(props) {
    return () => h('span', { class: 'st-html-cell', innerHTML: props.html });
  },
});

export type LegacyCellFn = (
  row: Record<string, unknown>,
  col: { key: string; [k: string]: unknown },
  index: number,
) => string;

/**
 * 把旧 renderCell 包成新协议（返回 VNode）。
 *
 * 注意：这条路径仍然是 innerHTML，XSS 防护依赖原实现里的 escHtml。
 * 它只是过渡手段，不是终点。
 */
export function legacyRenderCell(fn: LegacyCellFn) {
  return (
    row: Record<string, unknown>,
    col: { key: string; [k: string]: unknown },
    index: number,
  ): VNode => {
    const raw = fn(row, col, index);
    return h(HtmlCell, { html: stripTdWrapper(String(raw ?? '')) });
  };
}
