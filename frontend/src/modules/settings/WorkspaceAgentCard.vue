<script setup lang="ts">
/**
 * 工作区 Agent 卡片：公共模板（能力组 / 变量需求） + 我的执行机（机器信息 / 能力部署 / 调试 / 环境变量）。
 * 对应原 settings.js 的 renderWorkspaceAgents 每张卡片与能力状态 / 调试面板 / 知识注入块。
 */
import { computed } from 'vue';
import { NAlert, NButton, NInput } from 'naive-ui';
import EnvRequirementEditor from './EnvRequirementEditor.vue';
import WorkspaceKnowledgeTable from './WorkspaceKnowledgeTable.vue';
import WorkspaceDebugPanel from './WorkspaceDebugPanel.vue';
import {
  SHENMA_WORKFLOW_WEB_URL,
  credentialHostsFromRequirements,
  envTypeDangerous,
  envTypeLabel,
  envTypeTitle,
  isWorkspaceOwner,
  itemKindLabel,
  platformFieldLabel,
  type EnvRequirement,
} from './settingsModel';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';
import type { WorkspaceAgent } from '../../api/settings';

const props = defineProps<{
  state: WorkspaceAgentsState;
  agent: WorkspaceAgent;
  openGitlabTab: () => void;
}>();

const rt = computed(() => props.agent.my_runtime || null);
const mine = computed<boolean>(() => isWorkspaceOwner(props.agent, props.state.me.value));
const canModify = computed<boolean>(() => mine.value);
const canDelete = computed<boolean>(() => mine.value && !props.agent.is_builtin);
const items = computed(() => props.state.itemsOf(props.agent));
const skillCount = computed(() => items.value.filter((it) => it.type !== 'plugin').length);
const pluginCount = computed(() => items.value.filter((it) => it.type === 'plugin').length);
const groupSummary = computed<string>(() => {
  if (!items.value.length) return '';
  return `（${skillCount.value} 个技能${pluginCount.value ? ` · ${pluginCount.value} 个插件` : ''}）`;
});
const requiredVars = computed<EnvRequirement[]>(() => props.state.envRequiredOf(props.agent));
const envBound = computed<number>(() => props.state.envBoundCount(props.agent));
const envAllBound = computed<boolean>(() => requiredVars.value.length > 0 && envBound.value >= requiredVars.value.length);
const autoInfo = computed(() => props.state.autoSummaryOf(props.agent));
const skillStatus = computed(() => props.state.skillStatusOf(props.agent.id));
const syncState = computed(() => props.state.syncStateOf(props.agent.id));
const baseline = computed(() => props.state.baselineOf(props.agent.id));
const scopeChips = computed<string[]>(() => props.state.scopeChipsOf(props.agent));
const selectedScope = computed<string[]>(() => props.state.scopeTagsOf(props.agent.id));
const skillHint = computed(() => props.state.skillHintOf(props.agent.id));
const scopeHintText = computed<string>(() =>
  selectedScope.value.length ? `已选：${selectedScope.value.join('、')}` : '未选使用场景 = 全部',
);
const knowledgeTypes = computed(() => props.state.knowledgeTypesOf(props.agent.id));
const machSummary = computed<string>(() => (rt.value ? props.state.machSummaryOf(rt.value) : ''));
const showDeployBlock = computed<boolean>(
  () => !!rt.value && rt.value.init_status === 'ok' && items.value.length > 0,
);
const skillsAttr = computed<string>(() =>
  (props.agent.skills || []).map((s) => String(s)).join(','),
);
const initBusy = computed<boolean>(() => props.state.isBusy(`init-${props.agent.id}`));
const baselineBusy = computed<boolean>(() => props.state.isBusy(`baseline-${props.agent.id}`));
const toolsBusy = computed<boolean>(() => props.state.isBusy(`tools-${props.agent.id}`));
const restartBusy = computed<boolean>(() => props.state.isBusy(`restart-${props.agent.id}`));
const repairBusy = computed<boolean>(() => props.state.isBusy(`repair-${props.agent.id}`));
const saveReqBusy = computed<boolean>(() => props.state.isBusy(`save-req-${props.agent.id}`));
const syncBusy = computed<boolean>(() => syncState.value.visible);

