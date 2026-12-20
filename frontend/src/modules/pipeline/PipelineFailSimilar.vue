<script setup lang="ts">
/**
 * 失败分析「按相似原因」子视图（迁移自旧 test-suite.js 的 renderFailSimilarList /
 * renderFailSimilarDetail）。只负责展示与关键字过滤防抖；数据加载与选中状态由
 * PipelineAnalysis 编排后经 props 传入。
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { NInput } from 'naive-ui';
import {
  failRowKey,
  filterSimilarGroups,
  groupSimilarDetail,
  similarCaseName,
  similarDetailTime,
  similarPipelinesText,
  similarReasonText,
  type FailureRow,
  type SimilarGroupRow,
} from './pipelineAnalysisModel';

const props = defineProps<{
  groups: SimilarGroupRow[];
  loading: boolean;
  error: string;
  selectedSignature: string;
  detailSelected: boolean;
  detailSignature: string;
  detailMemberCount: number;
  detailRows: FailureRow[];
  detailLoading: boolean;
  detailError: string;
}>();

const emit = defineEmits<{
  (e: 'select', group: SimilarGroupRow): void;
}>();

const keywordInput = ref('');
const appliedKeyword = ref('');
let keywordTimer: ReturnType<typeof setTimeout> | null = null;

function onKeywordInput(value: string): void {
  keywordInput.value = value;
  if (keywordTimer !== null) clearTimeout(keywordTimer);
  keywordTimer = setTimeout(() => {
    keywordTimer = null;
    appliedKeyword.value = keywordInput.value;
  }, 300);
}

onBeforeUnmount(() => {
  if (keywordTimer !== null) {
    clearTimeout(keywordTimer);
    keywordTimer = null;
  }
});

const filteredGroups = computed<SimilarGroupRow[]>(() =>
  filterSimilarGroups(props.groups, appliedKeyword.value),
);

const detailGroups = computed(() => groupSimilarDetail(props.detailRows));

function handleTagText(row: FailureRow): string {
  return row.handle_result && row.handle_result !== 'unhandle' ? '已处理' : '未处理';
}

function handleTagClass(row: FailureRow): string {
  return row.handle_result && row.handle_result !== 'unhandle'
    ? 'fail-handle-done'
    : 'fail-handle-undone';
}
</script>

<template>
  <div id="fail-view-similar" class="fail-similar">
    <div class="fail-similar-bar">
      <span id="fail-similar-count" class="fail-similar-count">共 {{ groups.length }} 组相似原因</span>
      <NInput
        :value="keywordInput"
        size="small"
        class="fail-similar-keyword"
        placeholder="按关键字过滤原因..."
        :input-props="{ id: 'fail-similar-keyword', 'aria-label': '按关键字过滤原因' }"
        @update:value="onKeywordInput"
      />
    </div>
    <div class="fail-similar-columns">
      <div id="fail-similar-list" class="fail-similar-list" role="list" aria-label="相似原因列表">
        <div v-if="loading" class="fail-similar-state">加载中...</div>
        <div v-else-if="error" class="fail-similar-state fail-state-error">{{ error }}</div>
        <div v-else-if="filteredGroups.length === 0" class="fail-similar-state">无匹配数据</div>
        <template v-else>
          <button
            v-for="group in filteredGroups"
            :key="group.group_signature"
            type="button"
            role="listitem"
            class="fail-similar-item"
            :class="{ 'is-selected': selectedSignature === group.group_signature }"
            @click="emit('select', group)"
          >
            <span class="fail-similar-reason" :title="group.failure_reason">{{ similarReasonText(group) }}</span>
            <span v-if="similarPipelinesText(group)" class="fail-similar-pipelines">{{ similarPipelinesText(group) }}</span>
            <span class="fail-similar-meta">
              失败 <strong>{{ group.fail_count }}</strong> 次 · {{ group.pipeline_count }} 条流水线 · 未处理 {{ group.unhandled_count }}
            </span>
          </button>
        </template>
      </div>
      <div id="fail-similar-detail" class="fail-similar-detail" aria-label="相似原因详情">
        <div v-if="!detailSelected" class="fail-state-muted">点击左侧原因查看详情</div>
        <div v-else-if="detailLoading" class="fail-state-muted">加载中...</div>
        <div v-else-if="detailError" class="fail-state-error">{{ detailError }}</div>
        <div v-else-if="detailRows.length === 0" class="fail-state-muted fail-state-center">无失败用例</div>
        <template v-else>
          <div class="fail-detail-header">
            <div class="fail-detail-signature">代表原因（{{ detailSignature.slice(0, 80) }}...）</div>
            <div class="fail-detail-summary">
              共 {{ detailRows.length }} 个失败用例，涉及 {{ detailGroups.length }} 条流水线，组内 {{ detailMemberCount }} 种原始原因变体
            </div>
          </div>
          <div v-for="group in detailGroups" :key="group.pipelineName" class="fail-detail-group">
            <div class="fail-detail-pipeline">
              📦 {{ group.pipelineName }}
              <span class="fail-detail-pipeline-count">({{ group.items.length }})</span>
            </div>
            <div
              v-for="(item, idx) in group.items.slice(0, 50)"
              :key="failRowKey(item, idx)"
              class="fail-detail-item"
            >
              <div class="fail-detail-item-head">
                <span class="fail-detail-case">{{ similarCaseName(item) }}</span>
                <span class="fail-detail-right">
                  <span :class="handleTagClass(item)">{{ handleTagText(item) }}</span>
                  <span v-if="similarDetailTime(item.last_occurrence)" class="fail-detail-time">
                    {{ similarDetailTime(item.last_occurrence) }}
                  </span>
                </span>
              </div>
              <div class="fail-detail-reason">{{ (item.failure_reason || '').slice(0, 200) }}</div>
            </div>
            <div v-if="group.items.length > 50" class="fail-detail-more">
              ...还有 {{ group.items.length - 50 }} 条
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fail-similar {
  --fs-fs-11: 11px;
  --fs-fs-12: 12px;
  --fs-fs-13: 13px;
  --fs-radius-6: 6px;
  --fs-fw-600: 600;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.fail-similar-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.fail-similar-count {
  font-size: var(--fs-fs-12);
  color: var(--t2);
}

.fail-similar-keyword {
  width: 240px;
}

.fail-similar-columns {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.fail-similar-list,
.fail-similar-detail {
  max-height: calc(100vh - 280px);
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--fs-radius-6);
  background: var(--surface);
}

.fail-similar-list {
  flex: 0 0 38%;
  min-width: 0;
}

.fail-similar-detail {
  flex: 1;
  min-width: 0;
  padding: 8px;
  font-size: var(--fs-fs-13);
  color: var(--t2);
}

.fail-similar-state {
  padding: 20px;
  text-align: center;
  color: var(--t2);
}

.fail-state-error {
  color: var(--r);
}

.fail-state-muted {
  color: var(--t2);
}

.fail-state-center {
  text-align: center;
}

.fail-similar-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-bottom: 1px solid var(--bd);
  background: transparent;
  color: var(--t);
  text-align: left;
  cursor: pointer;
  font: inherit;
}

.fail-similar-item.is-selected {
  background: var(--active);
  color: var(--t);
  box-shadow: inset 2px 0 0 var(--accent);
}

.fail-similar-reason {
  font-size: var(--fs-fs-12);
  color: var(--t);
  overflow-wrap: anywhere;
}

.fail-similar-pipelines {
  font-size: var(--fs-fs-11);
  color: var(--t2);
  overflow-wrap: anywhere;
}

.fail-similar-meta {
  font-size: var(--fs-fs-11);
  color: var(--t2);
}

.fail-detail-header {
  margin-bottom: 8px;
}

.fail-detail-signature {
  font-size: var(--fs-fs-13);
  font-weight: var(--fs-fw-600);
  color: var(--t);
  overflow-wrap: anywhere;
}

.fail-detail-summary {
  margin-top: 2px;
  font-size: var(--fs-fs-11);
  color: var(--t2);
}

.fail-detail-group {
  margin-bottom: 10px;
}

.fail-detail-pipeline {
  margin-bottom: 4px;
  font-size: var(--fs-fs-12);
  font-weight: var(--fs-fw-600);
  color: var(--c);
}

.fail-detail-pipeline-count {
  color: var(--t2);
  font-weight: var(--fs-fw-600);
}

.fail-detail-item {
  padding: 4px 0;
  border-bottom: 1px dashed var(--bd);
}

.fail-detail-item-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.fail-detail-case {
  font-size: var(--fs-fs-12);
  color: var(--t);
  min-width: 0;
  overflow-wrap: anywhere;
}

.fail-detail-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  font-size: var(--fs-fs-11);
}

.fail-handle-done {
  color: var(--c2, var(--c));
}

.fail-handle-undone {
  color: var(--r);
}

.fail-detail-time {
  color: var(--t2);
  font-size: var(--fs-fs-11);
}

.fail-detail-reason {
  margin-top: 2px;
  font-size: var(--fs-fs-11);
  color: var(--t2);
  overflow-wrap: anywhere;
}

.fail-detail-more {
  padding: 4px 0;
  font-size: var(--fs-fs-11);
  color: var(--t2);
}
</style>
