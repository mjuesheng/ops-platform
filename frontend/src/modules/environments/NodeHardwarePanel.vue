<script setup lang="ts">
/**
 * 节点硬件详情：按 ESN 加载 /api/hardware/node 并按固定类型分组渲染。
 * 替代旧 detail-actions.js 的 showNodeHardware DOM 拼接，供环境抽屉与设备详情弹窗复用。
 */
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import type { HardwareNodeDetail } from '../../api/environments';
import { fetchHardwareNode } from '../../api/environments';
import { buildHardwareGroups, type HardwareGroup } from './envDetailModel';

const props = defineProps<{
  esn: string;
  /** 内嵌抽屉时不限制高度（旧 view.content 分支无 max-height） */
  embedded?: boolean;
}>();

const loading = ref(false);
const error = ref('');
const groups = shallowRef<HardwareGroup[]>([]);

let requestSeq = 0;
let controller: AbortController | null = null;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function applyDetail(detail: HardwareNodeDetail): void {
  if (detail.error) {
    error.value = String(detail.error);
    groups.value = [];
    return;
  }
  groups.value = buildHardwareGroups(detail);
}

async function load(esn: string): Promise<void> {
  const seq = ++requestSeq;
  controller?.abort();
  error.value = '';
  groups.value = [];
  if (!esn || esn === '-') {
    loading.value = false;
    return;
  }
  controller = new AbortController();
  loading.value = true;
  try {
    const detail = await fetchHardwareNode(esn, controller.signal);
    if (seq !== requestSeq) return;
    applyDetail(detail);
  } catch (err) {
    if (seq !== requestSeq) return;
    error.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

watch(
  () => props.esn,
  (esn) => {
    void load(esn);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  requestSeq += 1;
  controller?.abort();
});
</script>

<template>
  <div class="node-hardware" :class="{ 'node-hardware-scroll': !embedded }">
    <p v-if="loading" class="nhw-loading" role="status">加载硬件信息...</p>
    <p v-else-if="error" class="nhw-error">{{ error }}</p>
    <template v-else>
      <section v-for="group in groups" :key="group.type" class="nhw-group">
        <h5 class="nhw-group-title">{{ group.label }} ({{ group.items.length }})</h5>
        <div v-for="item in group.items" :key="item.title" class="nhw-item">
          <div class="nhw-item-title">{{ item.title }}</div>
          <div class="nhw-fields">
            <div v-for="field in item.fields" :key="field.label" class="nhw-field">
              <span class="nhw-field-label">{{ field.label }}:</span>
              <span>{{ field.value }}</span>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.node-hardware {
  min-width: 0;
}
.node-hardware-scroll {
  max-height: 500px;
  overflow-y: auto;
}
.nhw-loading,
.nhw-error {
  margin: 0;
  font-size: var(--env-caption-font, 12px);
}
.nhw-error {
  color: var(--r);
}
.nhw-group {
  margin-bottom: 20px;
}
.nhw-group:last-child {
  margin-bottom: 0;
}
.nhw-group-title {
  margin: 0 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--bd);
  color: var(--c);
  font-size: var(--env-section-font, 13px);
  font-weight: var(--fw-semibold, 600);
}
.nhw-item {
  margin-bottom: 8px;
  padding: 12px;
  border-radius: var(--platform-radius, 6px);
  background: var(--surface-2);
}
.nhw-item-title {
  margin-bottom: 8px;
  font-weight: var(--fw-medium, 500);
}
.nhw-fields {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  font-size: var(--env-caption-font, 12px);
}
.nhw-field {
  min-width: 0;
  overflow-wrap: anywhere;
}
.nhw-field-label {
  color: var(--t2);
}
</style>
