<script setup lang="ts">
/**
 * HCI 升级弹窗：迁移自旧 Web_UI/pages/environments.js 的 showUpgradeModal 系列逻辑
 * （环境信息/凭据、本地上传/已有包/链接下载、VM 预检 SSE、启动升级、日志轮询、
 * 升级中断处理、最小化后台继续与恢复）。
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { NButton, NInput } from 'naive-ui';
import type { InputInst } from 'naive-ui';
import { Eye, EyeOff } from 'lucide-vue-next';
import EnvDialog from './EnvDialog.vue';
import {
  fetchDownloadProgress,
  fetchUpgradeAuthInfo,
  fetchUpgradeEnvInfo,
  fetchUpgradePackages,
  fetchUpgradeRecords,
  fetchUpgradeStatus,
  hasGitlabCredential,
  postUpgradeCheckVms,
  respondUpgradeInterrupt,
  startDownloadUpgradePkg,
  startUpgrade,
  uploadUpgradeFile,
} from '../../api/environments';
import type { UpgradePackage, UpgradeRecord } from '../../api/environments';

const props = defineProps<{ open: boolean; clusterIp: string }>();
const emit = defineEmits<{ close: []; started: [] }>();

const POLL_INTERVAL_MS = 3000;
const DOWNLOAD_POLL_INTERVAL_MS = 1000;
const SSE_TIMEOUT_MS = 5 * 60 * 1000;
const UPGRADE_TIMEOUT_MINUTES = 180;

type LogType = 'info' | 'warn' | 'error' | 'success';
type Tone = 'muted' | 'warn' | 'ok' | 'error';
type StatusTone = 'warn' | 'ok' | 'error' | 'o';
type TabId = 'file' | 'existing' | 'url';
type DownloadState = 'idle' | 'downloading' | 'completed' | 'failed';

interface LogLine {
  type: LogType;
  time: string;
  text: string;
}

interface AlertInfo {
  title: string;
  message: string;
}

interface InterruptInfo {
  recordId: string | number;
  step: string;
  reason: string;
  options: string[];
}

interface PrecheckData {
  has_suspended_vms: boolean;
  fixed: boolean;
  vms: { name: string }[];
  error?: string;
}

interface PrecheckResult {
  code: number;
  msg?: string;
  data?: PrecheckData;
}

interface RecentItem {
  label: string;
  status: string;
}

const minimized = ref(false);
const logVisible = ref(false);
const logs = ref<LogLine[]>([]);
const recordId = ref<string | number | null>(null);
const recordStatus = ref('');

const envInfo = reactive({
  loading: false,
  found: false,
  error: '',
  product: '',
  version: '',
  nodeCount: '',
});

const username = ref('');
const password = ref('');
const showPassword = ref(false);
const authWarning = ref(false);
const platformUrl = ref('');

const activeTab = ref<TabId>('file');
const selectedFileName = ref('');
const localPath = ref('');
const uploadText = ref('');
const uploadTone = ref<Tone>('muted');
const uploading = ref(false);

const packages = ref<UpgradePackage[]>([]);
const packagesLoading = ref(false);
const packagesError = ref('');
const selectedPackageIndex = ref(-1);
const existingPath = ref('');
let packagesCache: UpgradePackage[] | null = null;

const urlInput = ref('');
const urlPath = ref('');
const downloadState = ref<DownloadState>('idle');
const downloadLabel = ref('');
const downloadPercent = ref(0);
const downloadTone = ref<Tone>('muted');

const recentItems = ref<RecentItem[]>([]);
const recentLoaded = ref(false);

const confirmStarting = ref(false);
const alert = ref<AlertInfo | null>(null);
const interrupt = ref<InterruptInfo | null>(null);
const interruptBusy = ref(false);

const fileInputRef = ref<HTMLInputElement | null>(null);
const passwordInputRef = ref<InputInst | null>(null);
const logContentRef = ref<HTMLDivElement | null>(null);

let openToken = 0;
let pollToken = 0;
let confirmToken = 0;
let downloadToken = 0;
let uploadGeneration = 0;
let pollTimer: number | null = null;
let downloadTimer: number | null = null;
let sessionClusterIp = '';
const activePrecheckControllers = new Set<AbortController>();
const activePrecheckCancels = new Set<() => void>();
let disposed = false;

const dialogWidth = computed(() =>
  logVisible.value ? 'min(640px, calc(100vw - 32px))' : 'min(460px, calc(100vw - 32px))',
);

const statusIndicator = computed<{ text: string; tone: StatusTone }>(() => {
  const status = recordStatus.value;
  if (status === 'completed') return { text: '✓ 完成', tone: 'ok' };
  if (status === 'failed') return { text: '✗ 失败', tone: 'error' };
  if (status === 'paused') return { text: '⏸ 已暂停', tone: 'warn' };
  if (status === 'interrupted') return { text: '⚠ 中断', tone: 'o' };
  return { text: '● 运行中', tone: 'warn' };
});

const confirmLabel = computed(() => {
  if (uploading.value) return '上传中...';
  if (downloadState.value === 'downloading') return '准备中...';
  if (confirmStarting.value) return '升级中';
  const status = recordStatus.value;
  if (status === 'failed') return '重试升级';
  if (status === 'running') return '升级中';
  if (status === 'completed') return '已完成';
  if (status === 'paused' || status === 'interrupted') return '继续升级';
  return '确认升级';
});

const confirmDisabled = computed(() => {
  if (uploading.value || downloadState.value === 'downloading' || confirmStarting.value) return true;
  const status = recordStatus.value;
  return status === 'running' || status === 'completed';
});

const downloadButtonLabel = computed(() => {
  if (downloadState.value === 'downloading') return '下载中...';
  if (downloadState.value === 'completed') return '已完成';
  if (downloadState.value === 'failed') return '重试';
  return '下载';
});

const downloadButtonDisabled = computed(() => downloadState.value === 'downloading');

function toast(message: string, type = 'info'): void {
  window.showToast?.(message, type);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function textOr(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value || fallback;
  if (typeof value === 'number') return value ? String(value) : fallback;
  return fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseVmList(value: unknown): { name: string }[] {
  if (!Array.isArray(value)) return [];
  const list: { name: string }[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item)) continue;
    list.push({ name: typeof item.name === 'string' ? item.name : String(item.name ?? '') });
  }
  return list;
}

// ==================== 升级日志 ====================

function appendLog(text: string, type: LogType = 'info'): void {
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  logs.value.push({ type, time, text });
  void nextTick(() => {
    const el = logContentRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

function classifyLogLine(line: string): LogType {
  if (line.includes('[错误]') || line.includes('[异常]') || line.includes('error')) return 'error';
  if (line.includes('[警告]') || line.includes('[超时]') || line.includes('warn')) return 'warn';
  if (line.includes('[成功]') || line.includes('success') || line.includes('完成')) return 'success';
  return 'info';
}

function clearUpgradeLog(): void {
  logs.value = [];
}

// ==================== 提示弹窗 ====================

function showAlert(title: string, message: string): void {
  alert.value = { title: title || '提示', message };
}

function closeAlert(): void {
  alert.value = null;
}

// ==================== 环境信息 / 凭据 / 最近记录 ====================

async function loadEnvInfo(token: number): Promise<void> {
  const clusterIp = props.clusterIp;
  envInfo.loading = true;
  envInfo.found = false;
  envInfo.error = '';
  envInfo.product = '';
  envInfo.version = '';
  envInfo.nodeCount = '';
  if (!clusterIp) {
    if (token === openToken) envInfo.loading = false;
    return;
  }
  try {
    const res = await fetchUpgradeEnvInfo(clusterIp);
    if (token !== openToken) return;
    const cluster = res.cluster;
    if (cluster) {
      envInfo.found = true;
      envInfo.product = textOr(cluster.product, 'HCI');
      envInfo.version = textOr(cluster.product_version, '-');
      envInfo.nodeCount = textOr(cluster.node_count, '-');
    }
  } catch (err) {
    if (token !== openToken) return;
    envInfo.error = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (token === openToken) envInfo.loading = false;
  }
}

async function loadAuthInfo(token: number): Promise<void> {
  const clusterIp = props.clusterIp;
  if (!clusterIp) return;
  try {
    const res = await fetchUpgradeAuthInfo(clusterIp);
    if (token !== openToken) return;
    if (res.code === 0) {
      username.value = res.username || 'admin';
      password.value = res.password || '';
      platformUrl.value = res.platformUrl || '';
      authWarning.value = !res.password;
    }
  } catch (err) {
    console.warn('[升级] 加载认证信息失败:', errorMessage(err));
  }
}

async function loadRecentRecords(token: number): Promise<void> {
  const clusterIp = props.clusterIp;
  try {
    const records = await fetchUpgradeRecords(clusterIp);
    if (token !== openToken) return;
    if (records.length > 0) {
      recentItems.value = records.slice(0, 3).map((record) => {
        const startTime = typeof record.start_time === 'string' ? record.start_time : '';
        const time = startTime ? startTime.substring(0, 16) : '-';
        return { label: `${time} - ${record.status}`, status: record.status };
      });
      recentLoaded.value = true;
    } else {
      recentItems.value = [];
      recentLoaded.value = true;
    }
  } catch {
    if (token !== openToken) return;
    recentItems.value = [];
    recentLoaded.value = false;
  }
}

function recentToneClass(status: string): string {
  if (status === 'completed') return 'upgrade-recent-item--ok';
  if (status === 'failed') return 'upgrade-recent-item--error';
  return 'upgrade-recent-item--warn';
}

function packageMeta(pkg: UpgradePackage): string {
  const size = pkg.sizeGB ?? 0;
  const date = pkg.mtime === undefined ? '-' : new Date(pkg.mtime).toLocaleDateString('zh-CN');
  return `${size} GB · ${date}`;
}

// ==================== 文件来源 ====================

function switchTab(tab: TabId): void {
  localPath.value = '';
  existingPath.value = '';
  urlPath.value = '';
  activeTab.value = tab;
  if (tab === 'existing') void loadExistingPackages();
}

function pickFile(): void {
  fileInputRef.value?.click();
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pkg')) {
    showAlert('格式错误', '只支持 .pkg 格式的升级包');
    input.value = '';
    return;
  }
  const sizeMB = Math.round((file.size / (1024 * 1024)) * 100) / 100;
  selectedFileName.value = file.name;
  localPath.value = '';
  const generation = ++uploadGeneration;
  uploading.value = true;
  uploadTone.value = 'warn';
  uploadText.value = `⏳ 正在上传 0/${sizeMB} MB`;
  try {
    const res = await uploadUpgradeFile(file, (progress) => {
      if (generation !== uploadGeneration) return;
      uploadTone.value = 'warn';
      uploadText.value = `⏳ 正在上传 ${progress.loadedMB}/${progress.totalMB} MB (${progress.percent}%)`;
    });
    if (generation !== uploadGeneration) return;
    if (res.code === 0) {
      localPath.value = res.path || '';
      uploadTone.value = 'ok';
      uploadText.value = `✅ 已上传 (${res.sizeMB ?? ''} MB)`;
    } else {
      uploadTone.value = 'error';
      uploadText.value = `❌ 上传失败: ${res.msg ?? ''}`;
    }
  } catch (err) {
    if (generation !== uploadGeneration) return;
    uploadTone.value = 'error';
    uploadText.value = `❌ 上传失败: ${errorMessage(err)}`;
  } finally {
    if (generation === uploadGeneration) uploading.value = false;
  }
}

async function loadExistingPackages(): Promise<void> {
  if (packagesCache !== null) {
    packages.value = packagesCache;
    packagesError.value = '';
    packagesLoading.value = false;
    return;
  }
  packagesLoading.value = true;
  packagesError.value = '';
  try {
    const list = await fetchUpgradePackages();
    packagesCache = list;
    packages.value = list;
  } catch (err) {
    packagesError.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    packagesLoading.value = false;
  }
}

function selectExistingPackage(pkg: UpgradePackage, index: number): void {
  if (!pkg.filename.toLowerCase().endsWith('.pkg')) {
    showAlert('格式错误', '只支持 .pkg 格式的升级包');
    return;
  }
  selectedPackageIndex.value = index;
  existingPath.value = pkg.path;
  toast(`已选择: ${pkg.filename}`, 'success');
}

// ==================== 链接下载 ====================

function stopDownloadTimer(): void {
  downloadToken += 1;
  if (downloadTimer !== null) {
    clearInterval(downloadTimer);
    downloadTimer = null;
  }
}

function pollDownload(taskId: string, token: number): void {
  downloadTimer = window.setInterval(() => {
    void pollOnce();
  }, DOWNLOAD_POLL_INTERVAL_MS);

  async function pollOnce(): Promise<void> {
    if (token !== downloadToken) {
      if (downloadTimer !== null) {
        clearInterval(downloadTimer);
        downloadTimer = null;
      }
      return;
    }
    try {
      const data = await fetchDownloadProgress(taskId);
      if (token !== downloadToken) return;
      const progress = typeof data.progress === 'number' ? data.progress : 0;
      downloadPercent.value = progress;
      const status = data.status || '';
      const downloadedMb = data.downloaded_mb ?? 0;
      if (status === 'completed') {
        stopDownloadTimer();
        downloadState.value = 'completed';
        downloadTone.value = 'ok';
        downloadLabel.value = '下载完成';
        downloadPercent.value = 100;
        urlPath.value = data.file_path || '';
        toast('升级包下载完成', 'success');
      } else if (status === 'failed') {
        stopDownloadTimer();
        downloadState.value = 'failed';
        downloadTone.value = 'error';
        downloadLabel.value = `下载失败: ${data.error ?? ''}`;
        toast(`下载失败: ${data.error ?? ''}`, 'error');
      } else if (status === 'downloading') {
        downloadState.value = 'downloading';
        downloadTone.value = 'muted';
        downloadLabel.value = data.total_mb
          ? `下载中 ${downloadedMb}/${data.total_mb} MB`
          : `下载中 ${downloadedMb} MB`;
      }
    } catch (err) {
      if (token !== downloadToken) return;
      stopDownloadTimer();
      downloadState.value = 'failed';
      downloadLabel.value = `查询进度失败: ${errorMessage(err)}`;
    }
  }
}

async function startDownloadFromUrl(): Promise<void> {
  const url = urlInput.value.trim();
  if (!url) {
    toast('请输入升级包链接', 'error');
    return;
  }
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    toast('链接必须以http://或https://开头', 'error');
    return;
  }
  const filename = url.split('/').pop() || '';
  if (!filename.toLowerCase().endsWith('.pkg')) {
    showAlert('格式错误', '链接必须是 .pkg 格式的升级包');
    return;
  }
  stopDownloadTimer();
  const token = downloadToken;
  downloadState.value = 'downloading';
  downloadLabel.value = '正在下载...';
  downloadPercent.value = 0;
  downloadTone.value = 'muted';
  urlPath.value = '';
  try {
    const startRes = await startDownloadUpgradePkg(url);
    if (token !== downloadToken) return;
    const taskId = startRes.task_id;
    if (!taskId) throw new Error('启动下载失败');
    pollDownload(taskId, token);
  } catch (err) {
    if (token !== downloadToken) return;
    stopDownloadTimer();
    downloadState.value = 'idle';
    downloadLabel.value = '';
    downloadPercent.value = 0;
    downloadTone.value = 'muted';
    toast('启动下载失败: ' + errorMessage(err), 'error');
  }
}

// ==================== 升级日志轮询 ====================

function stopPolling(): void {
  pollToken += 1;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function showInterruptDialog(id: string | number, record: UpgradeRecord): void {
  interrupt.value = {
    recordId: id,
    step: record.interrupt_step !== undefined ? String(record.interrupt_step) : '?',
    reason: record.interrupt_reason || '未知原因',
    options: parseInterruptOptions(record.interrupt_options),
  };
  interruptBusy.value = false;
}

function parseInterruptOptions(raw: string | string[] | undefined): string[] {
  if (Array.isArray(raw)) return raw.length > 0 ? raw.map(String) : ['retry'];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return (parsed as unknown[]).map((item) => String(item));
      }
    } catch {
      // 解析失败时回退为默认选项
    }
  }
  return ['retry'];
}

function startUpgradeLogPolling(id: string | number, initialLastIndex = 0): void {
  if (id === null || id === '') {
    stopPolling();
    return;
  }
  stopPolling();
  const token = pollToken;
  let lastLogIndex = initialLastIndex;
  let inFlight = false;

  pollTimer = window.setInterval(() => {
    void pollOnce();
  }, POLL_INTERVAL_MS);

  async function pollOnce(): Promise<void> {
    if (token !== pollToken || inFlight) return;
    inFlight = true;
    try {
      const res = await fetchUpgradeStatus(id);
      if (token !== pollToken) return;
      if (res.code !== 0) {
        appendLog('查询状态失败', 'error');
        return;
      }
      const record = res.data;
      if (!record) return;
      recordStatus.value = record.status || '';
      if (record.status === 'completed') {
        appendLog('升级已完成', 'success');
        stopPolling();
      } else if (record.status === 'failed') {
        const errMsg =
          typeof record.error_msg === 'string' && record.error_msg ? record.error_msg : '未知错误';
        appendLog(`升级失败: ${errMsg}`, 'error');
        stopPolling();
      } else if (record.status === 'interrupted') {
        if (!interrupt.value || interrupt.value.recordId !== id) showInterruptDialog(id, record);
      }
      const content = typeof record.log_content === 'string' ? record.log_content : '';
      const lines = content.split('\n').filter((line) => line.trim().length > 0);
      for (let i = lastLogIndex; i < lines.length; i += 1) {
        appendLog(lines[i], classifyLogLine(lines[i]));
      }
      lastLogIndex = lines.length;
    } catch (err) {
      console.warn('[升级日志] 轮询失败:', errorMessage(err));
    } finally {
      inFlight = false;
    }
  }
}

async function handleInterruptAction(action: 'retry' | 'skip' | 'cancel'): Promise<void> {
  const info = interrupt.value;
  if (!info || interruptBusy.value) return;
  interruptBusy.value = true;
  let res: { code?: number; msg?: string } | null = null;
  try {
    res = await respondUpgradeInterrupt(info.recordId, action);
  } catch (err) {
    console.error('[中断] 响应失败:', err);
    res = null;
  }
  if (!res || res.code !== 0) {
    const msg = (res && res.msg) || '网络错误';
    toast(`中断响应提交失败: ${msg}，请重新选择`, 'error');
    interruptBusy.value = false;
    return;
  }
  interrupt.value = null;
  interruptBusy.value = false;
  if (action === 'retry') {
    toast('正在重试...', 'info');
    appendLog('[用户] 重新执行步骤', 'info');
  } else if (action === 'skip') {
    toast('正在跳过...', 'info');
    appendLog('[用户] 跳过当前步骤', 'info');
  } else {
    toast('已放弃升级', 'error');
    appendLog('[用户] 取消升级', 'warn');
    stopPolling();
  }
}

function handleInterruptClose(): void {
  toast('请选择一个操作', 'warn');
}

// ==================== VM 预检 SSE ====================

/**
 * 预检走 POST + fetch 流读取（事件协议与 SSE 一致：event:/data: 行），
 * 凭据放请求体，不进 URL query。
 */
