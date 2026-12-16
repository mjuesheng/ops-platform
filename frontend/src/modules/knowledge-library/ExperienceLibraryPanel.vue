<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NDataTable,
  NEmpty,
  NInput,
  NProgress,
  NSpin,
  NStatistic,
} from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { Pencil } from 'lucide-vue-next';
import {
  EL_TREE_COLLAPSED_KEY,
  KL_API,
  buildStatsView,
  describeElError,
  elAnchorId,
  elBuildPrompt,
  elCommitViews,
  elFileGroups,
  elIsRelativeMd,
  elRenderMarkdown,
  elResolveRelativeFile,
  elSearchView,
  elSyncWarningOf,
  highlightExperienceId,
  readCollapsedDirs,
  toggleCollapsedDir,
  type ExperienceAuthorRow,
  type ExperienceCommit,
  type ExperienceCommitView,
  type ExperienceFile,
  type ExperienceSearchResponse,
  type ExperienceStats,
} from './knowledgeLibraryModel';

/**
 * 运维经验库（只读，原 Web_UI/pages/experience-library.js 的 Vue 迁移）。
 *
 * 行为与旧实现一致：
 *  - 左侧经验文件树（目录折叠状态存 localStorage `el:tree:collapsed`）+ 模糊搜索
 *  - 右侧 Markdown 正文（复用 AI 会话页 formatMessageContent 渲染 + 白名单清洗）
 *  - 经验统计（总览 / 结论分布 / 产品覆盖 / 按人 + 活跃度窗口）
 *  - 提交历史（最近 20 条，可展开看改动文件）
 *  - 「AI修改经验」跳转经验维护会话（src=el，不写本地 thread 键）
 *  - expId 深链：按 /ids 索引定位文件，退回全文搜索，命中 ID 高亮
 */

const win = window as unknown as {
  showToast?: (message: string, type?: string) => void;
  CSS?: { escape?: (value: string) => string };
};

const files = ref<ExperienceFile[]>([]);
const branch = ref('');
const head = ref('');
const treeLoading = ref(false);
const treeError = ref('');
const collapsedDirs = ref<string[]>([]);

const searchQuery = ref('');
const activeQuery = ref('');
const searchLoading = ref(false);
const searchError = ref('');
const searchData = ref<ExperienceSearchResponse | null>(null);

const currentFile = ref('');
const viewerState = ref<'empty' | 'loading' | 'error' | 'content'>('empty');
const viewerHtml = ref('');
const viewerError = ref('');

const syncWarning = ref<{ text: string; head: string } | null>(null);

const stats = ref<ExperienceStats | null>(null);
const statsLoading = ref(false);
const statsError = ref('');
const statWindow = ref('');

const commits = ref<ExperienceCommit[]>([]);
const commitsLoading = ref(false);
const commitsError = ref('');
const commitRepoUrl = ref('');
const commitLimit = ref(20);
const expandedCommits = ref<string[]>([]);

const selectionFloat = ref({ visible: false, left: 0, top: 0 });
const viewEl = ref<HTMLElement | null>(null);
const viewerInner = ref<HTMLElement | null>(null);
const floatEl = ref<HTMLElement | null>(null);

let pendingSelection = '';
let searchTimer: number | undefined;
let searchSeq = 0;
let fileRequest = 0;
let idIndexPromise: Promise<Record<string, string>> | null = null;
let disposed = false;

const groups = computed(() => elFileGroups(files.value, new Set(collapsedDirs.value)));
const searchActive = computed(() => activeQuery.value !== '');
const clearVisible = computed(() => searchQuery.value.trim() !== '');
const searchView = computed(() => elSearchView(searchData.value));
const headText = computed(() => {
  if (!branch.value && !head.value) return '';
  return `${branch.value || ''} @ ${(head.value || '').slice(0, 8)}`;
});
const editorTitle = computed(() => currentFile.value || '经验正文');
const statsView = computed(() => buildStatsView(stats.value, statWindow.value));
const commitViews = computed(() => elCommitViews(commits.value));

