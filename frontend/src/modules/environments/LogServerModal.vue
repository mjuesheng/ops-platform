<script setup lang="ts">
/**
 * 日志服务器部署/修改弹窗（旧 Web_UI/pages/environments.js openLogServerModal /
 * doDeployLogServer / doCleanupLogServer）。
 * 打开时探测节点上已有的 vst_log_upload_* 配置，结合环境记录中的 log_server_ip；
 * 部署成功后回写数据库并通知页面刷新。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import EnvDialog from './EnvDialog.vue';
import { executeBatchOps, updateLogServerIp } from '../../api/environments';
import type { BatchOpResponse } from '../../api/environments';
import { envOpsFinish, envOpsStart } from './envOps';

const props = withDefaults(
  defineProps<{
    open: boolean;
    clusterIp: string;
    logServerIp?: string;
  }>(),
  { logServerIp: '' },
);
const emit = defineEmits<{ close: []; saved: [] }>();

const CHECK_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "ls -l /sf/cfg/vs/vst_log_upload_* 2>/dev/null"'`;
const CLEANUP_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "rm -f /sf/cfg/vs/vst_log_upload_*"'`;
const VERIFY_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "service_ctrl list | grep vst_log_upload"'`;
const IP_PATTERN = /^\d+\.\d+\.\d+\.\d+$/;

type ResultTone = 'muted' | 'ok' | 'error' | 'warn';

const detectedIps = ref<string[]>([]);
const dbIp = ref('');
const ipInput = ref('');
const probing = ref(false);
const deploying = ref(false);
const cleaning = ref(false);
const probeFailed = ref(false);
const resultVisible = ref(false);
const resultText = ref('');
const resultTone = ref<ResultTone>('muted');
let session = 0;

const hasExisting = computed(() => detectedIps.value.length > 0);
const hasMultiple = computed(() => detectedIps.value.length > 1);
const dialogTitle = computed(() => (hasExisting.value ? '修改日志服务器' : '部署日志服务器'));

function toast(message: string, type = 'info'): void {
  window.showToast?.(message, type);
}

function deployCommand(ip: string): string {
  return `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "touch /sf/cfg/vs/vst_log_upload_${ip};/sf/vs/bin/vst_log_upload.sh install;/sf/vs/bin/service_ctrl enable vst_log_upload;touch /tmp/vs/99_vs_srv_started.flag"'`;
}

function toolSuccess(data: BatchOpResponse): boolean {
  return !!data.success && data.results?.[0]?.status === 'success';
}

function firstOutput(data: BatchOpResponse): string {
  return data.results?.[0]?.output || '';
}

function extractIps(output: string): string[] {
  const ips: string[] = [];
  const re = /vst_log_upload_([\d.]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(output)) !== null) {
    if (!ips.includes(match[1])) ips.push(match[1]);
  }
  return ips;
}

function appendResult(text: string): void {
  resultVisible.value = true;
  resultText.value += text;
}

function resetState(): void {
  session += 1;
  detectedIps.value = [];
  dbIp.value = '';
  ipInput.value = '';
  probing.value = false;
  deploying.value = false;
  cleaning.value = false;
  probeFailed.value = false;
  resultVisible.value = false;
  resultText.value = '';
  resultTone.value = 'muted';
}

function requestClose(): void {
  resetState();
  emit('close');
}

async function probe(options: { silent?: boolean; ignoreDb?: boolean } = {}): Promise<void> {
  const token = session;
  probing.value = true;
  let probeOk = false;
  let ips: string[] = [];
  try {
    const data = await executeBatchOps(props.clusterIp, CHECK_CMD);
    if (token !== session) return;
    if (toolSuccess(data)) {
      probeOk = true;
      ips = extractIps(firstOutput(data));
    }
  } catch (err) {
    console.error('[日志服务器] 探测失败:', err);
  }
  if (token !== session) return;
  probing.value = false;

  const cachedDbIp = options.ignoreDb ? '' : dbIp.value;
  if (cachedDbIp && !ips.includes(cachedDbIp)) ips.push(cachedDbIp);
  detectedIps.value = ips;

  if (!probeOk && !cachedDbIp) {
    if (options.silent) return;
    probeFailed.value = true;
    toast('日志服务器探测失败，无法判断是否已部署，请稍后重试', 'error');
    emit('close');
    return;
  }

  if (ips.length > 0 && !cachedDbIp) {
    try {
      await updateLogServerIp(props.clusterIp, ips[ips.length - 1]);
      if (token !== session) return;
      dbIp.value = ips[ips.length - 1];
    } catch {
      /* 回写失败忽略（旧行为） */
    }
  }

  ipInput.value = ips.length > 0 ? ips[ips.length - 1] : '';
}

async function refreshAfterCleanup(token: number): Promise<void> {
  resultVisible.value = false;
  resultText.value = '';
  resultTone.value = 'muted';
  detectedIps.value = [];
  dbIp.value = '';
  ipInput.value = '';
  await probe({ silent: true, ignoreDb: true });
  if (token !== session) return;
}

