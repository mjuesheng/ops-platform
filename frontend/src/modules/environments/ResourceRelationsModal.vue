<script setup lang="ts">
/**
 * 关联资源弹窗：调用 deleteResourcePool(resourceId, true) dry run 查询待删除资源关联的
 * NODE / STORAGE；只读展示集群信息与关联列表。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton } from 'naive-ui';
import EnvDialog from './EnvDialog.vue';
import { deleteResourcePool } from '../../api/environments';
import type { ResourceDeleteDryRun } from '../../api/environments';

const props = defineProps<{
  open: boolean;
  resourceId: string;
}>();

const emit = defineEmits<{ close: [] }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function textOr(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number') return String(value);
  return fallback;
}

const loading = ref(false);
const error = ref('');
const data = ref<ResourceDeleteDryRun | null>(null);
let generation = 0;

function reset() {
  generation += 1;
  loading.value = false;
  error.value = '';
  data.value = null;
}

async function load() {
  reset();
  const token = generation;
  loading.value = true;
  try {
    const result = await deleteResourcePool(props.resourceId, true);
    if (token !== generation) return;
    data.value = result ?? {};
  } catch (err) {
    if (token !== generation) return;
    error.value = errorText(err);
  } finally {
    if (token === generation) loading.value = false;
  }
}

const cluster = computed<Record<string, unknown> | null>(() => {
  const value = data.value?.cluster;
  return isRecord(value) ? value : null;
});

const clusterIp = computed(() => textOr(cluster.value?.cluster_ip ?? cluster.value?.host, '-'));
const clusterVersion = computed(() => textOr(cluster.value?.version, '-'));

const nodes = computed<unknown[]>(() => {
  const value = data.value?.nodes;
  return Array.isArray(value) ? value : [];
});

const storages = computed<Record<string, unknown>[]>(() => {
  const value = data.value?.storages;
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord);
});

const resourceOnly = computed<Record<string, unknown> | null>(() => {
  const value = data.value?.resource;
  return isRecord(value) ? value : null;
});
const missing = computed(
  () =>
    !loading.value &&
    !error.value &&
    !!data.value &&
    !isRecord(data.value.cluster) &&
    !resourceOnly.value,
);

function nodeLabel(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!isRecord(node)) return node == null ? '-' : String(node);
  const desc = isRecord(node.descriptor) ? node.descriptor : {};
  const candidates = [desc.cluster_ip, desc.ip, desc.host, desc.manage_ip, node.cluster_ip, node.ip, node.host];
  const ip = candidates.find((value) => typeof value === 'string' && value);
  if (typeof ip === 'string') return ip;
  const id = node._id;
  return id == null ? '-' : String(id);
}

function nodeStatus(node: unknown): string {
  if (!isRecord(node)) return '';
  const status = node.status;
  return typeof status === 'string' ? status : '';
}

function storageName(storage: Record<string, unknown>): string {
  const name = storage.name;
  if (typeof name === 'string' && name) return name;
  const id = storage._id;
  return id == null ? '-' : String(id);
}

function storageId(storage: Record<string, unknown>): string {
  const id = storage._id;
  return id == null ? '-' : String(id);
}

watch(
  [() => props.open, () => props.resourceId],
  ([open]) => {
    if (open) void load();
    else reset();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  generation += 1;
});
</script>

<template>
  <EnvDialog
    :open="open"
    title="关联资源"
    width="min(640px, calc(100vw - 32px))"
    @close="emit('close')"
  >
    <div class="rp-rel">
      <div v-if="loading" class="rp-rel-state">加载中...</div>
      <div v-else-if="error" class="rp-rel-state rp-rel-error">加载失败: {{ error }}</div>
      <div v-else-if="missing" class="rp-rel-state">资源不存在或已被删除</div>
      <div v-else-if="resourceOnly" class="rp-rel-state">
        该资源（{{ textOr(resourceOnly.category, '未知类别') }}）暂不支持展示集群/节点/存储关联
      </div>
      <template v-else-if="cluster">
        <div class="rp-rel-cluster">
          集群：{{ clusterIp }}
          <span class="rp-rel-version">版本 {{ clusterVersion }}</span>
        </div>
        <div class="rp-rel-section">
          <div class="rp-rel-title">关联 NODE ({{ nodes.length }})：</div>
          <div class="rp-rel-list">
            <div v-for="(node, idx) in nodes" :key="idx" class="rp-rel-item">
              <span class="rp-mono">{{ nodeLabel(node) }}</span>
              <span v-if="nodeStatus(node)" class="rp-rel-status">{{ nodeStatus(node) }}</span>
            </div>
            <div v-if="!nodes.length" class="rp-rel-empty">无</div>
          </div>
        </div>
        <div class="rp-rel-section">
          <div class="rp-rel-title">关联 STORAGE ({{ storages.length }})：</div>
          <div class="rp-rel-list">
            <div v-for="(storage, idx) in storages" :key="idx" class="rp-rel-item">
              <span>{{ storageName(storage) }} <span class="rp-rel-muted">({{ storageId(storage) }})</span></span>
            </div>
            <div v-if="!storages.length" class="rp-rel-empty">无</div>
          </div>
        </div>
      </template>
    </div>

    <template #footer>
      <NButton size="small" @click="emit('close')">关闭</NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.rp-rel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 80px;
}
.rp-rel-state {
  padding: 20px;
  text-align: center;
  color: var(--t2);
}
.rp-rel-error {
  color: var(--r);
}
.rp-rel-cluster {
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--bg);
  font-size: var(--fs-13, 13px);
  color: var(--t);
}
.rp-rel-version {
  margin-left: 8px;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}
.rp-rel-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rp-rel-title {
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
}
.rp-rel-list {
  padding: 8px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--bg);
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow: auto;
}
.rp-rel-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
  word-break: break-all;
}
.rp-mono {
  font-family: ui-monospace, 'SF Mono', monospace;
}
.rp-rel-status {
  padding: 1px 6px;
  border-radius: var(--radius-xs, 6px);
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
}
.rp-rel-muted {
  color: var(--t2);
  font-family: ui-monospace, 'SF Mono', monospace;
}
.rp-rel-empty {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
</style>
