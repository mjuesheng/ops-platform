<script lang="ts">
import { shallowReactive } from 'vue';

// Legacy renderers replace table bodies and move forms between tabs. Register only
// the explicit widget hosts, preserving native Vue lifecycle during those moves.
const hosts = shallowReactive(new Map<HTMLElement, number>());
let nextKey = 0;

class WidgetHost extends HTMLElement {
  readonly widgetKey = ++nextKey;
  connectedCallback() {
    hosts.set(this, this.widgetKey);
  }
  disconnectedCallback() {
    hosts.delete(this);
  }
}
if (!customElements.get('dfx-button'))
  customElements.define('dfx-button', class extends WidgetHost {});
if (!customElements.get('dfx-pagination')) customElements.define('dfx-pagination', class extends WidgetHost {});
if (!customElements.get('dfx-state'))
  customElements.define('dfx-state', class extends WidgetHost {});
if (!customElements.get('dfx-smart-table'))
  customElements.define('dfx-smart-table', class extends WidgetHost {});
if (!customElements.get('dfx-personnel-page'))
  customElements.define('dfx-personnel-page', class extends WidgetHost {});
if (!customElements.get('dfx-dashboard-page'))
  customElements.define('dfx-dashboard-page', class extends WidgetHost {});
if (!customElements.get('dfx-special-check-page'))
  customElements.define('dfx-special-check-page', class extends WidgetHost {});
if (!customElements.get('dfx-model-library-page'))
  customElements.define('dfx-model-library-page', class extends WidgetHost {});
if (!customElements.get('dfx-knowledge-library-page'))
  customElements.define('dfx-knowledge-library-page', class extends WidgetHost {});
if (!customElements.get('dfx-test-plan-page'))
  customElements.define('dfx-test-plan-page', class extends WidgetHost {});
if (!customElements.get('dfx-environments-page'))
  customElements.define('dfx-environments-page', class extends WidgetHost {});
if (!customElements.get('dfx-monitor-page'))
  customElements.define('dfx-monitor-page', class extends WidgetHost {});
if (!customElements.get('dfx-monitor-detail-page'))
  customElements.define('dfx-monitor-detail-page', class extends WidgetHost {});
if (!customElements.get('dfx-monitor-processes-page'))
  customElements.define('dfx-monitor-processes-page', class extends WidgetHost {});
if (!customElements.get('dfx-test-suite-page'))
  customElements.define('dfx-test-suite-page', class extends WidgetHost {});
if (!customElements.get('dfx-pipeline-detail-page'))
  customElements.define('dfx-pipeline-detail-page', class extends WidgetHost {});
if (!customElements.get('dfx-pipeline-inspection-page'))
  customElements.define('dfx-pipeline-inspection-page', class extends WidgetHost {});
if (!customElements.get('dfx-log-detail-page'))
  customElements.define('dfx-log-detail-page', class extends WidgetHost {});
if (!customElements.get('dfx-inspection-detail-page'))
  customElements.define('dfx-inspection-detail-page', class extends WidgetHost {});
if (!customElements.get('dfx-ops-page'))
  customElements.define('dfx-ops-page', class extends WidgetHost {});
if (!customElements.get('dfx-testclaw-detail-page'))
  customElements.define('dfx-testclaw-detail-page', class extends WidgetHost {});
if (!customElements.get('dfx-ai-assistant-page'))
  customElements.define('dfx-ai-assistant-page', class extends WidgetHost {});
if (!customElements.get('dfx-settings-page'))
  customElements.define('dfx-settings-page', class extends WidgetHost {});
