<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { NButton, NInput, NSpin } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import {
  ML_API,
  defaultSpecId,
  mlCapabilityRows,
  mlFieldMeta,
  mlFmtValue,
  mlGroupsOf,
  mlModelHit,
  mlNum,
  mlVisibleModels,
  type MlCatalog,
  type MlField,
  type MlInterface,
  type MlSpec,
} from './modelLibraryModel';

/**
 * 模型库（只读，原 Web_UI/pages/model-library.js 的 Vue 迁移）。
 *
 * 行为与原实现一致：
 *  - 模型 → 分组 → typed 类型目录；右侧接口与 Input/Output 字段表
 *  - 搜索模型、类型、字段（search_terms）；模型筛选；目录展开/折叠
 *  - 「使用场景」只留占位说明
 *  - 接口返回/错误文案与旧实现一致
 */

const catalog = shallowRef<MlCatalog | null>(null);
const loadingCatalog = ref(false);
const catalogError = ref('');
const search = ref('');
const modelFilter = ref('');
const activeSpec = ref('');
const activeTab = ref<'specs' | 'scenes'>('specs');
const specTitle = ref('未选择类型');
const specLoading = ref(false);
const specError = ref('');
const specData = shallowRef<MlSpec | null>(null);
const expandedModels = reactive(new Set<string>());
const expandedCats = reactive(new Set<string>());
const subText = ref('按模型与接口查看类型定义');

let catalogRequest = 0;
let specRequest = 0;
let catalogAbort: AbortController | undefined;
let specAbort: AbortController | undefined;

const qNorm = computed(() => search.value.trim().toLowerCase());

const indexModels = computed(() => {
  if (!catalog.value) return [];
  const q = qNorm.value;
  const visible = catalog.value.models.filter((m) => !q || mlModelHit(m, q));
  return [
    { key: '', title: '全部模型', spec_count: catalog.value.summary.specs, description: '' },
    ...visible,
  ];
});

const indexActiveKey = computed(() => (qNorm.value ? '' : modelFilter.value));

interface TreeGroup {
  group: string;
  key: string;
  specs: MlSpec[];
  open: boolean;
}
interface TreeModel {
  model: MlCatalog['models'][number];
  count: number;
  expanded: boolean;
  groups: TreeGroup[];
}

const visibleModels = computed(() =>
  catalog.value ? mlVisibleModels(catalog.value, modelFilter.value, search.value) : [],
);

const treeModels = computed<TreeModel[]>(() => {
  const q = qNorm.value;
  return visibleModels.value.map((model) => {
    const groupsMap = mlGroupsOf(model, q);
    const groups: TreeGroup[] = Array.from(groupsMap.entries()).map(([group, specs]) => {
      const key = `${model.key}/${group}`;
      return { group, key, specs, open: Boolean(q) || expandedCats.has(key) };
    });
    const count = groups.reduce((n, g) => n + g.specs.length, 0);
    return {
      model,
      count,
      expanded: Boolean(q) || expandedModels.has(model.key),
      groups,
    };
  });
});

const treeCount = computed(() =>
  treeModels.value.reduce((total, item) => total + item.count, 0),
);

const treeCountLabel = computed(() => {
  if (!catalog.value) return '';
  return `${qNorm.value ? '全库检索 · ' : ''}${mlNum(treeCount.value)} 个类型`;
});

const specMeta = computed<string[]>(() => {
  const spec = specData.value;
  if (!spec) return [];
  const products = (spec.products || []).join('、') || '未标注产品';
  return [spec.model_title, spec.group || '未分类', products].filter(Boolean) as string[];
});

const capabilityRows = computed(() => mlCapabilityRows(specData.value?.capability));

const sourceLine = computed(() => {
  const spec = specData.value;
  if (!spec) return '';
  const parts: string[] = [];
  if (spec.script) parts.push(`脚本 ${spec.script}`);
  if (spec.handler) parts.push(`Handler ${spec.handler}`);
  return parts.join('；');
});

const interfaces = computed<MlInterface[]>(() => specData.value?.interfaces || []);

const hasSummary = computed(
  () => Boolean(specData.value?.docstring || sourceLine.value || capabilityRows.value.length),
);

const scenesNote = computed(
  () =>
    catalog.value?.usage_scenarios?.note
    || '使用场景说明整理中，后续补充。',
);

