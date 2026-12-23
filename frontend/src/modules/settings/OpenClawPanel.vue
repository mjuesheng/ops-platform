<script setup lang="ts">
/**
 * AI 配置 → OpenClaw 子页：服务地址、认证 Token、默认 Agent、温度/最大 Token/流式、连接测试。
 * 对应原 settings.js 的 renderSettingsAIConfigUI（OpenClaw 分支）。
 */
import { computed } from 'vue';
import { Eye, EyeOff, Search } from 'lucide-vue-next';
import { NAlert, NButton, NInput, NInputNumber, NSelect } from 'naive-ui';
import type { useAiConfig } from './useAiConfig';

type AiConfigState = ReturnType<typeof useAiConfig>;

const props = defineProps<{
  ai: AiConfigState;
}>();

const baseUrl = computed({
  get: () => props.ai.baseUrl.value,
  set: (v: string) => { props.ai.baseUrl.value = v; },
});
const hookToken = computed({
  get: () => props.ai.hookToken.value,
  set: (v: string) => { props.ai.hookToken.value = v; },
});
const showToken = computed({
  get: () => props.ai.showToken.value,
  set: (v: boolean) => { props.ai.showToken.value = v; },
});
const defaultAgent = computed({
  get: () => props.ai.defaultAgent.value,
  set: (v: string) => { props.ai.defaultAgent.value = v; },
});
const temperature = computed({
  get: () => props.ai.temperature.value,
  set: (v: number | null) => { props.ai.temperature.value = v ?? 0.7; },
});
const maxTokens = computed({
  get: () => props.ai.maxTokens.value,
  set: (v: number | null) => { props.ai.maxTokens.value = v ?? 2000; },
});
const stream = computed({
  get: () => props.ai.stream.value,
  set: (v: boolean) => { props.ai.stream.value = v; },
});

const isConfigured = computed(() => props.ai.isConfigured.value);
const connectionStatus = computed(() => props.ai.connectionStatus.value);
const agentOptions = computed(() => [
  { label: '请选择...', value: '' },
  ...props.ai.agentOptions.value,
]);
const saving = computed(() => props.ai.saving.value);

function onTest(): void {
  void props.ai.testConnection();
}

function onReset(): void {
  void props.ai.load();
}

function onSave(): void {
  void props.ai.save();
}

function onStreamChange(event: Event): void {
  stream.value = (event.target as HTMLInputElement).checked;
}
</script>

