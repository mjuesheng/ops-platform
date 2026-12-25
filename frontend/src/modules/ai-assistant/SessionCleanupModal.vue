<script setup lang="ts">
/**
 * 「会话清理设置」弹窗：按工作区配置会话保留天数 + 残留会话检查/清理。
 *
 * 数据来源：/api/ai/sessions/cleanup-status（平台清理开关与上次运行，只读）、
 * /api/ai/sessions/workspace-retention（保存）、/api/ai/sessions/residual[/clean]（残留）。
 */
import { computed, h, ref, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NButton, NDataTable, NModal } from 'naive-ui';
import {
  cleanResidualSessions,
  getCleanupStatus,
  getResidualSessions,
  saveWorkspaceRetention,
  type AiResidualItem,
  type AiWorkspace,
} from '../../api/aiAssistant';

const props = defineProps<{ show: boolean; workspaces: AiWorkspace[] }>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'saved', updates: Record<string, number>): void;
  (e: 'sessions-changed'): void;
}>();

const dayValues = ref<Record<string, string>>({});
const saving = ref(false);

const cleanupStatus = ref<{ dotOn: boolean; text: string; lock: boolean; title: string }>({
  dotOn: false,
  text: '平台配置读取中…',
  lock: false,
  title: '',
});

const residualItems = ref<AiResidualItem[]>([]);
const residualStatus = ref<{ visible: boolean; text: string; cls: string; title: string }>({
  visible: false, text: '', cls: 'ai-residual-status', title: '',
});
const residualEmpty = ref<{ visible: boolean; text: string }>({ visible: true, text: '还没有检查。' });
const checking = ref(false);
const cleaning = ref(false);
let checkSeq = 0;
let statusSeq = 0;

const userName = computed(() => props.workspaces[0]?.employee_name || '');