async function loadCatalog() {
  catalogAbort?.abort();
  const controller = new AbortController();
  catalogAbort = controller;
  const request = ++catalogRequest;
  loadingCatalog.value = true;
  catalogError.value = '';
  try {
    const resp = await fetch(ML_API, { headers: { Accept: 'application/json' }, signal: controller.signal });
    const body = await resp.json();
    if (!resp.ok || !body.success) throw new Error(body.message || `HTTP ${resp.status}`);
    if (!body.data?.summary || !Array.isArray(body.data.models)) {
      throw new Error('服务返回的模型目录不完整，请刷新重试。');
    }
    if (request !== catalogRequest) return;
    const data = body.data as MlCatalog;
    catalog.value = data;
    modelFilter.value = '';
    expandedModels.clear();
    expandedCats.clear();
    const s = data.summary;
    subText.value = `${mlNum(s.models)} 个模型 · ${mlNum(s.specs)} 个类型 · ${mlNum(s.interfaces)} 个接口`;
    loadingCatalog.value = false;
    const first = defaultSpecId(data);
    if (first) await openSpec(first);
  } catch (e) {
    if (request !== catalogRequest) return;
    catalogError.value = `模型库加载失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (request === catalogRequest) {
      loadingCatalog.value = false;
      if (catalogAbort === controller) catalogAbort = undefined;
    }
  }
}

function reload() {
  catalogAbort?.abort();
  catalogAbort = undefined;
  specAbort?.abort();
  specAbort = undefined;
  catalog.value = null;
  activeSpec.value = '';
  specRequest++;
  void loadCatalog();
}

function toggleModel(key: string) {
  if (expandedModels.has(key)) expandedModels.delete(key);
  else expandedModels.add(key);
}

function toggleCat(key: string) {
  if (expandedCats.has(key)) expandedCats.delete(key);
  else expandedCats.add(key);
}

async function selectModel(key: string) {
  const wasActive = modelFilter.value === key;
  modelFilter.value = wasActive ? '' : key;
  if (key) expandedModels.add(key);
  if (key && !wasActive) {
    const model = catalog.value?.models.find((m) => m.key === key);
    if (model && model.specs.length) {
      await openSpec(model.specs[0].id);
      return;
    }
  }
}

async function openSpec(id: string) {
  if (!id) return;
  specAbort?.abort();
  const controller = new AbortController();
  specAbort = controller;
  activeSpec.value = id;
  const request = ++specRequest;
  const modelKey = id.split('/')[0];
  expandedModels.add(modelKey);
  const model = catalog.value?.models.find((m) => m.key === modelKey);
  const spec = model && model.specs.find((s) => s.id === id);
  if (spec) expandedCats.add(`${modelKey}/${spec.group || '未分类'}`);
  specTitle.value = spec?.name || id;
  specError.value = '';
  specData.value = null;
  specLoading.value = true;
  try {
    const resp = await fetch(`${ML_API}/spec?id=${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const body = await resp.json();
    if (!resp.ok || !body.success) throw new Error(body.message || `HTTP ${resp.status}`);
    if (request === specRequest) {
      specData.value = body.data;
      specTitle.value = body.data?.name || id;
    }
  } catch (e) {
    if (request === specRequest) {
      specError.value = e instanceof Error ? e.message : String(e);
    }
  } finally {
    if (request === specRequest) {
      specLoading.value = false;
      if (specAbort === controller) specAbort = undefined;
    }
  }
}

function switchTab(tab: 'specs' | 'scenes') {
  activeTab.value = tab === 'scenes' ? 'scenes' : 'specs';
}

function goBack() {
  const fn = (window as unknown as { goBackToPreviousPage?: () => void }).goBackToPreviousPage;
  if (typeof fn === 'function') fn();
  else history.back();
}

function fieldMeta(f: MlField): string {
  return mlFieldMeta(f);
}

function activate() {
  if (!catalog.value && !loadingCatalog.value) void loadCatalog();
}

onMounted(() => {
  window.addEventListener('model-library-activate', activate);
  const page = document.getElementById('page-model-library');
  if (!page || !page.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('model-library-activate', activate);
  catalogAbort?.abort();
  catalogAbort = undefined;
  specAbort?.abort();
  specAbort = undefined;
  catalogRequest++;
  specRequest++;
});
</script>

<template>
  <article class="model-library-page">
    <div class="header">
      <div>
        <h1>模型库</h1>
        <p class="sub" id="ml-sub">{{ subText }}</p>
      </div>
      <div class="btn-group">
        <NButton size="small" @click="goBack">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回
        </NButton>
        <NButton size="small" @click="reload">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </div>
    </div>

    <nav class="env-tabs ml-tabs" aria-label="模型库视图">
      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'specs' }"
        id="ml-tab-specs"
        :aria-pressed="activeTab === 'specs'"
        aria-controls="ml-panel-specs"
        @click="switchTab('specs')"
      >模型定义</button>
      <button
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === 'scenes' }"
        id="ml-tab-scenes"
        :aria-pressed="activeTab === 'scenes'"
        aria-controls="ml-panel-scenes"
        @click="switchTab('scenes')"
      >使用场景</button>
    </nav>

    <section id="ml-panel-specs" aria-labelledby="ml-tab-specs" :hidden="activeTab !== 'specs'">
      <div id="ml-index" role="group" aria-label="模型筛选">
        <div v-if="loadingCatalog" class="loading"><NSpin size="small" /></div>
        <div v-else-if="catalogError" class="ml-error">{{ catalogError }}</div>
        <template v-else-if="catalog">
          <button
            v-for="m in indexModels"
            :key="m.key"
            type="button"
            class="ml-index-model"
            data-ml-action="filter"
            :data-ml-key="m.key"
            :aria-pressed="indexActiveKey === m.key"
            :title="m.description || m.title"
            @click="selectModel(m.key)"
          >
            <span class="ml-index-title">{{ m.title }}</span>
            <span class="ml-index-sub">{{ mlNum(m.spec_count) }}</span>
          </button>
        </template>
        <div v-else class="loading"><NSpin size="small" /></div>
      </div>

      <div id="ml-specs-row">
        <aside id="ml-tree-panel" aria-labelledby="ml-catalog-title">
          <div class="ml-catalog-head">
            <h2 id="ml-catalog-title">类型目录</h2>
            <span id="ml-count" aria-live="polite">{{ treeCountLabel }}</span>
            <NInput
              v-model:value="search"
              placeholder="搜索模型、类型或字段"
              :input-props="{ id: 'ml-search-input', 'aria-label': '搜索模型、类型或字段', autocomplete: 'off', type: 'search' }"
            />
          </div>
          <div id="ml-tree">
            <div v-if="loadingCatalog" class="loading"><NSpin size="small" /></div>
            <p v-else-if="!catalogError && treeCount === 0" class="ml-empty">没有匹配的类型。</p>
            <template v-else-if="catalog">
              <div v-for="tm in treeModels" :key="tm.model.key" class="ml-model-group">
                <button
                  type="button"
                  class="ml-model-head"
                  data-ml-action="model"
                  :data-ml-key="tm.model.key"
                  :aria-expanded="tm.expanded"
                  @click="toggleModel(tm.model.key)"
                >
                  <span class="ml-caret" aria-hidden="true">{{ tm.expanded ? '▾' : '▸' }}</span>
                  <span class="ml-group-title">{{ tm.model.title }}</span>
                  <span class="ml-badge">{{ mlNum(tm.count) }}</span>
                </button>
                <div class="ml-cat-list" :hidden="!tm.expanded">
                  <template v-for="g in tm.groups" :key="g.key">
                    <button
                      type="button"
                      class="ml-cat-head"
                      data-ml-action="group"
                      :data-ml-key="g.key"
                      :aria-expanded="g.open"
                      @click="toggleCat(g.key)"
                    >
                      <span class="ml-caret" aria-hidden="true">{{ g.open ? '▾' : '▸' }}</span>
                      <span class="ml-group-title">{{ g.group }}</span>
                      <span class="ml-badge">{{ mlNum(g.specs.length) }}</span>
                    </button>
                    <div class="ml-cat-list" :hidden="!g.open">
                      <button
                        v-for="spec in g.specs"
                        :key="spec.id"
                        type="button"
                        class="ml-spec-item"
                        data-ml-action="spec"
                        :data-ml-key="spec.id"
                        :aria-current="activeSpec === spec.id ? 'true' : 'false'"
                        :title="spec.name"
                        @click="openSpec(spec.id)"
                      >
                        <span class="ml-spec-n">{{ spec.name }}</span>
                      </button>
                    </div>
                  </template>
                </div>
              </div>
            </template>
          </div>
        </aside>

        <section id="ml-spec-panel" aria-labelledby="ml-spec-title">
          <div id="ml-spec-head">
            <div>
              <div id="ml-spec-meta"><span v-for="(fact, idx) in specMeta" :key="idx">{{ fact }}</span></div>
              <h2 id="ml-spec-title">{{ specTitle }}</h2>
            </div>
            <span class="ml-readonly">只读</span>
          </div>
          <div id="ml-spec-view" :aria-busy="specLoading ? 'true' : undefined">
            <div v-if="specLoading" class="loading"><NSpin size="small" /></div>
            <div v-else-if="specError" class="ml-error">类型加载失败：{{ specError }}</div>
            <template v-else-if="specData">
              <section v-if="hasSummary" class="ml-spec-summary" aria-label="类型说明">
                <p v-if="specData.docstring" class="ml-spec-doc">{{ specData.docstring }}</p>
                <p v-if="sourceLine" class="ml-source-line">{{ sourceLine }}</p>
                <div v-if="capabilityRows.length" class="ml-cap">
                  <div v-for="([label, text], idx) in capabilityRows" :key="idx" class="ml-cap-row">
                    <span class="ml-cap-label">{{ label }}</span>
                    <span class="ml-cap-text">{{ text }}</span>
                  </div>
                </div>
              </section>
              <template v-if="interfaces.length">
                <section v-for="(it, iIdx) in interfaces" :key="`${it.name}-${iIdx}`" class="ml-iface">
                  <div class="ml-iface-head">
                    <h3 class="ml-iface-name">{{ it.name }}</h3>
                    <span class="ml-iface-count">入参 {{ it.input ? it.input.fields.length : 0 }} · 出参 {{ it.output ? it.output.fields.length : 0 }}</span>
                  </div>
                  <div v-if="it.input" class="ml-io">
                    <div class="ml-io-title">
                      入参 <span class="ml-io-name">{{ it.input.name || '' }}</span>
                      <span class="ml-iface-count">{{ it.input.fields.length }} 字段</span>
                    </div>
                    <div class="ml-table-wrap" tabindex="0" role="region" aria-label="入参字段表">
                      <table class="ml-field-table" aria-label="入参字段">
                        <thead><tr><th scope="col">字段</th><th scope="col">类型</th><th scope="col">必填</th><th scope="col">默认值</th><th scope="col">说明</th></tr></thead>
                        <tbody>
                          <template v-if="it.input.fields.length">
                            <tr v-for="(f, fIdx) in it.input.fields" :key="`${f.name}-${fIdx}`">
                              <td class="ml-field-name">{{ f.name }}</td>
                              <td class="ml-field-type">{{ f.type }}</td>
                              <td><span class="ml-field-req" :class="f.required ? 'yes' : 'no'">{{ f.required ? '必填' : '—' }}</span></td>
                              <td class="ml-field-default" :title="mlFmtValue(f.default)">{{ mlFmtValue(f.default) }}</td>
                              <td class="ml-field-desc">{{ f.description || '—' }}<span v-if="fieldMeta(f)" class="ml-field-meta">{{ fieldMeta(f) }}</span></td>
                            </tr>
                          </template>
                          <tr v-else><td colspan="5" class="ml-empty">无字段</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div v-if="it.output" class="ml-io">
                    <div class="ml-io-title">
                      出参 <span class="ml-io-name">{{ it.output.name || '' }}</span>
                      <span class="ml-iface-count">{{ it.output.fields.length }} 字段</span>
                    </div>
                    <div class="ml-table-wrap" tabindex="0" role="region" aria-label="出参字段表">
                      <table class="ml-field-table" aria-label="出参字段">
                        <thead><tr><th scope="col">字段</th><th scope="col">类型</th><th scope="col">必填</th><th scope="col">默认值</th><th scope="col">说明</th></tr></thead>
                        <tbody>
                          <template v-if="it.output.fields.length">
                            <tr v-for="(f, fIdx) in it.output.fields" :key="`${f.name}-${fIdx}`">
                              <td class="ml-field-name">{{ f.name }}</td>
                              <td class="ml-field-type">{{ f.type }}</td>
                              <td><span class="ml-field-req" :class="f.required ? 'yes' : 'no'">{{ f.required ? '必填' : '—' }}</span></td>
                              <td class="ml-field-default" :title="mlFmtValue(f.default)">{{ mlFmtValue(f.default) }}</td>
                              <td class="ml-field-desc">{{ f.description || '—' }}<span v-if="fieldMeta(f)" class="ml-field-meta">{{ fieldMeta(f) }}</span></td>
                            </tr>
                          </template>
                          <tr v-else><td colspan="5" class="ml-empty">无字段</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              </template>
              <p v-else class="ml-empty">该类型没有声明接口。</p>
            </template>
            <p v-else class="ml-empty">从类型目录选择一个类型。</p>
          </div>
        </section>
      </div>
    </section>

    <section id="ml-panel-scenes" aria-labelledby="ml-tab-scenes" :hidden="activeTab !== 'scenes'">
      <div id="ml-scenes"><p class="ml-scene-note">{{ scenesNote }}</p></div>
    </section>
  </article>
</template>

<style scoped>
/* 仅布局：LegacyWidgets 的宿主元素在 app.html 里设为 flex 容器，这里补页面根高度与 header 定位 */
.model-library-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.model-library-page > .header {
  flex: none;
  align-items: center;
  gap: 10px 18px;
  margin: 0;
  padding: 0;
  border-bottom: 0;
}
/* 旧搜索框是 input.filter-input（34px 高、带边框、13px 字）；用 naive-ui 的 CSS 变量在
   包装层还原，让 placeholder/文字/内边距都由 naive-ui 自己排版，避免只改内层 input 导致
   占位文字贴边溢出。 */
.model-library-page .ml-catalog-head :deep(.n-input) {
  grid-column: 1 / -1;
  width: 100%;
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
</style>
