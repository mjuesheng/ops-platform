/**
 * 知识库「运维经验库」纯逻辑（原 Web_UI/pages/experience-library.js 的 Vue 迁移）。
 * 只读展示：文件树、模糊搜索、Markdown 正文、经验统计、提交历史、跳转 AI 会话。
 */

export const KL_API = '/api/testclaw/experience-library';
export const EL_TREE_COLLAPSED_KEY = 'el:tree:collapsed';

export interface ExperienceFile {
  path: string;
  size?: number | string;
}

export interface ExperienceFileTree {
  success?: boolean;
  error?: string;
  branch?: string;
  head?: string;
  files?: ExperienceFile[];
  stale?: boolean;
  sync_warning?: string;
}

export interface ExperienceSearchSnippet {
  line?: number | string;
  text?: string;
}

export interface ExperienceSearchHit {
  path: string;
  size?: number;
  snippets?: ExperienceSearchSnippet[];
}

export interface ExperienceSearchResponse {
  success?: boolean;
  error?: string;
  query?: string;
  total?: number;
  hits?: ExperienceSearchHit[];
}

export interface ExperienceStatBar {
  key: string;
  label: string;
  value: number;
  pct: number;
  color: string;
}

export interface ExperienceAuthorRow {
  name: string;
  cells: Record<string, number>;
  add: number;
  modify: number;
  isTotal: boolean;
}

export interface ExperienceStats {
  total?: number;
  category?: Record<string, number>;
  category_order?: string[];
  env_dist?: Record<string, number>;
  env_types?: string[];
  conclusion_dist?: Record<string, number>;
  recent_windows?: { key: string; label: string }[];
  recent_activity?: Record<
    string,
    {
      add?: number;
      modify?: number;
      by_author?: Record<string, { add?: number; modify?: number }>;
      by_author_category?: Record<string, Record<string, number>>;
    }
  >;
  by_author_category?: Record<string, Record<string, number>>;
  by_author_activity?: Record<string, { add?: number; modify?: number }>;
  activity_note?: string;
  activity_unit?: string;
}

export interface ExperienceStatsView {
  order: string[];
  kpis: { label: string; value: number; color: string }[];
  conclusionBars: ExperienceStatBar[];
  conclusionEmpty: boolean;
  envBars: ExperienceStatBar[];
  windowOptions: { key: string; label: string }[];
  windowLabel: string;
  windowSummary: {
    label: string;
    add: number;
    modify: number;
    approximate: boolean;
  } | null;
  authorRows: ExperienceAuthorRow[];
  authorEmptyText: string;
  note: string;
}

export interface ExperienceCommit {
  shortSha?: string;
  sha?: string;
  subject?: string;
  body?: string;
  author?: string;
  authorEmail?: string;
  date?: string;
  files?: string[];
}

export interface ExperienceCommitView {
  key: string;
  index: number;
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  time: string;
  files: string[];
  message: string;
  authorEmail: string;
}

export interface ExperienceSearchHitView {
  path: string;
  name: string;
  dir: string;
  snippets: { line: string; text: string }[];
}

const CONCLUSION_TEXT: Record<string, string> = {
  not_bug: '非问题',
  known_bug: '已知 bug',
  bug: '问题',
  pending: '待定',
  manual_processing: '人工处理',
};

// 全部取主题变量，深浅色主题自动跟随。
const STAT_COLORS: Record<string, string> = {
  简单经验: 'var(--c)',
  复杂经验: 'var(--o)',
  临时经验: 'var(--y)',
  not_bug: 'var(--g)',
  known_bug: 'var(--y)',
  bug: 'var(--r)',
  pending: 'var(--t2)',
  manual_processing: 'var(--c)',
  hci: 'var(--c)',
  scp: 'var(--o)',
  acg: 'var(--g)',
};

/** 把接口错误码翻成使用者能看懂的话。 */
export function describeElError(code: string | undefined): string {
  const map: Record<string, string> = {
    UNAUTHENTICATED: '未登录，请先登录后再操作',
    REVIEW_AUTH_NOT_READY: '人工审核入口已被关闭，暂时不能在这里改经验',
    REVIEW_AUTH_BYPASS_MOCK: '当前是内网免登录白名单的临时身份，不能代表真实操作人。请从 IDTrust 正式登录后再操作',
    EDITOR_NOT_AUTHORIZED: '你没有经验库维护权限，请联系管理员把你的工号加入 config/roles.yaml 的 experience_library_editor',
    REPO_NOT_CONFIGURED: '平台还没配置经验仓库（config/experience_git.yaml）',
    CLONE_FAILED: '平台克隆经验仓库失败，请检查仓库地址与凭证',
    FETCH_FAILED: '平台拉取经验仓库失败，检查网络与凭证',
    REPO_UNAVAILABLE: '经验仓库暂不可用',
  };
  return map[code || ''] || code || '未知错误';
}

