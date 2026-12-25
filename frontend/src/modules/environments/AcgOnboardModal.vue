<script setup lang="ts">
/**
 * ACG 环境 SSH 接入 / 编辑弹窗，对应旧 Web_UI/pages/environments.js
 * openAcgOnboardModal / openAcgEditModal / submitAcgOnboard。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { NButton, NInput, NInputNumber, NSelect } from 'naive-ui';
import EnvDialog from './EnvDialog.vue';
import { createAcgEnvironment, updateAcgEnvironment } from '../../api/environments';
import type { AcgOnboardPayload, EnvRecord } from '../../api/environments';

const props = defineProps<{
  open: boolean;
  mode: 'create' | 'edit';
  env: EnvRecord | null;
}>();

const emit = defineEmits<{
  close: [];
  saved: [];
}>();

type ResultState = '' | 'error' | 'success' | 'warning';

interface AcgForm {
  cluster_ip: string;
  env_key: string;
  env_type: string;
  ssh_port: number | null;
  ssh_user: string;
  collect_password: string;
  acg_username: string;
  acg_password: string;
  front_password: string;
  product_version: string;
  env_category: string;
  env_usage: string;
  env_user: string;
  maintainer: string;
  log_server_ip: string;
}

const ENV_TYPE_OPTIONS = [
  { label: '集群', value: 'CLUSTER' },
  { label: '单节点', value: 'SINGLE' },
];
const ENV_CATEGORY_OPTIONS = [
  { label: '不设置', value: '' },
  { label: '性能', value: '性能' },
  { label: '稳定性', value: '稳定性' },
  { label: '可靠性', value: '可靠性' },
  { label: '其他', value: '其他' },
];

const form = reactive<AcgForm>(createDefaults());
const submitting = ref(false);
const resultText = ref('');
const resultState = ref<ResultState>('');
let closeTimer: number | undefined;

const isEdit = computed(() => props.mode === 'edit');
const title = computed(() => (isEdit.value ? '编辑 ACG 环境' : 'SSH 接入 ACG 环境'));
const subtitle = computed(() => {
  if (!isEdit.value) return '通过 SSH 采集环境信息，接入后自动探活。';
  const env = props.env;
  return textOf(env?.env_key) || textOf(env?.cluster_ip);
});
const hint = computed(() =>
  isEdit.value
    ? '密码已填入当前登记值；清空后保存表示不修改，可重新探活。'
    : '接入后将校验 SSH 凭据并采集架构、版本与节点信息。',
);
const submitText = computed(() => (isEdit.value ? '保存并探活' : '接入并探活'));
const passwordPlaceholder = computed(() => (isEdit.value ? '留空则不修改' : ''));

function createDefaults(): AcgForm {
  return {
    cluster_ip: '',
    env_key: '',
    env_type: 'CLUSTER',
    ssh_port: 22,
    ssh_user: 'root',
    collect_password: '',
    acg_username: 'admin',
    acg_password: '',
    front_password: '',
    product_version: '',
    env_category: '',
    env_usage: '',
    env_user: '',
    maintainer: '',
    log_server_ip: '',
  };
}

function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function toPort(value: unknown): number {
  const num = Number(textOf(value));
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : 22;
}

function toast(message: string, type?: string) {
  window.showToast?.(message, type);
}

function setResult(message: string, state: ResultState = '') {
  resultText.value = message;
  resultState.value = state;
}

function clearCloseTimer() {
  if (closeTimer !== undefined) {
    window.clearTimeout(closeTimer);
    closeTimer = undefined;
  }
}

function fillForm() {
  if (props.mode === 'edit' && props.env) {
    const env = props.env;
    const version = textOf(env.version);
    Object.assign(form, {
      cluster_ip: textOf(env.cluster_ip),
      env_key: textOf(env.env_key),
      env_type: env.env_type === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
      ssh_port: toPort(env.ssh_port),
      ssh_user: textOf(env.ssh_user) || 'root',
      collect_password: textOf(env.collect_password),
      acg_username: textOf(env.acg_username) || 'admin',
      acg_password: textOf(env.acg_password),
      front_password: textOf(env.front_password),
      product_version: version === '-' ? '' : version,
      env_category: textOf(env.category),
      env_usage: textOf(env.purpose),
      env_user: textOf(env.user_info),
      maintainer: textOf(env.maintainer),
      log_server_ip: textOf(env.log_server_ip),
    } satisfies AcgForm);
  } else {
    Object.assign(form, createDefaults());
  }
  setResult('');
}

watch(
  () => [props.open, props.mode, props.env] as const,
  ([open]) => {
    clearCloseTimer();
    if (!open) return;
    fillForm();
  },
  { immediate: true },
);

async function submit() {
  if (submitting.value) return;
  const mode = props.mode;
  const payload: AcgOnboardPayload = {
    cluster_ip: form.cluster_ip.trim(),
    env_type: form.env_type || 'CLUSTER',
    ssh_port: form.ssh_port === null ? 22 : Number(form.ssh_port),
    ssh_user: form.ssh_user.trim() || 'root',
    collect_password: form.collect_password.trim(),
    acg_username: form.acg_username.trim() || 'admin',
    acg_password: form.acg_password.trim(),
    front_password: form.front_password.trim(),
    product_version: form.product_version.trim(),
    env_category: form.env_category,
    env_usage: form.env_usage.trim(),
    env_user: form.env_user.trim(),
    maintainer: form.maintainer.trim(),
    log_server_ip: form.log_server_ip.trim(),
  };
  const envKey = form.env_key.trim() || textOf(props.env?.env_key);

  if (!payload.cluster_ip) {
    setResult('请填写集群 IP', 'error');
    return;
  }
  if (mode === 'create') {
    payload.env_key = form.env_key.trim();
    if (!payload.collect_password) {
      setResult('请填写 SSH 密码', 'error');
      return;
    }
    if (!payload.acg_password) {
      setResult('请填写 XASSOS 密码', 'error');
      return;
    }
  } else {
    payload.probe = true;
  }

  clearCloseTimer();
  submitting.value = true;
  setResult('正在接入并探活，请稍候…');
  try {
    const data =
      mode === 'create'
        ? await createAcgEnvironment(payload)
        : await updateAcgEnvironment(envKey, payload);
    const probe = data.probe;
    const probeText = probe
      ? probe.online
        ? `探活成功：${probe.arch || '-'} · ${probe.node_count ?? 0} 个节点`
        : `已接入但探活失败：${probe.probe_error || '未知原因'}`
      : '已保存';
    const state: ResultState = probe?.online === false ? 'warning' : 'success';
    setResult(probeText, state);
    toast(
      mode === 'create'
        ? `ACG 环境 ${data.env_key || form.env_key.trim() || envKey} 已接入`
        : 'ACG 环境已更新',
      state,
    );
    emit('saved');
    if (props.open) {
      clearCloseTimer();
      closeTimer = window.setTimeout(() => {
        closeTimer = undefined;
        emit('close');
      }, 600);
    }
  } catch (err) {
    const message = `操作失败：${err instanceof Error ? err.message : String(err)}`;
    setResult(message, 'error');
    toast(message, 'error');
  } finally {
    submitting.value = false;
  }
}

function requestClose() {
  emit('close');
}

onBeforeUnmount(() => {
  clearCloseTimer();
});
</script>

<template>
  <EnvDialog
    :open="open"
    :title="title"
    :width="'min(720px, calc(100vw - 32px))'"
    @close="requestClose"
  >
    <p class="acg-subtitle">{{ subtitle }}</p>
    <form id="acg-onboard-form" class="acg-form" @submit.prevent="submit">
      <section class="acg-section">
        <h3 class="acg-section-title">连接信息</h3>
        <div class="acg-grid">
          <div class="acg-field">
            <label class="acg-field-label" for="acg-cluster-ip">
              集群 IP <span class="acg-required" aria-hidden="true">*</span>
            </label>
            <NInput
              v-model:value="form.cluster_ip"
              :readonly="isEdit"
              placeholder="例如 10.84.48.100"
              :input-props="{ id: 'acg-cluster-ip', 'aria-label': '集群 IP', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-env-key">环境标识</label>
            <NInput
              v-model:value="form.env_key"
              :readonly="isEdit"
              placeholder="留空自动生成，如 acg-10-84-48-100"
              :input-props="{ id: 'acg-env-key', 'aria-label': '环境标识', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-env-type">环境类型</label>
            <NSelect
              v-model:value="form.env_type"
              :options="ENV_TYPE_OPTIONS"
              :disabled="isEdit"
              :input-props="{ id: 'acg-env-type', 'aria-label': '环境类型' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-ssh-port">SSH 端口</label>
            <NInputNumber
              v-model:value="form.ssh_port"
              :min="1"
              :max="65535"
              :input-props="{ id: 'acg-ssh-port', 'aria-label': 'SSH 端口' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-ssh-user">SSH 用户</label>
            <NInput
              v-model:value="form.ssh_user"
              placeholder="root"
              :input-props="{ id: 'acg-ssh-user', 'aria-label': 'SSH 用户', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-collect-password">
              SSH 密码 <span class="acg-required" aria-hidden="true">*</span>
            </label>
            <NInput
              v-model:value="form.collect_password"
              type="password"
              show-password-on="click"
              :placeholder="passwordPlaceholder"
              :input-props="{ id: 'acg-collect-password', 'aria-label': 'SSH 密码', autocomplete: 'new-password' }"
            />
          </div>
        </div>
      </section>

      <section class="acg-section">
        <h3 class="acg-section-title">XASSOS 平台</h3>
        <div class="acg-grid">
          <div class="acg-field">
            <label class="acg-field-label" for="acg-username">XASSOS 账号</label>
            <NInput
              v-model:value="form.acg_username"
              placeholder="admin"
              :input-props="{ id: 'acg-username', 'aria-label': 'XASSOS 账号', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-password">
              XASSOS 密码 <span class="acg-required" aria-hidden="true">*</span>
            </label>
            <NInput
              v-model:value="form.acg_password"
              type="password"
              show-password-on="click"
              :placeholder="passwordPlaceholder"
              :input-props="{ id: 'acg-password', 'aria-label': 'XASSOS 密码', autocomplete: 'new-password' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-front-password">前端密码</label>
            <NInput
              v-model:value="form.front_password"
              type="password"
              show-password-on="click"
              placeholder="请输入前端密码"
              :input-props="{ id: 'acg-front-password', 'aria-label': '前端密码', autocomplete: 'new-password' }"
            />
          </div>
        </div>
      </section>

      <section class="acg-section">
        <h3 class="acg-section-title">环境信息</h3>
        <div class="acg-grid">
          <div class="acg-field">
            <label class="acg-field-label" for="acg-env-category">类型</label>
            <NSelect
              v-model:value="form.env_category"
              :options="ENV_CATEGORY_OPTIONS"
              placeholder="不设置"
              :input-props="{ id: 'acg-env-category', 'aria-label': '类型' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-env-usage">用途</label>
            <NInput
              v-model:value="form.env_usage"
              placeholder="例如 稳定性测试"
              :input-props="{ id: 'acg-env-usage', 'aria-label': '用途', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-env-user">使用人</label>
            <NInput
              v-model:value="form.env_user"
              :input-props="{ id: 'acg-env-user', 'aria-label': '使用人', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-maintainer">维护人</label>
            <NInput
              v-model:value="form.maintainer"
              :input-props="{ id: 'acg-maintainer', 'aria-label': '维护人', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-log-server-ip">日志服务器 IP</label>
            <NInput
              v-model:value="form.log_server_ip"
              :input-props="{ id: 'acg-log-server-ip', 'aria-label': '日志服务器 IP', autocomplete: 'off' }"
            />
          </div>

          <div class="acg-field">
            <label class="acg-field-label" for="acg-product-version">产品版本</label>
            <NInput
              v-model:value="form.product_version"
              placeholder="留空由探活自动读取"
              :input-props="{ id: 'acg-product-version', 'aria-label': '产品版本', autocomplete: 'off' }"
            />
          </div>
        </div>
      </section>
    </form>

    <div
      id="acg-onboard-result"
      class="env-import-result"
      role="status"
      aria-live="polite"
      :data-state="resultState || undefined"
    >{{ resultText }}</div>

    <template #footer>
      <span id="acg-onboard-hint" class="acg-hint">{{ hint }}</span>
      <NButton @click="requestClose">取消</NButton>
      <NButton
        id="acg-onboard-submit"
        type="primary"
        :disabled="submitting"
        :loading="submitting"
        @click="submit"
      >
        {{ submitText }}
      </NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.acg-subtitle {
  margin: 0 0 14px;
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
  line-height: 1.5;
}
.acg-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.acg-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.acg-section + .acg-section {
  padding-top: 14px;
  border-top: 1px solid var(--row-border, var(--bd));
}
.acg-section-title {
  margin: 0;
  color: var(--t1);
  font-size: var(--env-caption-font, 12px);
  font-weight: var(--fw-semibold, 600);
  line-height: 1.4;
  letter-spacing: 0.02em;
}
.acg-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 16px;
}
.acg-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.acg-field-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
  line-height: 1.4;
}
.acg-required {
  color: var(--r);
  font-weight: var(--fw-semibold, 600);
}
.acg-field :deep(.n-input),
.acg-field :deep(.n-select),
.acg-field :deep(.n-input-number) {
  width: 100%;
}
.env-import-result {
  margin-top: 14px;
  padding: 8px 12px;
  border: 1px solid var(--bd);
  border-inline-start: 3px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.env-import-result:empty {
  display: none;
}
.env-import-result[data-state='error'] {
  color: var(--r);
  border-color: color-mix(in srgb, var(--r) 40%, var(--bd));
  border-inline-start-color: var(--r);
  background: color-mix(in srgb, var(--r) 10%, var(--surface-2));
}
.env-import-result[data-state='success'] {
  color: var(--g);
  border-color: color-mix(in srgb, var(--g) 40%, var(--bd));
  border-inline-start-color: var(--g);
  background: color-mix(in srgb, var(--g) 10%, var(--surface-2));
}
.env-import-result[data-state='warning'] {
  color: var(--y);
  border-color: color-mix(in srgb, var(--y) 40%, var(--bd));
  border-inline-start-color: var(--y);
  background: color-mix(in srgb, var(--y) 10%, var(--surface-2));
}
.acg-hint {
  margin-inline-end: auto;
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
@media (max-width: 760px) {
  .acg-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 520px) {
  .acg-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