const authorColumns = computed<DataTableColumns<ExperienceAuthorRow>>(() => {
  const view = statsView.value;
  const hint = statWindow.value ? `${view.windowLabel}内新增的条目数（修改不计）` : '';
  return [
    {
      title: '人',
      key: 'name',
      render: (row) => h('span', { title: row.name }, row.name),
    },
    ...view.order.map((c) => ({
      title: () => h('span', hint ? { title: hint } : {}, c.slice(0, 2)),
      key: c,
      align: 'center' as const,
      render: (row: ExperienceAuthorRow) => row.cells[c] || 0,
    })),
    {
      title: '新增 / 修改',
      key: 'activity',
      align: 'right' as const,
      render: (row: ExperienceAuthorRow) =>
        row.add || row.modify
          ? h('span', [
              h('span', { class: 'el-act-add' }, `+${row.add || 0}`),
              h('span', { class: 'kb-muted' }, ' / '),
              h('span', { class: 'el-act-mod' }, `~${row.modify || 0}`),
            ])
          : h('span', { class: 'kb-muted' }, '—'),
    },
  ];
});

const commitColumns = computed<DataTableColumns<ExperienceCommitView>>(() => {
  const expanded = new Set(expandedCommits.value);
  return [
    {
      type: 'expand',
      key: 'expand',
      width: 36,
      renderExpand: (row) => renderCommitExpand(row),
    },
    {
      title: 'Commit',
      key: 'shortSha',
      width: 92,
      render: (row) => h('code', row.shortSha),
    },
    {
      title: '提交信息',
      key: 'subject',
      render: (row) =>
        h(
          NButton,
          {
            id: `el-commit-toggle-${row.index}`,
            class: 'kb-text-action',
            size: 'tiny',
            quaternary: true,
            'aria-expanded': String(expanded.has(row.key)),
            'aria-controls': `el-commit-detail-${row.index}`,
            onClick: () => toggleCommit(row.key),
          },
          { default: () => row.subject },
        ),
    },
    { title: '作者', key: 'author', width: 120 },
    { title: '时间', key: 'time', width: 148, className: 'kb-commit-date' },
    {
      title: '变更文件',
      key: 'files',
      width: 92,
      render: (row) => `${row.files.length} 个文件`,
    },
  ];
});

function fileName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? path : path.slice(slash + 1);
}

function cssEscapeId(value: string): string {
  if (win.CSS && typeof win.CSS.escape === 'function') return win.CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function toast(message: string, type?: string) {
  if (typeof win.showToast === 'function') win.showToast(message, type);
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------- 文件树 ----------

async function loadFileTree(): Promise<void> {
  treeLoading.value = true;
  treeError.value = '';
  try {
    const resp = await fetch(`${KL_API}/files`);
    const data = await resp.json();
    if (disposed) return;
    if (!data.success) throw new Error(describeElError(data.error));
    files.value = Array.isArray(data.files) ? data.files : [];
    branch.value = data.branch || '';
    head.value = data.head || '';
    syncWarning.value = elSyncWarningOf(data);
  } catch (e) {
    if (disposed) return;
    files.value = [];
    treeError.value = errorMessage(e);
  } finally {
    if (!disposed) treeLoading.value = false;
  }
}

function toggleDir(dir: string) {
  collapsedDirs.value = toggleCollapsedDir(collapsedDirs.value, dir);
  try {
    localStorage.setItem(EL_TREE_COLLAPSED_KEY, JSON.stringify(collapsedDirs.value));
  } catch {
    /* 忽略 */
  }
}

// ---------- 正文 ----------

function decorateViewer() {
  const root = viewerInner.value;
  if (!root) return;
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading) => {
    const text = (heading.textContent || '').trim();
    if (text && !heading.id) heading.id = elAnchorId(text);
  });
  root.querySelectorAll('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('#')) return; // 页内锚点，交给点击处理
    if (elIsRelativeMd(href)) return; // 仓库内文件，交给点击处理
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  });
}

async function openFile(path: string): Promise<void> {
  const rawPath = String(path || '');
  if (!rawPath) return;
  const request = ++fileRequest;
  currentFile.value = rawPath;
  hideSelectionFloat();
  const view = viewEl.value;
  if (view) view.scrollTop = 0;
  viewerState.value = 'loading';
  viewerError.value = '';
  viewerHtml.value = '';
  try {
    const resp = await fetch(`${KL_API}/files/${encodeURIComponent(rawPath).replace(/%2F/g, '/')}`);
    const data = await resp.json();
    if (request !== fileRequest || disposed) return;
    if (!data.success) throw new Error(data.error || '读取失败');
    viewerHtml.value = elRenderMarkdown(data.content || '');
    viewerState.value = 'content';
    await nextTick();
    if (request === fileRequest && !disposed) decorateViewer();
  } catch (e) {
    if (request === fileRequest && !disposed) {
      viewerError.value = errorMessage(e);
      viewerState.value = 'error';
    }
  }
}

