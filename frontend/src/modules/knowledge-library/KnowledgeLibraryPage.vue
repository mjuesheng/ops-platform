<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { NButton, NFlex } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import ExperienceLibraryPanel from './ExperienceLibraryPanel.vue';
import ProductLibraryPanel from '../product-library/ProductLibraryPanel.vue';
import { readExpIdFromHash } from './knowledgeLibraryModel';

/**
 * 知识库页面（原 Web_UI/app.html 静态结构 + experience-library.js 的 Vue 迁移）。
 *
 * 页面头部与两个标签页（运维经验库 / 产品知识库）由本组件负责：
 *  - 仍保留 window.switchKbTab / kbRefresh / destroyProductLibraryPage 全局桥
 *    （旧调用点与 e2e 继续可用）
 *  - 经验库与产品知识库都通过组件方法驱动，不再互相直接改 DOM
 *  - 页面在 #page-cache 中时由 nav 的 knowledge-library-activate 事件触发加载
 */

type WindowBridge = Window & {
  goBackToPreviousPage?: () => void;
  switchKbTab?: (name: string) => void;
  kbRefresh?: () => unknown;
  destroyProductLibraryPage?: () => void;
  elOpenAiSession?: (selection?: string) => void;
  elOpenAiSessionForSelection?: () => void;
};

const win = window as unknown as WindowBridge;

const activeTab = ref<'experience' | 'product'>('experience');
const refreshing = ref(false);
const experienceRef = ref<InstanceType<typeof ExperienceLibraryPanel> | null>(null);
const productRef = ref<InstanceType<typeof ProductLibraryPanel> | null>(null);

function switchKbTab(name: string) {
  const isProduct = name === 'product';
  activeTab.value = isProduct ? 'product' : 'experience';
  if (isProduct) {
    productRef.value?.activate();
  } else {
    productRef.value?.closeDetail();
  }
}

function switchTab(name: 'experience' | 'product') {
  switchKbTab(name);
}

/** 进入知识库页面：回到经验标签，刷新数据；带 expId 时按深链定位。 */
function activate() {
  activeTab.value = 'experience';
  const expId = readExpIdFromHash(window.location.hash);
  void experienceRef.value?.activate(expId);
}

/** 离开知识库页面：产品知识库重置（关闭抽屉，下次进入重新初始化）。 */
function deactivate() {
  productRef.value?.reset();
}

async function kbRefresh() {
  if (activeTab.value === 'product') return productRef.value?.refresh();
  return experienceRef.value?.refresh();
}

async function refreshHeader() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await kbRefresh();
  } finally {
    refreshing.value = false;
  }
}

function destroyProductLibraryPage() {
  productRef.value?.reset();
}

function goBack() {
  win.goBackToPreviousPage?.();
}

function elOpenAiSession(selection?: string) {
  experienceRef.value?.openAiSession(selection);
}

function elOpenAiSessionForSelection() {
  experienceRef.value?.openAiSelection();
}

function registerBridges() {
  win.switchKbTab = switchKbTab;
  win.kbRefresh = kbRefresh;
  win.destroyProductLibraryPage = destroyProductLibraryPage;
  win.elOpenAiSession = elOpenAiSession;
  win.elOpenAiSessionForSelection = elOpenAiSessionForSelection;
}

function unregisterBridges() {
  if (win.switchKbTab === switchKbTab) delete win.switchKbTab;
  if (win.kbRefresh === kbRefresh) delete win.kbRefresh;
  if (win.destroyProductLibraryPage === destroyProductLibraryPage) delete win.destroyProductLibraryPage;
  if (win.elOpenAiSession === elOpenAiSession) delete win.elOpenAiSession;
  if (win.elOpenAiSessionForSelection === elOpenAiSessionForSelection) delete win.elOpenAiSessionForSelection;
}

onMounted(() => {
  registerBridges();
  window.addEventListener('knowledge-library-activate', activate);
  window.addEventListener('knowledge-library-deactivate', deactivate);
  const page = document.getElementById('page-experience-library');
  if (!page || !page.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('knowledge-library-activate', activate);
  window.removeEventListener('knowledge-library-deactivate', deactivate);
  unregisterBridges();
  productRef.value?.reset();
});

defineExpose({ switchKbTab, kbRefresh, activate, deactivate });
</script>

<template>
  <article class="knowledge-library-page">
    <header class="header">
      <h1>知识库</h1>
      <NFlex align="center" :size="8" wrap>
        <NButton size="small" @click="goBack">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回
        </NButton>
        <NButton
          size="small"
          data-action="refresh"
          :loading="refreshing"
          :disabled="refreshing"
          @click="refreshHeader"
        >
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
      </NFlex>
    </header>
    <nav class="kb-tabs" role="group" aria-label="知识库分类">
      <button
        type="button"
        class="kb-tab"
        :class="{ active: activeTab === 'experience' }"
        id="kb-tab-experience"
        :aria-pressed="activeTab === 'experience' ? 'true' : 'false'"
        aria-controls="kb-panel-experience"
        @click="switchTab('experience')"
      >
        运维经验库
      </button>
      <button
        type="button"
        class="kb-tab"
        :class="{ active: activeTab === 'product' }"
        id="kb-tab-product"
        :aria-pressed="activeTab === 'product' ? 'true' : 'false'"
        aria-controls="kb-panel-product"
        @click="switchTab('product')"
      >
        产品知识库
      </button>
    </nav>
    <section
      v-show="activeTab === 'experience'"
      id="kb-panel-experience"
      aria-labelledby="kb-tab-experience"
    >
      <ExperienceLibraryPanel ref="experienceRef" />
    </section>
    <section v-show="activeTab === 'product'" id="kb-panel-product" aria-labelledby="kb-tab-product">
      <ProductLibraryPanel ref="productRef" />
    </section>
  </article>
</template>

<style scoped>
/* 仅布局：宿主元素在 app.html 里设为 flex 容器，这里补页面根高度与 header 定位。 */
.knowledge-library-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.knowledge-library-page > .header {
  flex: none;
  align-items: center;
  gap: 10px 18px;
  margin: 0 0 var(--section-gap, 16px);
  padding: 0;
  border-bottom: 0;
}
.knowledge-library-page > .kb-tabs {
  flex: none;
}
</style>
