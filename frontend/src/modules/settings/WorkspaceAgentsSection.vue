<script setup lang="ts">
/**
 * 工作区 Agent 区块：勾选维护、公共模板列表、新建工作区模板表单。
 * 对应原 settings.js 的 renderWorkspaceAgentSection。
 */
import { computed, ref } from 'vue';
import { NAlert, NButton, NInput } from 'naive-ui';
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
      <n-alert
        class="wa-section-desc"
        type="info"
        :show-icon="false"
      >
        <p>
          <strong>新建一个工作区 = 新建一个 agent。</strong>
          工作区是公共配置——名称、工作路径、能力组所有使用者共用一份；执行机属于个人，只有自己在上面初始化过才能使用。预置工作区不可删除。
        </p>
        <p>
          每张卡片下方的「我的执行机」是你在自己机器上的状态；只有在该机器上初始化过，才能用它跑任务。
        </p>
      </n-alert>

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
          <n-alert
            class="wa-new-note"
            type="info"
            :show-icon="false"
          >
            新建后是公共模板，所有使用者都能看到并使用；只有创建人可以修改和删除。
          </n-alert>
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
              <n-alert
                class="wa-new-env-hint"
                type="info"
                :show-icon="false"
              >
                <div>
                  按需声明能力组需要的变量名、注入方式与用途；每个使用者在自己的执行机上选择用哪条凭据。留空表示这组能力不需要额外凭据。
                </div>
                <ul class="wa-env-hint-list">
                  <li><strong>环境变量</strong>：写入 codex 配置，需重启 codex 生效。</li>
                  <li><strong>凭据文件</strong>：写入指定路径的文件，立即生效。</li>
                  <li><strong>git 凭据</strong>：git 操作时自动携带。</li>
                  <li><strong>系统环境变量</strong>：写入 /etc/profile.d，需重启 daemon 生效（会中断会话）。</li>
                </ul>
              </n-alert>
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
}

.wa-section-desc p {
  margin: 0;
  line-height: 1.7;
}

.wa-section-desc p + p {
  margin-top: 4px;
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
  margin: 0;
}

.wa-env-hint-list {
  margin: 6px 0 0;
  padding-left: 18px;
  line-height: 1.7;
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
