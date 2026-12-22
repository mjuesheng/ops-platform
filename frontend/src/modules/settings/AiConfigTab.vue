<script setup lang="ts">
/**
 * 系统设置 · AI 配置标签：CSC 执行机 / OpenClaw 两个子页签。
 * 对应原 settings.js 的 renderAIConfigTabs + switchAIConfigTab。
 */
import { computed } from 'vue';
import { useAiConfig, AI_SUB_TABS, type AiSubTab } from './useAiConfig';
import OpenClawPanel from './OpenClawPanel.vue';
import CscPanel from './CscPanel.vue';

const props = defineProps<{
  openGitlabTab: () => void;
}>();

const ai = useAiConfig();
const subTab = computed(() => ai.subTab.value);

function switchSubTab(tab: AiSubTab): void {
  ai.subTab.value = tab;
}

defineExpose({ reload: () => ai.load() });
</script>

<template>
  <div>
    <div
      class="ai-config-tabs"
      role="tablist"
    >
      <button
        v-for="tab in AI_SUB_TABS"
        :key="tab.id"
        type="button"
        class="ai-config-tab"
        :class="{ 'is-active': subTab === tab.id }"
        :data-ai-config-tab="tab.id"
        role="tab"
        :aria-selected="subTab === tab.id"
        @click="switchSubTab(tab.id)"
      >
        {{ tab.label }}
      </button>
    </div>

    <div
      v-show="subTab === 'csc'"
      id="settings-ai-csc"
    >
      <CscPanel
        :ai="ai"
        :open-gitlab-tab="props.openGitlabTab"
      />
    </div>
    <div
      v-show="subTab === 'openclaw'"
      id="settings-ai-openclaw"
    >
      <OpenClawPanel :ai="ai" />
    </div>
  </div>
</template>

<style scoped>
.ai-config-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--bd);
}

.ai-config-tab {
  padding: 10px 18px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--t2);
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-400, 400);
  cursor: pointer;
}

.ai-config-tab.is-active {
  border-bottom-color: var(--c);
  color: var(--c);
  font-weight: var(--fw-semibold, 600);
}
</style>
