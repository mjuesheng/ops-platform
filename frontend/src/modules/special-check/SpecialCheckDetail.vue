<script setup lang="ts">
import { computed } from 'vue';
import {
  NAlert,
  NButton,
  NCard,
  NCollapse,
  NCollapseItem,
  NDescriptions,
  NDescriptionsItem,
  NFlex,
  NSpin,
  NText,
} from 'naive-ui';
import { scCodeBlocks, scDetailMeta, type CheckItem } from './specialCheckModel';

/**
 * 专项检查详情内容（放在 naive-ui NDrawerContent 里）。
 * 排版用组件库：NDescriptions 展示属性，NCard 承载代码块，NCollapse 收纳原始配置。
 */
const props = defineProps<{
  item: CheckItem | null;
  loading: boolean;
  error: string;
  copiedTitle: string;
}>();

const emit = defineEmits<{
  copy: [title: string, value: string];
  ai: [];
}>();

const metaRows = computed(() => (props.item ? scDetailMeta(props.item) : []));
const codeBlocks = computed(() => (props.item ? scCodeBlocks(props.item) : []));
const rawJson = computed(() => (props.item ? JSON.stringify(props.item.raw ?? null, null, 2) : ''));
const title = computed(() => props.item?.name || '(未命名检查项)');
</script>

<template>
  <div id="sc-detail" class="sc-detail" role="dialog" aria-label="检查项详情">
    <NFlex v-if="loading" class="sc-detail-state" align="center" justify="center" :size="8" role="status">
      <NSpin size="small" />
      <span>正在加载检查项…</span>
    </NFlex>
    <NAlert v-else-if="error" type="error" role="alert" :show-icon="false" class="sc-detail-error">
      加载失败：{{ error }}
    </NAlert>
    <template v-else-if="item">
      <NFlex class="sc-detail-head" justify="space-between" align="start" :size="16" wrap>
        <div class="sc-detail-title">
          <NText class="sc-id-badge">序号 {{ item.id }}</NText>
          <h2 class="sc-detail-name">{{ title }}</h2>
          <p v-if="item.description" class="sc-detail-desc">{{ item.description }}</p>
        </div>
        <NButton type="primary" size="small" @click="emit('ai')">让 AI 修改此项</NButton>
      </NFlex>

      <section class="sc-attributes" aria-labelledby="sc-attributes-title">
        <h3 id="sc-attributes-title">适用属性</h3>
        <NDescriptions
          class="sc-meta-grid"
          bordered
          :column="3"
          size="small"
          label-placement="top"
        >
          <NDescriptionsItem
            v-for="row in metaRows"
            :key="row.label"
            :label="row.label"
          >{{ row.value }}</NDescriptionsItem>
        </NDescriptions>
      </section>

      <NCard
        v-for="block in codeBlocks"
        :key="block.title"
        size="small"
        class="sc-section"
      >
        <template #header>{{ block.title }}</template>
        <template #header-extra>
          <NButton
            size="tiny"
            class="sc-copy"
            :aria-label="`复制${block.title}`"
            @click="emit('copy', block.title, block.value)"
          >{{ copiedTitle === block.title ? '已复制' : '复制' }}</NButton>
        </template>
        <pre class="sc-pre">{{ block.value }}</pre>
      </NCard>

      <NCollapse class="sc-raw">
        <NCollapseItem title="原始配置" name="raw">
          <pre class="sc-pre">{{ rawJson }}</pre>
        </NCollapseItem>
      </NCollapse>
    </template>
  </div>
</template>

<style scoped>
.sc-detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.sc-detail-state {
  padding: 28px 0;
  color: var(--t2);
}
.sc-detail-error {
  margin: 0;
}
.sc-detail-title {
  min-width: 0;
  flex: 1 1 280px;
}
.sc-id-badge {
  display: inline-block;
  margin-bottom: 6px;
  color: var(--t2);
  font-family: var(--mono, monospace);
  font-size: 12px;
  line-height: 1.4;
}
.sc-detail-name {
  margin: 0;
  font-size: 20px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.sc-detail-desc {
  margin: 7px 0 0;
  color: var(--t2);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.sc-attributes > h3 {
  margin: 0 0 8px;
  font-size: 13px;
}
.sc-pre {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: 6px;
  background: var(--surface-inset);
  font: 12px/1.55 var(--mono, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sc-section {
  margin: 0;
}
</style>
