<script setup lang="ts">
/**
 * 工作区「调试模式」面板：填分支名 → 检查该分支上的提交 → 拉取到执行机 / 恢复正式版。
 * 对应原 settings.js 的 waDebugPanelHtml / waCheckDebugBranch / waInstallDebug / waRestoreDebug 等。
 */
import { computed } from 'vue';
import { NAlert, NButton, NInput } from 'naive-ui';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

const props = defineProps<{
  state: WorkspaceAgentsState;
  agentId: number;
  autoOn: boolean;
}>();

const dbg = computed(() => props.state.debugOf(props.agentId));

function onToggle(event: Event): void {
  void props.state.debugToggle(props.agentId, (event.target as HTMLInputElement).checked);
}

function checkBranch(): void {
  if (dbg.value.busy) return;
  void props.state.debugCheck(props.agentId);
}

function install(): void {
  if (props.autoOn) {
    props.state.debugNeedsAutoOff(props.agentId);
    return;
  }
  void props.state.debugInstall(props.agentId);
}

function restore(): void {
  void props.state.debugRestore(props.agentId);
}

function refresh(): void {
  void props.state.debugRefresh(props.agentId);
}

function setCandidateChecked(slug: string, checked: boolean): void {
  const cand = dbg.value.candidates.find((c) => c.slug === slug);
  if (cand) cand.checked = checked;
}
</script>

<template>
  <div
    class="wa-debug"
    :data-id="agentId"
  >
    <label class="wa-debug-toggle-label">
      <input
        type="checkbox"
        class="wa-debug-toggle"
        :checked="dbg.checked"
        @change="onToggle"
      >
      调试模式：临时把能力切换到指定分支，验证后请恢复正式版
    </label>
    <n-alert
      v-if="autoOn"
      class="wa-debug-auto-hint"
      type="warning"
      :show-icon="false"
    >
      自动更新已开启：可查看或恢复正式版，但不能拉取调试分支。
    </n-alert>
    <div
      v-show="dbg.open"
      class="wa-debug-body"
    >
      <div class="wa-debug-row">
        <n-input
          v-model:value="dbg.branch"
          class="wa-debug-branch"
          size="small"
          placeholder="分支名，如 79579/scc"
          @keyup.enter="checkBranch"
        />
        <n-button
          size="small"
          :disabled="dbg.busy"
          @click="checkBranch"
        >
          检查分支
        </n-button>
      </div>
      <div
        v-if="dbg.listMessage"
        class="wa-debug-list"
        :style="{ color: dbg.listTone }"
      >{{ dbg.listMessage }}</div>
      <div
        v-else-if="dbg.candidates.length"
        class="wa-debug-list wa-debug-candidates"
      >
        <label
          v-for="c in dbg.candidates"
          :key="c.slug"
          class="wa-debug-cand"
        >
          <input
            type="checkbox"
            class="wa-debug-pick"
            :checked="c.checked"
            :disabled="!c.exists || dbg.busy"
            :data-type="c.plugin ? 'plugin' : 'skill'"
            :value="c.slug"
            @change="setCandidateChecked(c.slug, ($event.target as HTMLInputElement).checked)"
          >
          <span class="wa-debug-cand-name">{{ c.slug }}{{ c.plugin ? '（插件）' : '' }}</span>
          <span
            v-if="c.badge"
            class="wa-debug-badge"
          >{{ c.badge }}</span>
          <span
            class="wa-debug-cand-status"
            :style="{ color: c.statusTone }"
          >{{ c.status }}</span>
        </label>
      </div>
      <div
        v-else
        class="wa-debug-list"
      >填写分支名后点击「检查分支」，可查看各能力在该分支上的提交</div>

      <div class="wa-debug-actions">
        <n-button
          size="small"
          :disabled="dbg.busy"
          :title="autoOn ? '自动更新已开启：点一下会打开自动更新设置，关闭后再拉取' : ''"
          @click="install"
        >
          拉取到执行机
        </n-button>
        <n-button
          size="small"
          :disabled="dbg.busy"
          @click="restore"
        >
          恢复正式版
        </n-button>
        <n-button
          size="small"
          :disabled="dbg.busy"
          @click="refresh"
        >
          刷新调试状态
        </n-button>
      </div>
      <div
        v-if="dbg.step"
        class="wa-debug-step"
        :style="{ color: dbg.stepTone }"
      >{{ dbg.step }}</div>
      <div
        v-if="dbg.state"
        class="wa-debug-state"
        :style="{ color: dbg.stateTone }"
      >{{ dbg.state }}</div>
      <n-alert
        class="wa-debug-explain"
        type="info"
        :show-icon="false"
      >
        调试模式会从 hub 条目记录的仓库地址直接拉取分支代码覆盖到执行机，并删除 skillhub 的清单文件（页面不再显示正式版版本号），同时写入 .debug-branch.json 标记。「恢复正式版」会删除调试目录并从 skillhub 重新安装。
      </n-alert>
    </div>
  </div>
</template>

<style scoped>
.wa-debug {
  margin-top: var(--space-10, 10px);
  padding-top: var(--space-10, 10px);
  border-top: 1px solid var(--bd);
}

.wa-debug-toggle-label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  cursor: pointer;
}

.wa-debug-auto-hint {
  margin-top: 6px;
}

.wa-debug-body {
  margin-top: 8px;
}

.wa-debug-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.wa-debug-branch {
  width: 220px;
}

.wa-debug-list {
  margin-bottom: 8px;
  font-size: var(--fs-11, 11px);
  color: var(--t3);
}

.wa-debug-candidates {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wa-debug-cand {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  cursor: pointer;
}

.wa-debug-cand-name {
  color: var(--t);
  font-size: var(--fs-12, 12px);
  font-family: var(--mono, monospace);
}

.wa-debug-badge {
  padding: 0 5px;
  border-radius: var(--radius-4, 4px);
  border: 1px solid var(--g);
  color: var(--g);
  font-size: var(--fs-11, 11px);
}

.wa-debug-cand-status {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  font-family: var(--mono, monospace);
}

.wa-debug-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.wa-debug-step,
.wa-debug-state {
  font-size: var(--fs-11, 11px);
  margin-bottom: 4px;
}

.wa-debug-explain {
  margin-top: 8px;
}
</style>
