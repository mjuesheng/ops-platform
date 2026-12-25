/**
 * ACG 环境升级页主体：升级批次、升级包（下载任务）、升级记录与详情抽屉；
 * 接口见 api/upgrades.ts（带 x-platform-product: acg）。
 */
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { NButton, NDrawer, NDrawerContent, NInput, NModal, NPagination, NSelect, NSwitch, useDialog, useMessage } from 'naive-ui';
import { Copy, Link2, Plus, RefreshCw, Trash2 } from 'lucide-vue-next';
import StatusBadge from '../../components/StatusBadge.vue';
import { acgUpgradeApi } from '../../api/upgrades';

type ArchFamily = 'x86' | 'arm';
type Tab = 'batches' | 'packages' | 'records';
interface EnvironmentRow { id: number; env_key: string; cluster_ip: string; arch: string | null }
interface DownloadRow { id: string; filename: string; url?: string | null; target_path?: string | null; status: string; bytes_done: number; total_bytes: number; message: string | null; error?: string | null; created_at: string; arch?: string | null }
interface Overview { environments: EnvironmentRow[]; downloads?: DownloadRow[]; download_enabled?: boolean; role: string }
interface BatchRow {
  id: string; name: string; file_name: string | null; package_version: string | null; arch: ArchFamily | null;
  dry_run: boolean; status: string; total: number; succeeded: number; failed: number; cancelled: number;
  running: number; uncertain: number; created_by: string | null; created_at: string;
  started_at: string | null; finished_at: string | null;
}
interface BatchTarget {
  id: string; env_key: string; cluster_ip: string; status: string; error: string | null;
  started_at: string | null; finished_at: string | null; exit_code: number | null;
}
interface BatchDetail extends BatchRow { targets: BatchTarget[] }
interface JobRow {
  id: string; env_key: string; cluster_ip: string; file_name: string | null; package_version: string | null;
  arch: ArchFamily | null; dry_run: boolean; status: string; log: string; error: string | null;
  exit_code: number | null; batch_id: string; batch_name: string; created_by: string | null; created_at: string;
  started_at: string | null; finished_at: string | null;
}
interface RecordRow {
  id: string; batch_id: string; env_key: string; cluster_ip: string; file_name: string | null;
  package_version: string | null; dry_run: boolean; status: string; error: string | null;
  exit_code: number | null; batch_name: string; created_by: string | null; created_at: string;
  started_at: string | null; finished_at: string | null;
}

const product = window.PlatformProduct.current() || '';
const tab = ref<Tab>('batches');
const overview = ref<Overview | null>(null);
const role = ref('');
const busy = ref(false);
const errorText = ref('');
const dialog = useDialog();
const message = useMessage();

const canWrite = computed(() => role.value === 'admin' || role.value === 'operator');
const isAdmin = computed(() => role.value === 'admin');
const envs = computed(() => overview.value?.environments || []);
const downloads = computed(() => overview.value?.downloads || []);
const runningDownloads = computed(() => downloads.value.some((item) => item.status === 'running'));

function apiMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function archFamilyOf(value: string | null | undefined): ArchFamily | null {
  const raw = (value || '').toLowerCase();
  if (!raw) return null;
  if (/(aarch64|arm64|armv\d|^arm\b)/.test(raw)) return 'arm';
  if (/(x86_64|amd64|i[3-6]86|\bx86\b|em64t)/.test(raw)) return 'x86';
  return null;
}
function archLabel(value: ArchFamily | null): string {
  return value === 'x86' ? 'x86' : value === 'arm' ? 'arm' : '未知';
}
function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(String(value).replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
}
function durationOf(start: string | null, end: string | null): string {
  if (!start) return '—';
  const begin = new Date(String(start).replace(' ', 'T')).getTime();
  const finish = end ? new Date(String(end).replace(' ', 'T')).getTime() : Date.now();
  if (!Number.isFinite(begin) || !Number.isFinite(finish)) return '—';
  const seconds = Math.max(0, Math.round((finish - begin) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
}
function formatSize(bytes: number | null | undefined): string {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function shortId(value: string): string { return value ? value.slice(0, 8) : '—'; }

async function loadOverview() {
  overview.value = await acgUpgradeApi<Overview>(product, '/overview');
  role.value = overview.value.role || '';
}

const batches = ref<BatchRow[]>([]);
const batchTotal = ref(0);
const batchPage = ref(1);
const batchPageSize = ref(20);
const batchStatus = ref('');
const batchesLoading = ref(false);
const batchError = ref('');

const batchStatusOptions = [
  { label: '全部状态', value: '' },
  { label: '执行中', value: 'running' },
  { label: '部分成功', value: 'partial' },
  { label: '成功', value: 'succeeded' },
  { label: '失败', value: 'failed' },
  { label: '已取消', value: 'cancelled' },
];

let batchSeq = 0;
async function loadBatches() {
  const seq = ++batchSeq;
  batchesLoading.value = true;
  batchError.value = '';
  try {
    const query = new URLSearchParams({
      page: String(batchPage.value),
      page_size: String(batchPageSize.value),
      ...(batchStatus.value ? { status: batchStatus.value } : {}),
    });
    const result = await acgUpgradeApi<{ items: BatchRow[]; total: number }>(product, `/acg-upgrade/batches?${query}`);
    if (seq !== batchSeq) return;
    batches.value = result.items;
    batchTotal.value = result.total;
  } catch (error) {
    if (seq !== batchSeq) return;
    batchError.value = apiMessage(error);
    batches.value = [];
    batchTotal.value = 0;
  } finally {
    if (seq === batchSeq) batchesLoading.value = false;
  }
}
function setBatchStatus(value: string) { batchStatus.value = value; batchPage.value = 1; void loadBatches(); }
function setBatchPage(value: number) { batchPage.value = value; void loadBatches(); }
function setBatchPageSize(value: number) { batchPageSize.value = value; batchPage.value = 1; void loadBatches(); }

// 30991 平台控制台的管理员密码：3.2.0_P 起升级入口迁到该控制台，其口令与环境登记的
// 旧版 /xos 口令不是同一个，必须由用户在表单里填写后随请求提交。
const form = reactive({ file: null as string | null, name: '', dry: false, envKeys: [] as string[], password: '' });
const createOpen = ref(false);
const creating = ref(false);
const formError = ref('');
const selectedDownload = computed(() => downloads.value.find((job) => job.target_path === form.file) || null);
const pkgArch = computed(() => (selectedDownload.value ? archFamilyOf(selectedDownload.value.arch || selectedDownload.value.filename) : null));
const packageOptions = computed(() =>
  downloads.value
    .filter((job) => job.status === 'succeeded' && job.target_path)
    .map((job) => ({ label: `${job.filename}（${archLabel(archFamilyOf(job.arch || job.filename))}）`, value: job.target_path as string })),
);

type Compatibility = 'ok' | 'mismatch' | 'unknown';
function compatibilityOf(env: EnvironmentRow): Compatibility {
  const host = archFamilyOf(env.arch);
  if (!pkgArch.value || !host) return 'unknown';
  return host === pkgArch.value ? 'ok' : 'mismatch';
}
const envOptions = computed(() =>
  envs.value.map((env) => {
    const host = archFamilyOf(env.arch);
    const compat = form.dry ? 'unknown' : compatibilityOf(env);
    const suffix = compat === 'mismatch' ? ' · 不兼容' : '';
    return {
      label: `${env.env_key}（${env.cluster_ip || '无 IP'} · ${archLabel(host)}${suffix}）`,
      value: env.env_key,
      disabled: !env.cluster_ip || compat === 'mismatch',
    };
  }),
);
const selectedEnvs = computed(() => envs.value.filter((env) => form.envKeys.includes(env.env_key)));
watch([() => form.file, () => form.dry], () => {
  const allowed = new Set(envOptions.value.filter((item) => !item.disabled).map((item) => item.value));
  form.envKeys = form.envKeys.filter((key) => allowed.has(key));
});

async function openCreate() {
  Object.assign(form, { file: null, name: '', dry: false, envKeys: [], password: '' });
  formError.value = '';
  createOpen.value = true;
  await loadOverview().catch((error) => { formError.value = apiMessage(error); });
}
async function submitCreate() {
  if (!form.envKeys.length) { formError.value = '请选择至少一个目标环境'; return; }
  if (!form.dry && !form.file) { formError.value = '请选择升级包'; return; }
  creating.value = true;
  formError.value = '';
  try {
    const download = selectedDownload.value;
    const body = {
      request_key: newRequestId(),
      name: form.name.trim() || (download ? `${download.filename} 批次` : '演练批次'),
      file: form.dry ? null : form.file,
      dry_run: form.dry,
      env_keys: form.envKeys.slice(),
      // 仅正式升级需要登录设备控制台；演练也要登录，故两种情况都带上
      password: form.password.trim(),
    };
    const created = await acgUpgradeApi<BatchDetail>(product, '/acg-upgrade/batches', 'POST', body);
    message.success(`任务已创建，共 ${created.total} 台`);
    createOpen.value = false;
    batchPage.value = 1;
    await loadBatches();
    closeJob();
    detailSeq++;
    detailLoading.value = false;
    detailOpen.value = true;
    detail.value = created;
  } catch (error) {
    formError.value = apiMessage(error);
  } finally {
    creating.value = false;
  }
}

const detailOpen = ref(false);
const detail = ref<BatchDetail | null>(null);
const detailLoading = ref(false);
let detailSeq = 0;
async function openDetail(batch: BatchRow) {
  const seq = ++detailSeq;
  closeJob();
  detailOpen.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    const data = await acgUpgradeApi<BatchDetail>(product, `/acg-upgrade/batches/${encodeURIComponent(batch.id)}`);
    if (seq !== detailSeq) return;
    detail.value = data;
  } catch (error) {
    if (seq === detailSeq) errorText.value = apiMessage(error);
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}
async function refreshDetail() {
  if (!detail.value) return;
  const seq = detailSeq;
  const id = detail.value.id;
  const data = await acgUpgradeApi<BatchDetail>(product, `/acg-upgrade/batches/${encodeURIComponent(id)}`);
  if (seq !== detailSeq || !detailOpen.value || detail.value?.id !== id) return;
  detail.value = data;
}
function cancelBatch(batch: BatchRow) {
  dialog.warning({
    title: '取消批次',
    content: `取消批次「${batch.name}」？正在运行的升级脚本会被终止。`,
    positiveText: '取消批次',
    negativeText: '返回',
    onPositiveClick: async () => {
      try {
        const updated = await acgUpgradeApi<BatchDetail>(product, `/acg-upgrade/batches/${encodeURIComponent(batch.id)}/cancel`, 'POST', {});
        if (detail.value?.id === updated.id) detail.value = updated;
        message.success('批次已取消');
        await loadBatches();
      } catch (error) { errorText.value = apiMessage(error); }
    },
  });
}

const expandedJobId = ref('');
const job = ref<JobRow | null>(null);
const jobError = ref('');
let jobSeq = 0;
function closeJob() {
  jobSeq++;
  expandedJobId.value = '';
  job.value = null;
  jobError.value = '';
}
async function toggleJob(id: string) {
  if (expandedJobId.value === id) { closeJob(); return; }
  const seq = ++jobSeq;
  expandedJobId.value = id;
  job.value = null;
  jobError.value = '';
  try {
    const data = await acgUpgradeApi<JobRow>(product, `/acg-upgrade/jobs/${encodeURIComponent(id)}`);
    if (seq !== jobSeq || expandedJobId.value !== id) return;
    job.value = data;
  } catch (error) {
    if (seq === jobSeq && expandedJobId.value === id) jobError.value = apiMessage(error);
  }
}
async function refreshJob() {
  if (!job.value) return;
  const seq = ++jobSeq;
  const id = job.value.id;
  const data = await acgUpgradeApi<JobRow>(product, `/acg-upgrade/jobs/${encodeURIComponent(id)}`);
  if (seq !== jobSeq || expandedJobId.value !== id) return;
  job.value = data;
  await nextTick();
  if (expandedJobId.value !== id || job.value?.id !== id) return;
  const pane = document.querySelector<HTMLElement>(`.acg-log[data-job-id="${id}"]`);
  if (pane) pane.scrollTop = pane.scrollHeight;
}
function stepOf(item: JobRow | null): string {
  if (!item) return '';
  const matches = [...item.log.matchAll(/\[步骤 (\d+)\/(\d+)\]/g)];
  const last = matches.at(-1);
  if (!last) return item.status === 'running' ? '启动中…' : '';
  return `第 ${last[1]}/${last[2]} 步`;
}
function cancelJob() {
  if (!job.value) return;
  const current = job.value;
  dialog.warning({
    title: '取消升级',
    content: `取消环境 ${current.env_key} 的升级会终止脚本；已进入上传/升级阶段的环境可能处于中间状态，请确认。`,
    positiveText: '取消升级',
    negativeText: '返回',
    onPositiveClick: async () => {
      try {
        job.value = await acgUpgradeApi<JobRow>(product, `/acg-upgrade/jobs/${encodeURIComponent(current.id)}/cancel`, 'POST', {});
        message.success('已请求取消');
        await refreshDetail().catch(() => undefined);
        await loadBatches().catch(() => undefined);
      } catch (error) { jobError.value = apiMessage(error); }
    },
  });
}

// 升级包来源：只支持「从链接下载」到本地升级包目录
const linkOpen = ref(false);
const linkSubmitting = ref(false);
const linkError = ref('');
const linkUrl = ref('');
const linkFileName = ref('');
const linkSegments = ref('4');
function openLink() {
  linkUrl.value = '';
  linkFileName.value = '';
  linkSegments.value = '4';
  linkError.value = '';
  linkOpen.value = true;
}
// 从链接里推断 .bin 文件名，推断不出就留空由用户填写
function guessFileName(url: string): string {
  try {
    const base = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    return /\.bin$/i.test(base) ? base : '';
  } catch { return ''; }
}
async function submitLink() {
  const url = linkUrl.value.trim();
  if (!url) { linkError.value = '请填写下载地址'; return; }
  const fileName = linkFileName.value.trim() || guessFileName(url);
  if (!/\.bin$/i.test(fileName)) { linkError.value = 'ACG 升级包文件名需以 .bin 结尾'; return; }
  const segments = Number(linkSegments.value) || 4;
  if (!Number.isInteger(segments) || segments < 1 || segments > 16) { linkError.value = '并发数需为 1~16'; return; }
  linkSubmitting.value = true;
  linkError.value = '';
  try {
    await acgUpgradeApi(product, '/downloads', 'POST', { url, file_name: fileName, segments });
    linkOpen.value = false;
    message.success('已开始下载，进度见下方列表');
    await loadOverview();
  } catch (error) { linkError.value = apiMessage(error); }
  finally { linkSubmitting.value = false; }
}
function downloadPercent(job: DownloadRow): number {
  if (job.status === 'succeeded') return 100;
  if (!job.total_bytes) return 0;
  return Math.min(100, Math.round((job.bytes_done / job.total_bytes) * 100));
}
async function refreshPackages() {
  busy.value = true;
  errorText.value = '';
  try {
    await loadOverview();
  } catch (error) { errorText.value = apiMessage(error); }
  finally { busy.value = false; }
}
async function cancelDownload(job: DownloadRow) {
  try {
    await acgUpgradeApi(product, `/downloads/${encodeURIComponent(job.id)}/cancel`, 'POST', {});
    message.success('已请求取消');
    await loadOverview();
  } catch (error) { errorText.value = apiMessage(error); }
}
// 正在删除的任务 id：防止重复点击发出多个 DELETE。
// 删除大升级包时后端要落盘 unlink，期间重复点击会造成并发请求互相拖慢。
const removingIds = ref<Set<string>>(new Set());
function removeDownload(job: DownloadRow) {
  if (removingIds.value.has(job.id)) return;
  dialog.warning({
    title: '删除下载任务',
    content: `删除任务记录并移除落盘文件「${job.filename}」？`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      removingIds.value.add(job.id);
      removingIds.value = new Set(removingIds.value);
      try {
        await acgUpgradeApi(product, `/downloads/${encodeURIComponent(job.id)}`, 'DELETE');
        message.success('已删除');
        await loadOverview();
      } catch (error) {
        const text = apiMessage(error);
        errorText.value = text;
        message.error(text);
      } finally {
        removingIds.value.delete(job.id);
        removingIds.value = new Set(removingIds.value);
      }
    },
  });
}
async function copyPath(job: DownloadRow) {
  try {
    await navigator.clipboard.writeText(job.target_path || '');
    message.success('路径已复制');
  } catch {
    message.error('复制失败，请手动选择路径');
  }
}

const records = ref<RecordRow[]>([]);
const recordTotal = ref(0);
const recordPage = ref(1);
const recordPageSize = ref(20);
const envFilter = ref('');
const recordsLoading = ref(false);
const recordsError = ref('');
let recordSeq = 0;
async function loadRecords() {
  const seq = ++recordSeq;
  recordsLoading.value = true;
  recordsError.value = '';
  try {
    const query = new URLSearchParams({
      page: String(recordPage.value),
      page_size: String(recordPageSize.value),
      ...(envFilter.value.trim() ? { env_key: envFilter.value.trim() } : {}),
    });
    const result = await acgUpgradeApi<{ items: RecordRow[]; total: number }>(product, `/acg-upgrade/records?${query}`);
    if (seq !== recordSeq) return;
    records.value = result.items;
    recordTotal.value = result.total;
  } catch (error) {
    if (seq !== recordSeq) return;
    recordsError.value = apiMessage(error);
    records.value = [];
    recordTotal.value = 0;
  } finally { if (seq === recordSeq) recordsLoading.value = false; }
}
function applyRecordFilter() { recordPage.value = 1; void loadRecords(); }
function setRecordPage(value: number) { recordPage.value = value; void loadRecords(); }
function setRecordPageSize(value: number) { recordPageSize.value = value; recordPage.value = 1; void loadRecords(); }

function setTab(value: Tab) {
  tab.value = value;
  errorText.value = '';
  if (value === 'batches') void loadBatches();
  else if (value === 'records') void loadRecords();
  else void loadOverview().catch((error) => { errorText.value = apiMessage(error); });
}

/** 页头刷新：按当前栏目刷新总览与当前列表（标题/按钮由 UpgradePage 统一提供）。 */
async function refresh() {
  errorText.value = '';
  try {
    await loadOverview();
    if (tab.value === 'batches') await loadBatches();
    else if (tab.value === 'records') await loadRecords();
  } catch (error) {
    errorText.value = apiMessage(error);
  }
}
defineExpose({ refresh });

let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastBatchPoll = 0;
let polling = false;
let disposed = false;
async function poll() {
  if (polling || disposed) return;
  polling = true;
  try {
    const now = Date.now();
    const running = batches.value.some((item) => item.status === 'running') || detail.value?.status === 'running';
    if (running && tab.value === 'batches' && now - lastBatchPoll >= 5_000) {
      lastBatchPoll = now;
      await loadBatches().catch(() => undefined);
    }
    if (detailOpen.value && detail.value?.status === 'running') await refreshDetail().catch(() => undefined);
    if (expandedJobId.value && job.value?.status === 'running') await refreshJob().catch(() => undefined);
    if (tab.value === 'packages' && runningDownloads.value) await loadOverview().catch(() => undefined);
  } finally {
    polling = false;
  }
}

watch(detailOpen, (open) => {
  if (open) return;
  detailSeq++;
  detailLoading.value = false;
  closeJob();
});
watch(tab, () => closeJob());

onMounted(async () => {
  pollTimer = setInterval(() => void poll(), 2000);
  try {
    await loadOverview();
    await loadBatches();
  } catch (error) { errorText.value = apiMessage(error); }
});
onBeforeUnmount(() => {
  disposed = true;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  detailSeq++;
  jobSeq++;
  batchSeq++;
  recordSeq++;
});
</script>
<template>
  <div class="acg-upgrade">
    <p v-if="errorText" class="acg-error" role="alert">{{ errorText }}</p>

    <nav class="acg-tabs" aria-label="ACG 环境升级栏目">
      <button :aria-current="tab === 'batches' ? 'page' : undefined" @click="setTab('batches')">升级批次</button>
      <button :aria-current="tab === 'packages' ? 'page' : undefined" @click="setTab('packages')">升级包</button>
      <button :aria-current="tab === 'records' ? 'page' : undefined" @click="setTab('records')">升级记录</button>
    </nav>

    <section v-if="tab === 'batches'">
      <div class="acg-toolbar">
        <div class="acg-toolbar-left">
          <NSelect :value="batchStatus" :options="batchStatusOptions" style="width: 140px" aria-label="批次状态" @update:value="setBatchStatus" />
          <NButton :disabled="batchesLoading" @click="loadBatches">
            <template #icon><RefreshCw :size="14" /></template>刷新
          </NButton>
        </div>
        <NButton v-if="canWrite" type="primary" @click="openCreate">
          <template #icon><Plus :size="16" /></template>新建任务
        </NButton>
      </div>
      <div class="acg-panel">
        <div v-if="batchesLoading && !batches.length" class="acg-empty">正在加载批次…</div>
        <div v-else-if="batchError" class="acg-empty" role="alert">{{ batchError }}</div>
        <div v-else class="acg-table-scroll">
          <table class="acg-batch-table">
            <colgroup><col style="width: 22%" /><col style="width: 20%" /><col style="width: 10%" /><col style="width: 15%" /><col style="width: 9%" /><col style="width: 11%" /><col style="width: 13%" /></colgroup>
            <thead><tr><th>批次</th><th>升级包</th><th>状态</th><th>进度</th><th>创建人</th><th>创建时间</th><th></th></tr></thead>
            <tbody>
              <tr v-for="batch in batches" :key="batch.id">
                <td><button class="acg-name" @click="openDetail(batch)">{{ batch.name }}</button><p>{{ batch.id }}</p></td>
                <td>{{ batch.file_name || '—' }}<p v-if="batch.arch" class="acg-muted">{{ archLabel(batch.arch) }}</p><p v-if="batch.dry_run" class="acg-muted">演练</p></td>
                <td><StatusBadge :state="batch.status" /></td>
                <td>成功 {{ batch.succeeded }} · 失败 {{ batch.failed }}<template v-if="batch.running"> · 执行中 {{ batch.running }}</template><template v-if="batch.cancelled"> · 已取消 {{ batch.cancelled }}</template> / 共 {{ batch.total }}</td>
                <td>{{ batch.created_by || '—' }}</td>
                <td>{{ formatTime(batch.created_at) }}</td>
                <td><button class="acg-link" @click="openDetail(batch)">详情</button><button v-if="canWrite && batch.status === 'running'" class="acg-link" @click="cancelBatch(batch)">取消</button></td>
              </tr>
            </tbody>
          </table>
          <div v-if="!batches.length" class="acg-empty">暂无升级批次。</div>
        </div>
        <div v-if="batchTotal > 0" class="acg-footer">
          <span class="acg-muted">共 {{ batchTotal }} 个批次</span>
          <NPagination :page="batchPage" :page-size="batchPageSize" :item-count="batchTotal" :page-sizes="[10, 20, 50].map((value) => ({ value, label: `${value} 条/页` }))" show-size-picker @update:page="setBatchPage" @update:page-size="setBatchPageSize" />
        </div>
      </div>
    </section>

    <section v-if="tab === 'packages'">
      <div class="acg-toolbar">
        <div class="acg-toolbar-left">
          <span class="acg-muted">升级包从制品库链接下载到本地升级包目录，完成后可在「环境升级」里选择该包。</span>
        </div>
        <div class="acg-toolbar-left">
          <NButton :disabled="busy" @click="refreshPackages">
            <template #icon><RefreshCw :size="14" /></template>刷新
          </NButton>
          <NButton v-if="canWrite" type="primary" @click="openLink">
            <template #icon><Link2 :size="16" /></template>从链接下载
          </NButton>
        </div>
      </div>
      <div class="acg-panel">
        <div class="acg-table-scroll">
          <table class="acg-download-table">
            <colgroup><col style="width: 20%" /><col style="width: 8%" /><col style="width: 16%" /><col style="width: 8%" /><col style="width: 22%" /><col style="width: 12%" /><col style="width: 14%" /></colgroup>
            <thead><tr><th>文件名</th><th>架构</th><th>状态 / 进度</th><th>大小</th><th>下载地址</th><th>创建时间</th><th></th></tr></thead>
            <tbody>
              <tr v-for="job in downloads" :key="job.id">
                <td><div class="acg-ellipsis" :title="job.filename">{{ job.filename }}</div><p class="acg-mono acg-muted acg-ellipsis" :title="job.target_path || ''">{{ job.target_path || '—' }}</p></td>
                <td>{{ archLabel(archFamilyOf(job.arch || job.filename)) }}</td>
                <td>
                  <StatusBadge :state="job.status" />
                  <div class="progress-track"><div class="progress-bar" :style="{ width: `${downloadPercent(job)}%` }"></div></div>
                  <p class="acg-muted">{{ formatSize(job.bytes_done) }} / {{ formatSize(job.total_bytes) }}<template v-if="job.error || job.message"> · {{ job.error || job.message }}</template></p>
                </td>
                <td>{{ formatSize(job.total_bytes || job.bytes_done) }}</td>
                <td><div class="acg-mono acg-ellipsis" :title="job.url || ''">{{ job.url || '—' }}</div></td>
                <td>{{ formatTime(job.created_at) }}</td>
                <td>
                  <div class="acg-download-actions">
                    <button v-if="job.status === 'succeeded'" class="acg-icon-btn" aria-label="复制路径" @click="copyPath(job)"><Copy :size="15" /></button>
                    <button v-if="canWrite && job.status === 'running'" class="acg-link" @click="cancelDownload(job)">取消</button>
                    <button v-if="isAdmin && job.status !== 'running'" class="acg-icon-btn" :disabled="removingIds.has(job.id)" :aria-label="removingIds.has(job.id) ? '删除中' : '删除下载任务'" @click="removeDownload(job)"><Trash2 :size="15" /></button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="!downloads.length" class="acg-empty">还没有下载任务。</div>
        </div>
      </div>
    </section>

    <section v-if="tab === 'records'">
      <div class="acg-toolbar">
        <div class="acg-toolbar-left">
          <NInput v-model:value="envFilter" placeholder="按环境标识过滤" clearable style="width: 240px" aria-label="环境标识" @keyup.enter="applyRecordFilter" />
          <NButton :disabled="recordsLoading" @click="applyRecordFilter">
            <template #icon><RefreshCw :size="14" /></template>查询
          </NButton>
        </div>
        <span class="acg-muted">升级记录来自历史升级作业，只读；点击行展开日志。</span>
      </div>
      <div class="acg-panel">
        <div v-if="recordsLoading && !records.length" class="acg-empty">正在加载升级记录…</div>
        <div v-else-if="recordsError" class="acg-empty" role="alert">{{ recordsError }}</div>
        <div v-else class="acg-table-scroll">
          <table class="acg-record-table">
            <colgroup><col style="width: 15%" /><col style="width: 13%" /><col style="width: 12%" /><col style="width: 18%" /><col style="width: 8%" /><col style="width: 9%" /><col style="width: 8%" /><col style="width: 9%" /><col style="width: 8%" /></colgroup>
            <thead><tr><th>时间</th><th>环境</th><th>集群 IP</th><th>升级包</th><th>方式</th><th>状态</th><th>耗时</th><th>发起人</th><th>批次</th></tr></thead>
            <tbody>
              <template v-for="record in records" :key="record.id">
                <tr class="acg-record-row" @click="toggleJob(record.id)">
                  <td>{{ formatTime(record.created_at) }}</td><td>{{ record.env_key }}</td><td class="acg-mono">{{ record.cluster_ip || '—' }}</td>
                  <td>{{ record.file_name || '—' }}</td><td>{{ record.dry_run ? '演练' : '升级' }}</td>
                  <td><StatusBadge :state="record.status" /></td>
                  <td>{{ durationOf(record.started_at, record.finished_at) }}</td><td>{{ record.created_by || '—' }}</td><td class="acg-mono">{{ shortId(record.batch_id) }}</td>
                </tr>
                <tr v-if="expandedJobId === record.id" class="acg-inline-row">
                  <td colspan="9">
                    <div class="acg-inline-job">
                      <div v-if="jobError" class="acg-error" role="alert">{{ jobError }}</div>
                      <div v-else-if="!job" class="acg-muted">正在加载升级日志…</div>
                      <template v-else>
                        <div class="acg-job-head">
                          <StatusBadge :state="job.status" />
                          <span v-if="stepOf(job)" class="acg-muted">{{ stepOf(job) }}</span>
                          <span class="acg-muted">{{ job.dry_run ? '演练' : job.file_name || '升级' }} · 开始 {{ formatTime(job.started_at) }} · 耗时 {{ durationOf(job.started_at, job.finished_at) }}</span>
                          <span v-if="job.exit_code !== null" class="acg-muted">退出码 {{ job.exit_code }}</span>
                        </div>
                        <p v-if="job.status === 'failed' && job.error" class="acg-error">{{ job.error }}</p>
                        <pre class="acg-log" :data-job-id="job.id">{{ job.log || (job.status === 'running' ? '等待脚本输出…' : '该作业没有日志输出') }}</pre>
                        <div v-if="canWrite && job.status === 'running'" class="acg-actions"><NButton type="error" size="small" @click="cancelJob">取消升级</NButton></div>
                      </template>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
          <div v-if="!records.length" class="acg-empty">暂无升级记录。</div>
        </div>
        <div v-if="recordTotal > 0" class="acg-footer">
          <span class="acg-muted">共 {{ recordTotal }} 条记录</span>
          <NPagination :page="recordPage" :page-size="recordPageSize" :item-count="recordTotal" :page-sizes="[10, 20, 50, 100].map((value) => ({ value, label: `${value} 条/页` }))" show-size-picker @update:page="setRecordPage" @update:page-size="setRecordPageSize" />
        </div>
      </div>
    </section>

    <NModal v-model:show="linkOpen" preset="card" title="从链接下载升级包" style="width: 600px">
      <form class="acg-upgrade-form" @submit.prevent="submitLink">
        <label>下载地址<NInput v-model:value="linkUrl" placeholder="http://制品库地址/xxx_upgrade.bin" /></label>
        <label>保存文件名<NInput v-model:value="linkFileName" placeholder="留空则按地址自动识别，需以 .bin 结尾" /></label>
        <label>下载并发<NInput v-model:value="linkSegments" placeholder="默认 4（1~16）" /></label>
        <p class="acg-muted"><Link2 :size="13" /> 从制品库直接拉取到本地升级包目录（分片 + 断点 + sha256 校验），完成后出现在下方列表，可在「新建任务」里选择。</p>
        <p v-if="linkError" class="acg-error" role="alert">{{ linkError }}</p>
        <div class="acg-actions"><NButton @click="linkOpen = false">关闭</NButton><NButton attr-type="submit" type="primary" :loading="linkSubmitting" :disabled="!linkUrl.trim()">开始下载</NButton></div>
      </form>
    </NModal>

    <NModal v-model:show="createOpen" preset="card" title="新建任务" style="width: 620px">
      <form class="acg-upgrade-form" @submit.prevent="submitCreate">
        <label>升级包
          <NSelect v-model:value="form.file" :options="packageOptions" filterable clearable :placeholder="form.dry ? '演练可不选升级包' : '选择升级包'" />
        </label>
        <label>批次名称（可选）<NInput v-model:value="form.name" placeholder="如 ACG 3.0.0 升级" /></label>
        <label>控制台密码（可选，留空即用环境登记值）
          <NInput
            v-model:value="form.password"
            type="password"
            :input-props="{ autocomplete: 'off' }"
            placeholder="留空则使用「环境管理」登记的前端密码"
          />
        </label>
        <label class="acg-switch"><NSwitch v-model:value="form.dry" /><span>演练模式（只登录 + 进入系统升级页，不上传、不升级）</span></label>
        <label>目标环境
          <NSelect v-model:value="form.envKeys" multiple filterable :options="envOptions" placeholder="选择一台或多台环境" />
        </label>
        <p class="acg-muted">架构与升级包不一致的环境不可选；提交时后端仍会用 SSH 校验实机架构。</p>
        <p class="acg-muted">升级入口与口令按设备版本自动取：<strong>3.2.0_P 及以上</strong>走 30991 平台控制台，用「环境管理」登记的<strong>前端密码</strong>；<strong>3.2.0_P 以下</strong>走 /xos 控制台，用登记的 <strong>XASSOS 密码</strong>。上面填了则临时覆盖登记值（仅设备口令临时变更时用）。</p>
        <p v-if="selectedDownload" class="acg-muted">升级包：{{ selectedDownload.filename }}（{{ archLabel(pkgArch) }}）· 已选 {{ selectedEnvs.length }} 台</p>
        <p v-else-if="form.dry" class="acg-muted">演练模式不校验升级包架构 · 已选 {{ selectedEnvs.length }} 台</p>
        <p v-if="formError" class="acg-error" role="alert">{{ formError }}</p>
        <div class="acg-actions"><NButton @click="createOpen = false">取消</NButton><NButton attr-type="submit" type="primary" :loading="creating">创建任务</NButton></div>
      </form>
    </NModal>

    <NDrawer v-model:show="detailOpen" :width="860">
      <NDrawerContent :title="detail ? `批次详情 · ${detail.name}` : '批次详情'" closable>
        <div v-if="detailLoading" class="acg-empty">正在加载批次详情…</div>
        <template v-else-if="detail">
          <div class="acg-detail-grid">
            <div><span>状态</span><StatusBadge :state="detail.status" /></div>
            <div><span>进度</span><strong>{{ detail.succeeded }} / {{ detail.total }}</strong></div>
            <div><span>升级包</span><strong>{{ detail.file_name || '—' }}</strong></div>
            <div><span>架构</span><strong>{{ archLabel(detail.arch) }}</strong></div>
            <div><span>开始</span><strong>{{ formatTime(detail.started_at) }}</strong></div>
            <div><span>结束</span><strong>{{ formatTime(detail.finished_at) }}</strong></div>
          </div>
          <div class="acg-table-scroll acg-detail-table">
            <table>
              <thead><tr><th>环境</th><th>集群 IP</th><th>状态</th><th>开始</th><th>结束</th><th>错误</th><th></th></tr></thead>
              <tbody>
                <template v-for="target in detail.targets" :key="target.id">
                  <tr>
                    <td>{{ target.env_key }}</td><td class="acg-mono">{{ target.cluster_ip || '—' }}</td>
                    <td><StatusBadge :state="target.status" /></td>
                    <td>{{ formatTime(target.started_at) }}</td><td>{{ formatTime(target.finished_at) }}</td>
                    <td class="acg-error-cell">{{ target.error || '—' }}</td>
                    <td><button class="acg-link" @click="toggleJob(target.id)">{{ expandedJobId === target.id ? '收起' : '日志' }}</button></td>
                  </tr>
                  <tr v-if="expandedJobId === target.id" class="acg-inline-row">
                    <td colspan="7">
                      <div class="acg-inline-job">
                        <div v-if="jobError" class="acg-error" role="alert">{{ jobError }}</div>
                        <div v-else-if="!job" class="acg-muted">正在加载升级日志…</div>
                        <template v-else>
                          <div class="acg-job-head">
                            <StatusBadge :state="job.status" />
                            <span v-if="stepOf(job)" class="acg-muted">{{ stepOf(job) }}</span>
                            <span class="acg-muted">{{ job.dry_run ? '演练' : job.file_name || '升级' }} · 开始 {{ formatTime(job.started_at) }} · 耗时 {{ durationOf(job.started_at, job.finished_at) }}</span>
                            <span v-if="job.exit_code !== null" class="acg-muted">退出码 {{ job.exit_code }}</span>
                          </div>
                          <p v-if="job.status === 'failed' && job.error" class="acg-error">{{ job.error }}</p>
                          <pre class="acg-log" :data-job-id="job.id">{{ job.log || (job.status === 'running' ? '等待脚本输出…' : '该作业没有日志输出') }}</pre>
                          <div v-if="canWrite && job.status === 'running'" class="acg-actions"><NButton type="error" size="small" @click="cancelJob">取消升级</NButton></div>
                        </template>
                      </div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
            <div v-if="!detail.targets.length" class="acg-empty">批次还没有目标。</div>
          </div>
        </template>
        <div v-else class="acg-empty">批次详情不可用。</div>
      </NDrawerContent>
    </NDrawer>

  </div>
</template>
<style scoped>
.acg-upgrade { flex: 1; min-width: 0; overflow: auto; padding: 0; }
.acg-toolbar, .acg-toolbar-left, .acg-footer, .acg-actions, .acg-job-head { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.acg-toolbar, .acg-footer { justify-content: space-between; }
.acg-error { color: var(--red, #c0392b); }
.acg-muted { color: var(--muted); font-size: 12px; }
.acg-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; }
.acg-tabs { display: flex; gap: 4px; flex-wrap: wrap; margin: 0 0 18px; border-bottom: 1px solid var(--border); }
.acg-tabs button { background: transparent; color: var(--muted); border: 0; border-bottom: 2px solid transparent; padding: 9px 13px; cursor: pointer; font: inherit; }
.acg-tabs button:hover { background: var(--hover); color: var(--text); }
.acg-tabs button[aria-current] { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
.acg-toolbar { margin-bottom: 12px; }
.acg-panel { border: 1px solid var(--border); border-radius: var(--radius); background: var(--panel); margin-bottom: 14px; }
.acg-table-scroll { overflow-x: auto; }
.acg-panel table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.acg-panel th, .acg-panel td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; vertical-align: top; }
.acg-panel th { background: var(--th-bg); color: var(--muted); white-space: nowrap; }
.acg-panel tr:last-child td { border-bottom: 0; }
.acg-batch-table, .acg-record-table { table-layout: fixed; }
.acg-batch-table td, .acg-record-table td { white-space: normal; overflow-wrap: anywhere; }
.acg-name { padding: 0; border: 0; background: transparent; color: var(--accent); cursor: pointer; text-align: left; font: inherit; font-weight: 600; }
.acg-name + p { margin: 3px 0 0; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
.acg-link { padding: 0; border: 0; background: transparent; color: var(--accent); cursor: pointer; font: inherit; margin-right: 10px; }
.acg-empty { padding: 22px; color: var(--muted); text-align: center; }
.acg-footer { padding: 10px 12px; border-top: 1px solid var(--border); }
.acg-record-row { cursor: pointer; }
.acg-record-row:hover > td { background: var(--hover); }
.acg-upgrade-form label { display: grid; gap: 6px; min-width: 0; }
.acg-file-input { padding: 7px 9px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--panel); color: var(--text); }
.acg-download-table { table-layout: fixed; }
.acg-download-table td { white-space: normal; overflow-wrap: anywhere; }
.acg-download-table td p { margin: 3px 0 0; }
.acg-ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acg-download-actions { display: flex; align-items: center; gap: 6px; }
.acg-icon-btn { padding: 0; border: 0; background: transparent; color: var(--muted); cursor: pointer; display: inline-flex; align-items: center; }
.acg-icon-btn:hover { color: var(--text); }
.progress-track { margin-top: 4px; height: 6px; border-radius: 999px; background: var(--hover); overflow: hidden; line-height: 0; }
.progress-bar { display: block; height: 100%; min-height: 6px; border-radius: inherit; background: var(--accent); transition: width 0.3s ease; }
.acg-upgrade-form { display: grid; gap: 12px; }
.acg-switch { display: flex !important; align-items: center; gap: 8px; }
.acg-actions { justify-content: flex-end; margin-top: 14px; }
.acg-detail-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 24px; }
.acg-detail-grid div { display: flex; flex-direction: column; gap: 3px; }
.acg-detail-grid span { color: var(--muted); font-size: 12px; }
.acg-detail-table { margin-top: 16px; border: 1px solid var(--border); border-radius: var(--radius); }
.acg-error-cell { max-width: 240px; overflow-wrap: anywhere; color: var(--red, #c0392b); }
.acg-log { margin: 8px 0 0; max-height: 420px; overflow: auto; padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--hover); color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-all; }
.acg-inline-row > td { padding: 0; background: var(--hover); }
.acg-inline-job { padding: 12px; }
.acg-inline-job .acg-log { max-height: 360px; background: var(--panel); }
.acg-inline-row .acg-actions { margin-top: 8px; }
</style>