function runVmPrecheck(clusterIp: string, user: string, pass: string): Promise<PrecheckResult> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    activePrecheckControllers.add(controller);
    let resolved = false;
    let settledByTimeout = false;
    let timer: number | null = null;
    let cancelPrecheck: () => void = () => {};
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      activePrecheckControllers.delete(controller);
      activePrecheckCancels.delete(cancelPrecheck);
    };
    const safeResolve = (value: PrecheckResult): void => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve(value);
    };
    cancelPrecheck = (): void => {
      controller.abort();
      safeResolve({ code: 1, msg: '预检已取消' });
    };
    activePrecheckCancels.add(cancelPrecheck);
    timer = window.setTimeout(() => {
      settledByTimeout = true;
      appendLog('预检测超时（5 分钟），终止 SSE 连接', 'error');
      controller.abort();
      safeResolve({ code: 1, msg: '预检测超时' });
    }, SSE_TIMEOUT_MS);

    const handleEvent = (eventName: string, data: string): void => {
      if (eventName === 'done') {
        try {
          const parsed: unknown = JSON.parse(data);
          if (!isRecord(parsed)) {
            safeResolve({ code: 1, msg: '解析结果失败' });
            return;
          }
          const error = typeof parsed.error === 'string' ? parsed.error : '';
          safeResolve({
            code: error ? 1 : 0,
            data: {
              has_suspended_vms: parsed.hasVms === true,
              fixed: parsed.fixed === true,
              vms: parseVmList(parsed.vms),
              error,
            },
          });
        } catch {
          safeResolve({ code: 1, msg: '解析结果失败' });
        }
        return;
      }
      const text = data.trim();
      if (text) appendLog(text, 'info');
    };

    void (async () => {
      try {
        const response = await postUpgradeCheckVms(clusterIp, user, pass, controller.signal);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const reader = response.body?.getReader();
        if (!reader) throw new Error('SSE错误');
        const decoder = new TextDecoder();
        let buffer = '';
        let eventName = 'message';
        let dataLines: string[] = [];
        const flushEvent = (): void => {
          if (dataLines.length) handleEvent(eventName, dataLines.join('\n'));
          eventName = 'message';
          dataLines = [];
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
            if (!line) {
              flushEvent();
            } else if (line.startsWith('event:')) {
              eventName = line.slice(6).trim() || 'message';
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }
        flushEvent();
        if (!resolved) safeResolve({ code: 1, msg: 'SSE连接失败' });
      } catch (err) {
        if (resolved) return;
        const reason = err instanceof Error && err.message ? err.message : 'SSE错误';
        if (!settledByTimeout && !disposed) appendLog('预检测连接中断: ' + reason, 'error');
        safeResolve({ code: 1, msg: 'SSE连接失败' });
      }
    })();
  });
}