async function doDeploy(): Promise<void> {
  if (deploying.value || cleaning.value) return;
  const ip = ipInput.value.trim();
  if (!ip || !IP_PATTERN.test(ip)) {
    toast('请输入有效的 IP 地址', 'error');
    return;
  }

  const clusterIp = props.clusterIp;
  const token = session;
  const needCleanup = detectedIps.value.length > 1;
  const task = envOpsStart('log_server', clusterIp);
  deploying.value = true;
  resultVisible.value = true;
  resultText.value = '正在部署日志服务器...\n';
  resultTone.value = 'muted';

  try {
    if (needCleanup) {
      appendResult('\n[1/3] 清理残留配置...\n');
      const cleanupData = await executeBatchOps(clusterIp, CLEANUP_CMD);
      if (token !== session) {
        envOpsFinish(task.id, 'failed', '弹窗已关闭，执行结果未知');
        return;
      }
      if (toolSuccess(cleanupData)) {
        appendResult(`残留配置已清理 (${detectedIps.value.join(', ')})\n`);
      } else {
        appendResult('清理残留失败，继续部署...\n');
      }
    }

    appendResult(`\n[${needCleanup ? '2/3' : '1/2'}] 执行部署命令...\n`);
    const deployData = await executeBatchOps(clusterIp, deployCommand(ip));
    if (token !== session) {
      envOpsFinish(task.id, 'failed', '弹窗已关闭，执行结果未知');
      return;
    }
    if (!toolSuccess(deployData)) {
      const err = deployData.results?.[0]?.error || deployData.error || '未知错误';
      envOpsFinish(task.id, 'failed', '部署失败');
      resultTone.value = 'error';
      appendResult(`部署失败: ${err}\n`);
      toast('部署失败', 'error');
      return;
    }
    appendResult('部署命令执行成功\n');

    appendResult(`\n[${needCleanup ? '3/3' : '2/2'}] 验证部署结果...\n`);
    const verifyData = await executeBatchOps(clusterIp, VERIFY_CMD);
    if (token !== session) {
      envOpsFinish(task.id, 'failed', '弹窗已关闭，执行结果未知');
      return;
    }
    let verified = false;
    if (toolSuccess(verifyData)) {
      const output = firstOutput(verifyData);
      const nodeCount = (output.match(/vst_log_upload/g) || []).length;
      resultTone.value = 'ok';
      appendResult(`验证成功：${nodeCount} 个节点已启用 vst_log_upload 服务\n\n${output}`);
      envOpsFinish(task.id, 'success', `${nodeCount} 个节点已启用 vst_log_upload`);
      toast('日志服务器部署成功', 'success');
      verified = true;
    } else {
      const err = verifyData.results?.[0]?.error || '验证失败';
      resultTone.value = 'warn';
      appendResult(`验证步骤失败: ${err}\n（部署命令可能已成功）`);
      envOpsFinish(task.id, 'failed', `验证失败：${err}`);
      toast('验证步骤失败', 'warning');
    }

    try {
      const updated = await updateLogServerIp(clusterIp, ip);
      if (!updated || updated.success !== true) {
        throw new Error(updated?.error || '更新失败');
      }
    } catch (err) {
      if (token !== session) return;
      resultTone.value = 'warn';
      appendResult(
        `\n⚠ 数据库记录未更新: ${err instanceof Error ? err.message : String(err)}（节点已生效，刷新后状态可能回退）\n`,
      );
      toast('节点已生效，但数据库记录更新失败', 'warning');
    }

    if (verified && token === session) emit('saved');
  } catch (err) {
    envOpsFinish(task.id, 'failed', '部署失败');
    if (token !== session) return;
    resultTone.value = 'error';
    appendResult(`请求异常: ${err instanceof Error ? err.message : String(err)}`);
    toast('部署失败', 'error');
  } finally {
    if (token === session) deploying.value = false;
  }
}

async function doCleanup(): Promise<void> {
  if (cleaning.value || deploying.value) return;
  if (detectedIps.value.length <= 1) return;
  const clusterIp = props.clusterIp;
  const token = session;
  cleaning.value = true;
  resultVisible.value = true;
  resultTone.value = 'muted';
  resultText.value = '正在清理残留日志服务器配置...\n';

  try {
    appendResult('执行: rm -f /sf/cfg/vs/vst_log_upload_*\n');
    const data = await executeBatchOps(clusterIp, CLEANUP_CMD);
    if (token !== session) return;
    if (toolSuccess(data)) {
      detectedIps.value = [];
      dbIp.value = '';
      resultTone.value = 'ok';
      appendResult('残留配置已清理\n');
      try {
        await updateLogServerIp(clusterIp, null);
      } catch {
        /* 旧行为：清空数据库记录失败忽略 */
      }
      if (token !== session) return;
      await refreshAfterCleanup(token);
      if (token !== session) return;
      toast('残留配置已清理', 'success');
      emit('saved');
    } else {
      const err = data.results?.[0]?.error || data.error || '未知错误';
      resultTone.value = 'error';
      appendResult(`清理失败: ${err}\n`);
      toast('清理失败', 'error');
    }
  } catch (err) {
    if (token !== session) return;
    resultTone.value = 'error';
    appendResult(`请求异常: ${err instanceof Error ? err.message : String(err)}`);
    toast('请求失败', 'error');
  } finally {
    cleaning.value = false;
  }
}

