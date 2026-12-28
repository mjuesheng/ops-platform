<script setup lang="ts">
/**
 * 巡检详情页（迁移自旧 Web_UI/pages/inspection-detail.js）。
 * 数据来源：GET /api/ops/inspections/:id、/api/ops/item-types、/api/ops/inspections/:id/items、
 * /api/ops/inspections/:id/pipeline-failures、/api/gitlab/config；
 * 操作：确认巡检、查看日志/流水线、巡检项详情弹窗（core 文件 / 横幅告警 / 脚本输出）、
 * 提交 core 文件/横幅告警 Issue（走统一 Issue 草稿弹窗）。
 * 页面无 props/emits，入口经 window 事件 inspection-detail-activate/deactivate 与 defineExpose。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NButton, NModal } from 'naive-ui';
import { ArrowLeft, RefreshCw } from 'lucide-vue-next';
import {
  getInspection,
  getInspectionPipelineFailures,
  getGitlabConfig,
} from '../../api/pipeline';
import {
  confirmInspection,
  getInspectionItems,
  getInspectionItemTypes,
  type InspectionConfirmInfo,
  type InspectionItemRow,
  type InspectionItemType,
} from '../../api/ops';
import { openIssueDraft } from '../issues/issueDraft';
import {
  buildBannerIssueDescription,
  buildBannerIssueTitle,
  buildCollectLogViews,
  buildCoreIssueDescription,
  buildCoreIssueTitle,
  buildInspectionCategories,
  buildInspectionHeaderView,
  buildInspectionIssueDraft,
  buildItemActionView,
  buildItemDetailView,
  buildItemResultView,
  errorText,
  getInspectionDetailWindow,
  inspectionItemStatusView,
  inspectionProgress,
  patchPipelineFailureCount,
  showInspectionDetailToast,
  type InspectionCategory,
  type InspectionItemActionView,
  type InspectionItemEntry,
  type ItemDetailView,
} from './inspectionDetailModel';

const active = ref(false);
const inspectionId = ref('');
const missingId = ref(false);
const info = shallowRef<InspectionConfirmInfo | null>(null);
const infoLoaded = ref(false);

const categories = shallowRef<InspectionCategory[]>([]);
const itemsState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const itemsError = ref('');
const progressText = ref('-');

const detailOpen = ref(false);
const detailView = shallowRef<ItemDetailView | null>(null);
const detailEntry = shallowRef<InspectionItemEntry | null>(null);
const detailBanners = shallowRef<ReturnType<typeof buildItemDetailView>['banners']>([]);

const confirmBusy = ref(false);

let infoSeq = 0;
let itemsSeq = 0;
let pipelineSeq = 0;
let pipelineCount: number | null = null;

const headerView = computed(() => buildInspectionHeaderView(info.value));
const collectLogs = computed(() => buildCollectLogViews(info.value?.collect_logs));

function cardStatus(entry: InspectionItemEntry): { text: string; tone: string } {
  const view = inspectionItemStatusView(entry.status || 'pending');
  return { text: view.text, tone: view.tone };
}

function resultViewOf(entry: InspectionItemEntry): ReturnType<typeof buildItemResultView> {
  return buildItemResultView(entry, info.value);
}

function actionViewOf(entry: InspectionItemEntry): InspectionItemActionView | null {
  return buildItemActionView(entry);
}

async function loadInfo(): Promise<void> {
  const seq = ++infoSeq;
  try {
    const data = (await getInspection(inspectionId.value)) as InspectionConfirmInfo;
    if (seq !== infoSeq || !active.value) return;
    info.value = data;
    infoLoaded.value = true;
  } catch (error) {
    if (seq !== infoSeq || !active.value) return;
    showInspectionDetailToast(`加载巡检信息失败: ${errorText(error)}`, 'error');
  }
}

async function loadPipelineFailureCount(): Promise<void> {
  const seq = ++pipelineSeq;
  try {
    const result = await getInspectionPipelineFailures(inspectionId.value);
    if (seq !== pipelineSeq || !active.value) return;
    pipelineCount = Number(result.total) || 0;
    categories.value = patchPipelineFailureCount(categories.value, pipelineCount);
  } catch {
    pipelineCount = null;
  }
}

async function loadItems(): Promise<void> {
  const seq = ++itemsSeq;
  itemsState.value = 'loading';
  itemsError.value = '';
  try {
    const [typesRes, itemsRes] = await Promise.all([
      getInspectionItemTypes(),
      getInspectionItems(inspectionId.value),
    ]);
    if (seq !== itemsSeq || !active.value) return;
    const types: InspectionItemType[] = typesRes?.data || [];
    const rows: InspectionItemRow[] = itemsRes?.data || [];
    let groups = buildInspectionCategories(types, rows, info.value);
    if (pipelineCount !== null) groups = patchPipelineFailureCount(groups, pipelineCount);
    categories.value = groups;
    progressText.value = inspectionProgress(rows).text;
    itemsState.value = 'ready';
  } catch (error) {
    if (seq !== itemsSeq || !active.value) return;
    itemsError.value = errorText(error);
    itemsState.value = 'error';
  }
}

async function confirm(): Promise<void> {
  if (!info.value || headerView.value.confirmDisabled || confirmBusy.value) return;
  const win = getInspectionDetailWindow();
  const ok = win.confirm ? win.confirm('确认此巡检记录的问题已处理？') : true;
  if (!ok) return;
  const username =
    document.getElementById('current-user-name')?.textContent ||
    document.querySelector('.user-name')?.textContent ||
    'admin';
  confirmBusy.value = true;
  try {
    const result = await confirmInspection(inspectionId.value, username.trim() || 'admin');
    if (result.success) {
      showInspectionDetailToast('确认成功', 'success');
      await loadInfo();
    } else {
      showInspectionDetailToast(`确认失败: ${result.error || '未知错误'}`, 'error');
    }
  } catch (error) {
    showInspectionDetailToast(`确认失败: ${errorText(error)}`, 'error');
  } finally {
    confirmBusy.value = false;
  }
}

function back(): void {
  getInspectionDetailWindow().switchPage?.('ops');
}

async function refresh(): Promise<void> {
  if (!inspectionId.value) return;
  await loadInfo();
  if (!active.value) return;
  await loadItems();
}

function onAction(entry: InspectionItemEntry, action: InspectionItemActionView): void {
  const win = getInspectionDetailWindow();
  if (action.kind === 'pipeline') {
    win.switchPage?.('pipeline-inspection', { id: inspectionId.value });
    return;
  }
  if (action.kind === 'log') {
    const params: Record<string, string> = { id: inspectionId.value, item: entry.code };
    if (action.logType) params.log_type = action.logType;
    win.switchPage?.('log-detail', params);
    return;
  }
  if (action.kind === 'detail') {
    openDetail(entry);
    return;
  }
  showInspectionDetailToast(`巡检项 ${entry.code} 执行功能开发中...`, 'info');
}

function openDetail(entry: InspectionItemEntry): void {
  const view = buildItemDetailView(entry);
  detailEntry.value = entry;
  detailView.value = view;
  detailBanners.value = view.banners;
  detailOpen.value = true;
}

function closeDetail(): void {
  detailOpen.value = false;
  detailEntry.value = null;
  detailView.value = null;
  detailBanners.value = [];
}

function currentIssueContext(): { envIp: string; envType: string } {
  const data = (info.value || {}) as Record<string, unknown>;
  return {
    envIp: data.env_ip ? String(data.env_ip) : '',
    envType: data.env_type ? String(data.env_type) : 'hci',
  };
}

async function openInspectionIssue(
  sourceType: 'core_file' | 'banner_alert',
  title: string,
  description: string,
): Promise<void> {
  closeDetail();
  const win = getInspectionDetailWindow();
  const open = typeof win.openIssueDraft === 'function' ? win.openIssueDraft : openIssueDraft;
  try {
    const config = await getGitlabConfig();
    open(buildInspectionIssueDraft(sourceType, title, description, config));
  } catch (error) {
    if (active.value) showInspectionDetailToast(`获取GitLab配置失败: ${errorText(error)}`, 'error');
  }
}

function submitCoreIssue(coreIndex: number): void {
  const view = detailView.value;
  const file = view?.coreFiles[coreIndex];
  if (!file) return;
  const ctx = currentIssueContext();
  void openInspectionIssue(
    'core_file',
    buildCoreIssueTitle(ctx, file.name),
    buildCoreIssueDescription(ctx, file),
  );
}

function submitBannerIssue(bannerIndex: number): void {
  const view = detailView.value;
  const banner = view?.banners[bannerIndex];
  if (!banner) {
    showInspectionDetailToast('未找到横幅告警数据', 'error');
    return;
  }
  const ctx = currentIssueContext();
  void openInspectionIssue(
    'banner_alert',
    buildBannerIssueTitle(ctx, banner),
    buildBannerIssueDescription(ctx, banner),
  );
}

function resetState(): void {
  infoSeq += 1;
  itemsSeq += 1;
  pipelineSeq += 1;
  pipelineCount = null;
  inspectionId.value = '';
  missingId.value = false;
  info.value = null;
  infoLoaded.value = false;
  categories.value = [];
  itemsState.value = 'idle';
  itemsError.value = '';
  progressText.value = '-';
  confirmBusy.value = false;
  closeDetail();
}

function activate(): void {
  active.value = true;
  resetState();
  const params = getInspectionDetailWindow().getPageParams?.('inspection-detail') || {};
  const id = params.id || '';
  if (!id) {
    missingId.value = true;
    itemsState.value = 'ready';
    return;
  }
  inspectionId.value = id;
  void loadInfo().then(() => {
    if (!active.value || missingId.value) return;
    void loadItems();
    void loadPipelineFailureCount();
  });
}

function deactivate(): void {
  active.value = false;
  resetState();
}

function onActivateEvent(): void {
  activate();
}

function onDeactivateEvent(): void {
  deactivate();
}

onMounted(() => {
  window.addEventListener('inspection-detail-activate', onActivateEvent);
  window.addEventListener('inspection-detail-deactivate', onDeactivateEvent);
  const el = document.getElementById('page-inspection-detail');
  if (el && !el.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('inspection-detail-activate', onActivateEvent);
  window.removeEventListener('inspection-detail-deactivate', onDeactivateEvent);
  active.value = false;
  resetState();
});

defineExpose({ activate, deactivate, refresh });
</script>

<template>
  <article class="inspection-detail-page">
    <div class="header insp-header">
      <div>
        <h1>巡检详情</h1>
        <p class="sub">
          巡检ID: <span id="insp-detail-id">{{ headerView.id }}</span> | 环境:
          <span id="insp-detail-env-ip">{{ headerView.envText }}</span>
        </p>
      </div>
      <div class="insp-actions">
        <NButton size="small" @click="back">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回运维页面
        </NButton>
        <NButton size="small" @click="refresh">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
        <button
          v-if="infoLoaded"
          id="insp-confirm-btn"
          type="button"
          class="insp-confirm-btn"
          :class="`insp-tone-${headerView.confirmTone}`"
          :disabled="headerView.confirmDisabled || confirmBusy"
          @click="confirm"
        >
          {{ headerView.confirmText }}
        </button>
      </div>
    </div>

    <div class="control-panel insp-overview">
      <div class="insp-overview-grid">
        <div class="insp-overview-cell">
          <div id="insp-detail-status" class="insp-overview-value" :class="`insp-tone-text-${headerView.statusTone}`">
            {{ headerView.statusText }}
          </div>
          <div class="insp-overview-label">巡检状态</div>
        </div>
        <div class="insp-overview-cell">
          <div id="insp-detail-type" class="insp-overview-value insp-overview-value-plain">{{ headerView.envType }}</div>
          <div class="insp-overview-label">环境类型</div>
        </div>
        <div class="insp-overview-cell">
          <div id="insp-detail-time" class="insp-overview-value insp-overview-value-plain">{{ headerView.timeText }}</div>
          <div class="insp-overview-label">巡检时间</div>
        </div>
        <div class="insp-overview-cell">
          <div id="insp-detail-progress" class="insp-overview-value insp-overview-value-plain">{{ progressText }}</div>
          <div class="insp-overview-label">巡检进度</div>
        </div>
      </div>
      <div v-if="headerView.failureReason" id="insp-detail-error-row" class="insp-error-row">
        <div class="insp-error-label">失败原因</div>
        <div id="insp-detail-error" class="insp-error-text">{{ headerView.failureReason }}</div>
      </div>
    </div>

    <div class="control-panel insp-collect-panel">
      <h3 class="insp-panel-title">日志采集状态</h3>
      <div v-if="!infoLoaded" class="loading">加载中...</div>
      <div v-else-if="collectLogs.length === 0" class="insp-collect-empty">巡检范围内无采集记录</div>
      <div v-else id="insp-detail-collect-logs" class="insp-collect-list">
        <div v-for="log in collectLogs" :key="log.key" class="insp-collect-item">
          <span class="insp-collect-range">📅 采集范围: {{ log.dateRange }}</span>
          <span class="insp-status-pill" :class="`insp-tone-${log.tone}`">{{ log.statusText }}</span>
          <a
            v-if="log.downloadLink"
            :href="log.downloadLink"
            target="_blank"
            rel="noopener noreferrer"
            class="insp-collect-link"
          >
            📥 下载链接
          </a>
          <span
            v-if="log.errorText"
            class="insp-collect-error"
            :title="log.errorTitle"
          >
            {{ log.errorText }}
          </span>
        </div>
      </div>
    </div>

    <div id="insp-detail-items-container">
      <div v-if="missingId" class="empty">缺少巡检ID参数</div>
      <div v-else-if="itemsState === 'loading' || itemsState === 'idle'" class="loading">加载中...</div>
      <div v-else-if="itemsState === 'error'" class="empty">加载失败: {{ itemsError }}</div>
      <div v-else-if="categories.length === 0" class="empty">暂无巡检项执行记录</div>
      <template v-else>
        <div
          v-for="category in categories"
          :key="category.key"
          class="control-panel insp-category-panel"
        >
          <h3 class="insp-panel-title">{{ category.icon }} {{ category.name }}</h3>
          <div class="insp-card-grid">
            <div
              v-for="entry in category.items"
              :key="entry.code"
              class="insp-item-card"
              :data-pipeline-check-card="entry.isPipelineCheck ? '' : undefined"
            >
              <div class="insp-item-head">
                <div class="insp-item-title-wrap">
                  <span class="insp-item-icon">{{ entry.icon || '📋' }}</span>
                  <div>
                    <div class="insp-item-name">{{ entry.name }}</div>
                    <div class="insp-item-desc">{{ entry.description || '' }}</div>
                  </div>
                </div>
                <span class="insp-status-pill" :class="`insp-tone-${cardStatus(entry).tone}`">
                  {{ cardStatus(entry).text }}
                </span>
              </div>
              <div class="insp-item-body">
                <div class="insp-item-result">
                  <template v-if="resultViewOf(entry).kind === 'parts'">
                    <div
                      class="insp-result-row"
                      :data-pipeline-fail-info="entry.isPipelineCheck ? '' : undefined"
                    >
                      <div
                        v-for="(part, idx) in resultViewOf(entry).parts"
                        :key="`${part.label}-${idx}`"
                        class="insp-result-part"
                      >
                        <span v-if="part.label" class="insp-result-label">{{ part.label }}</span>
                        <span
                          class="insp-result-value"
                          :class="`insp-tone-text-${part.tone}`"
                          :data-pipeline-fail-count="entry.isPipelineCheck && resultViewOf(entry).kind === 'parts' ? part.value : undefined"
                        >
                          {{ part.value }}
                        </span>
                      </div>
                    </div>
                  </template>
                  <div
                    v-else-if="resultViewOf(entry).kind === 'text'"
                    class="insp-result-text"
                  >
                    {{ resultViewOf(entry).text }}
                  </div>
                  <div v-else class="insp-result-text">-</div>
                </div>
                <NButton
                  v-if="actionViewOf(entry)"
                  size="tiny"
                  :type="actionViewOf(entry)!.primary ? 'primary' : 'default'"
                  @click="onAction(entry, actionViewOf(entry)!)"
                >
                  {{ actionViewOf(entry)!.label }}
                </NButton>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <NModal
      :show="detailOpen"
      preset="card"
      :title="detailView ? detailView.title : '巡检项详情'"
      class="insp-detail-modal"
      style="width: 760px; max-width: 92vw"
      :bordered="false"
      @update:show="(value: boolean) => { if (!value) closeDetail(); }"
    >
      <div v-if="detailView" class="insp-modal-body">
        <div class="insp-modal-base">
          <div class="insp-modal-cell">
            <div class="insp-modal-label">状态</div>
            <span class="insp-status-pill" :class="`insp-tone-${detailView.statusTone}`">
              {{ detailView.statusText }}
            </span>
          </div>
          <div class="insp-modal-cell">
            <div class="insp-modal-label">发现数量</div>
            <div class="insp-modal-count" :class="`insp-tone-text-${detailView.countTone}`">
              {{ detailView.countText }}
            </div>
          </div>
          <div class="insp-modal-cell">
            <div class="insp-modal-label">执行时间</div>
            <div class="insp-modal-time">{{ detailView.startTimeText }}</div>
          </div>
        </div>

        <div v-if="detailView.summaryText" class="insp-modal-section">
          <div class="insp-modal-section-label">结果摘要</div>
          <div class="insp-modal-summary">{{ detailView.summaryText }}</div>
        </div>

        <div v-if="detailView.errorText" class="insp-modal-section">
          <div class="insp-modal-section-label insp-tone-text-fail">错误信息</div>
          <div class="insp-modal-error">{{ detailView.errorText }}</div>
        </div>

        <template v-if="detailView.kind === 'script'">
          <div class="insp-modal-section">
            <div class="insp-modal-section-label">脚本信息</div>
            <div class="insp-modal-code-block">
              <div class="insp-modal-code-line">
                <span class="insp-modal-label">脚本路径:</span>
                <code class="insp-script-path">{{ detailView.scriptPath }}</code>
              </div>
              <div>
                <span class="insp-modal-label">脚本参数:</span>
                <code class="insp-script-params">{{ detailView.scriptParams }}</code>
              </div>
            </div>
          </div>
          <div v-if="detailView.hasScriptOutput" class="insp-modal-section">
            <div class="insp-modal-section-label">脚本输出</div>
            <div class="insp-modal-output">
              <pre class="insp-code-pre">{{ detailView.scriptOutput }}</pre>
            </div>
          </div>
        </template>

        <template v-if="detailView.kind === 'core_file'">
          <div v-if="detailView.coreFiles.length" class="insp-modal-section">
            <div class="insp-modal-list-title">Core文件列表</div>
            <div class="insp-modal-list">
              <div
                v-for="(file, idx) in detailView.coreFiles"
                :key="file.key"
                class="insp-modal-list-item"
              >
                <div class="insp-modal-list-main">
                  <div class="insp-modal-list-head">
                    <span class="insp-modal-item-name">{{ file.name }}</span>
                    <span class="insp-mini-pill" :class="`insp-tone-${file.statusTone}`">{{ file.statusText }}</span>
                  </div>
                  <div class="insp-modal-meta">
                    <span>节点: {{ file.hostname }}</span>
                    <span>大小: {{ file.sizeText }}</span>
                    <span>时间: {{ file.timeText }}</span>
                  </div>
                </div>
                <NButton size="tiny" @click="submitCoreIssue(idx)">提交问题</NButton>
              </div>
            </div>
          </div>
          <div v-else class="insp-modal-empty">无core文件</div>
        </template>

        <template v-if="detailView.kind === 'banner_alert'">
          <template v-if="detailView.banners.length">
            <div v-if="detailView.bannerStats" class="insp-banner-stats">
              <div class="insp-modal-cell">
                <div class="insp-modal-label">总数</div>
                <div class="insp-banner-count insp-tone-text-warn">{{ detailView.bannerStats.total }}</div>
              </div>
              <div class="insp-modal-cell">
                <div class="insp-modal-label">忽略</div>
                <div class="insp-banner-count insp-tone-text-neutral">{{ detailView.bannerStats.ignored }}</div>
              </div>
              <div class="insp-modal-cell">
                <div class="insp-modal-label">有效</div>
                <div class="insp-banner-count" :class="`insp-tone-text-${detailView.bannerStats.activeTone}`">
                  {{ detailView.bannerStats.active }}
                </div>
              </div>
            </div>
            <div class="insp-modal-list-title">横幅告警列表</div>
            <div class="insp-modal-list">
              <div v-for="(banner, idx) in detailBanners" :key="banner.key" class="insp-modal-list-item">
                <div class="insp-modal-list-main">
                  <div class="insp-modal-list-head">
                    <span class="insp-modal-item-name">{{ banner.headerText }}</span>
                    <span class="insp-mini-pill" :class="`insp-tone-${banner.statusTone}`">{{ banner.statusText }}</span>
                  </div>
                  <div class="insp-modal-meta">
                    <span>类型: {{ banner.title || '-' }}</span>
                    <span>名称: {{ banner.name || '-' }}</span>
                  </div>
                </div>
                <NButton v-if="banner.canSubmit" size="tiny" @click="submitBannerIssue(idx)">提交问题</NButton>
              </div>
            </div>
          </template>
          <div v-else class="insp-modal-empty">无横幅告警</div>
        </template>

        <div v-if="detailView.staticInfo" class="insp-modal-section">
          <div class="insp-modal-section-label">{{ detailView.staticInfo.label }}</div>
          <div class="insp-modal-summary">
            <p class="insp-static-line">{{ detailView.staticInfo.lines[0] }}</p>
            <p class="insp-static-line insp-static-line-muted">{{ detailView.staticInfo.lines[1] }}</p>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="insp-modal-footer">
          <NButton size="small" @click="closeDetail">关闭</NButton>
        </div>
      </template>
    </NModal>
  </article>
</template>

<style scoped>
.inspection-detail-page {
  --insp-fs-11: 11px;
  --insp-fs-12: 12px;
  --insp-fs-13: 13px;
  --insp-fs-14: 14px;
  --insp-fs-16: 16px;
  --insp-fs-20: 20px;
  --insp-fs-24: 24px;
  --insp-fw-600: 600;
  --insp-fw-700: 700;
  --insp-radius-4: 4px;
  --insp-radius-6: 6px;
  --insp-radius-8: 8px;
  --insp-radius-12: 12px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  overflow: auto;
}

.insp-header {
  align-items: center;
  gap: 12px;
}

.insp-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.insp-confirm-btn {
  padding: 8px 14px;
  border-radius: var(--insp-radius-6);
  font-size: var(--insp-fs-13);
  font-weight: var(--insp-fw-600);
  cursor: pointer;
  border: 1px solid var(--bd);
  background: var(--surface-2);
  color: var(--t);
}

.insp-confirm-btn:disabled {
  cursor: not-allowed;
  opacity: 0.85;
}

.insp-tone-ok {
  color: var(--g);
  background: color-mix(in srgb, var(--g) 15%, transparent);
}

.insp-tone-fail {
  color: var(--r);
  background: color-mix(in srgb, var(--r) 15%, transparent);
}

.insp-tone-warn {
  color: var(--y);
  background: color-mix(in srgb, var(--y) 15%, transparent);
}

.insp-tone-info {
  color: var(--c);
  background: color-mix(in srgb, var(--c) 15%, transparent);
}

.insp-tone-muted {
  color: var(--t2);
  background: color-mix(in srgb, var(--t2) 15%, transparent);
}

.insp-tone-neutral {
  color: var(--t);
  background: transparent;
}

.insp-tone-text-ok {
  color: var(--g);
}

.insp-tone-text-fail {
  color: var(--r);
}

.insp-tone-text-warn {
  color: var(--y);
}

.insp-tone-text-info {
  color: var(--c);
}

.insp-tone-text-muted {
  color: var(--t2);
}

.insp-tone-text-neutral {
  color: var(--t);
}

.insp-status-pill {
  display: inline-block;
  padding: 6px 12px;
  border-radius: var(--insp-radius-8);
  font-size: var(--insp-fs-12);
  line-height: 1.2;
  white-space: nowrap;
}

.insp-overview,
.insp-collect-panel {
  padding: 20px;
  margin-bottom: 16px;
}

.insp-overview-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
}

.insp-overview-cell {
  text-align: center;
}

.insp-overview-value {
  font-size: var(--insp-fs-24);
  font-weight: var(--insp-fw-700);
}

.insp-overview-value-plain {
  color: var(--t);
}

.insp-overview-label {
  font-size: var(--insp-fs-12);
  color: var(--t2);
  margin-top: 4px;
}

.insp-error-row {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--bd);
}

.insp-error-label {
  font-size: var(--insp-fs-12);
  color: var(--t2);
  margin-bottom: 6px;
}

.insp-error-text {
  font-size: var(--insp-fs-13);
  color: var(--r);
  line-height: 1.6;
  white-space: pre-wrap;
}

.insp-panel-title {
  margin-bottom: 16px;
  color: var(--c);
  font-size: var(--insp-fs-16);
}

.insp-collect-empty {
  color: var(--t2);
  font-size: var(--insp-fs-13);
}

.insp-collect-list {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.insp-collect-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  background: var(--surface-2);
  border-radius: var(--insp-radius-8);
  border: 1px solid var(--bd);
}

.insp-collect-range {
  font-size: var(--insp-fs-14);
  color: var(--t);
}

.insp-collect-item .insp-status-pill {
  padding: 4px 8px;
  border-radius: var(--insp-radius-6);
  font-size: var(--insp-fs-11);
}

.insp-collect-link {
  color: var(--c);
  font-size: var(--insp-fs-12);
  text-decoration: none;
  margin-left: 8px;
}

.insp-collect-error {
  color: var(--t2);
  font-size: var(--insp-fs-11);
  margin-left: 8px;
}

.insp-category-panel {
  padding: 20px;
  margin-bottom: 16px;
}

.insp-card-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
}

.insp-item-card {
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--insp-radius-12);
  padding: 20px;
}

.insp-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  gap: 12px;
}

.insp-item-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.insp-item-icon {
  font-size: var(--insp-fs-24);
}

.insp-item-name {
  font-weight: var(--insp-fw-600);
  color: var(--c);
  font-size: var(--insp-fs-16);
}

.insp-item-desc {
  font-size: var(--insp-fs-12);
  color: var(--t2);
  margin-top: 2px;
}

.insp-item-body {
  border-top: 1px solid var(--bd);
  padding-top: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.insp-item-result {
  flex: 1;
  min-width: 200px;
}

.insp-result-row {
  display: flex;
  gap: 16px;
  font-size: var(--insp-fs-12);
  flex-wrap: wrap;
}

.insp-result-label {
  color: var(--t2);
}

.insp-result-value {
  font-weight: var(--insp-fw-600);
}

.insp-result-text {
  color: var(--t2);
  font-size: var(--insp-fs-12);
}

.insp-modal-body {
  font-size: var(--insp-fs-13);
}

.insp-modal-base {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}

.insp-modal-cell {
  flex: 1;
  min-width: 120px;
}

.insp-modal-label {
  font-size: var(--insp-fs-12);
  color: var(--t2);
  margin-bottom: 4px;
}

.insp-modal-count {
  font-size: var(--insp-fs-20);
  font-weight: var(--insp-fw-600);
}

.insp-modal-time {
  font-size: var(--insp-fs-14);
  color: var(--t);
}

.insp-modal-section {
  margin-bottom: 20px;
}

.insp-modal-section-label {
  font-size: var(--insp-fs-12);
  color: var(--t2);
  margin-bottom: 8px;
}

.insp-modal-summary {
  background: var(--surface-2);
  padding: 12px;
  border-radius: var(--insp-radius-8);
  font-size: var(--insp-fs-13);
  color: var(--t);
  white-space: pre-wrap;
  word-break: break-word;
}

.insp-modal-error {
  background: color-mix(in srgb, var(--r) 10%, transparent);
  padding: 12px;
  border-radius: var(--insp-radius-8);
  font-size: var(--insp-fs-13);
  color: var(--r);
  white-space: pre-wrap;
  word-break: break-word;
}

.insp-modal-code-block {
  background: var(--surface-2);
  padding: 12px;
  border-radius: var(--insp-radius-8);
  font-size: var(--insp-fs-13);
}

.insp-modal-code-line {
  margin-bottom: 8px;
}

.insp-script-path {
  color: var(--c);
  font-family: monospace;
  font-size: var(--insp-fs-13);
}

.insp-script-params {
  color: var(--t);
  font-family: monospace;
  font-size: var(--insp-fs-13);
}

.insp-modal-output {
  background: var(--surface-3);
  padding: 12px;
  border-radius: var(--insp-radius-8);
  font-family: monospace;
  font-size: var(--insp-fs-13);
  max-height: 300px;
  overflow: auto;
}

.insp-code-pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
}

.insp-modal-list-title {
  font-size: var(--insp-fs-14);
  color: var(--t);
  margin-bottom: 12px;
  font-weight: var(--insp-fw-600);
}

.insp-modal-list {
  background: var(--surface-2);
  border-radius: var(--insp-radius-8);
  overflow: hidden;
  border: 1px solid var(--bd);
}

.insp-modal-list-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--bd);
  gap: 16px;
}

.insp-modal-list-item:last-child {
  border-bottom: none;
}

.insp-modal-list-main {
  flex: 1;
  min-width: 0;
}

.insp-modal-list-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}

.insp-modal-item-name {
  font-size: var(--insp-fs-13);
  color: var(--t);
  font-family: monospace;
  word-break: break-all;
}

.insp-mini-pill {
  padding: 2px 8px;
  border-radius: var(--insp-radius-4);
  font-size: var(--insp-fs-11);
  white-space: nowrap;
}

.insp-modal-meta {
  display: flex;
  gap: 24px;
  font-size: var(--insp-fs-12);
  color: var(--t2);
  flex-wrap: wrap;
}

.insp-modal-empty {
  color: var(--t2);
  padding: 20px;
  text-align: center;
}

.insp-banner-stats {
  display: flex;
  gap: 16px;
  margin-bottom: 16px;
}

.insp-banner-count {
  font-size: var(--insp-fs-20);
  font-weight: var(--insp-fw-600);
}

.insp-static-line {
  margin: 0 0 8px 0;
}

.insp-static-line-muted {
  margin: 0;
  color: var(--t2);
}

.insp-modal-footer {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 1200px) {
  .insp-card-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 760px) {
  .insp-card-grid,
  .insp-overview-grid {
    grid-template-columns: 1fr;
  }
}
</style>