<template>
  <div class="stat-card settings-card">
    <h3 class="settings-card-title">OpenClaw 服务配置</h3>
    <p class="settings-card-intro">
      配置 OpenClaw AI 网关的服务地址与认证信息，供 AI 助手连接使用。
    </p>

    <n-alert
      v-if="!isConfigured"
      class="oc-warning"
      type="warning"
      title="OpenClaw 尚未配置"
    >
      请填写服务地址和认证 Token 并保存，否则 AI 助手无法正常使用。
    </n-alert>

    <n-alert
      class="oc-help"
      type="info"
      title="配置说明"
    >
      <ul class="oc-help-list">
        <li>
          <strong>服务地址</strong>：填写 OpenClaw Gateway 的完整地址。同机部署使用
          <code class="oc-code">http://127.0.0.1:18789</code>，跨机访问填对端可达地址，如
          <code class="oc-code">http://198.51.100.50:18789</code>。
        </li>
        <li>
          <strong>连接超时</strong>：若提示 onconnect timeout，通常是 Gateway 仅监听本机回环。编辑
          <code class="oc-code">/config/.openclaw/openclaw.json</code>，将
          <code class="oc-code">gateway.bind</code> 从 <code class="oc-code">"loopback"</code> 改为
          <code class="oc-code">"lan"</code>，执行
          <code class="oc-code">service openclaw-gateway restart</code> 后重试。
        </li>
        <li>
          <strong>认证 Token</strong>：在 OpenClaw 机器上执行
          <code class="oc-code">cat /config/.openclaw/openclaw.json | grep -A2 '"auth"'</code>，取其中的
          <code class="oc-code">hook_token</code>。
        </li>
        <li>
          <strong>默认 Agent</strong>：未指定 Agent 时使用的默认智能体（个人助手
          <code class="oc-code">personal</code>，运维助手 <code class="oc-code">reliability_helper</code>）。
        </li>
        <li>
          <strong>温度</strong>：取值范围 0–1，运维场景建议使用较低值，默认 0.7。
        </li>
      </ul>
    </n-alert>

    <div class="oc-form">
      <div class="settings-endpoints">
        <div class="settings-field">
          <label for="ai-base-url">OpenClaw 服务地址 *</label>
          <n-input
            v-model:value="baseUrl"
            size="small"
            placeholder="https://ide.sangfor.com/code-00000/proxy/18789"
            :input-props="{ id: 'ai-base-url' }"
          />
        </div>
        <div class="settings-field">
          <label for="ai-hook-token">认证 Token (hook_token) *</label>
          <div class="settings-secret-input">
            <n-input
              v-model:value="hookToken"
              size="small"
              :type="showToken ? 'text' : 'password'"
              placeholder="必填，请输入 hook_token"
              :input-props="{ id: 'ai-hook-token' }"
            />
            <n-button
              size="small"
              aria-label="显示或隐藏凭据"
              @click="showToken = !showToken"
            >
              <component
                :is="showToken ? EyeOff : Eye"
                :size="14"
              />
            </n-button>
          </div>
        </div>
      </div>

      <div class="settings-ai-options">
        <div class="settings-field">
          <label for="ai-default-agent">默认 Agent</label>
          <n-select
            v-model:value="defaultAgent"
            size="small"
            :options="agentOptions"
            :input-props="{ id: 'ai-default-agent' }"
          />
        </div>
        <div class="settings-field">
          <label for="ai-temperature">温度 (Temperature)</label>
          <n-input-number
            v-model:value="temperature"
            size="small"
            :min="0"
            :max="1"
            :step="0.1"
            :input-props="{ id: 'ai-temperature' }"
          />
        </div>
        <div class="settings-field">
          <label for="ai-max-tokens">最大 Token 数</label>
          <n-input-number
            v-model:value="maxTokens"
            size="small"
            :min="100"
            :max="8000"
            :input-props="{ id: 'ai-max-tokens' }"
          />
        </div>
        <div class="settings-ai-toggle">
          <label class="settings-check">
            <input
              id="ai-stream"
              type="checkbox"
              :checked="stream"
              @change="onStreamChange"
            >
            <span class="oc-check-text">启用流式响应</span>
          </label>
        </div>
      </div>

      <div class="settings-connection-check">
        <n-button
          size="small"
          @click="onTest"
        >
          <template #icon>
            <Search :size="13" />
          </template>
          测试连接
        </n-button>
        <span
          id="ai-connection-status"
          class="oc-connection-status"
          :style="{ color: connectionStatus.tone }"
        >{{ connectionStatus.text }}</span>
      </div>
    </div>
  </div>

  <div class="oc-bottom-actions">
    <n-button
      size="small"
      @click="onReset"
    >
      重置
    </n-button>
    <n-button
      size="small"
      type="primary"
      :disabled="saving"
      @click="onSave"
    >
      保存配置
    </n-button>
  </div>
</template>

<style scoped>
.oc-warning {
  margin-bottom: 12px;
}

.oc-help {
  margin-bottom: 16px;
}

.oc-help-list {
  margin: 0;
  padding-left: 20px;
  line-height: 1.8;
}

.oc-code {
  padding: 1px 4px;
  border-radius: var(--radius-3, 3px);
  background: var(--surface-3);
  color: var(--c);
  font-size: var(--fs-11, 11px);
}

.oc-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.settings-secret-input {
  display: flex;
  align-items: center;
  gap: 6px;
}

.oc-check-text {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.oc-connection-status {
  font-size: var(--fs-13, 13px);
}

.oc-bottom-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 24px;
}
</style>
