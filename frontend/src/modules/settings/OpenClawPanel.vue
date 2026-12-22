<script setup lang="ts">
/**
 * AI 配置 → OpenClaw 子页：服务地址、认证 Token、默认 Agent、温度/最大 Token/流式、连接测试。
 * 对应原 settings.js 的 renderSettingsAIConfigUI（OpenClaw 分支）。
 */
import { computed } from 'vue';
import { Eye, EyeOff, Search } from 'lucide-vue-next';
import { NButton, NInput, NInputNumber, NSelect } from 'naive-ui';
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
      配置 OpenClaw AI 网关服务地址和认证信息，用于 AI 助手功能。
    </p>

    <div
      v-if="!isConfigured"
      class="oc-warning"
    >
      ⚠️ 请先配置 OpenClaw 服务地址和认证 Token，否则 AI 助手无法正常使用
    </div>

    <div class="settings-config-help">
      <h4 class="oc-help-title">配置说明：</h4>
      <ul class="oc-help-list">
        <li><strong>服务地址</strong>: OpenClaw Gateway 的完整地址。</li>
        <li class="oc-help-sub">
          <span>▸ 同一台机器（如云端VSCode）：</span>
          <code class="oc-code">http://127.0.0.1:18789</code>
        </li>
        <li class="oc-help-sub">
          <span>▸ 其他机器访问（如运维平台）：</span>
          <code class="oc-code">http://198.51.100.50:18789</code>
        </li>
        <li class="oc-help-note">
          ⚠️ 如果 onconnect timeout，说明 OpenClaw 绑定的是 loopback（本地回环），其他机器无法访问。操作步骤：<br>
          &nbsp;1. 编辑 <code>/config/.openclaw/openclaw.json</code> 将 <code>gateway.bind</code> 从 <code>"loopback"</code> 改为 <code>"lan"</code> 并保存<br>
          &nbsp;2. 重启服务：<code>service openclaw-gateway restart</code>
        </li>
        <li><strong>认证Token</strong>: 在 OpenClaw 机器上执行 <code class="oc-code">cat /config/.openclaw/openclaw.json | grep -A2 '"auth"'</code> 获取 hook_token</li>
        <li><strong>默认Agent</strong>: 未选择特定 Agent 时使用的默认智能体（个人助手=personal，运维助手=reliability_helper）</li>
        <li><strong>温度</strong>: 0-1之间，运维场景建议使用较低值 (0.7)</li>
      </ul>
    </div>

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
          <label for="ai-max-tokens">最大Token数</label>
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
  margin: 0 0 12px;
  padding: 10px 12px;
  border-radius: var(--radius-8, 8px);
  border: 1px solid var(--y);
  background: var(--surface-2);
  color: var(--y);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.oc-help-title {
  margin: 0 0 12px;
  color: var(--t);
  font-size: var(--fs-14, 14px);
}

.oc-help-list {
  margin: 0 0 16px;
  padding-left: 20px;
  color: var(--t2);
  line-height: 1.8;
  font-size: var(--fs-13, 13px);
}

.oc-help-sub {
  margin-left: 20px;
  list-style: none;
  color: var(--t);
  font-size: var(--fs-12, 12px);
}

.oc-help-note {
  margin-left: 20px;
  list-style: none;
  color: var(--t3);
  font-size: var(--fs-12, 12px);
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
