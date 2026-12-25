/**
 * 人员管理页（原 Web_UI/pages/detail.js 的人员部分）
 *
 * 迁移原则：**功能一致优先**。原来怎么算、怎么显示，这里一模一样。
 * 已知的原实现瑕疵一律保留并标注，不在迁移中顺手"修好"。
 *
 * 表格用现有 dfx-smart-table（托管真实 SmartTable），筛选/排序/分页/列设置全保留；
 * 详情弹窗拆到 OwnerDetailDialog.vue（独立展示单元，props 明确、好测）。
 */
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import OwnerDetailDialog from './OwnerDetailDialog.vue';
import { PERSONNEL_ENDPOINTS, fetchPersonnelResource } from '../../api/personnel';
import {
  OWNER_COLUMNS,
  OWNER_COLUMNS_DEFAULT,
  calcMaintainerEnvCounts,
  calcOwnerStats,
  calcOwnerSummary,
  type OwnerStats,
  type Suite,
} from './ownerStats';

const props = withDefaults(
  defineProps<{
    /** 外部注入取数函数，便于测试；默认走平台 API */
    fetcher?: (endpoint: string) => Promise<unknown>;
    /** 跳转到测试套页（原 showSuitesForOwner 的行为） */
    onOpenSuites?: (ownerName: string) => void;
  }>(),
  { fetcher: undefined, onOpenSuites: undefined },
);

const suites = ref<Suite[]>([]);
const owners = ref<OwnerStats[]>([]);
const loading = ref(false);
const error = ref('');
const updatedAt = ref('-');

/** 筛选后的行；表格 onFilterChange 回传，汇总卡跟着变（原行为） */
// 用 null 表示「尚未筛选」，空数组表示「筛选后 0 行」
const filteredRows = shallowRef<OwnerStats[] | null>(null);
const summary = computed(() => calcOwnerSummary(filteredRows.value ?? owners.value));

/** 详情弹窗状态 */
const EMPTY_OWNER: OwnerStats = {
  name: '', envCount: 0, suiteCount: 0, runningCount: 0, pendingIssues: 0, completedRounds: 0,
};
const detailOpen = ref(false);
const detailOwner = ref<OwnerStats>({ ...EMPTY_OWNER });
const detailSuites = ref<Suite[]>([]);

const tableEl = ref<HTMLElement | null>(null);