// ==================== 确认升级 ====================

async function confirmStartUpgrade(): Promise<void> {
  if (confirmDisabled.value || confirmStarting.value) return;
  const token = ++confirmToken;
  const clusterIp = props.clusterIp;
  if (!clusterIp) return;

  let hasGitLabToken = false;
  try {
    hasGitLabToken = await hasGitlabCredential();
  } catch {
    hasGitLabToken = false;
  }
  if (disposed || token !== confirmToken || !props.open) return;
  if (!hasGitLabToken) {
    const confirmed = window.confirm(
      '尚未配置 GitLab Token，升级结果将无法发送 DIM 通知。\n\n是否前往「设置」页面配置？',
    );
    if (confirmed) {
      emit('close');
      window.ConsoleRouter?.go('settings', { tab: 'gitlab' });
      return;
    }
  }

  const upgradeFile = localPath.value || existingPath.value || urlPath.value;
  const user = username.value.trim() || 'admin';
  const pass = password.value;
  const platform = platformUrl.value;

  if (!upgradeFile) {
    toast('请先选择、上传或下载升级包', 'error');
    return;
  }
  if (!pass) {
    toast('请输入登录密码', 'warn');
    passwordInputRef.value?.focus();
    return;
  }

  confirmStarting.value = true;
  logVisible.value = true;
  logs.value = [];
  appendLog('开始升级...', 'info');
  appendLog('预检测虚拟机状态...', 'info');

  try {
    const checkRes = await runVmPrecheck(clusterIp, user, pass);
    if (disposed || token !== confirmToken || !props.open) return;
    if (checkRes.code !== 0) {
      appendLog(`预检测失败: ${checkRes.msg || '未知错误'}，继续升级...`, 'warn');
    } else {
      const precheck = checkRes.data;
      if (precheck?.has_suspended_vms && !precheck.fixed) {
        const names = precheck.vms.map((vm) => vm.name).join(', ');
        const msgText = `存在未修复的挂起虚拟机，无法升级: ${names}`;
        appendLog(msgText, 'error');
        toast(msgText, 'error');
        return;
      }
      if (precheck?.has_suspended_vms && precheck.fixed) {
        appendLog('挂起VM已自动修复，继续升级...', 'warn');
      }
    }

    const res = await startUpgrade({
      clusterIp,
      upgrade_file: upgradeFile,
      timeout_minutes: UPGRADE_TIMEOUT_MINUTES,
      username: user,
      password: pass,
      platform_url: platform,
    });
    if (disposed || token !== confirmToken || !props.open) return;
    if (res.code === 0 || res.success) {
      const extra = res as { record_id?: unknown };
      const rawId = extra.record_id ?? res.data?.id;
      const startedId = typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null;
      recordId.value = startedId;
      recordStatus.value = startedId === null ? '' : 'running';
      sessionClusterIp = clusterIp;
      appendLog(`升级已启动 (记录ID: ${startedId ?? ''})`, 'success');
      toast(`升级已启动 (记录ID: ${startedId ?? ''})，可点击最小化隐藏窗口`, 'success');
      emit('started');
      if (startedId !== null) startUpgradeLogPolling(startedId, 0);
    } else {
      appendLog(`启动失败: ${res.msg || ''}`, 'error');
      toast(res.msg || '启动升级失败', 'error');
    }
  } catch (err) {
    if (disposed || token !== confirmToken || !props.open) return;
    const msg = errorMessage(err);
    appendLog(`启动失败: ${msg}`, 'error');
    toast('启动升级失败: ' + msg, 'error');
  } finally {
    if (token === confirmToken) confirmStarting.value = false;
  }
}

