<script setup lang="ts">
/**
 * 系统设置页（原 Web_UI/pages/settings.js + app.html #page-settings 静态结构）。
 * 五个标签：定时任务 / GitLab Token / CRH Token / 监控接入 / AI配置。
 * 数据加载由 activate() 触发（与原 initSettingsPage 一致）；进入页面时由 nav.js 派发 settings-activate。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  SETTINGS_TABS,
  settingsOpenTabUrl,
  settingsTabFromHash,
  settingsTabFromPage,
  settingsTabHash,
  type SettingsTab,
} from './settingsModel';
import ScheduleTab from './ScheduleTab.vue';
import GitLabTab from './GitLabTab.vue';
import CrhTab from './CrhTab.vue';
import MonitorTab from './MonitorTab.vue';
import AiConfigTab from './AiConfigTab.vue';

const activeTab = ref<SettingsTab>('ai');
const scheduleRef = ref<InstanceType<typeof ScheduleTab> | null>(null);
const gitlabRef = ref<InstanceType<typeof GitLabTab> | null>(null);
const crhRef = ref<InstanceType<typeof CrhTab> | null>(null);
const monitorRef = ref<InstanceType<typeof MonitorTab> | null>(null);
const aiRef = ref<InstanceType<typeof AiConfigTab> | null>(null);

function switchTab(tab: SettingsTab, syncRoute = false): void {
  activeTab.value = tab;
  if (syncRoute) window.ConsoleRouter?.replaceTab(settingsTabHash(tab));
  if (tab === 'monitor') void monitorRef.value?.load();
}

function openTab(tab: string): void {
  window.open(
    settingsOpenTabUrl(window.location.origin, window.location.pathname, tab),
    '_blank',
    'noopener',
  );
}

function resolveWantedTab(): SettingsTab | null {
  const params = window.getPageParams?.('settings');
  const fromPage = settingsTabFromPage(params);
  if (fromPage) return fromPage;
  return settingsTabFromHash(window.location.hash);
}

function activate(): void {
  void scheduleRef.value?.reload();
  void gitlabRef.value?.reload();
  void crhRef.value?.reload();
  void aiRef.value?.reload();
  const wanted = resolveWantedTab();
  if (wanted) switchTab(wanted);
  else if (activeTab.value === 'monitor') switchTab('ai');
}

const onActivateEvent = (): void => {
  activate();
};

onMounted(() => {
  window.addEventListener('settings-activate', onActivateEvent);
  const pageEl = document.getElementById('page-settings');
  if (!pageEl || !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('settings-activate', onActivateEvent);
});

defineExpose({ activate, switchTab });
</script>

<template>
  <article class="settings-page">
    <div class="header">
      <div>
        <h1>系统设置</h1>
        <p class="sub">定时任务与系统配置</p>
      </div>
    </div>

    <div class="tab-bar">
      <button
        v-for="tab in SETTINGS_TABS"
        :key="tab.id"
        type="button"
        class="tab-btn"
        :class="{ active: activeTab === tab.id }"
        :data-tab="tab.id"
        :aria-selected="activeTab === tab.id"
        role="tab"
        @click="switchTab(tab.id, true)"
      >
        {{ tab.label }}
      </button>
    </div>

    <div
      id="settings-tab-schedule"
      class="tab-content"
      :class="{ active: activeTab === 'schedule' }"
    >
      <div id="settings-schedule-content">
        <ScheduleTab ref="scheduleRef" />
      </div>
    </div>

    <div
      id="settings-tab-gitlab"
      class="tab-content"
      :class="{ active: activeTab === 'gitlab' }"
    >
      <div id="settings-gitlab-content">
        <GitLabTab ref="gitlabRef" />
      </div>
    </div>

    <div
      id="settings-tab-crh"
      class="tab-content"
      :class="{ active: activeTab === 'crh' }"
    >
      <div id="settings-crh-content">
        <CrhTab ref="crhRef" />
      </div>
    </div>

    <div
      id="settings-tab-monitor"
      class="tab-content"
      :class="{ active: activeTab === 'monitor' }"
    >
      <MonitorTab ref="monitorRef" />
    </div>

    <div
      id="settings-tab-ai"
      class="tab-content"
      :class="{ active: activeTab === 'ai' }"
    >
      <div id="settings-ai-content">
        <AiConfigTab
          ref="aiRef"
          :open-gitlab-tab="() => openTab('gitlab')"
        />
      </div>
    </div>
  </article>
</template>

<style scoped>
.settings-page > .header {
  align-items: center;
  margin-bottom: 24px;
}

.settings-page .tab-bar {
  margin-bottom: 20px;
}

.settings-page .tab-content {
  display: none;
}

.settings-page .tab-content.active {
  display: block;
}
</style>

<style>
/* naive-ui 暗色主题默认把输入控件边框设为透明（1px solid #0000），
   与 --surface-solid 同底色时输入框不可见；设置页与弹窗内统一恢复可见边框。 */
#page-settings :is(.n-input, .n-input-number, .n-base-selection),
.settings-dialog :is(.n-input, .n-input-number, .n-base-selection),
.settings-confirm-body :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) #page-settings :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) .settings-dialog :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) .settings-confirm-body :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}

/* 确认/输入弹窗由 useDialog 渲染到 body，需全局样式 */
.settings-confirm-body {
  font-size: var(--fs-13, 13px);
  line-height: 1.6;
  color: var(--t2);
  white-space: pre-wrap;
}

.settings-confirm-body .settings-confirm-lead {
  line-height: 1.6;
  color: var(--t1);
  white-space: pre-wrap;
}

.settings-confirm-body .n-input {
  margin-top: 6px;
}
</style>
