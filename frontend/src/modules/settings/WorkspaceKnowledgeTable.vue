<script setup lang="ts">
/**
 * 「我的执行机」环境变量绑定与知识注入状态表。
 * 对应原 settings.js 的 knowledgeInjectBlock / loadKnowledgeInjectStatus。
 */
import { computed } from 'vue';
import { NAlert, NButton, NSelect } from 'naive-ui';
import {
  credentialHostsFromRequirements,
  envTypeDangerous,
  envTypeLabel,
  envTypeTitle,
  type EnvRequirement,
} from './settingsModel';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';
import type { WorkspaceAgent } from '../../api/settings';

const props = defineProps<{
  state: WorkspaceAgentsState;
  agent: WorkspaceAgent;
  openGitlabTab: () => void;
}>();

const required = computed<EnvRequirement[]>(() => props.state.envRequiredOf(props.agent));
const canOperate = computed<boolean>(() => !!props.state.me.value);
const canInject = computed<boolean>(() => canOperate.value && !!props.agent.ready);
const unbound = computed<string[]>(() => props.state.unboundEnvOf(props.agent));
const needCred = computed<number>(() => unbound.value.length);
const showGuide = computed<boolean>(() => needCred.value > 0);
const nonPlatformCount = computed<number>(
  () => required.value.filter((r) => r.source !== 'platform').length,
);
const allUnbound = computed<boolean>(() => needCred.value >= nonPlatformCount.value);
const credHosts = computed<string[]>(() => credentialHostsFromRequirements(required.value));
const types = computed(() => props.state.knowledgeTypesOf(props.agent.id));
const daemonWarn = computed<boolean>(() => required.value.some((r) => r.type === 'system_env'));
const verdict = computed(() => props.state.knowledgeVerdictOf(props.agent.id));
const note = computed(() => props.state.knowledgeNoteOf(props.agent.id));
const savingBindings = computed<boolean>(() => props.state.isBusy(`save-bind-${props.agent.id}`));
const injecting = computed<boolean>(() => props.state.isBusy(`inject-${props.agent.id}`));

function readOnlySourceText(req: EnvRequirement): string {
  const b = props.agent.my_runtime?.env_bindings?.find((x) => x && x.env_var === req.env_var);
  if (!b || !b.host) return '未选';
  return `${b.provider || 'gitlab'} · ${b.host}${b.label ? ` · ${b.label}` : ''}`;
}

function hasReadOnlyBinding(req: EnvRequirement): boolean {
  const b = props.agent.my_runtime?.env_bindings?.find((x) => x && x.env_var === req.env_var);
  return !!(b && b.host);
}

function saveBindings(): void {
  void props.state.saveBindings(props.agent.id);
}

function injectKnowledge(): void {
  void props.state.injectKnowledge(props.agent.id);
}
</script>

