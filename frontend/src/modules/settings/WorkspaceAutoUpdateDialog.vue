<script setup lang="ts">
/**
 * 「能力自动更新」设置弹窗（原 settings.js 的 waOpenAutoUpdateDialog / waSaveAutoUpdate，改用 naive-ui NModal）。
 */
import { NAlert, NButton, NModal } from 'naive-ui';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

const props = defineProps<{
  state: WorkspaceAgentsState;
}>();

const dlg = props.state.autoDialog;

function onShow(show: boolean): void {
  if (!show) props.state.closeAutoUpdate();
}

function onEnabled(event: Event): void {
  props.state.autoDialog.enabled = (event.target as HTMLInputElement).checked;
}

function onInterval(event: Event): void {
  props.state.autoDialog.interval = (event.target as HTMLInputElement).value;
}

function onSave(): void {
  void props.state.saveAutoUpdateDialog();
}

function onCancel(): void {
  props.state.closeAutoUpdate();
}
</script>

<template>
  <n-modal
    :show="dlg.open"
    preset="card"
    title="能力自动更新"
    :style="{ width: '560px', maxWidth: '92vw' }"
    :mask-closable="true"
    @update:show="onShow"
  >
    <div
      v-if="dlg.loading"
      class="wa-auto-loading"
    >
      加载中…
    </div>
    <div
      v-else-if="dlg.loadError"
      class="wa-auto-error"
    >
      {{ dlg.loadError }}
    </div>
    <div
      v-else
      class="wa-auto-body"
    >
      <div class="wa-auto-row">
        <label class="wa-auto-check">
          <input
            id="wa-auto-enabled"
            type="checkbox"
            :checked="dlg.enabled"
            :disabled="dlg.enableLocked || dlg.saving"
            @change="onEnabled"
          >
          开启自动更新
        </label>
        <input
          id="wa-auto-interval"
          type="number"
          class="wa-auto-interval"
          :min="dlg.min"
          :max="dlg.max"
          step="1"
          :value="dlg.interval"
          :disabled="dlg.enableLocked || dlg.saving"
          @input="onInterval"
        >
        <span class="wa-auto-interval-hint">小时检查一次（{{ dlg.min }}–{{ dlg.max }}）</span>
      </div>

      <n-alert
        class="wa-auto-scope"
        type="info"
        :show-icon="false"
      >
        同步范围：{{ dlg.scopeText }}（在「能力部署 → 能力使用场景」里调整）。按这个范围会同步 {{ dlg.resolvedCount }} 项：{{ dlg.resolvedText }}。已经是最新版本的会跳过，不会重复下载。
      </n-alert>

      <n-alert
        class="wa-auto-mutex"
        type="warning"
        :show-icon="false"
      >
        与调试模式互斥：开启后不能进入调试；执行机上有调试分支时，这一轮自动更新会跳过。
      </n-alert>

      <n-alert
        v-if="dlg.debugActive"
        class="wa-auto-debug"
        type="error"
        :show-icon="false"
      >
        检测到调试中的分支：{{ dlg.branchText || '未知' }}。{{ dlg.enabled ? '自动更新本轮会跳过；可以直接关闭自动更新，或先「恢复正式版」。' : '请先在「调试模式」里点「恢复正式版」，再开启自动更新。' }}
      </n-alert>

      <n-alert
        v-if="!dlg.debugChecked"
        class="wa-auto-debug-unknown"
        type="warning"
        :show-icon="false"
      >
        无法确认调试状态（{{ dlg.debugError || '未知原因' }}）：可以保存，但自动任务每轮会跳过，直到能读到状态。
      </n-alert>

      <div class="wa-auto-last">
        上次自动更新：{{ dlg.lastAt ? props.state.formatDate(dlg.lastAt) : '还没跑过' }}<span
          v-if="dlg.lastStatusText"
          :style="{ color: dlg.lastStatusTone }"
        > · {{ dlg.lastStatusText }}</span>
        <div
          v-if="dlg.lastError"
          class="wa-auto-last-error"
        >
          {{ dlg.lastError }}
        </div>
      </div>

      <div class="wa-auto-actions">
        <n-button
          size="small"
          @click="onCancel"
        >
          取消
        </n-button>
        <n-button
          id="wa-auto-save"
          size="small"
          type="primary"
          :disabled="dlg.enableLocked || dlg.saving"
          @click="onSave"
        >
          保存
        </n-button>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.wa-auto-loading,
.wa-auto-error {
  font-size: var(--fs-12, 12px);
}

.wa-auto-error {
  color: var(--r);
}

.wa-auto-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}

.wa-auto-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--t);
  font-size: var(--fs-12, 12px);
  cursor: pointer;
}

.wa-auto-interval {
  width: 72px;
  padding: 4px 6px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  background: var(--surface-3);
  color: var(--t);
  font-size: var(--fs-12, 12px);
}

.wa-auto-interval-hint {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-auto-scope {
  margin: 0 0 10px;
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.wa-auto-mutex {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-auto-debug {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-auto-debug-unknown {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-auto-last {
  margin-bottom: 12px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  line-height: 1.7;
}

.wa-auto-last-error {
  color: var(--r);
}

.wa-auto-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