// ==================== 打开 / 恢复 / 最小化 / 清理 ====================

function resetForFreshOpen(): void {
  confirmToken += 1;
  logVisible.value = false;
  logs.value = [];
  recordId.value = null;
  recordStatus.value = '';
  envInfo.loading = false;
  envInfo.found = false;
  envInfo.error = '';
  envInfo.product = '';
  envInfo.version = '';
  envInfo.nodeCount = '';
  username.value = '';
  password.value = '';
  showPassword.value = false;
  authWarning.value = false;
  platformUrl.value = '';
  activeTab.value = 'file';
  selectedFileName.value = '';
  localPath.value = '';
  uploadText.value = '';
  uploadTone.value = 'muted';
  uploading.value = false;
  uploadGeneration += 1;
  packagesLoading.value = false;
  packagesError.value = '';
  selectedPackageIndex.value = -1;
  existingPath.value = '';
  urlInput.value = '';
  stopDownloadTimer();
  urlPath.value = '';
  downloadState.value = 'idle';
  downloadLabel.value = '';
  downloadPercent.value = 0;
  downloadTone.value = 'muted';
  recentItems.value = [];
  recentLoaded.value = false;
  confirmStarting.value = false;
  alert.value = null;
  interrupt.value = null;
  interruptBusy.value = false;
}