<template>
  <div class="wa-knowledge" :data-id="agent.id">
    <template v-if="!required.length">
      <div class="wa-knowledge-empty">模板没有要求环境变量，本机无需配置。</div>
    </template>
    <template v-else>
      <n-alert
        v-if="showGuide"
        class="wa-cred-guide"
        type="warning"
      >
        <div class="wa-cred-guide-title">
          还差 {{ needCred }} 个凭据：<code v-for="v in unbound" :key="v">{{ v }}</code>
        </div>
        <div class="wa-cred-guide-text">
          <p v-if="allUnbound">
            这里注入的是<strong>经验库仓库</strong>的访问凭据（GitLab Token），执行机用它拉取运维经验。
          </p>
          <p v-else>
            这些变量还没有凭据，注入时会被跳过，对应功能在执行机上无法使用。
          </p>
          <div>添加步骤：</div>
          <ol class="wa-cred-guide-steps">
            <li>点击下方按钮，在新窗口打开「🔑 GitLab Token」标签页（本页保持不变）</li>
            <li>
              填写 GitLab 地址
              <template v-if="credHosts.length">
                （本模板用到：<code v-for="h in credHosts" :key="h">{{ h }}</code>）
              </template>
              、Token（GitLab 头像 → Preferences → Access Tokens，勾选
              <code>read_repository</code> 即可）和可选备注
            </li>
            <li>保存后回到本页，在下拉框中选择该凭据并点「保存」</li>
            <li v-if="agent.ready">点「重新注入」把它写入这台机器</li>
            <li v-else>点上方「在我的执行机上初始化」——初始化会自动注入已保存的凭据</li>
          </ol>
          <n-button
            v-if="canOperate"
            size="small"
            class="wa-cred-guide-btn"
            @click="openGitlabTab"
          >
            去添加凭据（新窗口）→
          </n-button>
        </div>
      </n-alert>

      <div class="wa-knowledge-table">
        <div class="wa-knowledge-head">
          <span>变量</span>
          <span>注入方式</span>
          <span>说明</span>
          <span>落点</span>
          <span>变量来源</span>
          <span>现状</span>
        </div>
        <div class="wa-bind-rows" :data-scope="`bind-${agent.id}`">
          <div
            v-for="req in required"
            :key="req.env_var"
            class="wa-knowledge-row"
          >
            <span class="wa-knowledge-var"><code>{{ req.env_var }}</code></span>
            <span
              class="wa-knowledge-type"
              :class="{ 'is-danger': envTypeDangerous(req.type) }"
              :title="envTypeTitle(req.type)"
            >
              {{ envTypeLabel(req.type, types) }}{{ envTypeDangerous(req.type) ? ' ⚠' : '' }}
            </span>
            <span class="wa-knowledge-desc" :title="req.description || ''">
              {{ req.description || '—' }}
            </span>
            <span
              class="wa-knowledge-target"
              :data-env-var="req.env_var"
              :title="state.envTargetOf(req, types)"
            >
              {{ state.envTargetOf(req, types) }}
            </span>
            <span class="wa-knowledge-source-cell">
              <template v-if="req.source === 'platform'">
                <span
                  class="wa-knowledge-source"
                  :data-env-var="req.env_var"
                  :style="{ color: state.knowledgeCellSource(agent.id, req.env_var).tone }"
                  :title="state.knowledgeCellSource(agent.id, req.env_var).title"
                >
                  {{ state.knowledgeCellSource(agent.id, req.env_var).text }}
                </span>
              </template>
              <template v-else-if="canOperate">
                <n-select
                  class="wa-bind-cred"
                  size="small"
                  :data-env-var="req.env_var"
                  :value="state.bindingKeyOf(agent, req.env_var)"
                  :options="state.credentialOptionsFor(state.bindingKeyOf(agent, req.env_var))"
                  @update:value="(v: string) => state.setBindingKey(agent, req.env_var, v)"
                />
              </template>
              <template v-else>
                <span :style="{ color: hasReadOnlyBinding(req) ? 'var(--t)' : 'var(--y)' }">
                  {{ readOnlySourceText(req) }}
                </span>
              </template>
            </span>
            <span
              class="wa-knowledge-state"
              :data-env-var="req.env_var"
              :style="{ color: state.knowledgeCellState(agent.id, req.env_var).tone }"
              :title="state.knowledgeCellState(agent.id, req.env_var).title"
            >
              {{ state.knowledgeCellState(agent.id, req.env_var).text }}
            </span>
          </div>
        </div>
      </div>

      <div class="wa-knowledge-actions">
        <n-button
          v-if="canOperate"
          size="small"
          type="primary"
          :disabled="savingBindings"
          @click="saveBindings"
        >
          保存
        </n-button>
        <n-button
          v-if="canInject"
          size="small"
          :disabled="injecting"
          title="按已选的凭据写入这台机器（会重启 codex，打断正在进行的会话）"
          @click="injectKnowledge"
        >
          重新注入
        </n-button>
        <span
          v-else
          class="wa-inject-disabled"
          title="注入要写执行机，需要先完成初始化"
        >重新注入（初始化后可用）</span>
        <span
          class="wa-knowledge-verdict"
          :style="{ color: verdict.tone }"
          :title="verdict.title"
        >{{ verdict.text }}</span>
      </div>

      <n-alert
        v-if="daemonWarn"
        class="wa-knowledge-daemon-warn"
        type="warning"
        title="系统环境变量需要重启 daemon 才能生效"
      >
        含「系统环境变量」时，变量会写入 /etc/profile.d，但 <strong>codex 暂时读不到</strong>——它继承的是 daemon 的环境，而 daemon 不会重读 profile.d。需要重启 daemon 才生效，而 daemon 重启会<strong>中断这台机器上所有会话</strong>，平台不会自动执行。
      </n-alert>

      <div
        class="wa-knowledge-note"
        :style="{ color: note.tone }"
      >{{ note.text }}</div>
    </template>
  </div>
</template>

<style scoped>
.wa-knowledge {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wa-knowledge-empty {
  color: var(--t3);
  font-size: var(--fs-12, 12px);
}

.wa-cred-guide-title {
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-500, 500);
  margin-bottom: 6px;
}

.wa-cred-guide-text {
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.wa-cred-guide-text p {
  margin: 0 0 4px;
}

.wa-cred-guide-steps {
  margin: 4px 0 6px 18px;
  padding: 0;
}

.wa-cred-guide-btn {
  margin-top: 4px;
}

.wa-knowledge-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-12, 12px);
}

.wa-knowledge-head,
.wa-knowledge-row {
  display: grid;
  grid-template-columns: minmax(120px, 1.2fr) minmax(96px, 0.9fr) minmax(120px, 1.2fr) minmax(120px, 1fr) minmax(180px, 1.4fr) minmax(96px, 0.8fr);
  gap: 8px;
  align-items: center;
  padding: 3px 0;
}

.wa-knowledge-head {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  font-weight: var(--fw-500, 500);
  border-bottom: 1px solid var(--bd);
}

.wa-knowledge-row {
  border-bottom: 1px solid var(--bd);
  vertical-align: middle;
}

.wa-knowledge-var code {
  font-size: var(--fs-12, 12px);
  white-space: nowrap;
}

.wa-knowledge-type {
  display: inline-block;
  padding: 1px 6px;
  border-radius: var(--radius-9, 9px);
  border: 1px solid var(--bd);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
  white-space: nowrap;
}

.wa-knowledge-type.is-danger {
  border-color: var(--y);
  color: var(--y);
}

.wa-knowledge-desc {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wa-knowledge-target {
  color: var(--t3);
  font-size: var(--fs-10, 10px);
  font-family: var(--mono, monospace);
  word-break: break-all;
}

.wa-knowledge-source {
  font-size: var(--fs-12, 12px);
  white-space: nowrap;
}

.wa-knowledge-state {
  font-size: var(--fs-11, 11px);
  white-space: nowrap;
}

.wa-knowledge-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.wa-inject-disabled {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-knowledge-verdict {
  font-size: var(--fs-11, 11px);
}

.wa-knowledge-daemon-warn {
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-knowledge-note {
  font-size: var(--fs-11, 11px);
}
</style>