function activate(): void {
  resetState();
  dbIp.value = (props.logServerIp || '').trim();
  void probe();
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) activate();
    else resetState();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  session += 1;
});
</script>

<template>
  <EnvDialog
    :open="open"
    :title="dialogTitle"
    width="min(680px, calc(100vw - 32px))"
    @close="requestClose"
  >
    <div class="log-server-body">
      <div v-if="probing" class="log-server-probing">正在探测日志服务器配置…</div>
      <template v-else-if="!probeFailed">
        <div class="log-server-env">
          <span class="log-server-env-label">环境:</span>
          <span class="log-server-env-ip">{{ clusterIp }}</span>
        </div>

        <div v-if="hasMultiple" class="log-server-warning">
          <span class="log-server-warning-title">
            存在 {{ detectedIps.length }} 个日志服务器配置（残留）
          </span>
          <div class="log-server-warning-line">当前配置: {{ detectedIps.join(', ') }}</div>
          <div class="log-server-warning-hint">部署新配置前将自动清理残留文件</div>
        </div>
        <div v-else-if="hasExisting" class="log-server-ok">
          <span class="log-server-ok-label">已部署</span>
          <span class="log-server-ok-ip">当前日志服务器: {{ detectedIps[0] }}</span>
        </div>

        <div class="log-server-field">
          <div class="log-server-label">日志服务器 IP:</div>
          <NInput
            v-model:value="ipInput"
            :input-props="{ id: 'log-server-ip' }"
            placeholder="输入日志服务器 IP 地址"
          />
        </div>

        <div class="log-server-help">
          操作说明：在主控节点执行 vs_cluster_cmd.sh e，会在集群所有节点部署日志上传服务。
          <template v-if="hasExisting">修改 IP 会覆盖现有配置。</template>
          <template v-if="hasMultiple"> 残留文件将在部署时自动清理。</template>
        </div>

        <div
          v-show="resultVisible"
          id="log-server-result"
          class="log-server-result"
          :class="`log-server-result--${resultTone}`"
        >{{ resultText }}</div>
      </template>
    </div>

    <template #footer>
      <template v-if="!probing && !probeFailed">
        <NButton
          v-if="hasMultiple"
          id="log-server-cleanup-btn"
          :loading="cleaning"
          :disabled="deploying || cleaning"
          @click="doCleanup"
        >
          {{ cleaning ? '清理中...' : '清理残留' }}
        </NButton>
        <NButton :disabled="deploying || cleaning" @click="requestClose">取消</NButton>
        <NButton
          id="log-server-deploy-btn"
          type="primary"
          :loading="deploying"
          :disabled="cleaning || deploying"
          @click="doDeploy"
        >
          {{ deploying ? '部署中...' : '部署' }}
        </NButton>
      </template>
    </template>
  </EnvDialog>
</template>

<style scoped>
.log-server-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.log-server-probing {
  padding: 12px 0;
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
}
.log-server-env {
  display: flex;
  align-items: baseline;
  gap: 4px;
}
.log-server-env-label {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.log-server-env-ip {
  color: var(--c);
  font-size: var(--env-body-font, 13px);
}
.log-server-warning {
  padding: 8px 10px;
  border: 1px solid var(--y);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-3);
  font-size: var(--env-caption-font, 12px);
}
.log-server-warning-title {
  color: var(--y);
  font-weight: var(--fw-semibold, 600);
}
.log-server-warning-line {
  margin-top: 4px;
  color: var(--t2);
}
.log-server-warning-hint {
  margin-top: 4px;
  color: var(--y);
}
.log-server-ok {
  padding: 8px 10px;
  border: 1px solid var(--g);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-3);
  font-size: var(--env-caption-font, 12px);
}
.log-server-ok-label {
  color: var(--g);
}
.log-server-ok-ip {
  margin-left: 6px;
  color: var(--t2);
}
.log-server-label {
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.log-server-help {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
  line-height: 1.6;
}
.log-server-result {
  padding: 10px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-3);
  color: var(--t2);
  font-family: var(--font-mono, monospace);
  font-size: var(--env-small-font, 11px);
  white-space: pre-wrap;
  max-height: 200px;
  overflow: auto;
}
.log-server-result--ok {
  color: var(--g);
}
.log-server-result--error {
  color: var(--r);
}
.log-server-result--warn {
  color: var(--y);
}
.log-server-result--muted {
  color: var(--t2);
}
</style>