/** 与原实现同口径的转义（原来用全局 escapeHtml） */
function escapeCell(v: unknown): string {
  const fn = (window as unknown as { escapeHtml?: (s: string) => string }).escapeHtml;
  const s = String(v ?? '');
  if (typeof fn === 'function') return fn(s);
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

/** 表格选项：列定义固定给出，data 随取数结果更新 */
function tableOptions(rows: OwnerStats[]): Record<string, unknown> {
  return {
    // 容器 id 沿用原页面的，避免破坏任何依赖它的样式/查询
    containerId: 'detail-owner-table-container',
    columns: OWNER_COLUMNS,
    data: rows,
    pageSize: 20,
    showIndex: false,
    storageKey: 'owner_visible_columns',
    defaultVisibleColumns: OWNER_COLUMNS_DEFAULT,
    renderCell: (row: Record<string, unknown>, col: { key: string }) => {
      if (col.key === 'name') return `<td><strong>${escapeCell(row.name)}</strong></td>`;
      if (col.key === 'actions') {
        // 人名只放进 data-* 属性（HTML 属性上下文转义），不拼进 onclick 的 JS 字符串，
        // 避免 `');alert(1);//` 这类人名在浏览器解码后逃逸成可执行脚本。点击由容器委托处理。
        const owner = escapeCell(row.name);
        return '<td>'
          + `<button type="button" class="action-btn" data-owner="${owner}" data-action="detail">详情</button>`
          + `<button type="button" class="action-btn" data-owner="${owner}" data-action="suites">测试套</button>`
          + '</td>';
      }
      const val = row[col.key];
      return `<td>${escapeCell(val || '-')}</td>`;
    },
    onFilterChange: (next: OwnerStats[]) => {
      filteredRows.value = next;
    },
  };
}

/** 把配置挂到 dfx-smart-table 元素上；refresh=false 仅先让配置就绪（避免接口慢时 SmartTable 8 秒报错） */
function syncTable(rows: OwnerStats[], refresh = true) {
  const el = tableEl.value;
  if (!el) return;
  (el as unknown as { options?: Record<string, unknown> }).options = tableOptions(rows);
  if (refresh) (el as unknown as { dfxRefresh?: () => void }).dfxRefresh?.();
}

async function load() {
  loading.value = true;
  error.value = '';
  const fetchApi = props.fetcher || fetchPersonnelResource;
  try {
    // 只请求用于页面展示的两个接口：测试套列表 + 运维总览维护人环境覆盖度。
    // 总览接口失败不影响测试套列表展示，维护环境列按 0 兜底。
    const [pipelinesResult, overviewResult] = await Promise.allSettled([
      fetchApi(PERSONNEL_ENDPOINTS.pipelines),
      fetchApi(PERSONNEL_ENDPOINTS.overviewStats),
    ]);
    if (pipelinesResult.status === 'rejected') throw pipelinesResult.reason;
    const suitesRes = pipelinesResult.value;
    if (suitesRes == null) throw new Error('测试套列表加载失败');
    const overviewRes = overviewResult.status === 'fulfilled' ? overviewResult.value : null;
    const list = ((suitesRes as { data?: Suite[] } | null)?.data) || [];
    suites.value = list;
    owners.value = calcOwnerStats(list, calcMaintainerEnvCounts(overviewRes));
    filteredRows.value = null;
    updatedAt.value = new Date().toLocaleString('zh-CN');
    await nextTick();
    syncTable(owners.value);
  } catch (e) {
    error.value = `加载失败：${(e as Error).message}`;
  } finally {
    loading.value = false;
  }
}

/** 原 showDetailOwnerDetail：注意用 tester === name 精确匹配（保留原行为） */
function openOwnerDetail(name: string) {
  const owner = owners.value.find((o) => o.name === name);
  if (!owner) return;
  detailOwner.value = owner;
  // 按逗号拆分后精确比对，与聚合口径一致。
  //
  // 原实现是 `s.tester === name` 精确比较，但真实数据的 tester 全是逗号分隔的
  // 多人（线上实测 210/210 条形如 "A,B,C"），精确比较一条都命中不到 ——
  // 表现为表格说"负责 200 个套"、详情列表却是 0 个，页面自相矛盾。
  detailSuites.value = suites.value.filter((s) => {
    if (!s.tester) return false;
    return String(s.tester)
      .split(',')
      .map((t) => t.trim())
      .includes(name);
  });
  detailOpen.value = true;
}

function closeOwnerDetail() {
  detailOpen.value = false;
  detailOwner.value = { ...EMPTY_OWNER };
  detailSuites.value = [];
}

function openSuites(ownerName: string) {
  closeOwnerDetail();
  props.onOpenSuites?.(ownerName);
}

/** 表格单元格按钮的事件委托：读取 data-owner(原始人名) 后走同样的打开逻辑 */
function onTableClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  const btn = target?.closest?.('button.action-btn') as HTMLElement | null;
  if (!btn) return;
  const owner = btn.dataset.owner ?? '';
  if (btn.dataset.action === 'detail') openOwnerDetail(owner);
  else if (btn.dataset.action === 'suites') openSuites(owner);
}

onMounted(async () => {
  // 保留 window 桥接兼容旧调用方（表格按钮走事件委托），卸载时清理
  (window as unknown as { __personnelOpenDetail?: (n: string) => void }).__personnelOpenDetail = openOwnerDetail;
  (window as unknown as { __personnelOpenSuites?: (n: string) => void }).__personnelOpenSuites = openSuites;
  // 先把列定义写上，接口慢/挂起时 SmartTable 不会误报「表格配置未就绪」
  syncTable([], false);
  await load();
});

onBeforeUnmount(() => {
  const w = window as unknown as {
    __personnelOpenDetail?: (n: string) => void;
    __personnelOpenSuites?: (n: string) => void;
  };
  if (w.__personnelOpenDetail === openOwnerDetail) delete w.__personnelOpenDetail;
  if (w.__personnelOpenSuites === openSuites) delete w.__personnelOpenSuites;
});

defineExpose({ load, openOwnerDetail, openSuites });
</script>