/** 同步失败提示（后端退回本地副本时 stale=true）。 */
export function elSyncWarningOf(data: { stale?: boolean; sync_warning?: string; head?: string } | null | undefined): {
  text: string;
  head: string;
} | null {
  if (!data || !data.stale) return null;
  return {
    text: data.sync_warning || '从远端同步失败，内容可能不是最新，稍后点刷新重试。',
    head: data.head ? String(data.head).slice(0, 8) : '',
  };
}

export function escapeHtmlEl(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 经验正文 Markdown：复用 AI 会话页的 formatMessageContent（marked + 白名单清洗）；
 * 缺失时退回纯文本转义，不能把原始 HTML 注进来。
 */
export function elRenderMarkdown(md: unknown): string {
  const formatter = (window as unknown as {
    formatMessageContent?: (content: string, opts?: { allowRelativeLinks?: boolean }) => string;
  }).formatMessageContent;
  if (typeof formatter === 'function') {
    return formatter(String(md ?? ''), { allowRelativeLinks: true });
  }
  return `<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0">${escapeHtmlEl(md)}</pre>`;
}

/** 标题文本就是锚点 id（经验里的 [目录](#目录) 按标题原文写）。 */
export function elAnchorId(text: unknown): string {
  return String(text ?? '').trim();
}

/** 拼「让 AI 修改」的预填提示词：固定指令 + 文件相对路径 + 可选选中文本。 */
export function elBuildPrompt(currentFile: string | null | undefined, selection = ''): string {
  const lines = ['请使用经验管理技能修改技能经验库。', '先按下面的相对路径找到经验文件，再动手改：'];
  if (currentFile) lines.push(`经验文件（相对路径）：${currentFile}`);
  else lines.push('（还没有选中具体文件，请先问我改哪一个文件）');
  const selected = String(selection || '').trim();
  if (selected) {
    lines.push('', '要修改的就是这段文字（据此定位）：', '```', selected, '```');
  }
  return lines.join('\n');
}

/** 把 rel 相对 curDir 归一成不含 . / .. 的仓库相对路径；越界返回 null。 */
export function elNormalizeRelPath(curDir: string, rel: string): string | null {
  const stack = curDir ? curDir.split('/') : [];
  for (const part of String(rel).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!stack.length) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join('/');
}

/** 是否带协议（http/https/mailto/…）或协议相对地址；这类外链不当作仓库内文件。 */
export function elIsExternalHref(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
}

/** 正文链接是否是仓库内 .md 文件（外链排除）。 */
export function elIsRelativeMd(href: string): boolean {
  return !elIsExternalHref(href) && /\.md$/i.test(href.split('#')[0].split('?')[0]);
}

/** 把正文里指向的 .md 相对链接归一成经验库根路径（href 需已解码，调用方只解一次）。 */
export function elResolveRelativeFile(currentFile: string | null | undefined, href: string): string | null {
  if (!elIsRelativeMd(href)) return null;
  const clean = href.split('#')[0].split('?')[0];
  const cur = currentFile || '';
  const curDir = cur.includes('/') ? cur.slice(0, cur.lastIndexOf('/')) : '';
  return elNormalizeRelPath(curDir, clean);
}

/** 深链参数 expId（#experience-library?expId=xxxxxxxx），只接受 8 位 hex。 */
export function readExpIdFromHash(hash: string): string {
  const queryIndex = String(hash || '').indexOf('?');
  if (queryIndex < 0) return '';
  const query = new URLSearchParams(String(hash).slice(queryIndex + 1));
  const id = String(query.get('expId') || '').trim().toLowerCase();
  return /^[0-9a-f]{8}$/.test(id) ? id : '';
}

/** 文件树按目录分组（目录按名称升序，与旧实现一致）。 */
export function elFileGroups(
  files: ExperienceFile[],
  collapsed: Set<string>,
): { dir: string; files: ExperienceFile[]; expanded: boolean }[] {
  const groups = new Map<string, ExperienceFile[]>();
  for (const file of files || []) {
    const path = String(file?.path || '');
    if (!path) continue;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '(根)';
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(file);
  }
  return [...groups.keys()].sort().map((dir) => ({
    dir,
    files: groups.get(dir)!,
    expanded: !collapsed.has(dir),
  }));
}

export function readCollapsedDirs(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

export function toggleCollapsedDir(current: string[], dir: string): string[] {
  return current.includes(dir) ? current.filter((d) => d !== dir) : [...current, dir];
}

/** 搜索结果视图（命中名/目录/片段）。 */
export function elSearchView(data: ExperienceSearchResponse | null | undefined): {
  hits: ExperienceSearchHitView[];
  countText: string;
  emptyText: string;
} {
  const hitsRaw = data?.hits || [];
  const hits = hitsRaw.map((hit) => {
    const path = String(hit.path || '');
    const slash = path.lastIndexOf('/');
    return {
      path,
      name: path.slice(slash + 1),
      dir: slash < 0 ? '' : path.slice(0, slash),
      snippets: (hit.snippets || []).map((s) => ({
        line: String(s.line ?? ''),
        text: String(s.text ?? ''),
      })),
    };
  });
  const total = Number(data?.total ?? hits.length);
  const limit = total >= 50 ? '（已达上限，请缩小范围）' : '';
  return {
    hits,
    countText: `命中 ${hits.length} 个文件${limit}`,
    emptyText: `没有匹配「${data?.query || ''}」的经验`,
  };
}

export function elFmtTime(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function elCommitViews(commits: ExperienceCommit[] | null | undefined): ExperienceCommitView[] {
  return (commits || []).map((c, index) => {
    const sha = String(c.sha || '');
    const shortSha = String(c.shortSha || sha.slice(0, 7));
    return {
      key: shortSha || sha || String(index),
      index,
      sha,
      shortSha,
      subject: c.subject || '(无提交信息)',
      author: c.author || '—',
      time: elFmtTime(c.date),
      files: Array.isArray(c.files) ? c.files.map((f) => String(f)) : [],
      message: [c.subject, c.body].filter(Boolean).join('\n'),
      authorEmail: c.authorEmail || '',
    };
  });
}

function categoryOf(s: ExperienceStats, windowKey: string, author: string): Record<string, number> {
  if (!windowKey) return (s.by_author_category || {})[author] || {};
  const rec = (s.recent_activity || {})[windowKey] || {};
  return (rec.by_author_category || {})[author] || {};
}

function activityOf(s: ExperienceStats, windowKey: string, author: string): { add: number; modify: number } {
  if (!windowKey) {
    const a = (s.by_author_activity || {})[author] || {};
    return { add: Number(a.add || 0), modify: Number(a.modify || 0) };
  }
  const rec = (s.recent_activity || {})[windowKey] || {};
  const entry = (rec.by_author || {})[author] || {};
  return { add: Number(entry.add || 0), modify: Number(entry.modify || 0) };
}

function barPct(value: number, total: number): number {
  return total > 0 ? Math.round((value / total) * 100) : 0;
}

export function buildStatsView(s: ExperienceStats | null | undefined, windowKey: string): ExperienceStatsView {
  const stats = s || {};
  const cat = stats.category || {};
  const order = stats.category_order || ['简单经验', '复杂经验', '临时经验'];
  const envDist = stats.env_dist || {};
  const envTypes = stats.env_types || ['hci', 'scp', 'acg'];
  const concl = stats.conclusion_dist || {};
  const windows = stats.recent_windows || [];

  const kpis = [
    { label: '经验总数', value: Number(stats.total || 0), color: 'var(--t1)' },
    ...order.map((c) => ({ label: c, value: Number(cat[c] || 0), color: STAT_COLORS[c] || 'var(--t2)' })),
  ];

  const conclKeys = Object.keys(concl)
    .filter((k) => Number(concl[k]) > 0)
    .sort((a, b) => Number(concl[b]) - Number(concl[a]));
  const conclTotal = conclKeys.reduce((n, k) => n + Number(concl[k]), 0);
  const conclusionBars: ExperienceStatBar[] = conclKeys.map((k) => ({
    key: k,
    label: CONCLUSION_TEXT[k] || k,
    value: Number(concl[k]),
    pct: barPct(Number(concl[k]), conclTotal),
    color: STAT_COLORS[k] || 'var(--t2)',
  }));

  const envTotal = envTypes.reduce((n, e) => n + Number(envDist[e] || 0), 0);
  const envBars: ExperienceStatBar[] = envTypes.map((e) => ({
    key: e,
    label: e.toUpperCase(),
    value: Number(envDist[e] || 0),
    pct: barPct(Number(envDist[e] || 0), envTotal),
    color: STAT_COLORS[e] || 'var(--t2)',
  }));

  const windowOptions = windows.length
    ? [{ key: '', label: '全部' }, ...windows.map((w) => ({ key: w.key, label: w.label }))]
    : [];
  const selectedWindow = windows.find((w) => w.key === windowKey);
  const windowLabel = windowKey ? selectedWindow?.label || windowKey : '全部';

  let windowSummary: ExperienceStatsView['windowSummary'] = null;
  if (windowKey) {
    const rec = (stats.recent_activity || {})[windowKey] || {};
    windowSummary = {
      label: windowLabel,
      add: Number(rec.add || 0),
      modify: Number(rec.modify || 0),
      approximate: stats.activity_unit !== 'entry',
    };
  }

  const authorNames = windowKey
    ? new Set([
        ...Object.keys(((stats.recent_activity || {})[windowKey] || {}).by_author || {}),
        ...Object.keys(((stats.recent_activity || {})[windowKey] || {}).by_author_category || {}),
      ])
    : new Set([...Object.keys(stats.by_author_category || {}), ...Object.keys(stats.by_author_activity || {})]);
  const names = [...authorNames];
  const totalCategoriesOf = (author: string) =>
    order.reduce((n, c) => n + Number(categoryOf(stats, windowKey, author)[c] || 0), 0);
  names.sort((a, b) => {
    const d = totalCategoriesOf(b) - totalCategoriesOf(a);
    if (d) return d;
    const aa = activityOf(stats, windowKey, a);
    const bb = activityOf(stats, windowKey, b);
    return bb.add + bb.modify - (aa.add + aa.modify);
  });
  const authorRows: ExperienceAuthorRow[] = names.map((name) => {
    const cells = categoryOf(stats, windowKey, name);
    const act = activityOf(stats, windowKey, name);
    const row: Record<string, number> = {};
    for (const c of order) row[c] = Number(cells[c] || 0);
    return { name, cells: row, add: act.add, modify: act.modify, isTotal: false };
  });
  if (names.length) {
    const sumCells: Record<string, number> = {};
    for (const c of order) sumCells[c] = authorRows.reduce((n, r) => n + (r.cells[c] || 0), 0);
    const sumAct = authorRows.reduce(
      (acc, r) => ({ add: acc.add + r.add, modify: acc.modify + r.modify }),
      { add: 0, modify: 0 },
    );
    authorRows.push({ name: '合计', cells: sumCells, add: sumAct.add, modify: sumAct.modify, isTotal: true });
  }

  let authorEmptyText = '';
  if (!names.length && windows.length) {
    authorEmptyText = windowKey ? `（${windowLabel}内无新增 / 修改）` : '（无归因数据）';
  }

  return {
    order,
    kpis,
    conclusionBars,
    conclusionEmpty: conclusionBars.length === 0,
    envBars,
    windowOptions,
    windowLabel,
    windowSummary,
    authorRows,
    authorEmptyText,
    note: stats.activity_note ? `活跃度：${stats.activity_note}` : '',
  };
}

/** 正文里命中的经验 ID 包成 <mark> 并滚到第一处（仅 expId 深链使用）。 */
export function highlightExperienceId(view: HTMLElement | null, id: string): boolean {
  if (!view) return false;
  const needle = String(id || '').trim().toLowerCase();
  if (!needle) return false;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'MARK']);
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.nodeValue.toLowerCase().indexOf(needle) < 0) {
        return NodeFilter.FILTER_REJECT;
      }
      for (let p = node.parentElement; p && p !== view; p = p.parentElement) {
        if (SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Node[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let first: HTMLElement | null = null;
  for (const node of nodes) {
    const text = node.nodeValue || '';
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');
    let m: RegExpExecArray | null;
    let last = 0;
    let frag: DocumentFragment | null = null;
    while ((m = re.exec(text))) {
      if (!frag) frag = document.createDocumentFragment();
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mark = document.createElement('mark');
      mark.className = 'el-exp-highlight';
      mark.textContent = m[0];
      frag.appendChild(mark);
      if (!first) first = mark;
      last = m.index + m[0].length;
    }
    if (frag) {
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode?.replaceChild(frag, node);
    }
  }
  if (first && typeof first.scrollIntoView === 'function') {
    first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  return Boolean(first);
}
