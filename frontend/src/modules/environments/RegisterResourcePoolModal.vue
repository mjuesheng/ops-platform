<script setup lang="ts">
/**
 * 注册到资源池弹窗：完整迁移旧 showRegisterResourcePoolModal 流程。
 * HCI：第 1 步输入 SSH 密码 → collectResourcePool 收集 → 第 2 步预览字段 → registerResourcePool('CLUSTER')。
 * SCP：第 1 步填写字段 + 查找关联 HCI UUID → 第 2 步预览 → registerResourcePool('SCP')。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { NButton, NCheckbox, NInput, NSelect } from 'naive-ui';
import EnvDialog from './EnvDialog.vue';
import { collectResourcePool, registerResourcePool, searchHciForScp } from '../../api/environments';
import { envOpsFinish, envOpsStart } from './envOps';

const props = defineProps<{
  open: boolean;
  ip: string;
  product: string;
}>();

const emit = defineEmits<{ close: []; registered: [] }>();

const HCI_FIELDS = [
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
  { key: 'ssh_password', label: 'SSH 密码' },
  { key: 'language', label: '语言' },
] as const;

const SCP_FIELDS = [
  { key: 'ip', label: 'SCP IP' },
  { key: 'user_name', label: '登录用户名' },
  { key: 'password', label: '登录密码' },
  { key: 'version', label: '版本号' },
] as const;

const LANGUAGE_OPTIONS = [
  { label: 'zh 中文', value: 'zh' },
  { label: 'en English', value: 'en' },
];

const SERIAL_OPTIONS = [
  { label: 'free', value: 'free' },
  { label: 'standard', value: 'standard' },
  { label: 'pro', value: 'pro' },
];

type HciFieldKey = (typeof HCI_FIELDS)[number]['key'];
type ScpFieldKey = (typeof SCP_FIELDS)[number]['key'];
type Tone = 'muted' | 'ok' | 'error';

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

function inputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return String(value);
  return '';
}

function toast(message: string, type: 'success' | 'error' | 'info' = 'info') {
  const win = window as unknown as { showToast?: (m: string, t?: string) => void };
  if (typeof win.showToast === 'function') win.showToast(message, type);
}

function emptyHciFields(): Record<HciFieldKey, string> {
  const out = {} as Record<HciFieldKey, string>;
  for (const f of HCI_FIELDS) out[f.key] = '';
  return out;
}

const productUpper = computed(() => {
  const raw = (props.product || 'HCI').trim().toUpperCase();
  return raw || 'HCI';
});
const isScp = computed(() => productUpper.value === 'SCP');
const dialogTitle = computed(() => `注册到资源池 - ${productUpper.value}`);

const step = ref<1 | 2>(1);
const collecting = ref(false);
const submitting = ref(false);
let generation = 0;

// HCI 流程
const hciPassword = ref('');
const hciFields = reactive<Record<HciFieldKey, string>>(emptyHciFields());
const hciBools = reactive({ is_virtual: false, vs: false });
const hciInfo = ref({ nodeCount: '-', vsCount: '-', rawVersion: '-' });

// SCP 第 1 步
const scpUser = ref('admin');
const scpPassword = ref('');
const scpVersion = ref('');
const scpLanguage = ref('zh');
const scpSerial = ref('free');
const hciIpInput = ref('');
const hciSearching = ref(false);
const hciSearchText = ref('');
const hciSearchTone = ref<Tone>('muted');
const hciChips = ref<{ uuid: string; ip: string }[]>([]);

// SCP 第 2 步预览（可编辑副本）
const scpPreview = reactive<Record<ScpFieldKey, string>>({
  ip: '',
  user_name: '',
  password: '',
  version: '',
});
const scpPreviewLanguage = ref('zh');
const scpPreviewSerial = ref('free');

function previewInputType(key: string): 'password' | 'text' {
  return key === 'password' || key === 'ssh_password' ? 'password' : 'text';
}
const scpClusters = ref<string[]>([]);

function reset() {
  generation += 1;
  step.value = 1;
  collecting.value = false;
  submitting.value = false;
  hciPassword.value = '';
  for (const f of HCI_FIELDS) hciFields[f.key] = '';
  hciBools.is_virtual = false;
  hciBools.vs = false;
  hciInfo.value = { nodeCount: '-', vsCount: '-', rawVersion: '-' };
  scpUser.value = 'admin';
  scpPassword.value = '';
  scpVersion.value = '';
  scpLanguage.value = 'zh';
  scpSerial.value = 'free';
  hciIpInput.value = '';
  hciSearching.value = false;
  hciSearchText.value = '';
  hciSearchTone.value = 'muted';
  hciChips.value = [];
  scpPreview.ip = '';
  scpPreview.user_name = '';
  scpPreview.password = '';
  scpPreview.version = '';
  scpPreviewLanguage.value = 'zh';
  scpPreviewSerial.value = 'free';
  scpClusters.value = [];
}

async function hciCollectAndPreview() {
  if (!hciPassword.value) {
    toast('请输入 SSH 密码', 'error');
    return;
  }
  collecting.value = true;
  const token = generation;
  try {
    const data = await collectResourcePool(props.ip, hciPassword.value);
    if (token !== generation) return;
    const editable = isRecord(data.editable_fields) ? data.editable_fields : {};
    const info = isRecord(data.cluster_info) ? data.cluster_info : {};
    for (const f of HCI_FIELDS) hciFields[f.key] = inputText(editable[f.key]);
    hciBools.is_virtual = !!editable.is_virtual;
    hciBools.vs = !!editable.vs;
    hciInfo.value = {
      nodeCount: textOr(info.node_count, '-'),
      vsCount: textOr(info.vs_count, '-'),
      rawVersion: textOr(info.raw_version, '-'),
    };
    step.value = 2;
  } catch (error) {
    if (token !== generation) return;
    toast(errorText(error), 'error');
  } finally {
    if (token === generation) collecting.value = false;
  }
}

function scpBuildPreview() {
  if (!scpPassword.value || !scpVersion.value.trim()) {
    toast('请填写必填字段（密码/版本号）', 'error');
    return;
  }
  if (hciChips.value.length === 0) {
    toast('请至少关联一个 HCI 集群（输入 HCI IP → 查找 UUID）', 'error');
    return;
  }
  scpPreview.ip = props.ip;
  scpPreview.user_name = scpUser.value.trim();
  scpPreview.password = scpPassword.value;
  scpPreview.version = scpVersion.value.trim();
  scpPreviewLanguage.value = scpLanguage.value;
  scpPreviewSerial.value = scpSerial.value;
  scpClusters.value = hciChips.value.map((chip) => chip.uuid);
  step.value = 2;
}

async function searchHci() {
  if (hciSearching.value) return;
  const hciIp = hciIpInput.value.trim();
  if (!hciIp) {
    toast('请输入 HCI IP', 'error');
    return;
  }
  hciSearching.value = true;
  hciSearchText.value = '查找中...';
  hciSearchTone.value = 'muted';
  const token = generation;
  try {
    const result = await searchHciForScp(hciIp);
    if (token !== generation) return;
    const data = result.data;
    const id = data ? textOr(data._id, '') : '';
    if (!data || !id) {
      hciSearchText.value = '未找到该 HCI 集群，请先在资源池注册 HCI';
      hciSearchTone.value = 'error';
      return;
    }
    hciSearchText.value = `✓ 找到 HCI：${id} 版本 ${textOr(data.version, '-')} 状态 ${textOr(data.status, '-')}`;
    hciSearchTone.value = 'ok';
    if (!hciChips.value.some((chip) => chip.uuid === id)) {
      hciChips.value = [...hciChips.value, { uuid: id, ip: hciIp }];
    }
  } catch (error) {
    if (token !== generation) return;
    hciSearchText.value = `查找失败: ${errorText(error)}`;
    hciSearchTone.value = 'error';
  } finally {
    if (token === generation) hciSearching.value = false;
  }
}

function removeChip(uuid: string) {
  hciChips.value = hciChips.value.filter((chip) => chip.uuid !== uuid);
}

async function next() {
  if (collecting.value || submitting.value) return;
  if (isScp.value) {
    scpBuildPreview();
    return;
  }
  await hciCollectAndPreview();
}

async function submit() {
  if (submitting.value) return;
  const token = generation;
  submitting.value = true;
  const target = isScp.value ? scpPreview.ip.trim() : props.ip;
  const task = envOpsStart('rp_register', target || '-');
  try {
    let message: string;
    if (isScp.value) {
      message = await registerResourcePool('SCP', {
        ip: scpPreview.ip.trim(),
        user_name: scpPreview.user_name.trim(),
        password: scpPreview.password,
        version: scpPreview.version.trim(),
        language: scpPreviewLanguage.value,
        serial_number: scpPreviewSerial.value,
        clusters: [...scpClusters.value],
      });
    } else {
      const overrides: Record<string, unknown> = {};
      for (const f of HCI_FIELDS) {
        const value = hciFields[f.key];
        if (value !== null && value !== '') overrides[f.key] = value;
      }
      overrides.is_virtual = hciBools.is_virtual;
      overrides.vs = hciBools.vs;
      message = await registerResourcePool('CLUSTER', {
        product: 'hci',
        cluster_ip: props.ip,
        password: hciPassword.value,
        overrides,
      });
    }
    envOpsFinish(task.id, 'success', message || '注册成功');
    if (token !== generation) return;
    emit('registered');
    emit('close');
  } catch (error) {
    const msg = errorText(error);
    envOpsFinish(task.id, 'failed', msg);
    if (token !== generation) return;
    toast(`注册失败: ${msg}`, 'error');
  } finally {
    if (token === generation) submitting.value = false;
  }
}

function primaryText(): string {
  if (step.value === 1) {
    if (isScp.value) return '预览';
    return collecting.value ? '收集中...' : '收集并预览';
  }
  return submitting.value ? '注册中...' : '确认注册';
}

function primaryLoading(): boolean {
  if (step.value === 1) return !isScp.value && collecting.value;
  return submitting.value;
}

function primaryDisabled(): boolean {
  return collecting.value || submitting.value;
}

watch(
  [() => props.open, () => props.ip, () => props.product],
  () => {
    reset();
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
    :title="dialogTitle"
    width="min(760px, calc(100vw - 32px))"
    @close="emit('close')"
  >
    <div class="rp-reg">
      <!-- 第 1 步 -->
      <template v-if="step === 1">
        <template v-if="isScp">
          <div class="rp-field">
            <label class="rp-label">SCP IP</label>
            <NInput :value="ip" readonly />
          </div>
          <div class="rp-grid">
            <div class="rp-field">
              <label class="rp-label">登录用户名 <span class="rp-req">*</span></label>
              <NInput v-model:value="scpUser" placeholder="admin" />
            </div>
            <div class="rp-field">
              <label class="rp-label">登录密码 <span class="rp-req">*</span></label>
              <NInput v-model:value="scpPassword" type="password" placeholder="acmp 用户密码" />
            </div>
            <div class="rp-field">
              <label class="rp-label">版本号 <span class="rp-req">*</span></label>
              <NInput v-model:value="scpVersion" placeholder="如 aCMP5.8.5-2018-01-21_02:22:36" />
            </div>
            <div class="rp-field">
              <label class="rp-label">语言 <span class="rp-req">*</span></label>
              <NSelect v-model:value="scpLanguage" :options="LANGUAGE_OPTIONS" />
            </div>
            <div class="rp-field">
              <label class="rp-label">序列号类型 <span class="rp-req">*</span></label>
              <NSelect v-model:value="scpSerial" :options="SERIAL_OPTIONS" />
            </div>
          </div>
          <div class="rp-optional">
            <div class="rp-optional-title">可选：关联纳管的 HCI 集群</div>
            <div class="rp-search-row">
              <div class="rp-field rp-grow">
                <label class="rp-label rp-label-sm">HCI 集群 IP</label>
                <NInput v-model:value="hciIpInput" placeholder="如 198.51.100.49" />
              </div>
              <NButton size="small" :loading="hciSearching" :disabled="hciSearching" @click="searchHci">
                查找 UUID
              </NButton>
            </div>
            <div
              v-if="hciSearchText"
              :class="['rp-search-result', `rp-tone-${hciSearchTone}`]"
            >{{ hciSearchText }}</div>
            <div v-if="hciChips.length" class="rp-chips">
              <span v-for="chip in hciChips" :key="chip.uuid" class="rp-chip">
                <span class="rp-chip-text">{{ chip.ip }} → {{ chip.uuid.substring(0, 8) }}...</span>
                <NButton size="tiny" quaternary aria-label="移除" @click="removeChip(chip.uuid)">×</NButton>
              </span>
            </div>
          </div>
        </template>
        <template v-else>
          <div class="rp-field">
            <label class="rp-label">集群 IP</label>
            <NInput :value="ip" readonly />
          </div>
          <div class="rp-field">
            <label class="rp-label">SSH 密码 <span class="rp-req">*</span></label>
            <NInput v-model:value="hciPassword" type="password" placeholder="HCI 集群登录密码" />
          </div>
          <div class="rp-note">
            <div>1. 通过 SSH 连接集群自动收集信息（约 30 秒）</div>
            <div>2. SSH 收集后会自动查找/创建 NODE 资源（已存在的复用 _id，不存在才创建）</div>
            <div>3. 预览所有字段，可修改后提交注册（category=CLUSTER）</div>
          </div>
        </template>
      </template>

      <!-- 第 2 步：预览 -->
      <template v-else>
        <template v-if="isScp">
          <div class="rp-note rp-note-ok">
            ✓ 预览 SCP 资源字段，可修改后提交注册（category=SCP）。关联 HCI UUID 列表只读。
          </div>
          <div class="rp-grid">
            <div v-for="f in SCP_FIELDS" :key="f.key" class="rp-field">
              <label class="rp-label">{{ f.label }}</label>
              <NInput
                v-model:value="scpPreview[f.key]"
                :type="previewInputType(f.key)"
                :show-password-on="previewInputType(f.key) === 'password' ? 'click' : undefined"
                :input-props="{ autocomplete: 'off' }"
              />
            </div>
            <div class="rp-field">
              <label class="rp-label">语言</label>
              <NSelect v-model:value="scpPreviewLanguage" :options="LANGUAGE_OPTIONS" />
            </div>
            <div class="rp-field">
              <label class="rp-label">序列号类型</label>
              <NSelect v-model:value="scpPreviewSerial" :options="SERIAL_OPTIONS" />
            </div>
          </div>
          <div class="rp-field">
            <label class="rp-label">关联 HCI UUID 列表（只读）</label>
            <div class="rp-uuid-list">
              <div v-for="uuid in scpClusters" :key="uuid" class="rp-uuid-item">
                <code class="rp-code">{{ uuid }}</code>
              </div>
              <div v-if="!scpClusters.length" class="rp-muted">未关联任何 HCI</div>
            </div>
          </div>
        </template>
        <template v-else>
          <div class="rp-note rp-note-ok">
            ✓ 收集成功：节点 {{ hciInfo.nodeCount }} 个，VS {{ hciInfo.vsCount }} 个，原始版本 {{ hciInfo.rawVersion }}。下面字段可修改后提交注册。
          </div>
          <div class="rp-grid">
            <div v-for="f in HCI_FIELDS" :key="f.key" class="rp-field">
              <label class="rp-label">{{ f.label }}</label>
              <NInput
                v-model:value="hciFields[f.key]"
                :type="previewInputType(f.key)"
                :show-password-on="previewInputType(f.key) === 'password' ? 'click' : undefined"
                :input-props="{ autocomplete: 'off' }"
              />
            </div>
            <div class="rp-bools">
              <NCheckbox v-model:checked="hciBools.is_virtual">是否虚拟化</NCheckbox>
              <NCheckbox v-model:checked="hciBools.vs">启用 VS</NCheckbox>
            </div>
          </div>
        </template>
      </template>
    </div>

    <template #footer>
      <NButton size="small" :disabled="primaryDisabled()" @click="emit('close')">取消</NButton>
      <NButton
        size="small"
        type="primary"
        :loading="primaryLoading()"
        :disabled="primaryDisabled()"
        @click="step === 1 ? next() : submit()"
      >
        {{ primaryText() }}
      </NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.rp-reg {
  display: flex;
  flex-direction: column;
  gap: 12px;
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
.rp-grow {
  flex: 1;
}
.rp-label {
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
}
.rp-label-sm {
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-normal, 400);
  color: var(--t2);
}
.rp-req {
  color: var(--r);
}
.rp-bools {
  grid-column: 1 / 3;
  display: flex;
  align-items: center;
  gap: 24px;
}
.rp-note {
  padding: 10px 12px;
  background: var(--hover-bg);
  border-left: 3px solid var(--y);
  border-radius: var(--radius-xs, 4px);
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
}
.rp-note-ok {
  border-left-color: var(--g);
}
.rp-optional {
  padding: 12px;
  border: 1px dashed var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rp-optional-title {
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
}
.rp-search-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.rp-search-result {
  padding: 8px 10px;
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  font-size: var(--fs-12, 12px);
  word-break: break-all;
}
.rp-tone-muted {
  color: var(--t2);
}
.rp-tone-ok {
  color: var(--g);
}
.rp-tone-error {
  color: var(--r);
}
.rp-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.rp-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-2);
  color: var(--c);
  font-size: var(--fs-11, 11px);
}
.rp-chip-text {
  font-family: ui-monospace, 'SF Mono', monospace;
}
.rp-uuid-list {
  padding: 8px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  max-height: 120px;
  overflow: auto;
}
.rp-uuid-item {
  line-height: 1.7;
}
.rp-code {
  font-family: ui-monospace, 'SF Mono', monospace;
  font-size: var(--fs-12, 12px);
  color: var(--t);
}
.rp-muted {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}
</style>