async function restoreLogView(token: number): Promise<void> {
  logVisible.value = true;
  void loadEnvInfo(token);
  const id = recordId.value;
  if (id === null) return;
  let initialLastIndex = 0;
  try {
    const res = await fetchUpgradeStatus(id);
    if (token !== openToken) return;
    if (res.code === 0 && res.data) {
      const record = res.data;
      recordStatus.value = record.status || '';
      const content = typeof record.log_content === 'string' ? record.log_content : '';
      const lines = content.split('\n').filter((line) => line.trim().length > 0);
      if (lines.length > 0) {
        logs.value = [];
        for (const line of lines) appendLog(line, classifyLogLine(line));
        initialLastIndex = lines.length;
      }
    }
  } catch (err) {
    if (token !== openToken) return;
    console.error('获取升级状态失败:', err);
  }
  if (token !== openToken) return;
  startUpgradeLogPolling(id, initialLastIndex);
}

async function activate(): Promise<void> {
  const token = ++openToken;
  minimized.value = false;
  const clusterIp = props.clusterIp;
  if (!clusterIp) {
    stopPolling();
    resetForFreshOpen();
    return;
  }
  if (recordId.value !== null && sessionClusterIp === clusterIp) {
    await restoreLogView(token);
    return;
  }
  stopPolling();
  resetForFreshOpen();
  sessionClusterIp = clusterIp;
  let running: UpgradeRecord | null = null;
  try {
    const records = await fetchUpgradeRecords(clusterIp);
    if (token !== openToken) return;
    running = records.find((record) => record.status === 'running') ?? null;
  } catch {
    if (token !== openToken) return;
  }
  if (token !== openToken) return;
  if (running) {
    recordId.value = running.id;
    recordStatus.value = 'running';
    await restoreLogView(token);
    return;
  }
  void loadEnvInfo(token);
  void loadAuthInfo(token);
  void loadRecentRecords(token);
}

function minimize(): void {
  minimized.value = true;
  toast('窗口已最小化，升级继续在后台运行', 'info');
}

function requestClose(): void {
  confirmToken += 1;
  emit('close');
}

function restore(): void {
  minimized.value = false;
  void activate();
}

function togglePassword(): void {
  showPassword.value = !showPassword.value;
}

