/**
 * 批量操作弹窗（执行命令 / 上传脚本 / mysql 进程监控）。
 * 口径对齐旧 Web_UI/pages/batch-ops.js：接口、校验文案、结果行与勾选应用逻辑一致。
 * 由 BatchOpsHost 常驻挂载并暴露 window.openBatchOpsModal / closeBatchOpsModal。
 */
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import {
  NButton,
  NCheckbox,
  NInput,
  NModal,
  useDialog,
  useMessage,
} from 'naive-ui';
import { fetchEnvList, type EnvRecord } from '../../api/environments';
import {
  batchOpsExecute,
  batchOpsUpload,
  mysqlMonitorDeploy,
  type BatchExecTarget,
  type BatchOpUploadResult,
  type MysqlDeployEnvResult,
  type MysqlDeployMeta,
  type MysqlDeployResponse,
} from '../../api/batchOps';
import { ApiError } from '../../api/client';
import BatchOpsEnvPicker from './BatchOpsEnvPicker.vue';
import BatchOpsResults from './BatchOpsResults.vue';
import BatchOpsScpModal from './BatchOpsScpModal.vue';
import BatchOpsVmCleanModal from './BatchOpsVmCleanModal.vue';
import {
  buildExecuteResultRow,
  buildPendingUploadRow,
  buildUploadResultRow,
  envIp,
  envProductUpper,
  envTotalNodes,
  mysqlEnvItems,
  scpCommand,
  selectedEnvIps,
  type BatchResultRow,
} from './batchOpsModel';

type OpsTab = 'execute' | 'upload' | 'mysql';
type RunningKind = 'execute' | 'upload';

const showModel = defineModel<boolean>('show', { default: false });
const message = useMessage();
const dialog = useDialog();

const envs = shallowRef<EnvRecord[]>([]);
const hasLoadedCache = ref(false);
const envsLoading = ref(false);
const envsFailed = ref(false);

const tab = ref<OpsTab>('execute');
const selectedExec = ref<string[]>([]);
const selectedUpload = ref<string[]>([]);
const selectedMysql = ref<string[]>([]);
const execTarget = ref<BatchExecTarget>('controller');
const uploadExecTarget = ref<BatchExecTarget>('controller');

const command = ref('');
const remotePath = ref('/tmp/');
const runAfterUpload = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const runningKind = ref<RunningKind | null>(null);
let controller: AbortController | null = null;

const resultsVisible = ref(false);
const resultKind = ref<OpsTab>('execute');
const resultRows = ref<BatchResultRow[]>([]);
const resultSummary = ref('');
const resultSelectedKeys = ref<string[]>([]);
const mysqlResult = ref<MysqlDeployResponse | null>(null);
const mysqlDeploying = ref(false);
const mysqlPlaceholder = ref('');

const scpShow = ref(false);
const vmCleanShow = ref(false);

const selectedExecEnvs = computed(
  () => envs.value.filter((env) => selectedExec.value.includes(envIp(env))),
);
const mysqlItems = computed(() => mysqlEnvItems(envs.value));
const mysqlSet = computed(() => new Set(selectedMysql.value));
const mysqlSummary = computed(() => {
  const data = mysqlResult.value;
  if (!data) return '';
  return `${data.success_count ?? 0}/${data.total ?? 0} 个环境全部节点成功（目录 ${data.remote_dir ?? ''}）`;
});
const applyLabel = computed(() => {
  if (resultKind.value === 'mysql') return '';
  const ips = selectedEnvIps(resultRows.value, resultSelectedKeys.value);
  return ips.length > 0 ? `📋 用选中环境继续操作 (${ips.length})` : '';
});

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

async function loadEnvs(): Promise<void> {
  if (envsLoading.value) return;
  envsLoading.value = true;
  envsFailed.value = false;
  try {
    envs.value = await fetchEnvList();
    hasLoadedCache.value = true;
  } catch {
    envsFailed.value = true;
  } finally {
    envsLoading.value = false;
  }
}

function resetOnOpen(): void {
  tab.value = 'execute';
  resultsVisible.value = false;
  resultSelectedKeys.value = [];
  if (!hasLoadedCache.value && !envsLoading.value) void loadEnvs();
}

function open(): void {
  showModel.value = true;
  resetOnOpen();
}

function close(): void {
  showModel.value = false;
}

watch(
  showModel,
  (visible) => {
    if (visible) resetOnOpen();
  },
);

defineExpose({ open, close });