const runtimeRows = computed<[string, string][]>(() => {
  const r = rt.value;
  if (!r) return [];
  return [
    ['执行机 IP', r.cloud_ip || ''],
    ['设备 ID', r.device_id || ''],
    ['Daemon ID', r.daemon_id || ''],
    ['工作空间 ID', r.workspace_id || ''],
    ['工作空间名', r.workspace_name || ''],
    ['工作空间路径', r.workspace_path || ''],
    ['codex 版本', r.codex_version || ''],
    ['cs-cloud 版本', r.cs_cloud_version || ''],
    ['版本检测', r.tools_checked_at ? props.state.formatDate(r.tools_checked_at) : ''],
    ['上次初始化', r.last_init_at ? props.state.formatDate(r.last_init_at) : ''],
  ];
});

const editRows = computed<EnvRequirement[]>({
  get: () => props.state.editRowsOf(props.agent),
  set: (next) => {
    props.state.editRows[props.agent.id] = next;
  },
});

function setSkillInput(value: string): void {
  props.state.setSkillInput(props.agent.id, value);
}

function addSkill(): void {
  void props.state.addSkill(props.agent.id);
}

function refreshSkillCheck(): void {
  void props.state.refreshSkillCheck(props.agent.id);
}

function removeSkill(slug: string): void {
  void props.state.removeSkill(props.agent.id, slug);
}

function editSkillTags(slug: string, tags: string[]): void {
  void props.state.editSkillTags(props.agent.id, slug, tags);
}

function toggleItemType(slug: string, type: string | undefined): void {
  void props.state.toggleItemType(props.agent.id, slug, type);
}

function saveRequirements(): void {
  void props.state.saveRequirements(props.agent.id);
}

function initRuntime(): void {
  void props.state.initRuntime(props.agent.id);
}

function baselineCheck(): void {
  void props.state.baselineCheck(props.agent.id);
}

function restartAgent(): void {
  void props.state.restartAgent(props.agent.id);
}

function repairAgent(): void {
  void props.state.repairAgent(props.agent.id);
}

function toolsRefresh(): void {
  void props.state.toolsRefresh(props.agent.id);
}

function deleteAgent(): void {
  void props.state.deleteAgent(props.agent.id);
}

function syncSkills(): void {
  props.state.syncSkills(props.agent.id);
}

function openAutoUpdate(): void {
  void props.state.openAutoUpdate(props.agent.id);
}

function toggleScopeTag(tag: string): void {
  void props.state.toggleScopeTag(props.agent.id, tag);
}

function onForceChange(value: boolean): void {
  props.state.setSyncForce(props.agent.id, value);
}

function declSourceText(req: EnvRequirement): string {
  return req.source === 'platform' ? platformFieldLabel(req.platform) || req.platform || '?' : '凭据';
}

function declSourceTitle(req: EnvRequirement): string {
  return req.source === 'platform'
    ? `平台按 aTrust 登录态直接提供（取字段：${req.platform || '?'}），无需配置凭据`
    : '使用者各自选一条凭据，平台从凭据库取 secret';
}

function declTarget(req: EnvRequirement): string {
  return props.state.envTargetOf(req, knowledgeTypes.value);
}

const declCredHosts = computed<string[]>(() => credentialHostsFromRequirements(requiredVars.value));
</script>

