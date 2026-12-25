<script setup lang="ts">
/**
 * 添加自定义环境对话框（等价旧 monitor.js 的 showAddCustomEnvDialog / promptReEnterNodes /
 * openCustomEnvProcessConfig / submitCustomEnvForm）。
 * 对外：defineExpose({ open })，saved 事件在自定义环境添加成功后触发。
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { NButton, NModal, useMessage } from 'naive-ui';
import { createCustomEnvEnv, getMonitorProductTypes, type ProductTypeOption } from '../../api/monitor';
import { clearPendingSshPassword, setPendingSshPassword } from './customEnvTransfer';

interface CustomEnvNode {
  nodeIp: string;
  ssh_user: string;
  ssh_port: number;
  ssh_password?: string;
}

interface CustomEnvForm {
  cluster_ip: string;
  product: string;
  nodes: CustomEnvNode[];
  monitor_port: number;
  process_port: number;
}

interface CustomEnvData extends CustomEnvForm {
  nodes: CustomEnvNode[];
}

interface OpenOptions {
  clusterIp?: string;
  lockClusterIp?: boolean;
}

const emit = defineEmits<{ (event: 'saved'): void }>();
const message = useMessage();

const show = ref(false);
const lockedClusterIp = ref(false);
const productTypes = shallowRef<ProductTypeOption[]>([]);
const clusterIp = ref('');
const product = ref('');
const nodeIps = ref('');
const sshUser = ref('');
const sshPort = ref('22');
const sshPassword = ref('');
const monitorPort = ref('9100');
const processPort = ref('9256');
const submitting = ref(false);

const title = computed(() => '添加自定义环境');
const productOptions = computed(() => {
  if (!productTypes.value.length) return [{ value: '', label: '加载中...' }];
  return productTypes.value.map((item) => ({ value: item.value, label: item.label || item.value }));
});

function applyProductDefaults(productValue: string): void {
  const selected = productTypes.value.find((item) => item.value === productValue);
  if (!selected) return;
  sshUser.value = selected.ssh_user || 'root';
  sshPort.value = String(selected.ssh_port || 22);
}

async function loadProductTypes(): Promise<void> {
  try {
    const res = await getMonitorProductTypes();
    if (res.code === 0 && res.data) {
      productTypes.value = res.data;
      const first = res.data[0];
      if (first) {
        product.value = first.value;
        applyProductDefaults(first.value);
      }
    }
  } catch {
    productTypes.value = [];
  }
}

function resetForm(): void {
  clusterIp.value = '';
  product.value = '';
  nodeIps.value = '';
  sshUser.value = '';
  sshPort.value = '22';
  sshPassword.value = '';
  monitorPort.value = '9100';
  processPort.value = '9256';
  lockedClusterIp.value = false;
  clearPendingSshPassword();
}

async function open(options?: OpenOptions): Promise<void> {
  resetForm();
  show.value = true;
  if (options?.clusterIp) {
    clusterIp.value = options.clusterIp;
    lockedClusterIp.value = Boolean(options.lockClusterIp);
  }
  await loadProductTypes();
}

function parseNodeIps(): string[] {
  return nodeIps.value
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
}

function parsePort(value: string, fallback: number): number {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function onProductChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  product.value = value;
  applyProductDefaults(value);
}

function openProcessConfig(): void {
  const nodes = parseNodeIps();
  if (!clusterIp.value) {
    message.warning('请先填写集群IP');
    return;
  }
  if (nodes.length === 0) {
    message.warning('请先填写节点IP列表');
    return;
  }
  const customEnvData: CustomEnvData = {
    cluster_ip: clusterIp.value,
    product: product.value,
    nodes: nodes.map((ip) => ({
      nodeIp: ip,
      ssh_user: sshUser.value,
      ssh_port: parsePort(sshPort.value, 22),
    })),
    monitor_port: parsePort(monitorPort.value, 9100),
    process_port: parsePort(processPort.value, 9256),
  };
  setPendingSshPassword(sshPassword.value);
  sessionStorage.setItem('customEnvData', JSON.stringify(customEnvData));
  show.value = false;
  window.ConsoleRouter?.go('monitor-processes', {
    clusterIp: clusterIp.value,
    isCustomEnv: 'true',
  });
}

function close(): void {
  clearPendingSshPassword();
  sshPassword.value = '';
  show.value = false;
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  const nodes = parseNodeIps();
  if (!clusterIp.value || !product.value || nodes.length === 0 || !sshUser.value || !sshPassword.value) {
    message.warning('请填写完整的自定义环境信息');
    return;
  }
  submitting.value = true;
  try {
    const res = await createCustomEnvEnv({
      cluster_ip: clusterIp.value,
      product: product.value,
      nodes: nodes.map((ip) => ({
        nodeIp: ip,
        ssh_user: sshUser.value,
        ssh_port: parsePort(sshPort.value, 22),
        ssh_password: sshPassword.value,
      })),
      monitor_port: parsePort(monitorPort.value, 9100),
      monitor_processes: '',
    });
    if (res.code === 0 || res.code === 2) {
      message.success(res.msg || '自定义环境添加成功');
      clearPendingSshPassword();
      sshPassword.value = '';
      show.value = false;
      emit('saved');
    } else {
      message.error(res.msg || '添加失败');
    }
  } catch (err) {
    message.error(`添加失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    submitting.value = false;
  }
}

onBeforeUnmount(() => {
  sshPassword.value = '';
});

defineExpose({ open });
</script>

<template>
  <NModal v-model:show="show" preset="card" :title="title" style="width: 480px; max-width: 90vw">
    <div id="add-custom-env-dialog" class="custom-env-dialog">
      <form id="custom-env-form" class="custom-env-form" @submit.prevent="submit">
        <div class="custom-env-field">
          <label class="custom-env-label" for="custom-env-cluster-ip">集群 IP *</label>
          <input
            id="custom-env-cluster-ip"
            v-model="clusterIp"
            class="custom-env-input"
            type="text"
            name="cluster_ip"
            required
            placeholder="例如：198.51.100.12"
            :readonly="lockedClusterIp"
            :style="lockedClusterIp ? { opacity: 0.6 } : undefined"
            :title="lockedClusterIp ? '集群 IP 已锁定' : undefined"
          />
        </div>
        <div class="custom-env-field">
          <label class="custom-env-label" for="custom-env-product-select">产品类型 *</label>
          <select
            id="custom-env-product-select"
            class="custom-env-input"
            name="product"
            required
            :value="product"
            @change="onProductChange"
          >
            <option v-for="opt in productOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
        </div>
        <div class="custom-env-field">
          <label class="custom-env-label" for="custom-env-node-ips">节点 IP 列表 *（逗号分隔）</label>
          <input
            id="custom-env-node-ips"
            v-model="nodeIps"
            class="custom-env-input"
            type="text"
            name="node_ips"
            required
            placeholder="例如：198.51.100.145,198.51.100.167"
          />
        </div>
        <div class="custom-env-row">
          <div class="custom-env-field custom-env-grow">
            <label class="custom-env-label" for="custom-env-ssh-user">SSH 用户名 *</label>
            <input
              id="custom-env-ssh-user"
              v-model="sshUser"
              class="custom-env-input"
              type="text"
              name="ssh_user"
              required
              placeholder="root"
            />
          </div>
          <div class="custom-env-field custom-env-ssh-port">
            <label class="custom-env-label" for="custom-env-ssh-port">SSH 端口 *</label>
            <input
              id="custom-env-ssh-port"
              v-model="sshPort"
              class="custom-env-input"
              type="number"
              name="ssh_port"
              required
            />
          </div>
        </div>
        <div class="custom-env-field">
          <label class="custom-env-label" for="custom-env-ssh-password">SSH 密码 *</label>
          <input
            id="custom-env-ssh-password"
            v-model="sshPassword"
            class="custom-env-input"
            type="password"
            name="ssh_password"
            required
            placeholder="输入 SSH 密码"
          />
        </div>
        <div class="custom-env-row">
          <div class="custom-env-field custom-env-grow">
            <label class="custom-env-label" for="custom-env-monitor-port">node_exporter 端口</label>
            <input
              id="custom-env-monitor-port"
              v-model="monitorPort"
              class="custom-env-input"
              type="number"
              name="monitor_port"
            />
          </div>
          <div class="custom-env-field custom-env-grow">
            <label class="custom-env-label" for="custom-env-process-port">process_exporter 端口</label>
            <input
              id="custom-env-process-port"
              v-model="processPort"
              class="custom-env-input"
              type="number"
              name="process_port"
            />
          </div>
        </div>
        <div class="custom-env-field">
          <label class="custom-env-label">监控进程配置</label>
          <input
            id="custom-env-monitor-processes"
            type="hidden"
            name="monitor_processes"
            value=""
          />
          <NButton block secondary type="default" @click="openProcessConfig">配置监控进程</NButton>
          <div id="custom-env-processes-preview" class="custom-env-preview"></div>
        </div>
        <div class="custom-env-actions">
          <NButton secondary @click="close">取消</NButton>
          <NButton type="primary" attr-type="submit" :loading="submitting">确认添加</NButton>
        </div>
      </form>
    </div>
  </NModal>
</template>

<style scoped>
.custom-env-dialog {
  --ce-fs-13: 13px;
  --ce-fs-12: 12px;
  --ce-radius-6: 6px;
  --ce-gap-16: 16px;
}

.custom-env-form {
  display: flex;
  flex-direction: column;
  gap: var(--ce-gap-16);
}

.custom-env-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.custom-env-row {
  display: flex;
  gap: 12px;
}

.custom-env-grow {
  flex: 1;
}

.custom-env-ssh-port {
  width: 100px;
}

.custom-env-label {
  font-size: var(--ce-fs-13);
  color: var(--t2);
}

.custom-env-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--ce-radius-6);
  background: var(--bg);
  color: var(--t);
  font-size: var(--ce-fs-13);
}

.custom-env-preview {
  margin-top: 8px;
  font-size: var(--ce-fs-12);
  color: var(--t2);
}

.custom-env-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