function switchTab(next: OpsTab): void {
  tab.value = next;
  resultsVisible.value = false;
  resultSelectedKeys.value = [];
  if (next === 'mysql' && !hasLoadedCache.value && !envsLoading.value) void loadEnvs();
}

async function doExecute(): Promise<void> {
  if (selectedExec.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  const cmd = command.value.trim();
  if (!cmd) {
    message.error('请输入命令');
    return;
  }
  runningKind.value = 'execute';
  const ctl = new AbortController();
  controller = ctl;
  resultsVisible.value = true;
  resultKind.value = 'execute';
  mysqlResult.value = null;
  resultSummary.value = '正在执行...';
  resultRows.value = [];
  resultSelectedKeys.value = [];
  try {
    const data = await batchOpsExecute(
      { env_ips: [...selectedExec.value], command: cmd, exec_target: execTarget.value },
      ctl.signal,
    );
    if (!data.success) {
      message.error(`执行失败: ${data.error ?? ''}`);
      resultsVisible.value = false;
      return;
    }
    const rows = (data.results ?? []).map(buildExecuteResultRow);
    resultRows.value = rows;
    const total = data.total ?? rows.length;
    const successCount = data.success_count ?? 0;
    resultSummary.value = `${successCount}/${total} 成功`;
    if (successCount === total) message.success(`完成: ${successCount}/${total} 成功`);
    else message.warning(`完成: ${successCount}/${total} 成功`);
  } catch (error) {
    if (isAbortError(error)) {
      resultSummary.value = '已中止';
      message.warning('执行已中止');
    } else {
      message.error(`请求失败: ${errorText(error)}`);
      resultsVisible.value = false;
    }
  } finally {
    if (controller === ctl) {
      controller = null;
      runningKind.value = null;
    }
  }
}

function doCancel(): void {
  if (!controller) return;
  controller.abort();
  controller = null;
  message.info('正在中止...');
}

function openScp(): void {
  if (selectedExec.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  scpShow.value = true;
}

function onScpConfirm(branch: string): void {
  command.value = scpCommand(branch);
  void doExecute();
}

function openVmClean(): void {
  if (selectedExec.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  vmCleanShow.value = true;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function mergeUploadResults(
  baseRows: BatchResultRow[],
  results: BatchOpUploadResult[],
  runAfter: boolean,
): BatchResultRow[] {
  const map = new Map(baseRows.map((row) => [row.envIp, row]));
  for (const result of results) {
    const ip = typeof result.env_ip === 'string' ? result.env_ip : '';
    if (!ip) continue;
    map.set(ip, buildUploadResultRow(result, runAfter));
  }
  return [...map.values()];
}

async function doUpload(): Promise<void> {
  if (selectedUpload.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  const file = fileInput.value?.files?.[0];
  if (!file) {
    message.error('请选择文件');
    return;
  }
  if (!remotePath.value.trim()) {
    message.error('请输入远程路径');
    return;
  }
  let content: string;
  try {
    content = await readFileAsBase64(file);
  } catch {
    message.error('读取文件失败');
    return;
  }
  runningKind.value = 'upload';
  const ctl = new AbortController();
  controller = ctl;
  resultsVisible.value = true;
  resultKind.value = 'upload';
  mysqlResult.value = null;
  resultSummary.value = '正在上传...';
  resultRows.value = selectedUpload.value.map(buildPendingUploadRow);
  resultSelectedKeys.value = [];
  const runAfter = runAfterUpload.value;
  try {
    const data = await batchOpsUpload(
      {
        env_ips: [...selectedUpload.value],
        remote_path: remotePath.value,
        run_after_upload: runAfter,
        file_name: file.name,
        file_content: content,
      },
      ctl.signal,
    );
    if (!data.success) {
      message.error(`上传失败: ${data.error ?? ''}`);
      return;
    }
    resultRows.value = mergeUploadResults(resultRows.value, data.results ?? [], runAfter);
    const total = data.total ?? resultRows.value.length;
    const successCount = data.success_count ?? 0;
    resultSummary.value = `${successCount}/${total} 成功`;
    if (successCount === total) message.success(`完成: ${successCount}/${total} 成功`);
    else message.warning(`完成: ${successCount}/${total} 成功`);
  } catch (error) {
    if (isAbortError(error)) {
      resultSummary.value = '已中止';
      message.warning('上传已中止');
    } else {
      message.error(`请求失败: ${errorText(error)}`);
    }
  } finally {
    if (controller === ctl) {
      controller = null;
      runningKind.value = null;
    }
  }
}

function toggleMysql(ip: string, checked: boolean): void {
  const next = new Set(selectedMysql.value);
  if (checked) next.add(ip);
  else next.delete(ip);
  selectedMysql.value = [...next];
}

function selectAllMysql(): void {
  selectedMysql.value = mysqlItems.value.map((item) => item.ip);
}

function selectMysqlArch(arch: 'ARM' | 'C86'): void {
  const next = new Set(selectedMysql.value);
  for (const item of mysqlItems.value) {
    if (item.arch === arch) next.add(item.ip);
  }
  selectedMysql.value = [...next];
}

function deselectMysql(): void {
  selectedMysql.value = [];
}

function mysqlEnvColor(status: unknown): string {
  if (status === 'success') return 'var(--g)';
  if (status === 'partial') return 'var(--y)';
  return 'var(--r)';
}

function mysqlNodeColor(status: unknown): string {
  return status === 'success' ? 'var(--t2)' : 'var(--r)';
}

function buildMysqlMetas(): MysqlDeployMeta[] {
  const selected = new Set(selectedMysql.value);
  return mysqlItems.value.filter((item) => selected.has(item.ip)).map((item) => ({
    cluster_ip: item.ip,
    env_key: typeof item.env.env_key === 'string' && item.env.env_key ? item.env.env_key : null,
    name: typeof item.env.name === 'string' && item.env.name ? item.env.name : null,
    arch: typeof item.env.arch === 'string' && item.env.arch ? item.env.arch : null,
  }));
}

function doMysqlDeploy(): void {
  if (mysqlDeploying.value) return;
  if (selectedMysql.value.length === 0) {
    message.error('请先勾选要部署的环境');
    return;
  }
  const metas = buildMysqlMetas();
  const envIps = metas.map((meta) => meta.cluster_ip);
  dialog.warning({
    title: '确认部署',
    content: `将向 ${envIps.length} 个环境的每个节点部署并启动 mysql 进程探针，确认执行？`,
    positiveText: '确认',
    negativeText: '取消',
    onPositiveClick: () => {
      void deployMysql(envIps, metas);
    },
  });
}

async function deployMysql(envIps: string[], metas: MysqlDeployMeta[]): Promise<void> {
  mysqlDeploying.value = true;
  resultsVisible.value = true;
  resultKind.value = 'mysql';
  resultSummary.value = '';
  mysqlResult.value = null;
  mysqlPlaceholder.value = '正在逐环境部署，节点多时耗时较长，请勿关闭页面...';
  try {
    const data = await mysqlMonitorDeploy({ env_ips: envIps, env_metas: metas });
    mysqlPlaceholder.value = '';
    mysqlResult.value = data;
    const total = data.total ?? envIps.length;
    const successCount = data.success_count ?? 0;
    if (successCount === total) message.success(`部署完成：${successCount}/${total} 个环境成功`);
    else message.warning(`部署完成：${successCount}/${total} 个环境成功`);
  } catch (error) {
    mysqlPlaceholder.value = `部署失败: ${errorText(error)}`;
    message.error(`部署失败: ${errorText(error)}`);
  } finally {
    mysqlDeploying.value = false;
  }
}

function applyResultSelection(ips: string[]): void {
  if (ips.length === 0) {
    message.error('请先勾选结果');
    return;
  }
  if (tab.value === 'execute') selectedExec.value = [...ips];
  else selectedUpload.value = [...ips];
  resultsVisible.value = false;
  resultSelectedKeys.value = [];
  resultRows.value = [];
  message.success(`已将 ${ips.length} 个环境设为目标`);
}

function mysqlEnvRows(): MysqlDeployEnvResult[] {
  return mysqlResult.value?.results ?? [];
}
</script>

<template>
  <NModal
    v-model:show="showModel"
    preset="card"
    title="⚡ 批量操作"
    :style="{ width: '1100px', maxWidth: 'calc(100vw - 32px)' }"
  >
    <div id="batch-ops-modal" class="bo-modal">
      <div class="bo-tabs">
        <NButton
          id="bo-tab-execute"
          size="small"
          :type="tab === 'execute' ? 'primary' : 'default'"
          @click="switchTab('execute')"
        >
          执行命令
        </NButton>
        <NButton
          id="bo-tab-upload"
          size="small"
          :type="tab === 'upload' ? 'primary' : 'default'"
          @click="switchTab('upload')"
        >
          上传脚本
        </NButton>
        <NButton
          id="bo-tab-mysql"
          size="small"
          :type="tab === 'mysql' ? 'primary' : 'default'"
          @click="switchTab('mysql')"
        >
          mysql 进程监控
        </NButton>
      </div>

      <div v-show="tab === 'execute'" id="bo-execute-panel" class="bo-panel">
        <BatchOpsEnvPicker
          id-prefix="bo"
          :envs="envs"
          :loading="envsLoading"
          :failed="envsFailed"
          v-model:selected-ips="selectedExec"
          v-model:exec-target="execTarget"
        />
        <div class="bo-command-head">
          <label class="bo-label" for="bo-command">命令内容 (bash):</label>
          <div class="bo-command-btns">
            <NButton size="tiny" @click="openScp">⬆ SCP升级</NButton>
            <NButton size="tiny" @click="openVmClean">残留虚拟机清理</NButton>
          </div>
        </div>
        <NInput
          id="bo-command"
          v-model:value="command"
          type="textarea"
          :rows="5"
          placeholder="输入命令或多行脚本..."
        />
        <div class="bo-actions">
          <NButton
            v-show="runningKind !== 'execute'"
            id="bo-execute-btn"
            type="primary"
            @click="doExecute"
          >
            ▶ 执行
          </NButton>
          <NButton
            v-show="runningKind === 'execute'"
            id="bo-cancel-btn"
            type="error"
            @click="doCancel"
          >
            ⏹ 停止
          </NButton>
        </div>
      </div>

      <div v-show="tab === 'upload'" id="bo-upload-panel" class="bo-panel">
        <BatchOpsEnvPicker
          id-prefix="bo-upload"
          :envs="envs"
          :loading="envsLoading"
          :failed="envsFailed"
          v-model:selected-ips="selectedUpload"
          v-model:exec-target="uploadExecTarget"
        />
        <label class="bo-label" for="bo-file-input">选择文件 (.sh / .py):</label>
        <input
          id="bo-file-input"
          ref="fileInput"
          class="bo-file-input"
          type="file"
          accept=".sh,.py"
          aria-label="选择上传文件"
        />
        <label class="bo-label" for="bo-remote-path">远程路径:</label>
        <NInput id="bo-remote-path" v-model:value="remotePath" placeholder="/tmp/" />
        <div>
          <NCheckbox id="bo-run-after" v-model:checked="runAfterUpload">上传后自动执行</NCheckbox>
        </div>
        <div class="bo-actions">
          <NButton v-show="runningKind !== 'upload'" id="bo-upload-btn" type="primary" @click="doUpload">
            上传
          </NButton>
          <NButton
            v-show="runningKind === 'upload'"
            id="bo-upload-cancel-btn"
            type="error"
            @click="doCancel"
          >
            ⏹ 停止
          </NButton>
        </div>
      </div>

      <div v-show="tab === 'mysql'" id="bo-mysql-panel" class="bo-panel">
        <div class="bo-picker-top">
          <span class="bo-label">目标环境（勾选要监控的 goldenDB 环境）:</span>
          <NButton size="tiny" @click="selectAllMysql">全选</NButton>
          <NButton size="tiny" @click="selectMysqlArch('ARM')">选 ARM</NButton>
          <NButton size="tiny" @click="selectMysqlArch('C86')">选 C86</NButton>
          <NButton size="tiny" @click="deselectMysql">取消</NButton>
          <span id="bo-mysql-env-count" class="bo-count">已选 {{ selectedMysql.length }} 个环境</span>
        </div>
        <div id="bo-mysql-env-list" class="bo-env-list">
          <div v-if="envsLoading" class="bo-empty">加载中...</div>
          <div v-else-if="envsFailed" class="bo-empty">加载失败</div>
          <div v-else-if="mysqlItems.length === 0" class="bo-empty">没有 ARM / C86 环境</div>
          <template v-else>
            <NCheckbox
              v-for="item in mysqlItems"
              :key="item.ip"
              class="bo-env-item"
              :checked="mysqlSet.has(item.ip)"
              @update:checked="(checked: boolean) => toggleMysql(item.ip, checked)"
            >
              <span class="bo-env-ip">{{ item.ip }}</span>
              <span class="bo-env-product">{{ item.arch }}</span>
              <span class="bo-env-product">{{ envProductUpper(item.env) }}</span>
              <span class="bo-env-product">{{ envTotalNodes(item.env) }} 节点</span>
            </NCheckbox>
          </template>
        </div>
        <div class="bo-mysql-note">
          <p>
            将在每个节点 /sf/data/local/ops_mysql 落地探针 proc_watch.py 并启动，每秒检查一次本机是否出现 mysql 进程。
          </p>
          <p>
            探针只在节点本地落日志；平台每天 05:00 读取各节点日志，结果在「监控中心 → 诊断工具 → MySQL 进程」查看。
          </p>
          <p>
            探针以 systemd 服务 proc-watch-mysql 托管，节点重启后自动拉起，异常退出 10 秒后自动重启；节点无 systemd 时会明确报错。
          </p>
        </div>
        <div class="bo-actions">
          <NButton
            id="bo-mysql-deploy-btn"
            type="primary"
            :disabled="mysqlDeploying"
            :loading="mysqlDeploying"
            @click="doMysqlDeploy"
          >
            {{ mysqlDeploying ? '部署中...' : '部署到所有节点' }}
          </NButton>
        </div>
      </div>

      <template v-if="resultsVisible">
        <div v-if="resultKind === 'mysql'" id="bo-results" class="bo-results">
          <div class="bo-results-head">
            <strong class="bo-results-title">执行结果</strong>
            <span id="bo-results-summary" class="bo-results-summary">{{ mysqlSummary }}</span>
          </div>
          <div id="bo-results-list" class="bo-results-list">
            <div v-if="mysqlPlaceholder" class="bo-mysql-result-placeholder">{{ mysqlPlaceholder }}</div>
            <div
              v-for="envResult in mysqlEnvRows()"
              :key="String(envResult.env_ip || '')"
              class="bo-mysql-result"
            >
              <div class="bo-mysql-result-env" :style="{ color: mysqlEnvColor(envResult.status) }">
                {{ envResult.env_ip }} · {{ envResult.status }} · {{ envResult.node_count || 0 }} 个节点
              </div>
              <div v-if="envResult.error" class="bo-mysql-result-error">{{ envResult.error }}</div>
              <div
                v-for="(node, index) in envResult.nodes || []"
                :key="`${envResult.env_ip}-${index}`"
                class="bo-mysql-result-node"
                :style="{ color: mysqlNodeColor(node.status) }"
              >
                {{ node.node_ip }} · {{ node.status }}{{ node.error ? ` · ${node.error}` : '' }}
              </div>
            </div>
          </div>
        </div>
        <BatchOpsResults
          v-else
          :summary="resultSummary"
          :rows="resultRows"
          :apply-label="applyLabel"
          v-model:selected-keys="resultSelectedKeys"
          @apply="applyResultSelection"
        />
      </template>
    </div>
  </NModal>

  <BatchOpsScpModal v-model:show="scpShow" :envs="selectedExecEnvs" @confirm="onScpConfirm" />
  <BatchOpsVmCleanModal v-model:show="vmCleanShow" :envs="selectedExecEnvs" />
</template>

<style scoped>
.bo-modal {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: var(--fs-13, 13px);
}
.bo-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bo-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bo-label {
  margin: 0;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}
.bo-picker-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13, 13px);
  color: var(--t2);
}
.bo-command-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bo-command-btns {
  display: flex;
  gap: 6px;
}
.bo-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bo-file-input {
  color: var(--t);
  font-size: var(--fs-13, 13px);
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
.bo-env-ip {
  color: var(--t);
}
.bo-env-product {
  margin-left: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.bo-mysql-note {
  padding: 8px 10px;
  color: var(--t2);
  background: var(--surface-inset, var(--surface-2));
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
}
.bo-mysql-note p {
  margin: 0;
}
.bo-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.bo-results-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13, 13px);
}
.bo-results-title {
  color: var(--t);
}
.bo-results-summary {
  color: var(--t2);
  margin-right: auto;
}
.bo-results-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 300px;
  overflow-y: auto;
}
.bo-mysql-result-placeholder {
  padding: 16px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.bo-mysql-result {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.bo-mysql-result-env {
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-600, 600);
}
.bo-mysql-result-error {
  margin-top: 2px;
  color: var(--r);
  font-size: var(--fs-12, 12px);
}
.bo-mysql-result-node {
  margin-left: 14px;
  font-size: var(--fs-12, 12px);
}
</style>

<style>
#bo-execute-panel :is(.n-input, .n-input-number, .n-base-selection),
#bo-upload-panel :is(.n-input, .n-input-number, .n-base-selection),
#bo-mysql-panel :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}
:root:not([data-theme='light']) #bo-execute-panel :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #bo-upload-panel :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #bo-mysql-panel :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
