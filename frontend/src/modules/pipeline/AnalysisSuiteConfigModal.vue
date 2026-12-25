<script setup lang="ts">
/**
 * 需要分析的测试套配置弹窗。
 *
 * 一个「测试套」在本平台就等于一条流水线（pipeline_info 一行），所以这里配置的
 * 实际是「要重点看哪些流水线」的白名单：白名单决定失败分析页「最近执行」区默认
 * 展示哪些流水线，也决定首页统计要不要把噪音流水线算进来。
 *
 * 增删都直接落库（analysis_suite 表），关掉弹窗后父组件重新拉一次列表即可。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NSelect, NSpin, type SelectOption } from 'naive-ui';
import {
  addAnalysisSuite,
  getAnalysisSuites,
  removeAnalysisSuite,
} from '../../api/pipeline';
import type { AnalysisSuiteCandidate } from '../../api/pipeline';
import {
  normalizeAnalysisSuites,
  type AnalysisSuiteRowView,
} from './pipelineAnalysisModel';

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{
  (event: 'update:show', value: boolean): void;
  (event: 'changed'): void;
}>();

/** 用工程里统一的全局 toast，避免组件强依赖 naive-ui 的 provider。 */
function toast(text: string, type: 'success' | 'error' | 'warning' = 'success'): void {
  window.showToast?.(text, type);
}

const loading = ref(false);
const saving = ref(false);
const removingId = ref('');
const errorText = ref('');
const rows = ref<AnalysisSuiteRowView[]>([]);
const candidates = ref<AnalysisSuiteCandidate[]>([]);
const maxCount = ref(100);
const picked = ref<string | null>(null);

const visible = computed({
  get: () => props.show,
  set: (value: boolean) => emit('update:show', value),
});

/** 下拉只列出还没加进白名单的流水线，避免选了之后报「已存在」。 */
const candidateOptions = computed<SelectOption[]>(() => {
  const used = new Set(rows.value.map((row) => row.pipeline_id));
  return candidates.value
    .filter((item) => !used.has(item.pipeline_id))
    .map((item) => ({
      label: `${item.name}${item.version ? ' · ' + item.version : ''}`,
      value: item.pipeline_id,
    }));
});

async function load(): Promise<void> {
  loading.value = true;
  errorText.value = '';
  try {
    const result = await getAnalysisSuites();
    if (result && result.success === false) {
      errorText.value = result.message || '加载失败';
      return;
    }
    rows.value = normalizeAnalysisSuites(result.data);
    candidates.value = Array.isArray(result.available) ? result.available : [];
    maxCount.value = Number(result.max) > 0 ? Number(result.max) : 100;
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : '加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      picked.value = null;
      void load();
    }
  },
  { immediate: true },
);

async function onAdd(): Promise<void> {
  const pipelineId = (picked.value || '').trim();
  if (!pipelineId) {
    toast('请先选择要分析的流水线', 'warning');
    return;
  }
  saving.value = true;
  try {
    const result = await addAnalysisSuite(pipelineId);
    if (result && result.success === false) {
      toast(result.message || '添加失败', 'error');
      return;
    }
    toast('已添加');
    picked.value = null;
    await load();
    emit('changed');
  } catch (error) {
    toast(error instanceof Error ? error.message : '添加失败', 'error');
  } finally {
    saving.value = false;
  }
}

async function onRemove(row: AnalysisSuiteRowView): Promise<void> {
  if (!row.pipeline_id || removingId.value) return;
  removingId.value = row.pipeline_id;
  try {
    const result = await removeAnalysisSuite(row.pipeline_id);
    if (result && result.success === false) {
      toast(result.message || '移除失败', 'error');
      return;
    }
    toast('已移除');
    await load();
    emit('changed');
  } catch (error) {
    toast(error instanceof Error ? error.message : '移除失败', 'error');
  } finally {
    removingId.value = '';
  }
}

function suiteTypeText(value: string): string {
  if (value === 'performance') return '性能';
  if (value === 'stability') return '稳定性';
  if (value === 'function') return '功能';
  return value || '-';
}
</script>

<template>
  <div v-if="visible" class="suite-config-mask" @click.self="visible = false">
    <div class="suite-config-panel" role="dialog" aria-label="需要分析的测试套">
      <div class="suite-config-head">
        <span class="suite-config-title">需要分析的测试套</span>
        <button class="suite-config-close" type="button" aria-label="关闭" @click="visible = false">×</button>
      </div>

      <div class="suite-config-desc">
        只分析这里列出的测试套。没有列出的流水线不会出现在「最近执行」的默认结果里。
      </div>

      <div class="suite-config-add">
        <NSelect
          v-model:value="picked"
          class="suite-config-select"
          :options="candidateOptions"
          filterable
          clearable
          placeholder="选择要加入的流水线"
          :disabled="loading || saving"
        />
        <NButton type="primary" size="small" :loading="saving" :disabled="!picked" @click="onAdd">
          添加
        </NButton>
      </div>

      <div v-if="errorText" class="suite-config-error">{{ errorText }}</div>

      <NSpin :show="loading">
        <div class="suite-config-list">
          <div v-if="!loading && rows.length === 0" class="suite-config-empty">
            还没有配置任何测试套
          </div>
          <div v-for="row in rows" :key="row.pipeline_id" class="suite-config-row">
            <div class="suite-config-row-main">
              <span class="suite-config-name" :title="row.pipeline_name || row.pipeline_id">
                {{ row.pipeline_name || row.pipeline_id }}
              </span>
              <span class="suite-config-meta">
                <span v-if="row.version">{{ row.version }}</span>
                <span v-if="row.suite_type">· {{ suiteTypeText(row.suite_type) }}</span>
                <span v-if="row.missing" class="suite-config-missing">· 流水线已不存在</span>
              </span>
            </div>
            <NButton
              size="tiny"
              quaternary
              type="error"
              :loading="removingId === row.pipeline_id"
              @click="onRemove(row)"
            >移除</NButton>
          </div>
        </div>
      </NSpin>

      <div class="suite-config-foot">
        已配置 {{ rows.length }} / {{ maxCount }} 个
      </div>
    </div>
  </div>
</template>

<style scoped>
.suite-config-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 2000;
}

.suite-config-panel {
  width: min(640px, calc(100vw - 48px));
  max-height: calc(100vh - 120px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  background: #fff;
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
}

.suite-config-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.suite-config-title {
  font-size: 16px;
  font-weight: 600;
}

.suite-config-close {
  border: none;
  background: transparent;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  color: #8a8f99;
}

.suite-config-desc {
  font-size: 12px;
  color: #6b7280;
  line-height: 1.6;
}

.suite-config-add {
  display: flex;
  gap: 8px;
  align-items: center;
}

.suite-config-select {
  flex: 1;
  min-width: 0;
}

.suite-config-error {
  font-size: 12px;
  color: #d03050;
}

.suite-config-list {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  border: 1px solid #eceef2;
  border-radius: 8px;
}

.suite-config-empty {
  padding: 24px;
  text-align: center;
  font-size: 12px;
  color: #9aa0aa;
}

.suite-config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid #f2f4f7;
}

.suite-config-row:last-child {
  border-bottom: none;
}

.suite-config-row-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.suite-config-name {
  font-size: 13px;
  color: #1f2430;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suite-config-meta {
  font-size: 12px;
  color: #8a8f99;
  display: flex;
  gap: 4px;
}

.suite-config-missing {
  color: #d03050;
}

.suite-config-foot {
  font-size: 12px;
  color: #8a8f99;
  text-align: right;
}
</style>