<template>
  <div
    class="wa-item"
    :data-id="agent.id"
    :data-builtin="agent.is_builtin ? 1 : 0"
    :data-skills="skillsAttr"
  >
    <div class="wa-item-head">
      <div class="wa-item-title">
        <strong class="wa-item-name">{{ agent.name }}</strong>
        <span
          v-if="agent.is_builtin"
          class="wa-builtin-badge"
        >预置</span>
        <div class="wa-item-meta">
          路径: <code>{{ agent.work_path || '—' }}</code> · 使用者:
          <code>{{ agent.user_count || 0 }}</code> 人
        </div>
      </div>
      <n-button
        v-if="canDelete"
        size="small"
        text
        type="error"
        class="wa-delete-btn"
        @click="deleteAgent"
      >
        删除模板
      </n-button>
    </div>

    <div class="wa-template">
      <div class="wa-template-head">
        <span class="wa-template-title">公共模板</span>
        <span class="wa-template-hint">所有使用者共用这一份 · 改了影响所有人</span>
        <span
          v-if="agent.owner_id"
          class="wa-template-owner"
        >维护人 <code>{{ agent.owner_id }}</code></span>
        <span
          v-else
          class="wa-template-owner"
        >创建人 <code>{{ agent.created_by || '—' }}</code></span>
      </div>

      <div class="wa-group-head">
        <span>能力组</span>
        <span class="wa-group-count">{{ groupSummary }}</span>
      </div>

      <div class="wa-skill-wrap">
        <div
          v-if="!items.length"
          class="wa-skill-empty"
        >
          （空）
        </div>
        <div
          v-else
          class="wa-skill-list"
        >
          <div
            v-for="it in items"
            :key="it.slug"
            class="wa-skill-row"
            :data-slug="it.slug"
            :data-type="it.type === 'plugin' ? 'plugin' : 'skill'"
            :data-tags="(it.tags || []).join(',')"
          >
            <button
              v-if="canModify"
              type="button"
              class="wa-type"
              :class="it.type === 'plugin' ? 'is-plugin' : 'is-skill'"
              :title="`当前按${itemKindLabel(it.type)}安装；点击改为${itemKindLabel(it.type === 'plugin' ? 'skill' : 'plugin')}`"
              @click="toggleItemType(it.slug, it.type)"
            >
              {{ itemKindLabel(it.type) }}
            </button>
            <span
              v-else
              class="wa-type"
              :title="`安装类型：${itemKindLabel(it.type)}`"
            >{{ itemKindLabel(it.type) }}</span>
            <span
              class="wa-skill-name"
              :title="it.slug"
            >{{ it.slug }}</span>
            <span
              v-if="(it.tags || []).length"
              class="wa-tags"
            >
              <span
                v-for="tag in (it.tags || []).slice(0, 2)"
                :key="tag"
                class="wa-tag"
              >{{ tag }}</span>
              <span
                v-if="(it.tags || []).length > 2"
                class="wa-tag wa-tag-more"
                :title="(it.tags || []).join('、')"
              >+{{ (it.tags || []).length - 2 }}</span>
            </span>
            <span
              v-if="canModify"
              class="wa-skill-tools"
            >
              <button
                type="button"
                class="wa-icon-btn"
                title="设置使用场景（说明它用在哪里）"
                aria-label="设置使用场景"
                @click="editSkillTags(it.slug, it.tags || [])"
              >✎</button>
              <button
                type="button"
                class="wa-icon-btn wa-skill-remove"
                title="从能力组移除"
                aria-label="移除"
                @click="removeSkill(it.slug)"
              >×</button>
            </span>
          </div>
        </div>
      </div>

      <details class="wa-fold wa-template-fold">
        <summary>模板配置（添加能力 / 变量需求 {{ requiredVars.length }} 项）</summary>
        <div class="wa-fold-body">
          <template v-if="canModify">
            <div class="wa-skill-add-row">
              <n-input
                class="wa-skill-input"
                size="small"
                :value="state.skillInputValue(agent.id)"
                placeholder="能力名（hub slug），回车添加"
                @update:value="setSkillInput"
                @keyup.enter="addSkill"
                @blur="refreshSkillCheck"
              />
              <n-button
                size="small"
                class="wa-skill-add-btn"
                @click="addSkill"
              >
                + 添加
              </n-button>
              <span
                class="wa-skill-hint"
                :style="{ color: skillHint.tone }"
              >{{ skillHint.text }}</span>
            </div>
          </template>
          <div
            v-else
            class="wa-skill-readonly"
          >你不是维护人，能力组不可改（请联系上面的维护人）。</div>
          <n-alert
            class="wa-skill-note"
            type="info"
            :show-icon="false"
          >
            当前只支持添加在
            <a
              :href="SHENMA_WORKFLOW_WEB_URL"
              target="_blank"
              rel="noopener noreferrer"
            >shenma 工作流 web</a>
            中已存在的能力，填写对应的 slug 即可。
          </n-alert>

          <div class="wa-env-section">
            <div class="wa-env-head">
              <span class="wa-env-req-title">需要哪些环境变量</span>
              <span class="wa-env-req-hint">模板声明需求 · 所有人共用</span>
            </div>
            <template v-if="canModify">
              <EnvRequirementEditor v-model:rows="editRows" />
              <div class="wa-env-save-row">
                <n-button
                  size="small"
                  type="primary"
                  :disabled="saveReqBusy"
                  @click="saveRequirements"
                >
                  {{ saveReqBusy ? '保存中…' : '保存变量需求' }}
                </n-button>
              </div>
            </template>
            <template v-else>
              <div
                v-if="!requiredVars.length"
                class="wa-env-empty"
              >本模板没有声明需要任何环境变量</div>
              <div
                v-else
                class="wa-decl-table"
              >
                <div class="wa-decl-row wa-decl-head">
                  <span>变量</span>
                  <span>来源</span>
                  <span>注入方式</span>
                  <span>落点</span>
                  <span>说明</span>
                </div>
                <div
                  v-for="req in requiredVars"
                  :key="req.env_var"
                  class="wa-decl-row"
                >
                  <span><code>{{ req.env_var }}</code></span>
                  <span
                    :style="{ color: req.source === 'platform' ? 'var(--g)' : 'var(--t2)' }"
                    :title="declSourceTitle(req)"
                  >{{ declSourceText(req) }}</span>
                  <span
                    :style="{ color: envTypeDangerous(req.type) ? 'var(--y)' : 'var(--t2)' }"
                    :title="envTypeTitle(req.type)"
                  >{{ envTypeLabel(req.type, knowledgeTypes) }}</span>
                  <span
                    class="wa-decl-target"
                    :title="declTarget(req)"
                  >{{ declTarget(req) }}</span>
                  <span
                    class="wa-decl-desc"
                    :title="req.description || ''"
                  >{{ req.description || '—' }}</span>
                </div>
              </div>
              <div
                v-if="declCredHosts.length"
                class="wa-decl-hosts"
              >
                凭据主机：<code>{{ declCredHosts.join('、') }}</code>
              </div>
            </template>
          </div>
        </div>
      </details>
    </div>

    <div class="wa-runtime">
      <div class="wa-runtime-head">
        <span class="wa-runtime-title">我的执行机</span>
        <span class="wa-runtime-hint">只在你自己的机器上生效 · 不影响他人</span>
        <span
          class="wa-runtime-badge"
          :class="agent.ready ? 'is-ready' : rt && rt.init_status === 'failed' ? 'is-failed' : 'is-uninit'"
        >{{ agent.ready ? rt?.cloud_ip || '已就绪' : rt && rt.init_status === 'failed' ? '初始化失败' : '未初始化' }}</span>
      </div>

      <div class="wa-machine-head">
        <span>机器信息</span>
        <n-button
          size="small"
          :disabled="initBusy"
          @click="initRuntime"
        >
          {{ rt ? '重新连接/初始化' : '在我的执行机上初始化' }}
        </n-button>
      </div>

      <details
        v-if="rt"
        class="wa-fold wa-mach"
      >
        <summary>{{ machSummary }}</summary>
        <div class="wa-fold-body">
          <div class="wa-runtime-table">
            <div class="wa-runtime-row wa-runtime-headrow">
              <span class="wa-runtime-label">项目</span>
              <span class="wa-runtime-value-head">
                值
                <n-button
                  size="tiny"
                  :disabled="toolsBusy"
                  title="SSH 探测 codex / cs-cloud 当前版本并更新此表，不重做初始化、不动技能"
                  @click="toolsRefresh"
                >
                  刷新信息
                </n-button>
              </span>
            </div>
            <div
              v-for="row in runtimeRows"
              :key="row[0]"
              class="wa-runtime-row"
            >
              <span class="wa-runtime-label">{{ row[0] }}</span>
              <code
                class="wa-runtime-value"
                :style="{ color: row[1] ? 'var(--t)' : 'var(--y)' }"
              >{{ row[1] || '—' }}</code>
            </div>
            <div
              class="wa-runtime-row wa-agent-baseline"
              :data-wa-id="agent.id"
            >
              <span class="wa-runtime-label">cs-cloud 默认 agent</span>
              <span class="wa-baseline-cell">
                <code
                  class="wa-agent-baseline-val"
                  :style="{ color: baseline.tone }"
                >{{ baseline.text }}</code>
                <span
                  class="wa-agent-baseline-info"
                  :title="baseline.title"
                >i</span>
                <n-button
                  size="tiny"
                  :disabled="baselineBusy"
                  title="检查并记录：SSH 到执行机执行 config agent 读当前值，不纠正、不重启；结果存入记录，刷新后仍可见"
                  @click="baselineCheck"
                >
                  检查
                </n-button>
                <n-button
                  size="tiny"
                  :disabled="restartBusy"
                  title="重启执行机上的 codex 子进程，让它重读配置。当前正在跑的会话会中断；daemon 不受影响"
                  @click="restartAgent"
                >
                  重启 codex
                </n-button>
                <n-button
                  size="tiny"
                  type="error"
                  :disabled="repairBusy"
                  title="执行机异常时用：升级 cs-cloud → 纠正默认 agent 为 codex → 重启 codex → 重启 daemon。最后一步会让该机器所有会话中断。任一步失败即停止并报告"
                  @click="repairAgent"
                >
                  修复
                </n-button>
              </span>
            </div>
          </div>
          <div
            v-if="rt.init_error"
            class="wa-init-error"
          >
            ⚠️ {{ rt.init_error }}
          </div>
        </div>
      </details>

      <n-alert
        v-else
        class="wa-no-runtime"
        type="info"
        :show-icon="false"
      >
        还没有在你自己的机器上初始化过这个工作区，因此暂无运行信息。点击上方「在我的执行机上初始化」连接一台机器后，IP、设备 ID、版本等字段才会显示。
      </n-alert>

      <template v-if="showDeployBlock && rt">
        <div class="wa-deploy">
          <div class="wa-deploy-head">
            <span class="wa-deploy-title">能力部署</span>
            <n-button
              size="small"
              :disabled="syncBusy"
              title="SSH 到这台执行机，用 cs-cloud skillhub 安装/升级能力组里的技能与插件"
              @click="syncSkills"
            >
              {{ syncBusy ? '更新中…' : '↻ 更新能力到执行机' }}
            </n-button>
            <n-button
              size="small"
              class="wa-auto-btn"
              :class="autoInfo.enabled ? (autoInfo.paused ? 'is-paused' : 'is-on') : ''"
              title="定时把模板能力组同步到这台执行机；与调试模式互斥"
              @click="openAutoUpdate"
            >
              自动更新 {{ autoInfo.label }}
            </n-button>
            <span class="wa-sync-hint" />
          </div>

          <div
            class="wa-scope-tags"
            :data-id="agent.id"
          >
            <span class="wa-scope-label">能力使用场景</span>
            <template v-if="scopeChips.length">
              <button
                v-for="tag in scopeChips"
                :key="tag"
                type="button"
                class="wa-scope-tag"
                :class="{ 'is-on': selectedScope.includes(tag) }"
                :data-tag="tag"
                :title="(agent.items || []).some((it) => (it.tags || []).includes(tag)) ? '' : '模板里已经没有这个标签，点一下可取消选择'"
                @click="toggleScopeTag(tag)"
              >
                {{ tag }}
              </button>
            </template>
            <span
              v-else
              class="wa-scope-empty"
            >模板里的条目还没设置使用场景（在公共模板的条目上点 ✎ 可添加）</span>
            <span class="wa-scope-hint">{{ scopeHintText }}</span>
          </div>

          <label
            class="wa-force-label"
            title="只影响「更新能力到执行机」：勾选后即使本机版本与平台一致，也会重新下载并覆盖安装"
          >
            <input
              type="checkbox"
              class="wa-force"
              :data-id="agent.id"
              :checked="state.isSyncForce(agent.id)"
              @change="onForceChange(($event.target as HTMLInputElement).checked)"
            >
            强制覆盖（即使已是最新版本也重新下载）
          </label>

          <div
            v-if="syncState.visible || syncState.step"
            class="wa-sync-progress"
            :data-id="agent.id"
          >
            <div class="wa-sync-bar-wrap">
              <div
                class="wa-sync-bar"
                :style="{
                  width: syncState.total > 0 ? `${Math.min(100, Math.round((syncState.done / syncState.total) * 100))}%` : '100%',
                  opacity: syncState.total > 0 ? '1' : '.35',
                }"
              />
            </div>
            <div
              class="wa-sync-step"
              :style="{ color: syncState.stepTone }"
            >{{ syncState.step }}</div>
            <div
              v-if="syncState.errorHead || syncState.errorDetail"
              class="wa-sync-fail"
            >
              <div v-if="syncState.errorHead">{{ syncState.errorHead }}</div>
              <ul v-if="syncState.errorLines.length">
                <li
                  v-for="(line, i) in syncState.errorLines"
                  :key="i"
                >{{ line }}</li>
              </ul>
              <pre
                v-if="syncState.errorDetail"
                class="wa-sync-fail-detail"
              >{{ syncState.errorDetail }}</pre>
            </div>
          </div>

          <div
            class="wa-skill-status"
            :data-id="agent.id"
          >
            <div :style="{ color: skillStatus.tone }">{{ skillStatus.text }}</div>
            <div
              v-if="skillStatus.items.length || skillStatus.note"
              class="wa-skill-detail"
            >
              <details>
                <summary>明细（{{ skillStatus.items.length }}）</summary>
                <ul>
                  <li
                    v-for="item in skillStatus.items"
                    :key="item.slug"
                    :class="`is-${item.state}`"
                  >{{ item.slug }} · {{ item.text }}</li>
                </ul>
                <div
                  v-if="skillStatus.note"
                  class="wa-skill-detail-note"
                >{{ skillStatus.note }}</div>
              </details>
            </div>
          </div>

          <WorkspaceDebugPanel
            :state="state"
            :agent-id="agent.id"
            :auto-on="!!(rt && rt.auto_update_enabled)"
          />
        </div>
      </template>

      <details
        v-if="requiredVars.length"
        class="wa-fold wa-env-fold"
        :open="!envAllBound"
      >
        <summary>环境变量（已配 {{ envBound }}/{{ requiredVars.length }}）</summary>
        <div class="wa-env-fold-body">
          <n-alert
            class="wa-env-note"
            type="info"
            :show-icon="false"
          >
            为每个需要的变量选择一条你的凭据（可只配置用得到的，留空的不会注入）；平台按模板声明的注入方式写入这台机器。
          </n-alert>
          <n-alert
            v-if="!agent.ready"
            class="wa-env-not-ready"
            type="warning"
            :show-icon="false"
          >
            这台机器尚未初始化成功——请先在上方配好凭据并点击「在我的执行机上初始化」，注入才会生效。
          </n-alert>
          <WorkspaceKnowledgeTable
            :state="state"
            :agent="agent"
            :open-gitlab-tab="openGitlabTab"
          />
        </div>
      </details>
    </div>
  </div>
