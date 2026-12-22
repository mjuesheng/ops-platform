<script setup lang="ts">
/**
 * 系统设置 · 监控接入标签（原 Web_UI/app.html #settings-tab-monitor 静态表单 + settings.js 的加载/保存/测试/同步）。
 * 保留原 DOM 锚点（#settings-monitor-*）与错误文案口径。
 */
import { NButton } from 'naive-ui';
import { useMonitorSettings, type MonitorFieldKey } from './useMonitorSettings';
import { SYNC_PRODUCTS } from './settingsModel';

const PRODUCT_LABELS: Record<string, string> = { acg: 'ACG', hci: 'HCI', scp: 'SCP' };

const {
  fields,
  fieldsHidden,
  fieldsDisabled,
  busy,
  statusText,
  statusKind,
  retryVisible,
  resultsVisible,
  syncEnabled,
  syncInterval,
  syncProducts,
  syncInfo,
  testResults,
  load,
  save,
  test,
  syncNow,
  edited,
} = useMonitorSettings();

function onFieldInput(key: MonitorFieldKey, event: Event): void {
  fields[key].value = (event.target as HTMLInputElement).value;
  edited();
}

function onSyncEnabledChange(event: Event): void {
  syncEnabled.value = (event.target as HTMLInputElement).checked;
  edited();
}

function onIntervalInput(event: Event): void {
  syncInterval.value = Number((event.target as HTMLInputElement).value) || 0;
  edited();
}

function onProductChange(code: string, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const next = new Set(syncProducts.value);
  if (checked) next.add(code);
  else next.delete(code);
  syncProducts.value = SYNC_PRODUCTS.filter((item) => next.has(item));
  edited();
}

defineExpose({ load });
</script>

<template>
  <section class="monitor-connection-panel" aria-labelledby="settings-monitor-title">
    <header class="monitor-connection-header">
      <div>
        <h2 id="settings-monitor-title">监控数据源与接入地址</h2>
        <p>监控看板与告警中心读取 Prometheus 数据源，环境接入与看板跳转使用 ACG console 地址。两项设置适用于所有产品。原采集器运维与诊断沿用部署配置。</p>
      </div>
      <n-button
        id="settings-monitor-retry"
        :hidden="!retryVisible"
        size="small"
        :disabled="busy"
        @click="load"
      >
        重新加载
      </n-button>
    </header>
    <p id="settings-monitor-status" class="monitor-connection-status" role="status" :data-kind="statusKind || undefined">{{ statusText }}</p>
    <form @submit.prevent="save">
      <fieldset id="settings-monitor-form" :hidden="fieldsHidden" :disabled="fieldsDisabled">
        <div class="monitor-connection-fields">
          <label>
            <span>数据源地址（Prometheus）</span>
            <input
              id="settings-monitor-prometheus"
              type="url"
              autocomplete="off"
              spellcheck="false"
              maxlength="2048"
              aria-describedby="settings-monitor-prometheus-source"
              :value="fields.prometheus_url.value"
              :placeholder="fields.prometheus_url.placeholder"
              @input="onFieldInput('prometheus_url', $event)"
            >
            <small id="settings-monitor-prometheus-source">{{ fields.prometheus_url.sourceText }}</small>
          </label>
          <label>
            <span>监控平台地址（ACG console）</span>
            <input
              id="settings-monitor-console"
              type="url"
              autocomplete="off"
              spellcheck="false"
              maxlength="2048"
              aria-describedby="settings-monitor-console-source"
              :value="fields.console_url.value"
              :placeholder="fields.console_url.placeholder"
              @input="onFieldInput('console_url', $event)"
            >
            <small id="settings-monitor-console-source">{{ fields.console_url.sourceText }}</small>
          </label>
        </div>
        <div class="monitor-connection-fields">
          <label>
            <span>采集目标同步</span>
            <label class="settings-inline-check">
              <input
                id="settings-monitor-sync-enabled"
                class="settings-inline-check-input"
                type="checkbox"
                :checked="syncEnabled"
                @change="onSyncEnabledChange"
              >
              从监控平台同步采集目标
            </label>
            <small>开启后，监控平台已接入的环境会自动写成本机 Prometheus 的采集目标。</small>
          </label>
          <label>
            <span>自动同步周期（分钟）</span>
            <input
              id="settings-monitor-sync-interval"
              type="number"
              min="1"
              max="1440"
              step="1"
              autocomplete="off"
              :value="syncInterval"
              @input="onIntervalInput"
            >
            <small>1~1440 分钟，改动保存后立即生效，不需要重启服务。</small>
          </label>
        </div>
        <div class="monitor-connection-fields">
          <label>
            <span>参与同步的产品</span>
            <span class="settings-check-row">
              <label
                v-for="code in SYNC_PRODUCTS"
                :key="code"
                class="settings-inline-check"
              >
                <input
                  class="settings-monitor-sync-product settings-inline-check-input"
                  type="checkbox"
                  :value="code"
                  :checked="syncProducts.includes(code)"
                  @change="onProductChange(code, $event)"
                >
                {{ PRODUCT_LABELS[code] || code }}
              </label>
            </span>
            <small>只勾选采集器由监控平台安装的产品；HCI/SCP 的采集器仍由本平台安装维护。</small>
          </label>
        </div>
        <p id="settings-monitor-sync-info" class="monitor-connection-help">{{ syncInfo }}</p>
        <p class="monitor-connection-help">地址支持 HTTP 或 HTTPS。留空保存可恢复服务端默认配置。</p>
        <div class="monitor-connection-actions action-bar">
          <n-button :disabled="busy" @click="syncNow">立即同步</n-button>
          <n-button :disabled="busy" @click="test">测试当前连接</n-button>
          <n-button type="primary" :disabled="busy" @click="save">保存配置</n-button>
        </div>
      </fieldset>
    </form>
    <dl id="settings-monitor-results" class="monitor-connection-results" :hidden="!resultsVisible" aria-live="polite">
      <div>
        <dt>Prometheus</dt>
        <dd id="settings-monitor-test-prometheus" :data-kind="testResults.prometheus.kind || undefined">{{ testResults.prometheus.text }}</dd>
      </div>
      <div>
        <dt>监控平台</dt>
        <dd id="settings-monitor-test-console" :data-kind="testResults.console.kind || undefined">{{ testResults.console.text }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.settings-inline-check {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--t);
}

.settings-inline-check-input {
  inline-size: auto;
}

.settings-check-row {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}
</style>