<template>
  <div class="personnel-page">
    <div class="personnel-header">
      <div>
        <h1>人员管理</h1>
        <p class="sub">测试人员统计 | 更新时间: <span class="updated-at">{{ updatedAt }}</span></p>
      </div>
      <button type="button" class="btn-refresh" :disabled="loading" @click="load">
        {{ loading ? '加载中…' : '刷新' }}
      </button>
    </div>

    <p v-if="error" class="personnel-error" role="alert">{{ error }}</p>

    <div class="summary-row">
      <div class="summary-item">
        <div class="value">{{ summary.peopleCount }}</div>
        <div class="label">人员总数</div>
      </div>
      <div class="summary-item">
        <div class="value">{{ summary.totalSuites }}</div>
        <div class="label">负责测试套</div>
      </div>
      <div class="summary-item">
        <div class="value running">{{ summary.runningCount }}</div>
        <div class="label">执行中</div>
      </div>
      <div class="summary-item">
        <div class="value">{{ summary.totalRounds }}</div>
        <div class="label">累计进度</div>
      </div>
    </div>

    <div class="owner-table-wrap">
      <!-- 表格容器必须是真实存在的 DOM：SmartTable 靠 getElementById 找它。
           这个 id 与原 detail.js 用的一致，样式和外部查询都不受影响。 -->
      <div id="detail-owner-table-container" @click="onTableClick"></div>
      <dfx-smart-table ref="tableEl"></dfx-smart-table>
    </div>

    <OwnerDetailDialog
      :open="detailOpen"
      :owner="detailOwner"
      :suites="detailSuites"
      @close="closeOwnerDetail"
      @open-suites="openSuites"
    />
  </div>
</template>

<style scoped>
.personnel-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  min-height: 0;
}
.personnel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.personnel-header h1 {
  margin: 0 0 4px;
  font-size: 20px;
  font-weight: 600;
}
.personnel-header .sub {
  margin: 0;
  font-size: 12px;
  color: var(--t2, #6b7280);
}
.updated-at {
  color: var(--t1, #374151);
}
.btn-refresh {
  flex-shrink: 0;
  padding: 6px 16px;
  border: 1px solid var(--bd, #e5e7eb);
  border-radius: 6px;
  background: var(--surface-2, #f9fafb);
  cursor: pointer;
}
.btn-refresh:disabled {
  opacity: 0.6;
  cursor: default;
}
.personnel-error {
  margin: 0;
  padding: 10px 14px;
  border: 1px solid var(--r, #ef4444);
  border-radius: 6px;
  color: var(--r, #ef4444);
  font-size: 13px;
}
/* 全局 base.css 的 .summary-row 带外框和左右 0 的内边距，旧样式是给“一框四分区”用的；
   人员页的四个指标是各自带边框的卡片，这里重置外框，避免卡片与外框重叠。 */
.personnel-page .summary-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.summary-item {
  padding: 12px 16px;
  border: 1px solid var(--bd, #e5e7eb);
  border-radius: 8px;
  background: var(--surface-2, #f9fafb);
}
.summary-item .value {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
}
.summary-item .value.running {
  color: var(--c, #0ea5e9);
}
.summary-item .label {
  margin-top: 4px;
  font-size: 12px;
  color: var(--t2, #6b7280);
}
.owner-table-wrap {
  min-height: 0;
}
/* 人员表格：固定列宽（百分比由 OWNER_COLUMNS 给出）、表头与单元格居中 */
#detail-owner-table-container :deep(.smart-table-scroll table) {
  table-layout: fixed;
  width: 100%;
  min-width: 900px;
}
#detail-owner-table-container :deep(.smart-table-scroll th),
#detail-owner-table-container :deep(.smart-table-scroll td) {
  padding-left: 8px;
  padding-right: 8px;
  text-align: center;
}
#detail-owner-table-container :deep(.smart-table-scroll th .st-column-label),
#detail-owner-table-container :deep(.smart-table-scroll th .st-sort) {
  justify-content: center;
}
#detail-owner-table-container :deep(.smart-table-scroll td .action-btn) {
  margin-right: 0;
}
#detail-owner-table-container :deep(.smart-table-scroll td .action-btn + .action-btn) {
  margin-left: 8px;
}
</style>
