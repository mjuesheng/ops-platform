<script setup lang="ts">
/**
 * 工作区 Agent 区块：勾选维护、公共模板列表、新建工作区模板表单。
 * 对应原 settings.js 的 renderWorkspaceAgentSection。
 */
import { computed, ref } from 'vue';
import { NButton, NInput } from 'naive-ui';
import EnvRequirementEditor from './EnvRequirementEditor.vue';
import WorkspaceAgentCard from './WorkspaceAgentCard.vue';
import WorkspaceAutoUpdateDialog from './WorkspaceAutoUpdateDialog.vue';
import type { WorkspaceAgentsState } from './useWorkspaceAgents';

const props = defineProps<{
  state: WorkspaceAgentsState;
  openGitlabTab: () => void;
}>();

const sectionOpen = ref(true);
const newEnvRows = props.state.newEnvRows;
const creating = computed(() => props.state.creating.value);
const createStatus = computed(() => props.state.createStatus.value);

function toggleSection(): void {
  sectionOpen.value = !sectionOpen.value;
}

function onCreate(): void {
  void props.state.createAgent();
}
</script>

<template>
  <section class="stat-card settings-card wa-section-card">
    <div class="wa-section-head">
      <h3 class="settings-card-title">工作区 Agent（公共模板）</h3>
      <n-button
        id="wa-section-toggle"
        size="small"
        :aria-expanded="sectionOpen ? 'true' : 'false'"
        aria-controls="wa-section-body"
        @click="toggleSection"
      >
        {{ sectionOpen ? '收起 ▴' : '展开 ▾' }}
      </n-button>
    </div>

    <div
      id="wa-section-body"
      v-show="sectionOpen"
      class="wa-section-body"
    >
      <p class="wa-section-desc">
        <strong>新建一个工作区 = 新建一个 agent。</strong>
        工作区是公共配置——名字、工作路径、能力组大家共用同一份；执行机是个人的，谁在自己的机器上初始化，就只有他自己那份。预置工作区不可删除。
      </p>
      <p class="wa-section-desc">
        每行下面「我的执行机」是你在自己机器上的状态；只有你在某台机器上初始化过，才能用它跑任务。
      </p>

      <div
        id="workspace-agents-list"
        class="workspace-agents-list"
      >
        <div
          v-if="state.loadFailed.value"
          class="wa-load-error"
        >
          加载失败
        </div>
        <div
          v-else-if="!state.agents.value.length"
          class="wa-empty"
        >
          还没有工作区。在下方新建——新建工作区就是新建一个 agent。
        </div>
        <WorkspaceAgentCard
          v-for="agent in state.agents.value"
          :key="agent.id"
          :state="state"
          :agent="agent"
          :open-gitlab-tab="openGitlabTab"
        />
      </div>

      <details class="wa-new">
        <summary>➕ 新建工作区模板</summary>
        <div class="wa-new-body">
          <p class="wa-new-note">
            建出来是公共模板，其他人也能看到并使用；但只有你能改、能删。
          </p>
          <div class="workspace-fields">
            <label class="wa-new-field">
              <span>工作区名（同时是 agent 名）</span>
              <n-input
                id="wa-new-name"
                v-model:value="state.newForm.name"
                size="small"
                placeholder="如 dfx_env_ops"
              />
            </label>
            <label class="wa-new-field">
              <span>工作路径</span>
              <n-input
                id="wa-new-path"
                v-model:value="state.newForm.workPath"
                size="small"
                placeholder="/config/data/ops"
              />
            </label>
            <label class="wa-new-field">
              <span>能力组（逗号分隔的 hub slug）</span>
              <n-input
                id="wa-new-skills"
                v-model:value="state.newForm.skills"
                size="small"
                placeholder="env-ops, log-triage"
              />
            </label>
          </div>

          <div class="wa-new-env">
            <div class="wa-env-head">
              <span class="wa-new-env-title">需要哪些环境变量</span>
              <span class="wa-new-env-hint">
                声明变量名、注入方式和用途；具体用谁的哪条凭据，由每个使用者在自己的执行机上选。注入方式决定它落到执行机的哪里：环境变量=codex 配置（需重启 codex）、凭据文件=指定路径的文件（立即生效）、git 凭据=git 自动携带、系统环境变量=/etc/profile.d（需重启 daemon，会中断会话）。留空 = 这组能力不需要额外凭据。
              </span>
            </div>
            <EnvRequirementEditor v-model:rows="newEnvRows" />
          </div>

          <div class="wa-new-actions">
            <n-button
              type="primary"
              size="small"
              :disabled="creating"
              @click="onCreate"
            >
              新建工作区
            </n-button>
            <span
              id="wa-create-status"
              class="wa-create-status"
            >{{ createStatus }}</span>
          </div>
        </div>
      </details>
    </div>

    <WorkspaceAutoUpdateDialog :state="state" />
  </section>
</template>

<style scoped>
.wa-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.wa-section-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wa-section-desc {
  margin: 0 0 4px;
  color: var(--t3);
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.wa-section-desc strong {
  color: var(--t2);
}

.workspace-agents-list {
  margin-top: 8px;
}

.wa-load-error {
  color: var(--r);
  font-size: var(--fs-12, 12px);
}

.wa-empty {
  color: var(--t3);
  font-size: var(--fs-12, 12px);
  margin-bottom: 12px;
}

.wa-new {
  margin-top: 8px;
  border: 1px dashed var(--bd);
  border-radius: var(--radius-10, 10px);
  padding: 10px 12px;
}

.wa-new summary {
  cursor: pointer;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.wa-new-body {
  margin-top: 10px;
}

.wa-new-note {
  margin: 0 0 8px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-new-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}

.wa-new-env {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--bd);
}

.wa-env-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}

.wa-new-env-title {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  font-weight: var(--fw-semibold, 600);
}

.wa-new-env-hint {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
  line-height: 1.6;
}

.wa-new-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.wa-create-status {
  color: var(--t3);
  font-size: var(--fs-11, 11px);
}
</style>