</script>
<script setup lang="ts">
import ListPagination from './ListPagination.vue';
import SmartTable from './SmartTable.vue';
import PersonnelPage from '../modules/personnel/PersonnelPage.vue';
import DashboardPage from '../modules/dashboard/DashboardPage.vue';
import SpecialCheckPage from '../modules/special-check/SpecialCheckPage.vue';
import ModelLibraryPage from '../modules/model-library/ModelLibraryPage.vue';
import KnowledgeLibraryPage from '../modules/knowledge-library/KnowledgeLibraryPage.vue';
import TestPlanPage from '../modules/test-plan/TestPlanPage.vue';
import EnvironmentsPage from '../modules/environments/EnvironmentsPage.vue';
import MonitorPage from '../modules/monitoring/MonitorPage.vue';
import MonitorDetailPage from '../modules/monitoring/MonitorDetailPage.vue';
import MonitorProcessesPage from '../modules/monitoring/MonitorProcessesPage.vue';
import TestSuitePage from '../modules/pipeline/TestSuitePage.vue';
import PipelineDetailPage from '../modules/pipeline/PipelineDetailPage.vue';
import PipelineInspectionPage from '../modules/pipeline/PipelineInspectionPage.vue';
import LogDetailPage from '../modules/pipeline/LogDetailPage.vue';
import InspectionDetailPage from '../modules/pipeline/InspectionDetailPage.vue';
import AiAssistantPage from '../modules/ai-assistant/AiAssistantPage.vue';
import OpsPage from '../modules/ops/OpsPage.vue';
import TestclawDetailPage from '../modules/testclaw-detail/TestclawDetailPage.vue';
import SettingsPage from '../modules/settings/SettingsPage.vue';
import { NButton, NEmpty, NSpin } from 'naive-ui';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Download,
  ListChecks,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
} from 'lucide-vue-next';
/** 人员页「查看测试套」：切到流水线页并打开测试套视图（原 detail-actions.js showSuitesForOwner） */
function onPersonnelOpenSuites(ownerName: string) {
  const router = window.ConsoleRouter;
  if (router && typeof router.go === 'function') router.go('test-suite');
  else window.switchPage?.('test-suite');
  window.setTimeout(() => {
    void window.testSuiteSwitchTab?.('suite');
    const ownerFilter = document.getElementById('ts-suite-owner-filter') as HTMLInputElement | null;
    if (
      ownerFilter &&
      Array.isArray(window.testSuiteSuiteAllData) &&
      window.testSuiteSuiteAllData.length > 0
    ) {
      ownerFilter.value = ownerName;
      window.loadTestSuiteSuiteData?.();
    }
  }, 100);
}

const icons = {
  activity: Activity,
  back: ArrowLeft,
  book: BookOpen,
  checks: ListChecks,
  download: Download,
  edit: Pencil,
  package: Package,
  plus: Plus,
  refresh: RefreshCw,
  search: Search,
  settings: Settings,
};
function iconFor(host: HTMLElement) {
  return icons[host.dataset.icon as keyof typeof icons];
}
function typeFor(host: HTMLElement) {
  return host.dataset.kind === 'primary'
    ? 'primary'
    : host.dataset.kind === 'error'
      ? 'error'
      : 'default';
}

</script>
<template>
  <Teleport v-for="[host, key] in hosts" :key="key" :to="host">
    <ListPagination v-if="host.localName === 'dfx-pagination'" :host="host" />
    <PersonnelPage
      v-else-if="host.localName === 'dfx-personnel-page'"
      :on-open-suites="onPersonnelOpenSuites"
    />
    <DashboardPage v-else-if="host.localName === 'dfx-dashboard-page'" />
    <SpecialCheckPage v-else-if="host.localName === 'dfx-special-check-page'" />
    <ModelLibraryPage v-else-if="host.localName === 'dfx-model-library-page'" />
    <KnowledgeLibraryPage v-else-if="host.localName === 'dfx-knowledge-library-page'" />
    <TestPlanPage v-else-if="host.localName === 'dfx-test-plan-page'" />
    <EnvironmentsPage v-else-if="host.localName === 'dfx-environments-page'" />
    <MonitorPage v-else-if="host.localName === 'dfx-monitor-page'" />
    <MonitorDetailPage v-else-if="host.localName === 'dfx-monitor-detail-page'" />
    <MonitorProcessesPage v-else-if="host.localName === 'dfx-monitor-processes-page'" />
    <TestSuitePage v-else-if="host.localName === 'dfx-test-suite-page'" />
    <PipelineDetailPage v-else-if="host.localName === 'dfx-pipeline-detail-page'" />
    <PipelineInspectionPage v-else-if="host.localName === 'dfx-pipeline-inspection-page'" />
    <LogDetailPage v-else-if="host.localName === 'dfx-log-detail-page'" />
    <InspectionDetailPage v-else-if="host.localName === 'dfx-inspection-detail-page'" />
    <OpsPage v-else-if="host.localName === 'dfx-ops-page'" />
    <TestclawDetailPage v-else-if="host.localName === 'dfx-testclaw-detail-page'" />
    <AiAssistantPage v-else-if="host.localName === 'dfx-ai-assistant-page'" />
    <SettingsPage v-else-if="host.localName === 'dfx-settings-page'" />
    <SmartTable
      v-else-if="host.localName === 'dfx-smart-table'"
      :host="host"
    />
    <NButton
      v-else-if="host.localName === 'dfx-button'"
      size="small"
      :type="typeFor(host)"
    >
      <template v-if="iconFor(host)" #icon
        ><component :is="iconFor(host)" :size="14" aria-hidden="true"
      /></template>
      {{ host.dataset.label }}
    </NButton>
    <NSpin
      v-else-if="host.dataset.kind === 'loading'"
      size="small"
      role="status"
    >
      <template #description>{{ host.dataset.label }}</template>
    </NSpin>
    <NEmpty v-else size="small" :description="host.dataset.label" />
  </Teleport>
</template>
