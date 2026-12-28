/**
 * 批量操作环境选择器：产品/版本/类型筛选、全选/取消/已启用监控、执行目标下拉与已选计数。
 * id 前缀由调用方传入（bo / bo-upload），保留旧 DOM 锚点。
 */
<script setup lang="ts">
import { computed, ref } from 'vue';
import { NButton, NCheckbox, NSelect, useMessage } from 'naive-ui';
import type { EnvRecord } from '../../api/environments';
import type { BatchExecTarget } from '../../api/batchOps';
import {
  EXEC_TARGET_OPTIONS,
  buildEnvTooltip,
  envIp,
  envNodeSelectedCount,
  envProductUpper,
  envTotalNodes,
  filterEnvs,
  selectedCounts,
  typeOptions,
  versionOptions,
} from './batchOpsModel';

const props = defineProps<{
  idPrefix: string;
  envs: EnvRecord[];
  loading: boolean;
  failed: boolean;
  selectedIps: string[];
  execTarget: BatchExecTarget;
}>();
const emit = defineEmits<{
  'update:selectedIps': [value: string[]];
  'update:execTarget': [value: BatchExecTarget];
}>();
const message = useMessage();

const productFilter = ref('');
const versionFilter = ref('');
const typeFilter = ref('');

const productOptions = [
  { label: '全部', value: '' },
  { label: 'HCI', value: 'hci' },
  { label: 'SCP', value: 'scp' },
];
const execTargetOptions = EXEC_TARGET_OPTIONS.map((item) => ({ label: item.label, value: item.value }));
const versionSelectOptions = computed(() => [
  { label: '全部版本', value: '' },
  ...versionOptions(props.envs).map((value) => ({ label: value, value })),
]);
const typeSelectOptions = computed(() => [
  { label: '全部类型', value: '' },
  ...typeOptions(props.envs).map((value) => ({ label: value, value })),
]);
const filtered = computed(() => filterEnvs(props.envs, {
  product: productFilter.value,
  version: versionFilter.value,
  type: typeFilter.value,
}));
const selectedSet = computed(() => new Set(props.selectedIps));
const counts = computed(() => selectedCounts(props.selectedIps, props.envs, props.execTarget));

function setSelected(next: string[]): void {
  emit('update:selectedIps', next);
}

function toggle(ip: string, checked: boolean): void {
  const next = new Set(props.selectedIps);
  if (checked) next.add(ip);
  else next.delete(ip);
  setSelected([...next]);
}

function selectAll(): void {
  const next = new Set(props.selectedIps);
  for (const env of filtered.value) next.add(envIp(env));
  setSelected([...next]);
}

function deselectAll(): void {
  setSelected([]);
}

function selectMonitored(): void {
  const monitored = filtered.value.filter((env) => env.monitor_enabled === 1);
  if (monitored.length > 0) {
    const next = new Set(props.selectedIps);
    for (const env of monitored) next.add(envIp(env));
    setSelected([...next]);
    message.success(`已选中 ${monitored.length} 个已启用监控的环境`);
  } else {
    message.warning('无已启用监控的环境');
  }
}

function onProductChange(value: string | null): void {
  productFilter.value = value || '';
}

function onVersionChange(value: string | null): void {
  versionFilter.value = value || '';
}

function onTypeChange(value: string | null): void {
  typeFilter.value = value || '';
}

function onExecTargetChange(value: BatchExecTarget | null): void {
  if (value) emit('update:execTarget', value);
}
</script>

<template>
  <div class="bo-picker">
    <div class="bo-picker-top">
      <span class="bo-picker-label">目标环境（默认主控）:</span>
      <NButton size="tiny" @click="selectAll">全选</NButton>
      <NButton size="tiny" @click="deselectAll">取消</NButton>
      <NButton size="tiny" @click="selectMonitored">已启用监控</NButton>
      <span :id="`${idPrefix}-exec-target`" class="bo-select-wrap">
        <NSelect
          :value="execTarget"
          :options="execTargetOptions"
          size="tiny"
          :consistent-menu-width="false"
          @update:value="onExecTargetChange"
        />
      </span>
      <span :id="`${idPrefix}-env-filter`" class="bo-select-wrap">
        <NSelect
          :value="productFilter"
          :options="productOptions"
          size="tiny"
          :consistent-menu-width="false"
          @update:value="onProductChange"
        />
      </span>
      <span :id="`${idPrefix}-env-version-filter`" class="bo-select-wrap">
        <NSelect
          :value="versionFilter"
          :options="versionSelectOptions"
          size="tiny"
          :consistent-menu-width="false"
          @update:value="onVersionChange"
        />
      </span>
      <span :id="`${idPrefix}-env-type-filter`" class="bo-select-wrap">
        <NSelect
          :value="typeFilter"
          :options="typeSelectOptions"
          size="tiny"
          :consistent-menu-width="false"
          @update:value="onTypeChange"
        />
      </span>
      <span :id="`${idPrefix}-env-count`" class="bo-count">
        已选 {{ counts.clusters }} 个集群 {{ counts.nodes }} 个节点
      </span>
    </div>
    <div :id="`${idPrefix}-env-list`" class="bo-env-list">
      <div v-if="loading" class="bo-empty">加载中...</div>
      <div v-else-if="failed" class="bo-empty">加载失败</div>
      <div v-else-if="envs.length === 0" class="bo-empty">请先在环境管理页面加载数据</div>
      <div v-else-if="filtered.length === 0" class="bo-empty">无环境</div>
      <template v-else>
        <NCheckbox
          v-for="env in filtered"
          :key="envIp(env)"
          class="bo-env-item"
          :checked="selectedSet.has(envIp(env))"
          :title="buildEnvTooltip(env, execTarget)"
          @update:checked="(checked: boolean) => toggle(envIp(env), checked)"
        >
          <span class="bo-env-node-count">
            {{ envNodeSelectedCount(env, selectedSet.has(envIp(env)), execTarget) }}/{{ envTotalNodes(env) }}
          </span>
          <span class="bo-env-ip">{{ envIp(env) }}</span>
          <span class="bo-env-product">{{ envProductUpper(env) }}</span>
        </NCheckbox>
      </template>
    </div>
  </div>
</template>

<style scoped>
.bo-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bo-picker-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13, 13px);
  color: var(--t2);
}
.bo-select-wrap {
  display: inline-block;
  width: 130px;
}
.bo-count {
  margin-left: auto;
  color: var(--t);
  font-size: var(--fs-12, 12px);
}
.bo-env-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 220px;
  overflow-y: auto;
  padding: 8px 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.bo-empty {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}
.bo-env-item {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-13, 13px);
}
.bo-env-node-count {
  display: inline-block;
  min-width: 30px;
  color: var(--t2);
}
.bo-env-ip {
  color: var(--t);
}
.bo-env-product {
  margin-left: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
</style>