watch(
  () => [props.open, props.clusterIp] as const,
  (next, prev) => {
    if (!next[0]) return;
    if (prev && prev[0] === next[0] && prev[1] === next[1]) return;
    void activate();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  openToken += 1;
  confirmToken += 1;
  stopPolling();
  stopDownloadTimer();
  uploadGeneration += 1;
  for (const cancel of activePrecheckCancels) cancel();
  activePrecheckCancels.clear();
  for (const controller of activePrecheckControllers) {
    controller.abort();
  }
  activePrecheckControllers.clear();
});

defineExpose({ restore });
</script>

<template>
  <EnvDialog
    :open="open && !minimized"
    title="HCI 升级"
    :width="dialogWidth"
    :teleport="true"
    @close="requestClose"
  >
    <div class="upgrade-body">
      <div class="upgrade-target">
        目标环境：<strong class="upgrade-target-ip">{{ clusterIp }}</strong>
      </div>

      <div id="upgrade-env-info" class="upgrade-env-info">
        <div v-if="envInfo.loading" class="upgrade-env-loading">加载环境信息中...</div>
        <div v-else-if="envInfo.error" class="upgrade-env-error">{{ envInfo.error }}</div>
        <div v-else-if="envInfo.found" class="upgrade-env-fields">
          <div class="upgrade-env-field">
            <span class="upgrade-env-label">产品</span>
            <span class="upgrade-env-value">{{ envInfo.product }}</span>
          </div>
          <div class="upgrade-env-field">
            <span class="upgrade-env-label">版本</span>
            <span class="upgrade-env-value">{{ envInfo.version }}</span>
          </div>
          <div class="upgrade-env-field">
            <span class="upgrade-env-label">节点数</span>
            <span class="upgrade-env-value">{{ envInfo.nodeCount }}</span>
          </div>
        </div>
        <div v-else class="upgrade-env-error">未找到环境信息</div>
      </div>

      <div class="upgrade-cred">
        <span class="upgrade-cred-label">用户名：</span>
        <NInput
          v-model:value="username"
          class="upgrade-cred-input"
          placeholder="admin"
          :input-props="{ id: 'upgrade-username' }"
        />
        <span class="upgrade-cred-label">密码：</span>
        <div class="upgrade-cred-pwd">
          <NInput
            ref="passwordInputRef"
            v-model:value="password"
            class="upgrade-cred-input"
            :type="showPassword ? 'text' : 'password'"
            placeholder="必填"
            :input-props="{ id: 'upgrade-password' }"
          />
          <NButton
            class="upgrade-pwd-toggle"
            size="small"
            title="显示或隐藏凭据"
            aria-label="显示或隐藏凭据"
            @click="togglePassword"
          >
            <EyeOff v-if="showPassword" :size="14" />
            <Eye v-else :size="14" />
          </NButton>
        </div>
        <span v-if="authWarning" id="auth-warning" class="upgrade-auth-warning">请输入密码</span>
      </div>

      <div class="upgrade-tabs">
        <button
          id="tab-file"
          type="button"
          class="upgrade-tab"
          :class="{ 'upgrade-tab-active': activeTab === 'file' }"
          @click="switchTab('file')"
        >
          本地上传
        </button>
        <button
          id="tab-existing"
          type="button"
          class="upgrade-tab"
          :class="{ 'upgrade-tab-active': activeTab === 'existing' }"
          @click="switchTab('existing')"
        >
          已有包
        </button>
        <button
          id="tab-url"
          type="button"
          class="upgrade-tab"
          :class="{ 'upgrade-tab-active': activeTab === 'url' }"
          @click="switchTab('url')"
        >
          链接下载
        </button>
      </div>

      <div v-if="activeTab === 'file'" id="upgrade-file-section" class="upgrade-section">
        <label class="upgrade-field-label">选择升级包 *</label>
        <div class="upgrade-file-row">
          <NInput
            :value="selectedFileName"
            readonly
            class="upgrade-file-display"
            placeholder="未选择文件"
            :input-props="{ id: 'upgrade-file-display' }"
          />
          <input
            ref="fileInputRef"
            id="upgrade-file-input"
            type="file"
            accept=".pkg"
            class="upgrade-file-native"
            @change="onFileChange"
          />
          <NButton @click="pickFile">选择文件</NButton>
        </div>
        <div
          id="upgrade-upload-status"
          class="upgrade-upload-status"
          :class="`upgrade-tone--${uploadTone}`"
        >
          {{ uploadText }}
        </div>
      </div>

      <div
        v-else-if="activeTab === 'existing'"
        id="upgrade-existing-section"
        class="upgrade-section"
      >
        <label class="upgrade-field-label">选择已有升级包 *</label>
        <div id="upgrade-existing-list" class="upgrade-pkg-list">
          <div v-if="packagesLoading" class="upgrade-pkg-hint">加载中...</div>
          <div v-else-if="packagesError" class="upgrade-pkg-error">{{ packagesError }}</div>
          <div v-else-if="packages.length === 0" class="upgrade-pkg-hint">暂无可用的升级包</div>
          <template v-else>
            <div
              v-for="(pkg, index) in packages"
              :key="pkg.path || pkg.filename"
              class="upgrade-pkg-item"
              :class="{ 'upgrade-pkg-item-selected': selectedPackageIndex === index }"
              @click="selectExistingPackage(pkg, index)"
            >
              <div class="upgrade-pkg-info">
                <div class="upgrade-pkg-name" :title="pkg.filename">{{ pkg.filename }}</div>
                <div class="upgrade-pkg-meta">{{ packageMeta(pkg) }}</div>
              </div>
              <NButton
                size="small"
                class="upgrade-pkg-select"
                :type="selectedPackageIndex === index ? 'primary' : 'default'"
                @click.stop="selectExistingPackage(pkg, index)"
              >
                {{ selectedPackageIndex === index ? '✓ 已选择' : '选择' }}
              </NButton>
            </div>
          </template>
        </div>
      </div>

      <div v-else-if="activeTab === 'url'" id="upgrade-url-section" class="upgrade-section">
        <label class="upgrade-field-label">升级包链接 *</label>
        <div class="upgrade-url-row">
          <NInput
            v-model:value="urlInput"
            class="upgrade-url-input"
            placeholder="http://或https://开头的pkg链接"
            :input-props="{ id: 'upgrade-url-input' }"
          />
          <NButton
            id="btn-download-url"
            type="primary"
            :disabled="downloadButtonDisabled"
            @click="startDownloadFromUrl"
          >
            {{ downloadButtonLabel }}
          </NButton>
        </div>
      </div>

      <div
        v-show="downloadState !== 'idle'"
        id="upgrade-progress-bar-container"
        class="upgrade-progress"
      >
        <div class="upgrade-progress-head">
          <span
            id="upgrade-progress-label"
            class="upgrade-progress-label"
            :class="`upgrade-tone--${downloadTone}`"
          >
            {{ downloadLabel }}
          </span>
          <span id="upgrade-progress-percent" class="upgrade-progress-percent">
            {{ downloadPercent }}%
          </span>
        </div>
        <div class="upgrade-progress-track">
          <div
            id="upgrade-progress-bar"
            class="upgrade-progress-bar"
            :class="{ 'upgrade-progress-bar--error': downloadTone === 'error' }"
            :style="{ width: `${downloadPercent}%` }"
          ></div>
        </div>
      </div>

      <div v-if="recentLoaded" id="upgrade-recent" class="upgrade-recent">
        <template v-if="recentItems.length > 0">
          <span>最近升级：</span>
          <span
            v-for="(item, index) in recentItems"
            :key="index"
            class="upgrade-recent-item"
            :class="recentToneClass(item.status)"
          >
            {{ item.label }}
          </span>
        </template>
        <span v-else>暂无升级记录</span>
      </div>

      <div v-show="logVisible" id="upgrade-log-section" class="upgrade-log">
        <div class="upgrade-log-head">
          <span class="upgrade-log-title">升级日志</span>
          <div class="upgrade-log-actions">
            <span
              id="upgrade-status-indicator"
              class="upgrade-log-status"
              :class="`upgrade-log-status--${statusIndicator.tone}`"
            >
              {{ statusIndicator.text }}
            </span>
            <button type="button" class="upgrade-log-action" @click="minimize">最小化</button>
            <button type="button" class="upgrade-log-action" @click="clearUpgradeLog">清空</button>
          </div>
        </div>
        <div id="upgrade-log-content" ref="logContentRef" class="upgrade-log-content">
          <div v-for="(line, index) in logs" :key="index" class="upgrade-log-line">
            <span class="upgrade-log-time">[{{ line.time }}]</span>
            <span class="upgrade-log-text" :class="`upgrade-log-text--${line.type}`">
              {{ line.text }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <div v-if="alert" class="upgrade-overlay" role="alertdialog" aria-modal="true">
      <div class="upgrade-overlay-box">
        <div class="upgrade-overlay-title">{{ alert.title }}</div>
        <div class="upgrade-overlay-message">{{ alert.message }}</div>
        <NButton type="primary" class="upgrade-alert-confirm" @click="closeAlert">确定</NButton>
      </div>
    </div>

    <div
      v-if="interrupt && !interruptBusy"
      class="upgrade-overlay"
      role="alertdialog"
      aria-modal="true"
    >
      <div class="upgrade-overlay-box">
        <div class="upgrade-overlay-head">
          <span class="upgrade-overlay-title upgrade-overlay-title--warn">⚠️ 升级中断</span>
          <button
            type="button"
            class="upgrade-overlay-close"
            aria-label="关闭"
            @click="handleInterruptClose"
          >
            ✕
          </button>
        </div>
        <div class="upgrade-interrupt-step">第 {{ interrupt.step }} 步失败</div>
        <div class="upgrade-interrupt-reason">{{ interrupt.reason }}</div>
        <div class="upgrade-interrupt-hint">请选择操作：</div>
        <div class="upgrade-overlay-actions">
          <NButton
            v-if="interrupt.options.includes('retry')"
            type="primary"
            class="upgrade-interrupt-btn"
            @click="handleInterruptAction('retry')"
          >
            🔄 重试此步骤
          </NButton>
          <NButton class="upgrade-interrupt-btn" @click="handleInterruptAction('skip')">
            ⏭️ 跳过继续
          </NButton>
          <NButton type="error" class="upgrade-interrupt-btn" @click="handleInterruptAction('cancel')">
            ✕ 放弃升级
          </NButton>
        </div>
      </div>
    </div>

    <template #footer>
      <NButton id="btn-cancel-upgrade" @click="requestClose">取消</NButton>
      <NButton
        id="btn-confirm-upgrade"
        type="primary"
        :disabled="confirmDisabled"
        @click="confirmStartUpgrade"
      >
        {{ confirmLabel }}
      </NButton>
    </template>
  </EnvDialog>
</template>

<style scoped>
.upgrade-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.upgrade-target {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-target-ip {
  color: var(--c);
}
.upgrade-env-info {
  padding: 10px 12px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-2);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-env-loading {
  color: var(--t2);
}
.upgrade-env-error {
  color: var(--r);
}
.upgrade-env-fields {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}
.upgrade-env-field {
  display: inline-flex;
  gap: 6px;
}
.upgrade-env-label {
  color: var(--t2);
}
.upgrade-env-value {
  color: var(--c);
}
.upgrade-cred {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.upgrade-cred-label {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-cred-input {
  width: 120px;
}
.upgrade-cred-pwd {
  display: flex;
  align-items: center;
  gap: 4px;
}
.upgrade-cred-pwd .upgrade-cred-input {
  width: 140px;
}
.upgrade-pwd-toggle {
  padding: 0 6px;
}
.upgrade-auth-warning {
  color: var(--y);
  font-size: var(--env-small-font, 11px);
}
.upgrade-tabs {
  display: flex;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  overflow: hidden;
  background: var(--surface-2);
}
.upgrade-tab {
  flex: 1;
  padding: 10px 12px;
  border: none;
  background: transparent;
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
  font-weight: var(--fw-semibold, 500);
  cursor: pointer;
}
.upgrade-tab-active {
  background: var(--c);
  color: var(--on-primary);
}
.upgrade-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.upgrade-field-label {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-file-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.upgrade-file-display {
  flex: 1;
  min-width: 0;
}
.upgrade-file-native {
  display: none;
}
.upgrade-upload-status {
  font-size: var(--env-small-font, 11px);
}
.upgrade-tone--muted {
  color: var(--t2);
}
.upgrade-tone--warn {
  color: var(--y);
}
.upgrade-tone--ok {
  color: var(--g);
}
.upgrade-tone--error {
  color: var(--r);
}
.upgrade-pkg-list {
  max-height: 200px;
  overflow-y: auto;
  padding: 8px;
  background: var(--surface-3);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 6px);
}
.upgrade-pkg-hint {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
  text-align: center;
  padding: 20px 0;
}
.upgrade-pkg-error {
  color: var(--r);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-pkg-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 4px;
  background: var(--surface-2);
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 6px);
  cursor: pointer;
}
.upgrade-pkg-item-selected {
  border-color: var(--g);
  box-shadow: 0 0 0 1px var(--g);
}
.upgrade-pkg-info {
  flex: 1;
  min-width: 0;
}
.upgrade-pkg-name {
  color: var(--t1);
  font-size: var(--env-caption-font, 12px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.upgrade-pkg-meta {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
  margin-top: 2px;
}
.upgrade-pkg-select {
  flex: none;
}
.upgrade-url-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.upgrade-url-input {
  flex: 1;
  min-width: 0;
}
.upgrade-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.upgrade-progress-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.upgrade-progress-label {
  font-size: var(--env-caption-font, 12px);
}
.upgrade-progress-percent {
  color: var(--c);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-progress-track {
  height: 6px;
  background: var(--surface-3);
  border-radius: var(--radius-sm, 6px);
  overflow: hidden;
}
.upgrade-progress-bar {
  height: 100%;
  background: linear-gradient(90deg, var(--g), var(--c));
  border-radius: var(--radius-sm, 6px);
  transition: width 0.3s;
}
.upgrade-progress-bar--error {
  background: var(--r);
}
.upgrade-recent {
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
}
.upgrade-recent-item {
  margin-right: 8px;
}
.upgrade-recent-item--ok {
  color: var(--g);
}
.upgrade-recent-item--error {
  color: var(--r);
}
.upgrade-recent-item--warn {
  color: var(--y);
}
.upgrade-log {
  border: 1px solid var(--input-border);
  border-radius: var(--radius-sm, 8px);
  overflow: hidden;
}
.upgrade-log-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--input-border);
}
.upgrade-log-title {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.upgrade-log-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.upgrade-log-status {
  font-size: var(--env-small-font, 11px);
}
.upgrade-log-status--warn {
  color: var(--y);
}
.upgrade-log-status--ok {
  color: var(--g);
}
.upgrade-log-status--error {
  color: var(--r);
}
.upgrade-log-status--o {
  color: var(--o);
}
.upgrade-log-action {
  background: transparent;
  border: none;
  color: var(--t2);
  font-size: var(--env-small-font, 11px);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: var(--radius-sm, 6px);
}
.upgrade-log-action:hover {
  color: var(--t1);
  background: var(--hover-bg);
}
.upgrade-log-content {
  height: 200px;
  overflow-y: auto;
  padding: 10px 12px;
  background: var(--surface-3);
  font-family: var(--font-mono, monospace);
  font-size: var(--env-small-font, 11px);
  line-height: 1.6;
  color: var(--t1);
  white-space: pre-wrap;
  word-break: break-all;
}
.upgrade-log-line {
  display: block;
}
.upgrade-log-time {
  color: var(--t2);
}
.upgrade-log-text {
  color: var(--t1);
}
.upgrade-log-text--error {
  color: var(--r);
}
.upgrade-log-text--warn {
  color: var(--y);
}
.upgrade-log-text--success {
  color: var(--g);
}
.upgrade-log-text--info {
  color: var(--t1);
}
.upgrade-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--shadow);
  z-index: 10000;
}
.upgrade-overlay-box {
  width: min(440px, 92vw);
  background: var(--surface-2);
  border: 1px solid var(--input-border);
  border-radius: var(--radius, 12px);
  padding: 20px;
  box-shadow: 0 8px 32px var(--overlay);
}
.upgrade-overlay-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}
.upgrade-overlay-title {
  color: var(--t1);
  font-size: var(--env-modal-title-font, 16px);
  font-weight: var(--fw-semibold, 600);
}
.upgrade-overlay-title--warn {
  color: var(--o);
}
.upgrade-overlay-close {
  background: transparent;
  border: none;
  color: var(--t2);
  font-size: var(--env-body-font, 18px);
  cursor: pointer;
  line-height: 1;
}
.upgrade-overlay-message {
  color: var(--t2);
  font-size: var(--env-body-font, 14px);
  line-height: 1.6;
  margin-bottom: 16px;
  white-space: pre-wrap;
}
.upgrade-alert-confirm {
  width: 100%;
}
.upgrade-interrupt-step {
  color: var(--r);
  font-size: var(--env-body-font, 14px);
  font-weight: var(--fw-semibold, 600);
  margin-bottom: 12px;
}
.upgrade-interrupt-reason {
  color: var(--t2);
  font-size: var(--env-body-font, 13px);
  padding: 10px;
  background: var(--surface-2);
  border-radius: var(--radius-sm, 6px);
  max-height: 120px;
  overflow-y: auto;
  margin-bottom: 16px;
  white-space: pre-wrap;
  word-break: break-all;
}
.upgrade-interrupt-hint {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
  margin-bottom: 8px;
}
.upgrade-overlay-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.upgrade-interrupt-btn {
  flex: 1;
}
</style>