function onViewClick(ev: MouseEvent) {
  const anchor = (ev.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!anchor) return;
  const rawHref = anchor.getAttribute('href') || '';
  let href = rawHref;
  // platform-product.js 会在捕获阶段把页内锚点改写成同页绝对地址（带 platform_product）；
  // 这类链接仍是页内锚点，用回 hash 再判断。
  if (!rawHref.startsWith('#') && anchor.origin === window.location.origin && anchor.pathname === window.location.pathname && anchor.hash) {
    href = anchor.hash;
  }
  try {
    href = decodeURIComponent(href);
  } catch {
    /* 非法编码保持原样 */
  }
  if (href.startsWith('#')) {
    ev.preventDefault();
    const id = href.slice(1);
    const view = viewEl.value;
    const root = viewerInner.value;
    const target =
      root &&
      (root.querySelector(`[id="${cssEscapeId(id)}"]`) ||
        Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6')).find(
          (node) => (node.textContent || '').trim() === id,
        ));
    if (target && view) {
      const delta = target.getBoundingClientRect().top - view.getBoundingClientRect().top;
      view.scrollTo({ top: view.scrollTop + delta - 8, behavior: 'smooth' });
    }
    return;
  }
  if (elIsRelativeMd(href)) {
    ev.preventDefault();
    const resolved = elResolveRelativeFile(currentFile.value, href);
    if (resolved) void openFile(resolved);
  }
}

// ---------- 经验ID 深链 ----------

function loadIdIndex(): Promise<Record<string, string>> {
  if (!idIndexPromise) {
    idIndexPromise = fetch(`${KL_API}/ids`)
      .then((resp) => resp.json())
      .then((data) => (data && data.success && data.ids) || {})
      .catch(() => ({}));
  }
  return idIndexPromise;
}

