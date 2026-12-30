<script setup lang="ts">
/**
 * AI 配置 → CSC 执行机子页：
 * ① 基础配置（执行机 IP / root 密码 / 保存 / 检查 / 安装 cs-bridge + codex）
 * ② 工作区 Agent（公共模板 + 我的执行机）
 * ③ 老的 SSH 调用方式（命令格式、路径、测试连接、快捷操作按钮）
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ChevronDown, ChevronUp, Eye, EyeOff, Plus, Search, Trash2 } from 'lucide-vue-next';
import { NAlert, NButton, NInput } from 'naive-ui';
import type { useAiConfig } from './useAiConfig';
import { setupWaitingLogin, useCscExecutor } from './useCscExecutor';
import { useWorkspaceAgents } from './useWorkspaceAgents';
import { cscCheckMark, cscCheckTag, cscSetupStatusText, cscStepIcon, cscStepTone } from './settingsModel';
import WorkspaceAgentsSection from './WorkspaceAgentsSection.vue';

type AiConfigState = ReturnType<typeof useAiConfig>;

const props = defineProps<{
  ai: AiConfigState;
  openGitlabTab: () => void;
}>();

const csc = useCscExecutor(props.ai.aiConfigData, () => agents.load());
const agents = useWorkspaceAgents({
  openGitLabTab: () => props.openGitlabTab(),
  getCscCredentials: () => ({
    cloudIp: csc.cloudIp.value,
    cloudPassword: csc.cloudPassword.value,
  }),
});

let cscDirty = false;
const cloudIp = computed({
  get: () => csc.cloudIp.value,
  set: (v: string) => { cscDirty = true; csc.cloudIp.value = v; },
});
const cloudPassword = computed({
  get: () => csc.cloudPassword.value,
  set: (v: string) => { cscDirty = true; csc.cloudPassword.value = v; },
});
const pluginDir = computed({
  get: () => csc.pluginDir.value,
  set: (v: string) => { cscDirty = true; csc.pluginDir.value = v; },
});
const secretPlaceholder = computed(() =>
  (props.ai.aiConfigData.value?.csc?.cloud_password || cloudPassword.value)
    ? '已保存（留空则沿用）'
    : '留空则沿用已保存的密码',
);

const checkState = computed(() => csc.checkState.value);
const ICONS: Record<string, string> = { ssh: '🔌', bridge: '🌉', codex: '🤖' };
const CHECK_KEYS = ['ssh', 'bridge', 'codex'];

function candidateTag(path: string): string {
  return cscCheckTag(path);
}

const checkCells = computed(() => {
  const data = checkState.value.data;
  if (!data || !data.checks) return [];
  return CHECK_KEYS.map((key) => {
    const c = data.checks?.[key] || {};
    const warn = key === 'codex' && !!c.ok && c.consistent === false;
    const { mark, color } = cscCheckMark(key, c);
    let sub = '';
    if (c.ok) {
      if (key === 'ssh' && c.elapsed_ms != null) sub = `${c.elapsed_ms} ms`;
      else if (key === 'codex' && c.version) {
        if (c.up_to_date === false) sub = `v${c.version} → v${c.latest_version}（需升级）`;
        else if (c.up_to_date === true) sub = `v${c.version}（最新）`;
        else sub = `v${c.version}`;
      } else sub = c.path || '已安装';
    } else {
      sub = c.detail || '未通过';
    }
    const candidates = (c.candidates || []).map((x) => ({
      version: x.version || '?',
      tag: candidateTag(x.path),
      path: x.path,
    }));
    const extra = warn
      ? `共 ${candidates.length} 份、版本不一致，升级只更新其中一份：`
      : '';
    const sub2 = warn ? `v${c.version}（多份不一致）` : '';
    return {
      key,
      icon: ICONS[key],
      label: c.label || key,
      mark,
      color,
      sub,
      sub2,
      extra,
      candidates,
    };
  });
});

const setup = computed(() => {
  const s = csc.setup.value;
  if (!s.visible) return null;
  const session = s.session;
  const steps = (session?.steps || []).map((st) => ({
    icon: cscStepIcon(st.state),
    tone: cscStepTone(st.state),
    title: st.title || '',
    detail: st.detail || '',
  }));
  const waitingModel = steps.some((x) => x.icon === '👉' && x.tone === 'var(--y)');
  const waitingLogin = setupWaitingLogin(session);
  const loginLog = session?.login_log || '';
  return {
    visible: true,
    phase: s.phase,
    failText: s.failText,
    pollStop: s.pollStop,
    session,
    model: s.model,
    steps,
    waitingModel,
    waitingLogin,
    loginLog,
    title: session ? `${session.host || ''} · ${cscSetupStatusText(session)}` : '',
    showLoginBox: waitingLogin && !!((session?.login_url) || loginLog),
    showManualBox: !!(session?.manual_action && session?.error),
    showErrBox: !!(session?.error && !session?.manual_action),
    showModelBox: waitingModel && (session?.models || []).length > 0,
  };
});

const connection = computed(() => csc.connection.value);
const serverTip = computed(() => csc.serverTip.value);
const legacyOpen = ref(false);

function toggleLegacy(): void {
  legacyOpen.value = !legacyOpen.value;
}

function copyManualAction(): void {
  const text = csc.setup.value.session?.manual_action;
  if (!text) return;
  void window.navigator.clipboard?.writeText(text).catch(() => undefined);
}

function onModelUpdate(value: string): void {
  csc.setup.value.model = value;
}

async function onQuickGlobal(index: number, next: boolean, event: Event): Promise<void> {
  const row = props.ai.quickActions.value[index];
  if (!row) return;
  try {
    await props.ai.onGlobalChange(row, next);
  } catch {
    // 确认弹窗失败按取消处理，继续按当前状态回写复选框
  }
  const input = event.target as HTMLInputElement | null;
  if (input && row.isGlobal !== next) input.checked = row.isGlobal;
}

function onQuickRemove(index: number): void {
  const row = props.ai.quickActions.value[index];
  if (!row) return;
  props.ai.removeQuickAction(row);
}

onMounted(() => {
  csc.applyFromConfig();
  window.addEventListener('settings-activate', onSettingsActivate);
  const pageEl = document.getElementById('page-settings');
  if (!pageEl || !pageEl.closest('#page-cache')) void agents.load();
});

function onSettingsActivate(): void {
  void agents.load();
}

watch(
  () => props.ai.aiConfigData.value,
  () => {
    if (!cscDirty) csc.applyFromConfig();
  },
);

onBeforeUnmount(() => {
  window.removeEventListener('settings-activate', onSettingsActivate);
  csc.dispose();
  agents.dispose();
});
</script>

<template>
  <div>
    <div class="stat-card settings-card">
      <div class="settings-executor-heading">
        <h3 class="settings-card-title">☁️ CSC 执行机基础配置</h3>
        <span class="csc-heading-note">用于工作区初始化与能力同步</span>
      </div>
      <div class="executor-connection-fields">
        <div class="settings-field">
          <label for="csc-cloud-ip">执行机 IP *</label>
          <n-input
            v-model:value="cloudIp"
            size="small"
            placeholder="10.x.x.x"
            :input-props="{ id: 'csc-cloud-ip' }"
          />
        </div>
        <div class="settings-field">
          <label for="csc-cloud-password">root 密码 *</label>
          <div class="csc-secret-row">
            <n-input
              v-model:value="cloudPassword"
              size="small"
              :type="csc.showPassword.value ? 'text' : 'password'"
              :placeholder="secretPlaceholder"
              :input-props="{ id: 'csc-cloud-password' }"
            />
            <n-button
              size="small"
              aria-label="显示或隐藏密码"
              @click="csc.showPassword.value = !csc.showPassword.value"
            >
              <component
                :is="csc.showPassword.value ? EyeOff : Eye"
                :size="14"
              />
            </n-button>
          </div>
        </div>
      </div>
      <div class="csc-actions">
        <n-button
          size="small"
          type="primary"
          :disabled="csc.saving.value"
          @click="csc.saveExecutor"
        >
          保存
        </n-button>
        <n-button
          size="small"
          :disabled="csc.checking.value"
          @click="csc.runCheck"
        >
          检查
        </n-button>
        <n-button
          size="small"
          :disabled="csc.saving.value"
          title="自动安装 cs-bridge 与 codex、切换 agent、配置模型代理"
          @click="csc.install"
        >
          ⬇ 安装 cs-bridge + codex
        </n-button>
      </div>
      <n-alert
        class="csc-ssh-tip"
        type="info"
        title="SSH 连接失败？"
      >
        1. 执行 <code>sudo passwd root</code> 设置或重置 root 密码；2. 在
        <code>/etc/ssh/sshd_config</code> 中设置 <code>PermitRootLogin yes</code>，重启 sshd 后重试。
      </n-alert>

      <div
        v-if="setup"
        id="csc-setup-panel"
        class="csc-setup-panel"
      >
        <template v-if="setup.phase === 'confirm'">
          <n-alert
            class="csc-setup-confirm"
            type="info"
            :show-icon="false"
          >
            <p class="csc-setup-info">
              将在 <strong>{{ cloudIp }}</strong> 上安装 csc 与 codex、切换默认 agent，装完后选择默认模型。
            </p>
            <p class="csc-setup-info csc-setup-sub">
              过程中会重启 csc cloud；若需登录会在下方给出链接，点击完成后自动继续。
            </p>
          </n-alert>
          <n-button
            id="csc-setup-go"
            size="small"
            type="primary"
            @click="csc.startSetupInstall"
          >
            开始安装
          </n-button>
          <n-button
            id="csc-setup-cancel"
            size="small"
            class="csc-setup-cancel"
            @click="csc.cancelSetup"
          >
            取消
          </n-button>
        </template>
        <template v-else-if="setup.phase === 'starting'">
          <div class="csc-setup-info">
            正在连接执行机…
          </div>
        </template>
        <template v-else-if="setup.phase === 'failed'">
          <n-alert
            class="csc-setup-fail"
            type="error"
            title="安装失败"
          >
            {{ setup.failText }}
          </n-alert>
        </template>
        <template v-else>
          <div class="csc-setup-info">
            {{ setup.title }}
          </div>
          <div
            v-for="(st, i) in setup.steps"
            :key="i"
            class="csc-step-row"
          >
            <span class="csc-step-icon">{{ st.icon }}</span>
            <span class="csc-step-title" :style="{ color: st.tone }">{{ st.title }}</span>
            <span class="csc-step-detail">{{ st.detail }}</span>
          </div>
          <n-alert
            v-if="setup.pollStop"
            class="csc-setup-fail"
            type="error"
          >
            {{ setup.pollStop }}
          </n-alert>
          <n-alert
            v-if="setup.showLoginBox"
            class="csc-login-box"
            type="warning"
            title="需要在浏览器完成登录"
          >
            <div class="csc-login-body">
              <div class="csc-login-desc">
                完成登录后会自动继续，本页无需其他操作。
              </div>
              <template v-if="setup.session?.login_url">
                <a
                  :href="setup.session?.login_url"
                  target="_blank"
                  rel="noopener"
                  class="csc-login-link"
                >{{ setup.session?.login_url }}</a>
              </template>
              <template v-else>
                <div class="csc-login-desc">
                  未识别到登录链接，请从下方执行机输出中找到链接并访问：
                </div>
              </template>
              <pre
                v-if="setup.loginLog"
                class="csc-login-log"
              >{{ setup.loginLog }}</pre>
            </div>
          </n-alert>
          <n-alert
            v-if="setup.showModelBox"
            class="csc-model-box"
            type="info"
            title="安装已完成，请选择默认模型"
          >
            <div class="csc-model-row">
              <select
                id="csc-setup-model"
                class="csc-model-select"
                :value="setup.model"
                @change="onModelUpdate(($event.target as HTMLSelectElement).value)"
              >
                <option
                  v-for="m in setup.session?.models || []"
                  :key="m"
                  :value="m"
                >{{ m }}{{ m === setup.session?.current_model ? '（当前）' : '' }}</option>
              </select>
              <n-button
                id="csc-setup-model-apply"
                size="small"
                type="primary"
                :disabled="csc.applyingModel.value"
                @click="csc.applyModel"
              >
                使用该模型
              </n-button>
            </div>
          </n-alert>
          <n-alert
            v-if="setup.showManualBox"
            class="csc-manual-box"
            type="error"
            title="需要手动处理"
          >
            <div class="csc-manual-desc">
              请登录执行机 {{ setup.session?.host }}，手动执行（点击命令可复制）：
            </div>
            <pre
              class="csc-manual-pre"
              @click="copyManualAction"
            >{{ setup.session?.manual_action }}</pre>
            <div class="csc-manual-note">
              首次初始化会打开浏览器要求登录，完成后终端显示 Login successful。然后回到本页重新点击「⬇ 安装 cs-bridge + codex」——已完成的步骤会自动跳过。
            </div>
          </n-alert>
          <n-alert
            v-if="setup.showErrBox"
            class="csc-setup-fail"
            type="error"
          >
            {{ setup.session?.error }}
          </n-alert>
        </template>
      </div>

      <div
        v-if="checkState.visible"
        id="csc-check-results"
        class="csc-check-results"
      >
        <div
          v-if="checkState.checking"
          class="csc-setup-info"
        >
          检查中…（SSH、csc、codex 依次探测）
        </div>
        <template v-else-if="checkState.error">
          <n-alert
            class="csc-setup-fail"
            type="error"
          >
            {{ checkState.error }}
          </n-alert>
        </template>
        <template v-else>
          <div class="csc-check-row">
            <div
              v-for="cell in checkCells"
              :key="cell.key"
              class="csc-check-cell"
              :style="{ borderLeftColor: cell.color }"
            >
              <div class="csc-check-title">
                <span>{{ cell.icon }} {{ cell.label }}</span>
                <span
                  class="csc-check-mark"
                  :style="{ color: cell.color }"
                >{{ cell.mark }}</span>
              </div>
              <div class="csc-check-sub">{{ cell.sub }}</div>
              <div
                v-if="cell.sub2"
                class="csc-check-sub"
              >
                {{ cell.sub2 }}
              </div>
              <template v-if="cell.extra">
                <div class="csc-check-extra">{{ cell.extra }}</div>
                <div
                  v-for="(cand, ci) in cell.candidates"
                  :key="ci"
                  class="csc-check-cand"
                >
                  v{{ cand.version }} · {{ cand.tag }} · {{ cand.path }}
                </div>
              </template>
            </div>
          </div>
          <n-alert
            v-if="!checkState.hasPassword"
            class="csc-check-hint"
            type="warning"
            :show-icon="false"
          >
            当前密码框为空，本次检查按「未填密码」进行——填上 root 密码后再检查一次，结果才准确。
          </n-alert>
        </template>
      </div>
    </div>

    <WorkspaceAgentsSection
      :state="agents"
      :open-gitlab-tab="props.openGitlabTab"
    />

    <div class="stat-card settings-card csc-legacy-card">
      <div class="csc-legacy-head">
        <h3 class="settings-card-title">旧版 SSH 调用方式</h3>
        <n-button
          id="csc-legacy-toggle"
          size="small"
          :aria-expanded="legacyOpen"
          aria-controls="csc-legacy-body"
          @click="toggleLegacy"
        >
          <template #icon>
            <component :is="legacyOpen ? ChevronUp : ChevronDown" :size="13" />
          </template>
          {{ legacyOpen ? '收起 ▴' : '展开 ▾' }}
        </n-button>
      </div>
      <n-alert
        class="csc-legacy-intro"
        type="info"
        :show-icon="false"
      >
        平台直接 SSH 到执行机运行 csc 的旧路径，与工作区 Agent 无关，仅作为兼容兜底；快捷操作按钮也在本卡片配置。
      </n-alert>

      <div
        v-show="legacyOpen"
        id="csc-legacy-body"
        class="csc-legacy-body"
      >
        <div class="settings-field">
          <label>执行命令格式</label>
          <pre class="csc-cmd-pre">export IS_SANDBOX=1;csc --plugin-dir {路径}/reliability_helper --dangerously-skip-permissions -p "{提示词}"</pre>
        </div>
        <div class="settings-field">
          <label for="csc-plugin-dir">reliability_helper 存放路径</label>
          <n-input
            v-model:value="pluginDir"
            size="small"
            placeholder="/config/.openclaw/reliability_helper"
            :input-props="{ id: 'csc-plugin-dir' }"
          />
        </div>
        <div class="csc-actions">
          <n-button
            size="small"
            :disabled="csc.testing.value"
            @click="csc.testConnection"
          >
            <template #icon>
              <Search :size="13" />
            </template>
            测试连接（跑一次 csc）
          </n-button>
          <span
            id="csc-connection-status"
            class="csc-connection-status"
            :style="{ color: connection.tone }"
          >{{ connection.text }}</span>
        </div>
        <pre
          v-if="serverTip.visible"
          id="csc-server-tip"
          class="csc-server-tip"
        >{{ serverTip.text }}</pre>
        <n-alert
          class="csc-ssh-tip"
          type="info"
          :show-icon="false"
        >
          测试连接会在执行机上实际运行一次 <code>csc -p "hi"</code>，同时检查 SSH 登录、插件目录、csc 安装与 API 可达性。
        </n-alert>

        <div class="csc-quick-section">
          <div class="csc-quick-title">⚡ 快捷操作按钮</div>
          <n-alert
            class="csc-quick-help"
            type="info"
            :show-icon="false"
          >
            <p class="csc-quick-desc">
              配置 AI 助手页面的快捷操作按钮，点击按钮即可发送预设提示词。
            </p>
            <ul class="csc-quick-help-list">
              <li>勾选「全局」：所有用户可用，配置保存在服务端；已设为全局的按钮不可在此修改。</li>
              <li>不勾选：仅自己使用，配置保存在本机浏览器。</li>
              <li>图标支持 emoji，最多 4 个字符。</li>
            </ul>
          </n-alert>
          <div class="csc-quick-head">
            <span>按钮列表</span>
            <n-button
              id="qa-add"
              size="small"
              @click="props.ai.addQuickAction"
            >
              <template #icon>
                <Plus :size="13" />
              </template>
              添加
            </n-button>
          </div>
          <div id="quick-actions-list">
            <div
              v-for="(row, index) in props.ai.quickActions.value"
              :key="row.key"
              class="quick-action-item"
            >
              <input
                :id="`qa-global-${index}`"
                type="checkbox"
                :checked="row.isGlobal"
                :disabled="row.isGlobal"
                :title="row.isGlobal ? '全局配置，不可更改' : '勾选=所有用户使用(全局)，不勾选=仅自己使用(本地)'"
                @change="onQuickGlobal(index, ($event.target as HTMLInputElement).checked, $event)"
              >
              <input
                :id="`qa-icon-${index}`"
                v-model="row.icon"
                type="text"
                class="qa-icon-input"
                placeholder="图标"
                maxlength="4"
              >
              <input
                :id="`qa-label-${index}`"
                v-model="row.label"
                type="text"
                class="qa-label-input"
                placeholder="标签名称"
              >
              <input
                :id="`qa-prompt-${index}`"
                v-model="row.prompt"
                type="text"
                class="qa-prompt-input"
                placeholder="提示词"
              >
              <n-button
                size="small"
                quaternary
                type="error"
                aria-label="删除"
                @click="onQuickRemove(index)"
              >
                <template #icon>
                  <Trash2 :size="13" />
                </template>
              </n-button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.csc-heading-note {
  color: var(--t3);
  font-size: var(--fs-12, 12px);
}

.csc-secret-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.csc-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.csc-ssh-tip {
  margin-top: 10px;
}

.csc-ssh-tip code {
  padding: 1px 4px;
  border-radius: var(--radius-3, 3px);
  background: var(--surface-3);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
}

.csc-setup-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-8, 8px);
  background: var(--surface-2);
}

.csc-setup-confirm {
  margin-bottom: 10px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.csc-setup-confirm .csc-setup-info {
  margin: 0;
}

.csc-setup-confirm .csc-setup-info + .csc-setup-info {
  margin-top: 4px;
}

.csc-setup-info {
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.csc-setup-sub {
  margin-bottom: 10px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.csc-setup-fail {
  margin-top: 6px;
}

.csc-setup-cancel {
  margin-left: 8px;
}

.csc-step-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
}

.csc-step-icon {
  flex: 0 0 16px;
  font-size: var(--fs-12, 12px);
}

.csc-step-title {
  flex: 0 0 200px;
  font-size: var(--fs-12, 12px);
}

.csc-step-detail {
  flex: 1;
  min-width: 0;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  word-break: break-all;
}

.csc-login-box {
  margin-top: 10px;
}

.csc-login-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.csc-login-desc {
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.csc-login-link {
  color: var(--c);
  font-size: var(--fs-12, 12px);
  word-break: break-all;
}

.csc-login-log {
  margin: 2px 0 0;
  padding: 8px;
  max-height: 200px;
  overflow: auto;
  border-radius: var(--radius-6, 6px);
  background: var(--surface-1);
  color: var(--t2);
  font-size: var(--fs-10, 10px);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: all;
}

.csc-model-box {
  margin-top: 10px;
}

.csc-model-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.csc-model-select {
  padding: 4px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  background: var(--surface-3);
  color: var(--t);
  font-size: var(--fs-12, 12px);
}

.csc-manual-box {
  margin-top: 10px;
}

.csc-manual-desc {
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.csc-manual-pre {
  margin: 6px 0;
  padding: 8px;
  border-radius: var(--radius-6, 6px);
  background: var(--surface-1);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
  white-space: pre-wrap;
  word-break: break-all;
  cursor: pointer;
}

.csc-manual-note {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  line-height: 1.6;
}

.csc-check-results {
  margin-top: 12px;
}

.csc-check-row {
  display: flex;
  gap: 8px;
}

.csc-check-cell {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border-left: 3px solid var(--bd);
  border-radius: var(--radius-8, 8px);
  background: var(--surface-2);
}

.csc-check-title {
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-semibold, 600);
  margin-bottom: 4px;
}

.csc-check-mark {
  margin-left: 4px;
}

.csc-check-sub {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  word-break: break-all;
}

.csc-check-extra {
  margin-top: 4px;
  color: var(--t3);
  font-size: var(--fs-10, 10px);
}

.csc-check-cand {
  color: var(--t3);
  font-size: var(--fs-10, 10px);
  word-break: break-all;
}

.csc-check-hint {
  margin-top: 8px;
}

.csc-legacy-card {
  margin-top: 20px;
}

.csc-legacy-intro {
  margin: 0 0 14px;
}

.csc-legacy-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.csc-legacy-body {
  margin-top: 16px;
}

.csc-cmd-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-6, 6px);
  background: var(--surface-3);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
  white-space: pre-wrap;
  word-break: break-all;
}

.csc-connection-status {
  font-size: var(--fs-12, 12px);
}

.csc-server-tip {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-6, 6px);
  background: var(--surface-3);
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  white-space: pre-wrap;
  word-break: break-all;
}

.csc-quick-section {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--bd);
}

.csc-quick-title {
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
  margin-bottom: 8px;
}

.csc-quick-help {
  margin: 0 0 12px;
}

.csc-quick-desc {
  margin: 0;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.csc-quick-help-list {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.csc-quick-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.quick-action-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 8px;
  border-radius: var(--radius-8, 8px);
  background: var(--surface-3);
}

.qa-icon-input {
  width: 60px;
  padding: 5px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-12, 12px);
  text-align: center;
}

.qa-label-input {
  width: 120px;
  padding: 5px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-12, 12px);
}

.qa-prompt-input {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-12, 12px);
}
</style>
