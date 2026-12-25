<script setup lang="ts">
/**
 * 更新资源池信息弹窗：按 cluster_ip 读取 CLUSTER 资源当前 descriptor 预填表单，
 * 只提交填了值的字段；资源被占用时展示冲突块。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { NButton, NCheckbox, NInput } from 'naive-ui';
import EnvDialog from './EnvDialog.vue';
import { ApiError, fetchResourcePoolList, updateResourcePool } from '../../api/environments';

const props = defineProps<{
  open: boolean;
  clusterIp: string;
}>();

const emit = defineEmits<{ close: []; updated: [] }>();

const SECRET_KEYS: ReadonlySet<string> = new Set(['password', 'ssh_password']);

const SCALAR_FIELDS = [
  { key: 'cluster_ip', label: '集群 IP' },
  { key: 'version', label: '版本号' },
  { key: 'arch', label: 'CPU 架构' },
  { key: 'gateway', label: '网关' },
  { key: 'netmask', label: '子网掩码' },
  { key: 'manage_interface', label: '管理接口' },
  { key: 'vs_interface', label: 'VS 接口' },
  { key: 'vxlan_interface', label: 'VXLAN 接口' },
  { key: 'serial_number', label: '序列号' },
  { key: 'master_node', label: '主节点 ID' },
  { key: 'user_name', label: '登录用户名' },
  { key: 'password', label: '登录密码' },
  { key: 'language', label: '语言' },
  { key: 'ssh_password', label: 'SSH 密码' },
] as const;

const BOOL_FIELDS = [
  { key: 'is_virtual', label: '是否虚拟化' },
  { key: 'vs', label: '启用 VS' },
] as const;

const STRUCT_FIELDS = [
  { key: 'nodes', label: '节点列表' },
  { key: 'vlans', label: 'VLAN 列表' },
] as const;

type ScalarKey = (typeof SCALAR_FIELDS)[number]['key'];
type BoolKey = (typeof BOOL_FIELDS)[number]['key'];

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

function toast(message: string, type: 'success' | 'error' | 'info' = 'info') {
  const win = window as unknown as { showToast?: (m: string, t?: string) => void };
  if (typeof win.showToast === 'function') win.showToast(message, type);
}

function emptyFields(): Record<ScalarKey, string> {
  const out = {} as Record<ScalarKey, string>;
  for (const f of SCALAR_FIELDS) out[f.key] = '';
  return out;
}

const fields = reactive<Record<ScalarKey, string>>(emptyFields());
const bools = reactive<Record<BoolKey, boolean>>({ is_virtual: false, vs: false });
const initialBools = reactive<Record<BoolKey, boolean>>({ is_virtual: false, vs: false });
const structs = reactive<{ nodes: unknown; vlans: unknown }>({ nodes: undefined, vlans: undefined });

const loading = ref(false);
const loadError = ref('');
const resourceId = ref('');
const force = ref(false);
const submitting = ref(false);
const conflict = ref<{ status: string; occupiedBy: string; hint: string } | null>(null);
let generation = 0;

function inputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return value ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : '';
  return '';
}

function structDisplay(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 0 ? '（空）' : value.map((item) => JSON.stringify(item)).join(', ');
  }
  if (isRecord(value)) return JSON.stringify(value);
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '（无）';
}

function inUseDetails(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload)) return null;
  if (payload.error_code !== 'RESOURCE_IN_USE') return null;
  return isRecord(payload.details) ? payload.details : null;
}

function reset() {
  generation += 1;
  loading.value = false;
  loadError.value = '';
  submitting.value = false;
  force.value = false;
  conflict.value = null;
  resourceId.value = '';
  for (const f of SCALAR_FIELDS) fields[f.key] = '';
  for (const b of BOOL_FIELDS) {
    bools[b.key] = false;
    initialBools[b.key] = false;
  }
  structs.nodes = undefined;
  structs.vlans = undefined;
}

async function load() {
  reset();
  const token = generation;
  loading.value = true;
  try {
    const resp = await fetchResourcePoolList({
      category: 'CLUSTER',
      'descriptor.cluster_ip': props.clusterIp,
    });
    if (token !== generation) return;
    const list = Array.isArray(resp?.data) ? resp.data : [];
    const record = list[0];
    if (!record) {
      loadError.value = '未找到该集群的资源池记录';
      return;
    }
    resourceId.value = typeof record._id === 'string' ? record._id : String(record._id ?? '');
    const desc = isRecord(record.descriptor) ? record.descriptor : {};
    for (const f of SCALAR_FIELDS) fields[f.key] = inputText(desc[f.key]);
    for (const b of BOOL_FIELDS) {
      const value = !!desc[b.key];
      bools[b.key] = value;
      initialBools[b.key] = value;
    }
    structs.nodes = desc.nodes;
    structs.vlans = desc.vlans;
  } catch (error) {
    if (token !== generation) return;
    loadError.value = errorText(error);
  } finally {
    if (token === generation) loading.value = false;
  }
}

async function submit() {
  if (submitting.value) return;
  conflict.value = null;
  const descriptor: Record<string, unknown> = {};
  for (const f of SCALAR_FIELDS) {
    const value = fields[f.key].trim();
    if (value) descriptor[f.key] = value;
  }
  for (const b of BOOL_FIELDS) {
    if (bools[b.key] || initialBools[b.key]) descriptor[b.key] = bools[b.key];
  }
  if (Object.keys(descriptor).length === 0) {
    toast('未填写任何更新字段', 'error');
    return;
  }
  const token = generation;
  submitting.value = true;
  try {
    await updateResourcePool(resourceId.value, descriptor, force.value);
    if (token !== generation) return;
    toast('资源池信息已更新', 'success');
    emit('updated');
    emit('close');
  } catch (error) {
    if (token !== generation) return;
    const details = error instanceof ApiError ? inUseDetails(error.payload) : null;
    if (details) {
      conflict.value = {
        status: textOr(details.status, '-'),
        occupiedBy: textOr(details.occupied_by ?? details.user, '未知'),
        hint: textOr(details.hint, ''),
      };
    } else {
      toast(`更新失败: ${errorText(error)}`, 'error');
    }
  } finally {
    if (token === generation) submitting.value = false;
  }
}

const canSubmit = computed(() => !loading.value && !loadError.value && !submitting.value);

watch(
  [() => props.open, () => props.clusterIp],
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
    title="更新资源池信息"
    width="min(680px, calc(100vw - 32px))"
    @close="emit('close')"
  >
    <div class="rp-upd">
      <div v-if="loading" class="rp-state">加载资源池当前数据...</div>
      <div v-else-if="loadError" class="rp-state rp-state-error">加载失败: {{ loadError }}</div>
      <template v-else>
        <div v-if="conflict" class="rp-conflict" role="alert">
          <div class="rp-conflict-title">资源正被占用，无法修改</div>
          <div>状态: {{ conflict.status }}</div>
          <div>占用者: {{ conflict.occupiedBy }}</div>
          <div v-if="conflict.hint" class="rp-conflict-hint">{{ conflict.hint }}</div>
        </div>

        <div class="rp-grid">
          <div v-for="f in SCALAR_FIELDS" :key="f.key" class="rp-field">
            <label class="rp-label">{{ f.label }}</label>
            <NInput
              v-model:value="fields[f.key]"
              size="small"
              :type="SECRET_KEYS.has(f.key) ? 'password' : 'text'"
              :show-password-on="SECRET_KEYS.has(f.key) ? 'click' : undefined"
              :input-props="{ autocomplete: 'off' }"
            />
          </div>
          <div class="rp-bools">
            <NCheckbox v-for="b in BOOL_FIELDS" :key="b.key" v-model:checked="bools[b.key]">
              {{ b.label }}
            </NCheckbox>
          </div>
        </div>

        <div class="rp-struct">
          <h4 class="rp-struct-title">结构化字段（只读）</h4>
          <div v-for="f in STRUCT_FIELDS" :key="f.key" class="rp-field">
            <label class="rp-label">{{ f.label }}</label>
            <div class="rp-struct-value">{{ structDisplay(structs[f.key]) }}</div>
          </div>
        </div>

        <div class="rp-note">
          只修改填了值的字段，留空字段不更新。结构化字段（nodes/vlans）不支持通过本表单修改。
        </div>
      </template>
    </div>

    <template #footer>
      <NCheckbox v-model:checked="force" class="rp-force">
        强制更新（资源被占用时仍修改，会中断占用者）
      </NCheckbox>
      <NButton size="small" @click="emit('close')">取消</NButton>
      <NButton
        size="small"
        type="primary"
        :loading="submitting"
        :disabled="!canSubmit"
        @click="submit"
      >
        更新
      </NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.rp-upd {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.rp-state {
  padding: 20px;
  text-align: center;
  color: var(--t2);
}
.rp-state-error {
  color: var(--r);
}
.rp-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.rp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rp-label {
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
}
.rp-bools {
  grid-column: 1 / 3;
  display: flex;
  align-items: center;
  gap: 24px;
}
.rp-struct-title {
  margin: 0 0 8px;
  font-size: var(--fs-13, 13px);
  color: var(--t2);
  font-weight: var(--fw-semibold, 600);
}
.rp-struct-value {
  padding: 8px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  font-family: ui-monospace, monospace;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  max-height: 120px;
  overflow: auto;
}
.rp-note {
  padding: 10px 12px;
  background: var(--hover-bg);
  border-left: 3px solid var(--y);
  border-radius: var(--radius-xs, 4px);
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}
.rp-conflict {
  padding: 10px 12px;
  border: 1px solid var(--r);
  border-radius: var(--radius-sm, 6px);
  background: var(--hover-bg);
  color: var(--r);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}
.rp-conflict-title {
  font-weight: var(--fw-semibold, 600);
  margin-bottom: 4px;
}
.rp-conflict-hint {
  margin-top: 4px;
  color: var(--t2);
}
.rp-force {
  margin-right: auto;
}
</style>