async function openExperienceId(id: string): Promise<void> {
  const expId = String(id || '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(expId)) return;
  let filePath = '';
  try {
    const ids = await loadIdIndex();
    filePath = ids[expId] || '';
  } catch {
    /* 落到搜索兜底 */
  }
  if (!filePath) {
    try {
      const resp = await fetch(`${KL_API}/search?q=${encodeURIComponent(expId)}&limit=1`);
      const data = await resp.json();
      const hit = data && data.success && data.hits && data.hits[0];
      if (hit && hit.path) filePath = hit.path;
    } catch {
      /* 忽略，下面统一提示 */
    }
  }
  if (!filePath) {
    toast(`未在经验库中找到 ${expId}`, 'error');
    return;
  }
  await openFile(filePath);
  await nextTick();
  highlightExperienceId(viewerInner.value, expId);
}

// ---------- 搜索 ----------

function onSearchInput(value: string) {
  searchQuery.value = value;
  const q = value.trim();
  if (!q) {
    clearSearch(true);
    return;
  }
  if (searchTimer !== undefined) window.clearTimeout(searchTimer);
  // 输入停顿 300ms 再查，避免每敲一个字打一次接口
  searchTimer = window.setTimeout(() => {
    searchTimer = undefined;
    void runSearch(q);
  }, 300);
}

async function runSearch(q: string) {
  const seq = ++searchSeq;
  activeQuery.value = q;
  searchLoading.value = true;
  searchError.value = '';
  try {
    const resp = await fetch(`${KL_API}/search?q=${encodeURIComponent(q)}`);
    const data = await resp.json();
    if (seq !== searchSeq || disposed) return;
    if (!data.success) throw new Error(describeElError(data.error));
    searchData.value = data;
  } catch (e) {
    if (seq === searchSeq && !disposed) {
      searchData.value = null;
      searchError.value = errorMessage(e);
    }
  } finally {
    if (seq === searchSeq && !disposed) searchLoading.value = false;
  }
}

function clearSearch(silent: boolean) {
  if (searchTimer !== undefined) {
    window.clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  searchSeq++;
  if (!silent) searchQuery.value = '';
  activeQuery.value = '';
  searchLoading.value = false;
  searchError.value = '';
  searchData.value = null;
}

// ---------- 经验统计 ----------

async function loadStats(): Promise<void> {
  statsLoading.value = true;
  statsError.value = '';
  try {
    const resp = await fetch(`${KL_API}/stats`);
    const data = await resp.json();
    if (disposed) return;
    if (!data.success) throw new Error(describeElError(data.error));
    stats.value = data as ExperienceStats;
    syncWarning.value = elSyncWarningOf(data);
  } catch (e) {
    if (!disposed) statsError.value = errorMessage(e);
  } finally {
    if (!disposed) statsLoading.value = false;
  }
}

// ---------- 提交历史 ----------

async function loadCommits(): Promise<void> {
  commitsLoading.value = true;
  commitsError.value = '';
  try {
    // 只取最近 20 条做概览，完整历史去仓库看
    const resp = await fetch(`${KL_API}/commits?limit=20`);
    const data = await resp.json();
    if (disposed) return;
    if (!data.success) throw new Error(describeElError(data.error));
    commits.value = Array.isArray(data.commits) ? data.commits : [];
    commitLimit.value = Number(data.limit || 20);
    commitRepoUrl.value = String(data.repo_url || '').trim();
  } catch (e) {
    if (!disposed) commitsError.value = errorMessage(e);
  } finally {
    if (!disposed) commitsLoading.value = false;
  }
}

function isCommitExpanded(key: string): boolean {
  return expandedCommits.value.includes(key);
}

function toggleCommit(key: string) {
  expandedCommits.value = isCommitExpanded(key)
    ? expandedCommits.value.filter((item) => item !== key)
    : [...expandedCommits.value, key];
}

function onExpandedChange(keys: Array<string | number>) {
  expandedCommits.value = keys.map((key) => String(key));
}

function commitRowProps(row: ExperienceCommitView) {
  return {
    class: 'kb-commit-row',
    onClick: (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      // 展开箭头自带 toggle（naive-ui ExpandTrigger），这里不要再切一次，否则抵消
      if (target?.closest('button, a, .n-data-table-expand-trigger')) return;
      toggleCommit(row.key);
    },
  };
}

function renderCommitExpand(row: ExperienceCommitView) {
  const parts: ReturnType<typeof h>[] = [];
  if (row.message) {
    parts.push(
      h('div', { class: 'el-commit-msg' }, [
        h('div', { class: 'kb-muted' }, '提交信息'),
        h('pre', { class: 'el-commit-pre' }, row.message),
      ]),
    );
  }
  parts.push(
    h('div', { class: 'el-commit-files' }, [
      h('div', { class: 'kb-muted' }, `改动文件（${row.files.length}）`),
      ...(row.files.length
        ? row.files.map((file) => h('div', { class: 'el-commit-file' }, `· ${file}`))
        : [h('div', { class: 'kb-muted' }, '（合并提交或无文件变更）')]),
    ]),
  );
  if (row.authorEmail) {
    parts.push(h('div', { class: 'kb-muted el-commit-meta' }, `作者邮箱：${row.authorEmail}`));
  }
  if (row.sha || row.shortSha) {
    parts.push(
      h('div', { class: 'kb-muted el-commit-meta' }, [
        'commit：',
        h('span', { class: 'el-mono' }, row.sha || row.shortSha),
      ]),
    );
  }
  return h('div', { id: `el-commit-detail-${row.index}`, class: 'kb-commit-detail' }, parts);
}

// ---------- 让 AI 修改 ----------

function openAiSession(selection?: string) {
  const params = new URLSearchParams();
  params.set('tab', 'runtime');
  params.set('src', 'el');
  params.set('prompt', elBuildPrompt(currentFile.value, String(selection || '')));
  hideSelectionFloat();
  window.open(`#ai-assistant?${params.toString()}`, '_blank');
}

function openAiSelection() {
  const selected = pendingSelection;
  pendingSelection = '';
  openAiSession(selected);
}

// ---------- 选中文本浮层 ----------

function floatHostElement(): HTMLElement | null {
  // ref 挂在 NButton 组件上，拿到的是组件实例；真实 DOM 在 $el
  const value = floatEl.value as unknown as { $el?: Element; contains?: (node: Node | null) => boolean } | null;
  if (!value) return null;
  const el = value.$el ?? (value as unknown as Element);
  return el instanceof HTMLElement ? el : null;
}

function showSelectionFloat(x: number, y: number) {
  selectionFloat.value = { visible: true, left: 4, top: 4 };
  void nextTick(() => {
    const button = floatHostElement();
    const w = button?.offsetWidth || 96;
    const h = button?.offsetHeight || 28;
    const left = Math.min(x + 6, window.innerWidth - w - 8);
    const top = Math.min(y + 6, window.innerHeight - h - 8);
    selectionFloat.value = { visible: true, left: Math.max(4, left), top: Math.max(4, top) };
  });
}

function hideSelectionFloat() {
  if (selectionFloat.value.visible) selectionFloat.value = { ...selectionFloat.value, visible: false };
}

function onViewMouseUp(e: MouseEvent) {
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  const text = sel ? String(sel.toString() || '').trim() : '';
  const view = viewEl.value;
  // 选区必须落在正文区内，且不能是空选（单击会形成一个空选区）
  if (!text || !sel || !sel.rangeCount || !view || !view.contains(sel.anchorNode)) {
    hideSelectionFloat();
    return;
  }
  pendingSelection = text;
  showSelectionFloat(e.clientX, e.clientY);
}

function onDocumentMouseDown(ev: MouseEvent) {
  const target = ev.target as HTMLElement | null;
  // 点按钮（含 naive-ui 内部 span/icon）本身不收起；否则 mousedown 先把浮层隐藏，click 就落空了
  if (target && (target.closest?.('#el-sel-float') || floatHostElement()?.contains(target))) return;
  hideSelectionFloat();
}

function onWindowResize() {
  hideSelectionFloat();
}

// ---------- 生命周期 ----------

/** 进入页面 / 刷新：重新加载文件树、统计、提交历史；带 expId 时按深链定位。 */
async function activate(expId?: string) {
  const wanted = String(expId || '').trim().toLowerCase();
  const treePromise = loadFileTree();
  void loadStats();
  void loadCommits();
  await treePromise;
  if (wanted) await openExperienceId(wanted);
}

/** 页头刷新：重新拉取文件树、统计、提交历史（旧实现只刷新文件树）。 */
async function refresh() {
  await Promise.all([loadFileTree(), loadStats(), loadCommits()]);
}

onMounted(() => {
  collapsedDirs.value = readCollapsedDirs(localStorage.getItem(EL_TREE_COLLAPSED_KEY));
  document.addEventListener('mousedown', onDocumentMouseDown);
  window.addEventListener('resize', onWindowResize);
});

onBeforeUnmount(() => {
  disposed = true;
  fileRequest++;
  searchSeq++;
  if (searchTimer !== undefined) window.clearTimeout(searchTimer);
  document.removeEventListener('mousedown', onDocumentMouseDown);
  window.removeEventListener('resize', onWindowResize);
});

defineExpose({ activate, refresh, openFile, openExperienceId, openAiSession, openAiSelection });
</script>

<template>
  <div class="experience-library-panel">
    <div class="kb-reading">
      <aside class="kb-file-panel" aria-label="经验文件">
        <div class="kb-panel-top">
          <h2>经验文件</h2>
          <span id="el-head" class="kb-muted">{{ headText }}</span>
        </div>
        <div class="kb-search-bar">
          <NInput
            :value="searchQuery"
            size="small"
            placeholder="搜索经验内容"
            :input-props="{
              id: 'el-search-input',
              type: 'search',
              autocomplete: 'off',
              'aria-label': '搜索经验内容',
              title: '多个词用空格分隔',
            }"
            @update:value="onSearchInput"
          />
          <NButton
            v-show="clearVisible"
            id="el-search-clear"
            size="small"
            @click="clearSearch(false)"
            >清空</NButton
          >
        </div>
        <div id="el-sync-warning">
          <div v-if="syncWarning" class="pl-warn" role="status">
            {{ syncWarning.text }}
            <span v-if="syncWarning.head" style="opacity: 0.8"
              >（本地副本 {{ syncWarning.head }}）</span
            >
          </div>
        </div>
        <div class="kb-file-scroll">
          <div v-show="searchActive" id="el-search-results" aria-live="polite">
            <div v-if="searchLoading" class="loading el-search-state">
              <NSpin size="small">
                <template #description>搜索中...</template>
              </NSpin>
            </div>
            <p v-else-if="searchError" class="kb-error el-search-state">{{ searchError }}</p>
            <template v-else-if="searchData">
              <p v-if="!searchView.hits.length" class="kb-muted" role="status">
                {{ searchView.emptyText }}
              </p>
              <template v-else>
                <p class="kb-search-count kb-muted" role="status">{{ searchView.countText }}</p>
                <button
                  v-for="hit in searchView.hits"
                  :key="hit.path"
                  type="button"
                  class="kb-search-hit"
                  :data-search-path="hit.path"
                  @click="openFile(hit.path)"
                >
                  <strong>{{ hit.name }}</strong>
                  <span v-if="hit.dir" class="kb-muted">{{ hit.dir }}</span>
                  <span
                    v-for="(snippet, index) in hit.snippets"
                    :key="index"
                    class="kb-search-snippet"
                    :title="snippet.text"
                    >L{{ snippet.line }} · {{ snippet.text }}</span
                  >
                </button>
              </template>
            </template>
          </div>
          <div v-show="!searchActive" id="el-file-tree" :aria-busy="treeLoading ? 'true' : undefined">
            <div v-if="treeLoading" class="loading el-tree-state">
              <NSpin size="small">
                <template #description>加载中...</template>
              </NSpin>
            </div>
            <p v-else-if="treeError" class="kb-error el-tree-state">{{ treeError }}</p>
            <NEmpty v-else-if="!groups.length" size="small" description="暂无文件" />
            <template v-else>
              <div v-for="group in groups" :key="group.dir" class="el-dir">
                <button
                  type="button"
                  class="el-dir-head"
                  :data-dir="group.dir"
                  :aria-expanded="group.expanded ? 'true' : 'false'"
                  @click="toggleDir(group.dir)"
                >
                  <span aria-hidden="true">{{ group.expanded ? '▾' : '▸' }}</span>
                  <span>{{ group.dir }}</span>
                  <span class="kb-muted">{{ group.files.length }}</span>
                </button>
                <template v-if="group.expanded">
                  <button
                    v-for="file in group.files"
                    :key="file.path"
                    type="button"
                    class="el-file-item"
                    :aria-current="currentFile === file.path ? 'true' : 'false'"
                    :title="file.path"
                    @click="openFile(file.path)"
                  >
                    <span>{{ fileName(file.path) }}</span>
                    <span class="kb-muted">{{ file.size }} B</span>
                  </button>
                </template>
              </div>
            </template>
          </div>
        </div>
      </aside>

      <section class="kb-document" aria-labelledby="el-editor-title">
        <div class="kb-panel-top">
          <h2 id="el-editor-title">{{ editorTitle }}</h2>
          <NButton size="small" type="primary" class="el-ai-button" @click="openAiSession()">
            <template #icon><Pencil :size="14" aria-hidden="true" /></template>
            AI修改经验
          </NButton>
        </div>
        <div
          id="el-view"
          ref="viewEl"
          class="ai-message assistant"
          tabindex="0"
          role="region"
          aria-labelledby="el-editor-title"
          @click="onViewClick"
          @mouseup="onViewMouseUp"
          @scroll="hideSelectionFloat"
        >
          <div v-if="viewerState === 'empty'" class="el-view-state">
            <NEmpty size="small" description="选择经验文件查看正文" />
          </div>
          <div v-else-if="viewerState === 'loading'" class="el-view-state">
            <NSpin size="small">
              <template #description>读取正文…</template>
            </NSpin>
          </div>
          <p v-else-if="viewerState === 'error'" class="kb-error">读取失败：{{ viewerError }}</p>
          <div v-else ref="viewerInner" v-html="viewerHtml"></div>
        </div>
        <div class="kb-reading-hint kb-muted">选中正文可让 AI 修改对应段落。经验条目数量由平台自动同步。</div>
      </section>
    </div>

    <NCollapse class="kb-fold-panel">
      <NCollapseItem title="经验统计" name="stats">
        <p id="el-stats-note" class="kb-muted">{{ statsView.note }}</p>
        <div id="el-stats">
          <div v-if="statsLoading" class="loading el-stats-state">
            <NSpin size="small">
              <template #description>加载中...</template>
            </NSpin>
          </div>
          <p v-else-if="statsError" class="kb-error">{{ statsError }}</p>
          <template v-else-if="stats">
            <div class="kb-stats-grid">
              <div class="kb-stats-col">
                <NCard size="small" title="总览">
                  <div class="kb-kpi-row">
                    <NStatistic
                      v-for="kpi in statsView.kpis"
                      :key="kpi.label"
                      :label="kpi.label"
                      size="small"
                    >
                      <span class="el-kpi-value" :style="{ color: kpi.color }">{{ kpi.value }}</span>
                    </NStatistic>
                  </div>
                </NCard>
                <div class="kb-stats-grid">
                  <NCard size="small" title="结论分布">
                    <p v-if="statsView.conclusionEmpty" class="kb-muted">（无）</p>
                    <div v-for="bar in statsView.conclusionBars" :key="bar.key" class="el-stat-bar">
                      <span class="el-stat-label">{{ bar.label }}</span>
                      <NProgress
                        type="line"
                        :percentage="bar.pct"
                        :show-indicator="false"
                        :color="bar.color"
                        :height="8"
                      />
                      <span class="el-stat-value"
                        >{{ bar.value }}<span class="kb-muted"> · {{ bar.pct }}%</span></span
                      >
                    </div>
                  </NCard>
                  <NCard size="small" title="产品覆盖">
                    <div v-for="bar in statsView.envBars" :key="bar.key" class="el-stat-bar">
                      <span class="el-stat-label">{{ bar.label }}</span>
                      <NProgress
                        type="line"
                        :percentage="bar.pct"
                        :show-indicator="false"
                        :color="bar.color"
                        :height="8"
                      />
                      <span class="el-stat-value"
                        >{{ bar.value }}<span class="kb-muted"> · {{ bar.pct }}%</span></span
                      >
                    </div>
                  </NCard>
                </div>
              </div>
              <NCard size="small" title="按人">
                <template #header-extra>
                  <div class="el-window-bar">
                    <span v-if="statsView.windowSummary" class="el-window-summary">
                      {{ statsView.windowSummary.label }}：
                      <span class="el-act-add">+{{ statsView.windowSummary.add }}</span>
                      <span class="el-act-mod">~{{ statsView.windowSummary.modify }}</span>
                      <span class="kb-muted">（新增 · 修改；分类 = 窗口内新增）</span>
                      <span v-if="statsView.windowSummary.approximate" class="kb-muted"
                        >（文件级近似）</span
                      >
                    </span>
                    <div v-if="statsView.windowOptions.length" class="el-window-buttons">
                      <NButton
                        v-for="option in statsView.windowOptions"
                        :key="option.key"
                        size="tiny"
                        :type="statWindow === option.key ? 'primary' : 'default'"
                        @click="statWindow = option.key"
                        >{{ option.label }}</NButton
                      >
                    </div>
                  </div>
                </template>
                <p v-if="statsView.authorEmptyText" class="kb-muted">
                  {{ statsView.authorEmptyText }}
                </p>
                <NDataTable
                  v-else-if="statsView.authorRows.length"
                  :columns="authorColumns"
                  :data="statsView.authorRows"
                  :row-key="(row: ExperienceAuthorRow) => row.name"
                  :row-props="(row: ExperienceAuthorRow) => ({ class: row.isTotal ? 'el-author-total' : '' })"
                  size="small"
                  :bordered="false"
                  :pagination="false"
                />
              </NCard>
            </div>
          </template>
        </div>
      </NCollapseItem>
      <NCollapseItem title="提交历史" name="commits">
        <p id="el-commit-more" class="kb-muted">
          仅展示最近 {{ commitLimit }} 条
          <template v-if="commitRepoUrl"
            >，查看更多请到
            <a :href="commitRepoUrl" target="_blank" rel="noopener noreferrer" class="el-repo-link"
              >经验仓库</a
            ></template
          >
        </p>
        <div class="kb-commit-scroll">
          <div v-if="commitsLoading" class="loading el-commits-state">
            <NSpin size="small">
              <template #description>加载中...</template>
            </NSpin>
          </div>
          <p v-else-if="commitsError" class="kb-error">{{ commitsError }}</p>
          <p v-else-if="!commitViews.length" class="kb-muted">暂无提交</p>
          <NDataTable
            v-else
            :columns="commitColumns"
            :data="commitViews"
            :row-key="(row: ExperienceCommitView) => row.key"
            :expanded-row-keys="expandedCommits"
            :row-props="commitRowProps"
            size="small"
            :bordered="false"
            :pagination="false"
            @update:expanded-row-keys="onExpandedChange"
          />
        </div>
      </NCollapseItem>
    </NCollapse>

    <Teleport to="body">
      <NButton
        v-show="selectionFloat.visible"
        id="el-sel-float"
        ref="floatEl"
        type="primary"
        size="tiny"
        :style="{
          position: 'fixed',
          zIndex: 9998,
          left: `${selectionFloat.left}px`,
          top: `${selectionFloat.top}px`,
        }"
        @click="openAiSelection"
        >✎ 让 AI 修改</NButton
      >
    </Teleport>
  </div>