function onShow(value: boolean): void {
  emit('update:show', value);
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resetDays(): void {
  const next: Record<string, string> = {};
  for (const w of props.workspaces) {
    next[String(w.workspace_agent_id)] = String(Number(w.session_retention_days ?? 7));
  }
  dayValues.value = next;
}

async function loadCleanupStatus(): Promise<void> {
  const seq = ++statusSeq;
  cleanupStatus.value = { dotOn: false, text: '平台配置读取中…', lock: false, title: '' };
  try {
    const data = await getCleanupStatus();
    if (seq !== statusSeq) return; // 过期响应丢弃
    const c = data.data || {};
    const intervalMs = Number(c.interval_ms || 0);
    const freq = intervalMs % 60000 === 0
      ? `每 ${Math.round(intervalMs / 60000)} 分钟一轮`
      : `每 ${Math.round(intervalMs / 1000)} 秒一轮`;
    const last = c.last_run || {};
    const parts = ['平台配置'];
    let title = '由部署配置控制，页面上不能修改';
    if (c.enabled) {
      parts.push('自动清理已开启', freq.replace('一轮', ''));
      if (last.started_at) {
        parts.push(`上次删除 ${Number(last.deleted) || 0} 条`);
        title += `；上次运行：${new Date(last.started_at).toLocaleString('zh-CN')}`;
      }
    } else {
      parts.push('自动清理已关闭');
    }
    cleanupStatus.value = { dotOn: !!c.enabled, text: parts.join(' · '), lock: true, title };
  } catch (err) {
    if (seq !== statusSeq) return;
    cleanupStatus.value = { dotOn: false, text: `平台配置读取失败：${errText(err)}`, lock: false, title: '' };
  }
}

function resetResidual(): void {
  checkSeq += 1; // 使在途检查失效
  residualItems.value = [];
  residualStatus.value = { visible: false, text: '', cls: 'ai-residual-status', title: '' };
  residualEmpty.value = { visible: true, text: '还没有检查。' };
  checking.value = false;
  cleaning.value = false;
}

function formatResidualTime(value: number | string | undefined): string {
  if (!value) return '-';
  return new Date(Number(value)).toLocaleString('zh-CN');
}

async function checkResidual(): Promise<void> {
  const seq = ++checkSeq;
  residualItems.value = [];
  residualStatus.value = { visible: false, text: '', cls: 'ai-residual-status', title: '' };
  residualEmpty.value = { visible: true, text: '正在检查执行机…' };
  checking.value = true;
  try {
    const data = await getResidualSessions();
    if (seq !== checkSeq) return; // 弹窗已重开/重新检查，丢弃旧响应
    const items = data.data?.residual || [];
    const errors = data.data?.errors || [];
    if (items.length) {
      residualItems.value = items;
      residualStatus.value = {
        visible: true,
        text: errors.length ? `${items.length} 条 · ${errors.length} 台失败` : `${items.length} 条`,
        cls: 'ai-residual-status is-warn',
        title: errors.length ? String(errors[0].message || '') : '',
      };
      residualEmpty.value = { visible: false, text: '' };
    } else if (errors.length) {
      residualStatus.value = {
        visible: true, text: '部分失败', cls: 'ai-residual-status is-error', title: '',
      };
      residualEmpty.value = { visible: true, text: String(errors[0].message || '') };
    } else {
      residualStatus.value = {
        visible: true, text: '正常', cls: 'ai-residual-status is-ok', title: '',
      };
      residualEmpty.value = { visible: true, text: '未发现残留会话' };
    }
  } catch (err) {
    if (seq !== checkSeq) return;
    residualStatus.value = {
      visible: true, text: '检查失败', cls: 'ai-residual-status is-error', title: '',
    };
    residualEmpty.value = { visible: true, text: errText(err) };
  } finally {
    if (seq === checkSeq) checking.value = false;
  }
}

async function cleanResidual(): Promise<void> {
  const items = residualItems.value;
  if (!items.length) return;
  if (!window.confirm(`将把 ${items.length} 条残留记录从会话列表移除（执行机上的绑定标记为已释放，不会删除其他会话）。继续？`)) {
    return;
  }
  cleaning.value = true;
  try {
    const data = await cleanResidualSessions(items.map((it) => String(it.session_id || '')));
    const released = data.data?.released || [];
    const errors = data.data?.errors || [];
    if (errors.length) {
      window.showToast?.(`已清理 ${released.length} 条残留会话\n${errors.length} 台执行机失败：${errors[0].message || ''}`, 'error');
    } else {
      window.showToast?.(`已清理 ${released.length} 条残留会话`, 'success');
    }
    residualItems.value = [];
    emit('sessions-changed');
    await checkResidual();
  } catch (err) {
    window.showToast?.(`清理失败：${errText(err)}`, 'error');
  } finally {
    cleaning.value = false;
  }
}

async function save(): Promise<void> {
  const items: Array<{ id: string; days: number }> = [];
  for (const w of props.workspaces) {
    const id = String(w.workspace_agent_id);
    const raw = dayValues.value[id] ?? '';
    const days = Number(raw);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      window.showToast?.('保留天数必须是 0-3650 的整数', 'error');
      const input = document.querySelector<HTMLInputElement>(`#aichat-retention-modal input[data-wa-id="${id}"]`);
      input?.focus();
      return;
    }
    items.push({ id, days });
  }
  saving.value = true;
  const failures: string[] = [];
  const updates: Record<string, number> = {};
  for (const item of items) {
    try {
      await saveWorkspaceRetention(item.id, item.days);
      updates[item.id] = item.days;
    } catch (err) {
      failures.push(errText(err));
    }
  }
  saving.value = false;
  if (failures.length) {
    const savedCount = Object.keys(updates).length;
    if (savedCount) {
      emit('saved', updates);
      window.showToast?.(`${savedCount} 项已保存，${failures.length} 项保存失败：${failures[0]}`, 'error');
    } else {
      window.showToast?.(`保存失败：${failures[0]}`, 'error');
    }
    return;
  }
  window.showToast?.('已保存，下一轮清理生效', 'success');
  emit('saved', updates);
  emit('update:show', false);
}

const columns = computed<DataTableColumns<AiWorkspace>>(() => [
  {
    title: '工作区',
    key: 'name',
    render: (row) => h('div', [
      h('div', { class: 'ai-retention-ws' }, row.name || '-'),
      h('div', { class: 'ai-retention-path' }, row.workspace_path || ''),
    ]),
  },
  {
    title: '执行机',
    key: 'cloud_ip',
    render: (row) => h('span', { class: 'ai-retention-ip' }, row.cloud_ip || '-'),
  },
  {
    title: '保留天数',
    key: 'retention',
    render: (row) => {
      const id = String(row.workspace_agent_id);
      return h('div', { class: 'ai-retention-days' }, [
        h('input', {
          type: 'number',
          min: '0',
          max: '3650',
          step: '1',
          value: dayValues.value[id] ?? '7',
          'data-wa-id': id,
          onInput: (event: Event) => {
            const value = (event.target as HTMLInputElement).value;
            dayValues.value = { ...dayValues.value, [id]: value };
          },
        }),
        h('span', { class: 'ai-retention-unit' }, '天'),
      ]);
    },
  },
]);