</template>

<style scoped>
.wa-item {
  margin-bottom: var(--space-14, 14px);
  border: 1px solid var(--bd);
  border-radius: var(--radius-12, 12px);
  background: var(--surface-2);
  overflow: hidden;
}

.wa-item-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-12, 12px);
  padding: var(--space-12, 12px) var(--space-16, 16px);
  background: var(--surface-3);
  border-bottom: 1px solid var(--bd);
}

.wa-item-title {
  flex: 1;
  min-width: 0;
}

.wa-item-name {
  color: var(--t);
  font-size: var(--fs-14, 14px);
}

.wa-builtin-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: var(--radius-4, 4px);
  border: 1px solid var(--c);
  color: var(--c);
  font-size: var(--fs-11, 11px);
}

.wa-item-meta {
  margin-top: 4px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-item-meta code {
  color: var(--t2);
}

.wa-template {
  padding: var(--space-12, 12px) var(--space-16, 16px);
  background: var(--surface-1);
  border-left: 3px solid var(--c);
  border-bottom: 1px solid var(--bd);
}

.wa-template-head,
.wa-runtime-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.wa-template-title {
  color: var(--c);
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-semibold, 600);
}

.wa-runtime-title {
  color: var(--g);
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-semibold, 600);
}

.wa-template-hint,
.wa-runtime-hint {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-template-owner {
  margin-left: auto;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-runtime-badge {
  margin-left: auto;
  font-size: var(--fs-11, 11px);
  border-radius: var(--radius-4, 4px);
  padding: 0 5px;
  border: 1px solid var(--bd);
  color: var(--t3);
}

.wa-runtime-badge.is-ready {
  color: var(--g);
  border-color: var(--g);
}

.wa-runtime-badge.is-failed {
  color: var(--r);
  border-color: var(--r);
}

.wa-group-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.wa-group-count {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-skill-wrap {
  margin-bottom: 8px;
}

.wa-skill-empty {
  color: var(--t3);
  font-size: var(--fs-12, 12px);
}

.wa-skill-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wa-skill-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 24px;
}

.wa-type {
  padding: 0 6px;
  border-radius: var(--radius-4, 4px);
  font-size: var(--fs-11, 11px);
  border: 1px solid var(--bd);
  background: var(--surface-2);
  color: var(--t3);
  cursor: default;
}

.wa-type.is-editable {
  cursor: pointer;
  color: var(--c);
  border-color: var(--c);
}

.wa-type.is-plugin {
  color: var(--y);
  border-color: var(--y);
}

.wa-skill-name {
  color: var(--t);
  font-size: var(--fs-12, 12px);
  font-family: var(--mono, monospace);
}

.wa-tags {
  display: inline-flex;
  gap: 4px;
}

.wa-tag {
  padding: 0 5px;
  border-radius: var(--radius-4, 4px);
  background: var(--surface-3);
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-tag-more {
  color: var(--t3);
}

.wa-skill-tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.wa-icon-btn {
  padding: 0 4px;
  border: none;
  background: transparent;
  color: var(--t3);
  cursor: pointer;
  font-size: var(--fs-12, 12px);
}

.wa-icon-btn:hover {
  color: var(--c);
}

.wa-skill-remove:hover {
  color: var(--r);
}

.wa-fold summary {
  cursor: pointer;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-fold-body {
  margin-top: 8px;
}

.wa-skill-add-row,
.wa-env-save-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}

.wa-skill-input {
  width: 220px;
}

.wa-skill-hint {
  font-size: var(--fs-11, 11px);
}

.wa-skill-readonly {
  margin-bottom: 8px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-skill-note {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-skill-note a {
  color: var(--c);
}

.wa-env-section {
  margin-top: var(--space-12, 12px);
  padding-top: var(--space-10, 10px);
  border-top: 1px solid var(--bd);
}

.wa-env-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.wa-env-req-title {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-semibold, 600);
}

.wa-env-req-hint {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-env-empty {
  color: var(--t3);
  font-size: var(--fs-12, 12px);
}

.wa-decl-row {
  display: grid;
  grid-template-columns: minmax(120px, 1.2fr) minmax(80px, 0.8fr) minmax(90px, 0.9fr) minmax(110px, 1fr) minmax(120px, 1.2fr);
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px solid var(--bd);
  font-size: var(--fs-12, 12px);
}

.wa-decl-head {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  font-weight: var(--fw-500, 500);
}

.wa-decl-target {
  color: var(--t3);
  font-family: var(--mono, monospace);
  font-size: var(--fs-10, 10px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wa-decl-desc {
  color: var(--t3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wa-decl-hosts {
  margin-top: 6px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-runtime {
  padding: var(--space-12, 12px) var(--space-16, 16px);
}

.wa-machine-head,
.wa-deploy-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-semibold, 600);
}

.wa-deploy {
  margin-top: var(--space-14, 14px);
  padding-top: var(--space-12, 12px);
  border-top: 1px solid var(--bd);
}

.wa-deploy-title {
  font-weight: var(--fw-semibold, 600);
}

.wa-sync-hint {
  font-size: var(--fs-11, 11px);
}

.wa-scope-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.wa-scope-label {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-scope-tag {
  padding: 1px 8px;
  border-radius: var(--radius-9, 9px);
  border: 1px solid var(--bd);
  background: transparent;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  cursor: pointer;
}

.wa-scope-tag.is-on {
  border-color: var(--c);
  color: var(--c);
}

.wa-scope-empty,
.wa-scope-hint {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-force-label {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  cursor: pointer;
  margin-bottom: 6px;
}

.wa-sync-progress {
  margin-bottom: 6px;
}

.wa-sync-bar-wrap {
  height: 3px;
  background: var(--surface-3);
  border-radius: var(--radius-2, 2px);
  overflow: hidden;
  display: none;
}

.wa-sync-bar {
  height: 3px;
  background: var(--c);
  transition: width .3s;
}

.wa-sync-step {
  font-size: var(--fs-11, 11px);
  margin-top: 3px;
}

.wa-sync-fail {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-6, 6px);
  background: var(--surface-3);
  border: 1px solid var(--r);
  color: var(--r);
  font-size: var(--fs-11, 11px);
  line-height: 1.7;
}

.wa-sync-fail ul {
  margin: 4px 0 0 16px;
  padding: 0;
}

.wa-sync-fail-detail {
  margin: 4px 0 0;
  padding: 6px 8px;
  border-radius: var(--radius-4, 4px);
  background: var(--surface-1);
  border: 1px solid var(--bd);
  font-size: var(--fs-10, 10px);
  max-height: 120px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--t2);
}

.wa-skill-status {
  font-size: var(--fs-11, 11px);
  margin-bottom: 6px;
}

.wa-skill-detail {
  margin-top: 4px;
}

.wa-skill-detail ul {
  margin: 4px 0 0 16px;
  padding: 0;
  list-style: disc;
}

.wa-skill-detail li.is-missing {
  color: var(--r);
}

.wa-skill-detail li.is-outdated {
  color: var(--y);
}

.wa-skill-detail li.is-current {
  color: var(--t2);
}

.wa-skill-detail-note {
  color: var(--t3);
  font-size: var(--fs-10, 10px);
}

.wa-runtime-table {
  border: 1px solid var(--bd);
  border-radius: var(--radius-6, 6px);
  overflow: hidden;
  margin-bottom: var(--space-10, 10px);
  font-size: var(--fs-12, 12px);
}

.wa-runtime-row {
  display: grid;
  grid-template-columns: minmax(110px, 0.6fr) minmax(0, 1.6fr);
  gap: 8px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--bd);
  align-items: center;
}

.wa-runtime-row:last-child {
  border-bottom: none;
}

.wa-runtime-headrow {
  background: var(--surface-3);
  color: var(--t2);
  font-weight: var(--fw-semibold, 600);
}

.wa-runtime-value-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wa-runtime-label {
  color: var(--t3);
  white-space: nowrap;
}

.wa-runtime-value {
  color: var(--t);
  word-break: break-all;
}

.wa-baseline-cell {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.wa-agent-baseline-val {
  color: var(--t3);
}

.wa-agent-baseline-info {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: var(--radius-round, 50%);
  border: 1px solid var(--bd);
  color: var(--t3);
  font-size: var(--fs-10, 10px);
  cursor: help;
}

.wa-init-error {
  color: var(--r);
  font-size: var(--fs-11, 11px);
}

.wa-no-runtime {
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-env-fold {
  margin-top: var(--space-14, 14px);
  padding-top: var(--space-12, 12px);
  border-top: 1px solid var(--bd);
}

.wa-env-fold-body {
  margin-top: 8px;
}

.wa-env-note {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-env-not-ready {
  margin: 0 0 8px;
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}

.wa-mach summary {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-delete-btn {
  flex: 0 0 auto;
}
</style>