</template>

<style scoped>
/* 仅布局：样式基线与组件视觉由 naive-ui 主题与全局 CSS 提供。 */
.experience-library-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
}
/* 阅读区（左文件树 + 右正文）撑满选项卡到统计/提交历史之间的可用高度；
   全局 pages.css 的 59vh 固定高度不再使用，避免上下留白、内容受限。
   父容器定高后 flex-basis:0 让高度由可用空间分配；显式 min-height 同时覆盖
   flex 项默认的 min-height:auto（否则长正文/长文件树会把阅读区撑高，正文应只在
   #el-view 内滚动）并给出与视口对应的下限（展开统计/提交历史时阅读区不被压矮）。 */
.kb-reading {
  flex: 1 0 0;
  min-height: max(clamp(420px, 59vh, 740px), calc(100vh - 318px));
  margin-bottom: 14px;
  grid-template-rows: minmax(0, 1fr);
}
.kb-file-panel,
.kb-document {
  height: auto;
  min-height: 0;
  min-width: 0;
}
@media (max-width: 760px) {
  .kb-reading {
    flex: none;
    min-height: 0;
    grid-template-rows: auto auto;
  }
  .kb-file-panel { height: 250px; }
  .kb-document { height: 510px; }
}
.kb-search-bar :deep(.n-input) {
  flex: 1;
  min-width: 0;
  --n-height: 34px !important;
  --n-font-size: 13px !important;
  --n-padding-left: 12px !important;
  --n-padding-right: 12px !important;
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--c) !important;
  --n-border-radius: 6px !important;
  --n-color: var(--surface-3) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-3) !important;
  --n-text-color: var(--t) !important;
  --n-placeholder-color: var(--t2) !important;
  --n-box-shadow-focus: 0 0 0 3px rgba(0, 212, 255, 0.15) !important;
  --n-caret-color: var(--c) !important;
}
.kb-search-bar :deep(.n-input input:focus-visible) {
  outline: none !important;
}
.el-search-state,
.el-tree-state,
.el-stats-state,
.el-commits-state {
  padding: 12px;
}
.el-ai-button {
  flex: none;
}
.el-view-state {
  padding: 24px 0;
  text-align: center;
}
.kb-stats-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.kb-stats-grid {
  align-items: stretch;
}
.kb-kpi-row {
  display: flex;
  align-items: stretch;
  gap: 10px;
  flex-wrap: wrap;
}
.kb-kpi-row > * {
  flex: 1 1 0;
  min-width: 0;
  text-align: center;
}
.el-kpi-value {
  font-size: 24px;
  font-weight: 700;
  line-height: 1.2;
}
.el-stat-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
}
.el-stat-label {
  flex: 0 0 64px;
  font-size: 12px;
}
.el-stat-bar :deep(.n-progress) {
  flex: 1;
  min-width: 0;
}
.el-stat-value {
  flex: 0 0 64px;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
}
.el-window-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.el-window-summary {
  font-size: 11.5px;
  white-space: nowrap;
}
.el-window-buttons {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
}
.el-act-add {
  color: var(--g);
  font-weight: 600;
}
.el-act-mod {
  color: var(--y);
  font-weight: 600;
}
.el-author-total :deep(td) {
  font-weight: 600;
}
.el-commit-msg {
  padding-top: 8px;
}
.el-commit-pre {
  margin: 0;
  padding: 8px;
  background: var(--surface-3);
  border-radius: 6px;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
}
.el-commit-files {
  padding-top: 8px;
}
.el-commit-file {
  font-size: 11.5px;
  word-break: break-all;
}
.el-commit-meta {
  padding-top: 4px;
  font-size: 11px;
}
.el-mono {
  font-family: ui-monospace, Menlo, monospace;
}
.el-repo-link {
  color: var(--c);
}
</style>