watch(
  () => props.show,
  (show) => {
    if (!show) return;
    resetDays();
    resetResidual();
    void loadCleanupStatus();
  },
  { immediate: true },
);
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
      <div class="ai-retention-header">
        <div>
          <div class="ai-retention-title">会话清理设置</div>
          <div class="ai-retention-sub">
            <span v-if="userName" class="ai-retention-user">{{ userName }}</span>
            <span>只影响你自己的执行机工作区</span>
          </div>
        </div>
      </div>
    </template>
    <div id="aichat-retention-modal">
      <section class="ai-panel">
        <div class="ai-panel-head">
          <div>
            <h4 class="ai-panel-title">每个工作区的保留天数</h4>
            <p class="ai-panel-desc">按最后一次活动时间计算；超过天数且不在运行的会话会被自动删除，0 表示该工作区不清理。</p>
          </div>
        </div>
        <div v-if="workspaces.length" class="ai-retention-wrap ai-retention-grid">
          <NDataTable
            :columns="columns"
            :data="workspaces"
            :row-key="(row: AiWorkspace) => String(row.workspace_agent_id)"
            :bordered="false"
            size="small"
          />
        </div>
        <div v-else class="ai-retention-empty">还没有已就绪的工作区，请先在设置页初始化。</div>
      </section>

      <section class="ai-panel">
        <div class="ai-panel-head">
          <div>
            <h4 class="ai-panel-title">
              残留会话
              <span
                class="ai-residual-status"
                :class="residualStatus.cls"
                :hidden="!residualStatus.visible"
                :title="residualStatus.title"
              >{{ residualStatus.text }}</span>
            </h4>
            <p class="ai-panel-desc">会话文件已经不在、但执行机列表仍显示，导致删不掉的记录。检查只读；清理只释放索引，不动其他会话和文件。</p>
          </div>
          <NButton
            id="aichat-residual-check"
            class="ai-panel-action"
            size="small"
            :disabled="checking || cleaning"
            @click="checkResidual"
          >
            {{ checking ? '检查中…' : '检查' }}
          </NButton>
        </div>
        <div class="ai-residual-body">
          <div v-show="residualEmpty.visible" id="aichat-residual-empty" class="ai-residual-empty">
            {{ residualEmpty.text }}
          </div>
          <div id="aichat-residual-list" class="ai-residual-list">
            <template v-if="residualItems.length">
              <div class="ai-residual-head">
                <span>会话</span><span>执行机</span><span>创建时间</span>
              </div>
              <div v-for="item in residualItems" :key="item.session_id" class="ai-residual-row">
                <div class="ai-residual-cell-main">
                  <div class="ai-residual-title">{{ item.title || '未命名会话' }}</div>
                  <div class="ai-residual-sub">
                    {{ item.workspace_name || '-' }} · {{ String(item.session_id || '').slice(0, 8) }}
                  </div>
                </div>
                <div class="ai-residual-cell-ip">{{ item.cloud_ip || '-' }}</div>
                <div class="ai-residual-cell-time">{{ formatResidualTime(item.created_at) }}</div>
              </div>
              <div class="ai-residual-actions">
                <span class="ai-residual-count">共 {{ residualItems.length }} 条</span>
                <NButton size="small" type="primary" :disabled="cleaning" @click="cleanResidual">
                  {{ cleaning ? '清理中…' : `清理这 ${residualItems.length} 条` }}
                </NButton>
              </div>
            </template>
          </div>
        </div>
      </section>
    </div>
    <template #footer>
      <div class="ai-modal-footer">
        <span
          id="aichat-cleanup-status"
          class="ai-cleanup-status"
          :title="cleanupStatus.title"
        >
          <span class="ai-cleanup-dot" :class="cleanupStatus.dotOn ? 'is-on' : 'is-off'"></span>
          <span class="ai-cleanup-text">{{ cleanupStatus.text }}</span>
          <span v-if="cleanupStatus.lock" class="ai-cleanup-lock">只读</span>
        </span>
        <div class="ai-footer-actions">
          <NButton size="small" :disabled="saving" @click="onShow(false)">取消</NButton>
          <NButton size="small" type="primary" :disabled="!workspaces.length || saving" @click="save">
            {{ saving ? '保存中…' : '保存' }}
          </NButton>
        </div>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.ai-retention-title {
  font-size: var(--fs-16, 16px);
  font-weight: var(--fw-600, 600);
  color: var(--t);
}
.ai-retention-days {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ai-retention-days :deep(input) {
  width: 72px;
  padding: 5px 7px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
  outline: none;
}
.ai-retention-grid :deep(.n-data-table) {
  background: transparent;
}
</style>
