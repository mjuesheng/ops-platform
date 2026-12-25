<script setup lang="ts">
/**
 * 「权限审批记录」弹窗：只读展示当前运行时会话的权限审批明细。
 *
 * 数据来源：GET /api/ai/sessions/:cid/permissions。
 */
import { computed, h, ref, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NDataTable, NModal } from 'naive-ui';
import { getSessionPermissions, type AiPermissionRecord } from '../../api/aiAssistant';

const props = defineProps<{
  show: boolean;
  cid: string | null;
  /** 当前工作区（非预置工作区时接口需带 workspace_agent_id，否则查的是预置工作区的 daemon） */
  workspaceAgentId?: string | number;
}>();

const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>();

const records = ref<AiPermissionRecord[]>([]);
const loading = ref(false);
const errorText = ref('');
const hintText = ref('');

function onShow(value: boolean): void {
  emit('update:show', value);
}

function permTime(ms: number | string | undefined): string {
  const n = Number(ms);
  if (!n) return '';
  return new Date(n).toLocaleString('zh-CN', { hour12: false });
}

function permDecision(decision: string | undefined): string {
  if (decision === 'always' || decision === 'acceptForSession') return '本会话始终允许';
  if (decision === 'once' || decision === 'accept') return '只允许一次';
  if (decision === 'reject') return '拒绝';
  return decision || '';
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

let loadSeq = 0;

async function load(): Promise<void> {
  const cid = props.cid;
  if (!cid) return;
  const seq = ++loadSeq; // 本次请求标识，过期响应直接丢弃
  records.value = [];
  errorText.value = '';
  hintText.value = '';
  loading.value = true;
  try {
    const data = await getSessionPermissions(cid, props.workspaceAgentId);
    if (seq !== loadSeq || cid !== props.cid) return;
    const list = data.permissions || [];
    records.value = list;
    if (list.length) hintText.value = `共 ${list.length} 条；删除会话时会一并删除`;
  } catch (err) {
    if (seq !== loadSeq || cid !== props.cid) return;
    errorText.value = `加载失败：${errText(err)}`;
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(
  [() => props.show, () => props.cid],
  ([show]) => {
    if (show) void load();
    else loadSeq += 1; // 关闭弹窗使在途请求失效
  },
  { immediate: true },
);

const columns = computed<DataTableColumns<AiPermissionRecord>>(() => [
  {
    title: '时间',
    key: 'asked_at',
    width: 170,
    render: (row) => h('span', { class: 'perm-time' }, permTime(row.asked_at)),
  },
  {
    title: '类型',
    key: 'tool',
    width: 110,
    render: (row) => row.tool || '',
  },
  {
    title: '命令 / 请求',
    key: 'command',
    render: (row) => h('code', { class: 'perm-cmd' }, row.command || ''),
  },
  {
    title: '结果',
    key: 'decision',
    width: 190,
    render: (row) => h('span', [
      h('span', { class: 'perm-badge' }, permDecision(row.decision)),
      h('span', { class: 'perm-src' }, row.source === 'manual' ? '人工' : '自动'),
    ]),
  },
]);
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :mask-closable="false"
    style="width: 720px; max-width: calc(100vw - 48px)"
    @update:show="onShow"
  >
    <template #header>
      <div class="ai-retention-title">权限审批记录</div>
    </template>
    <div id="perm-records-body" class="ai-perm-body">
      <div v-if="loading" class="sc-empty">加载中…</div>
      <div v-else-if="errorText" class="sc-empty">{{ errorText }}</div>
      <div v-else-if="!records.length" class="sc-empty">这个会话还没有权限审批记录</div>
      <NDataTable
        v-else
        :columns="columns"
        :data="records"
        :row-key="(row: AiPermissionRecord) => String(row.permission_id || row.asked_at)"
        :bordered="false"
        size="small"
        :max-height="420"
      />
    </div>
    <template #footer>
      <div id="perm-records-hint" class="sub">{{ hintText }}</div>
    </template>
  </NModal>
</template>

<style scoped>
.ai-retention-title {
  font-size: var(--fs-16, 16px);
  font-weight: var(--fw-600, 600);
  color: var(--t);
}
</style>
