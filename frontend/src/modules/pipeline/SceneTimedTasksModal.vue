<script setup lang="ts">
/**
 * 场景级定时任务弹窗（迁移自旧 openSceneTimedTasksModal / onSceneEnvInputChange /
 * renderSceneTimedTasksForm / renderEnvCyclePreview / onEnvQuickGenerate / submitSceneTimedTasks）。
 * 结构：环境 IP 输入（按「每条流水线 × 每个环境」展开）→ Git 仓库默认值 → 环境手风琴，
 * 每个环境可选「周期触发」（按流水线数自动错峰）或「自定义」（快速生成 + 任务卡片）。
 *
 * 约定：
 *  - 旧实现把场景环境 PATCH 与定时任务批量保存分开：先 updateTestSceneEnvIps，再 POST batch；
 *  - 旧实现提交字段固定使用 trigger_date=[0..6]（保留行为等价）；
 *  - CRH 提交需要 x-crh-token / x-crh-auth 请求头，而 api/pipeline.ts 的 batchSceneTimedTasks
 *    没有 headers 参数，因此这里改用同文件的 pipelinePost 显式传请求头（路径与请求体不变）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NCheckbox, NInput, NModal, NSelect } from 'naive-ui';
import {
  getPipelineCrhTimedTasks,
  legacyErrorText,
  pipelinePost,
  updateTestSceneEnvIps,
} from '../../api/pipeline';
import {
  CYCLE_HOURS_OPTIONS,
  DEFAULT_SCENE_REPO_BRANCH,
  DEFAULT_SCENE_REPO_URL,
  SCENE_TIMED_CYCLE_DESC,
  SCENE_TIMED_FOOTER_HINT,
  SCENE_TIMED_NO_AUTH_TEXT,
  SCENE_TIMED_NO_ENV_TEXT,
  SCENE_TIMED_REPO_NOTE,
  SCENE_TIMED_STRATEGY_INTRO,
  WEEKDAY_LABELS,
  analyzeTimeRhythm,
  buildCyclePreview,
  buildTimedBatchPayload,
  createDefaultSchedule,
  defaultTimedTask,
  deepCopyTask,
  generateSceneTimedTasksPerEnv,
  inferCycleHours,
  isDefaultSchedule,
  parseEnvIpsInput,
  quickGenerateCustomTasks,
  readCrhTokens,
  scheduleSummaryText,
  summarizeBatchSubmit,
  validateAllCustomSchedules,
  type EnvSchedule,
  type TimedPipelineRef,
  type TimedTaskEntry,
} from './sceneWorkspaceModel';
import SceneTimedTaskCard from './SceneTimedTaskCard.vue';
import type { SceneRow } from './sceneWorkspaceModel';

const show = defineModel<boolean>('show', { default: false });
const props = defineProps<{ scene: SceneRow | null }>();
const emit = defineEmits<{ saved: [] }>();

const envInput = ref('');
const envs = ref<string[]>([]);
const pipelines = ref<TimedPipelineRef[]>([]);
const schedules = ref<Record<string, EnvSchedule>>({});
const activeEnvIdx = ref(-1);
const repoUrl = ref(DEFAULT_SCENE_REPO_URL);
const repoBranch = ref(DEFAULT_SCENE_REPO_BRANCH);
const hydratedHours = ref<number | null>(null);
const userEditedSchedule = ref(false);
const submitting = ref(false);
const qgTimes = ref('');
const qgDays = ref<number[]>([]);
const qgHint = ref('');

let hydrateSeq = 0;
let disposed = false;

const sceneName = computed(() => props.scene?.name || '');
const envCount = computed(() => parseEnvIpsInput(envInput.value).length);
const hasEnvs = computed(() => envs.value.length > 0);
const summaryText = computed(() =>
  hasEnvs.value
    ? `每周期触发点 ${pipelines.value.length * envs.value.length} = ${pipelines.value.length} 流水线 × ${envs.value.length} 环境`
    : '',
);
const activeEnv = computed(() => (activeEnvIdx.value >= 0 ? envs.value[activeEnvIdx.value] : undefined));
const activeSchedule = computed<EnvSchedule | undefined>(() =>
  activeEnv.value !== undefined ? schedules.value[activeEnv.value] : undefined,
);
const activePreview = computed(() => {
  if (!activeEnv.value || !activeSchedule.value) return null;
  return buildCyclePreview(pipelines.value, activeSchedule.value, activeEnv.value);
});
const cycleSelectOptions = computed(() =>
  CYCLE_HOURS_OPTIONS.map((opt) => ({ label: opt.label, value: opt.value })),
);
const quickTimesCount = computed(
  () =>
    qgTimes.value
      .trim()
      .split(/[,，\s]+/)
      .filter(Boolean).length,
);
const quickHint = computed(() => qgHint.value || `将生成 ${quickTimesCount.value} 条定时任务`);

function notify(message: string, type: 'error' | 'success' | 'info' | 'warn' = 'info'): void {
  window.showToast?.(message, type);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function resetQuickGenerate(): void {
  qgTimes.value = '';
  qgDays.value = [];
  qgHint.value = '';
}

function sceneEnvText(scene: SceneRow): string {
  const raw = scene.env_ips;
  if (Array.isArray(raw)) return raw.filter(Boolean).join('\n');
  if (typeof raw === 'string') return raw.split(/[\s,，;；\n\r]+/).filter(Boolean).join('\n');
  return '';
}

function onEnvChange(): void {
  const scene = props.scene;
  if (!scene) return;
  const list = parseEnvIpsInput(envInput.value);
  envs.value = list;
  if (list.length === 0) {
    pipelines.value = [];
    schedules.value = {};
    activeEnvIdx.value = -1;
    return;
  }
  const prev = schedules.value;
  const next: Record<string, EnvSchedule> = {};
  for (const env of list) {
    next[env] = prev[env] || createDefaultSchedule();
  }
  pipelines.value = (scene.pipelines || []).map((p) => ({
    pipeline_id: p.pipeline_id,
    pipeline_info_id: p.pipeline_info_id,
    name: p.name,
    env_ips: list.slice(),
  }));
  schedules.value = next;
  activeEnvIdx.value = -1;
  resetQuickGenerate();
}

async function hydrateCycleFromExistingTasks(sceneId: number | string): Promise<void> {
  const scene = props.scene;
  if (!scene) return;
  const seq = ++hydrateSeq;
  const { crhAuth, crhToken } = readCrhTokens(document.cookie);
  for (const p of scene.pipelines || []) {
    const targetId = p.pipeline_info_id || p.pipeline_id;
    if (!targetId) continue;
    try {
      const data = await getPipelineCrhTimedTasks(targetId, {
        'x-crh-token': crhToken,
        'x-crh-auth': crhAuth,
      });
      if (disposed || !show.value || seq !== hydrateSeq || props.scene?.id !== sceneId) return;
      const rawTasks = data && Array.isArray(data.timed_tasks) ? (data.timed_tasks as unknown[]) : [];
      const times = rawTasks
        .map((t) => {
          if (!t || typeof t !== 'object') return '';
          const dt = (t as { trigger_datetime?: unknown }).trigger_datetime;
          if (!dt || typeof dt !== 'object') return '';
          const time = (dt as { trigger_time?: unknown }).trigger_time;
          return typeof time === 'string' ? time : '';
        })
        .filter(Boolean);
      const hours = inferCycleHours(analyzeTimeRhythm(times));
      if (hours === null) continue;
      if (envs.value.length === 0) return;
      if (userEditedSchedule.value) return;
      const next: Record<string, EnvSchedule> = { ...schedules.value };
      for (const env of envs.value) {
        const sched = next[env] || createDefaultSchedule();
        if (sched.mode === 'cycle' && sched.cycleHours === 6 && (sched.startTime || '00:00:00') === '00:00:00') {
          sched.cycleHours = hours;
        }
        next[env] = sched;
      }
      schedules.value = next;
      hydratedHours.value = hours;
      return;
    } catch (e: unknown) {
      console.warn('[SceneTimedTasksModal] 回填周期失败', targetId, e);
      continue;
    }
  }
}

function initForOpen(): void {
  const scene = props.scene;
  hydratedHours.value = null;
  userEditedSchedule.value = false;
  activeEnvIdx.value = -1;
  envs.value = [];
  pipelines.value = [];
  schedules.value = {};
  repoUrl.value = DEFAULT_SCENE_REPO_URL;
  repoBranch.value = DEFAULT_SCENE_REPO_BRANCH;
  resetQuickGenerate();
  envInput.value = scene ? sceneEnvText(scene) : '';
  onEnvChange();
  if (scene && scene.id !== undefined) {
    void hydrateCycleFromExistingTasks(scene.id);
  }
}

watch(
  show,
  (visible) => {
    if (visible) initForOpen();
  },
  { immediate: true },
);

watch(envInput, () => {
  if (show.value) onEnvChange();
});

function toggleEnv(idx: number): void {
  activeEnvIdx.value = activeEnvIdx.value === idx ? -1 : idx;
  resetQuickGenerate();
}

function switchMode(idx: number, mode: 'cycle' | 'custom'): void {
  const env = envs.value[idx];
  if (!env) return;
  const sched = schedules.value[env];
  if (!sched) return;
  sched.mode = mode;
  resetQuickGenerate();
}

function onCycleHoursChange(idx: number, value: number): void {
  const env = envs.value[idx];
  if (!env) return;
  userEditedSchedule.value = true;
  schedules.value[env].cycleHours = value;
}

function onCycleStartTimeChange(idx: number, value: string): void {
  const env = envs.value[idx];
  if (!env) return;
  userEditedSchedule.value = true;
  schedules.value[env].startTime = value;
}

function cycleHintText(schedule: EnvSchedule | undefined): string {
  if (!schedule) return '';
  if (
    hydratedHours.value !== null &&
    schedule.mode === 'cycle' &&
    schedule.cycleHours === hydratedHours.value
  ) {
    return hydratedHours.value === 1 ? '已检测到配置：每小时触发' : `已检测到配置：每 ${hydratedHours.value} 小时触发`;
  }
  return '';
}

function toggleQuickDay(day: number, checked: boolean): void {
  const set = new Set(qgDays.value);
  if (checked) set.add(day);
  else set.delete(day);
  qgDays.value = [...set].sort((a, b) => a - b);
}

function addTask(): void {
  const sched = activeSchedule.value;
  if (!sched) return;
  sched.customTasks = [...(sched.customTasks || []), defaultTimedTask()];
}

function copyTask(index: number): void {
  const sched = activeSchedule.value;
  if (!sched) return;
  const src = sched.customTasks[index];
  if (!src) return;
  const copy = deepCopyTask(src);
  delete copy._crh_id;
  sched.customTasks = [...sched.customTasks.slice(0, index + 1), copy, ...sched.customTasks.slice(index + 1)];
}

function removeTask(index: number): void {
  const sched = activeSchedule.value;
  if (!sched) return;
  const next = [...sched.customTasks];
  next.splice(index, 1);
  sched.customTasks = next;
}

function onEnvQuickGenerate(idx: number): void {
  const env = envs.value[idx];
  if (env === undefined) return;
  const sched = schedules.value[env];
  if (!sched) return;
  const outcome = quickGenerateCustomTasks(env, sched.customTasks || [], qgTimes.value, qgDays.value);
  if (!outcome.ok) {
    notify(outcome.error || '生成失败', 'error');
    return;
  }
  sched.customTasks = outcome.customTasks || sched.customTasks;
  qgHint.value = outcome.countHint || '';
  notify(outcome.toastMessage || '', outcome.toastType || 'success');
}

function taskKey(task: TimedTaskEntry, index: number): string {
  return `${task._group_id ?? 'single'}-${task._original_index ?? index}-${index}`;
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  const scene = props.scene;
  const envsNow = envs.value;
  if (!scene || scene.id === undefined) {
    notify('未找到场景', 'error');
    return;
  }
  if (envsNow.length === 0) {
    notify('环境配置未加载', 'error');
    return;
  }
  const { crhAuth, crhToken } = readCrhTokens(document.cookie);
  if (!crhToken || !crhAuth) {
    notify(SCENE_TIMED_NO_AUTH_TEXT, 'error');
    return;
  }
  let envSaved = false;
  submitting.value = true;
  try {
    try {
      const envResult = await updateTestSceneEnvIps(scene.id, envsNow.join(','));
      if (!envResult || !envResult.success) {
        notify(`环境保存失败: ${legacyErrorText(envResult) || ''}`, 'error');
        return;
      }
    } catch (e: unknown) {
      notify(`环境保存失败: ${errText(e)}`, 'error');
      return;
    }
    envSaved = true;

    let generated;
    try {
      generated = generateSceneTimedTasksPerEnv(pipelines.value, schedules.value);
    } catch (e: unknown) {
      notify(`生成定时任务失败: ${errText(e)}`, 'error');
      if (envSaved) emit('saved');
      return;
    }

    const customError = validateAllCustomSchedules(envsNow, schedules.value);
    if (customError) {
      notify(customError, 'error');
      if (envSaved) emit('saved');
      return;
    }

    if (generated.skipped.length > 0) {
      const detail = generated.skipped
        .slice(0, 5)
        .map((s) => `${s.env}@${s.trigger_time}`)
        .join(', ');
      notify(
        `跳过 ${generated.skipped.length} 条跨环境冲突（同流水线 trigger_time 重复，先到先得）: ${detail}`,
        'info',
      );
    }

    const url = repoUrl.value.trim();
    const branch = repoBranch.value.trim();
    const { items, failed: preFailed } = buildTimedBatchPayload(
      pipelines.value,
      generated.tasksByPipeline,
      url,
      branch,
    );
    const startedAt = Date.now();
    const response = await pipelinePost(
      '/api/test-scenes/timed-tasks/batch',
      { items, repo_url: url, repo_branch: branch },
      { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
      undefined,
      120000,
    );
    const outcome = summarizeBatchSubmit(response, startedAt, Date.now(), preFailed);
    notify(outcome.message, outcome.toastType);
    if (outcome.ok) {
      show.value = false;
      emit('saved');
    } else if (envSaved) {
      emit('saved');
    }
  } catch (e: unknown) {
    notify(`场景定时任务配置失败: ${errText(e)}`, 'error');
    if (envSaved) emit('saved');
  } finally {
    submitting.value = false;
  }
}

function cancel(): void {
  if (submitting.value) return;
  show.value = false;
}

onBeforeUnmount(() => {
  disposed = true;
  hydrateSeq += 1;
});
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="`⏰ ${sceneName} · 定时任务`"
    :mask-closable="false"
    :closable="!submitting"
    class="scene-timed-tasks-modal"
    style="width: 820px; max-width: 96vw"
  >
    <div class="scene-tt-body">
      <div class="scene-tt-strategy">
        <span class="scene-tt-strategy-label">策略</span>
        {{ SCENE_TIMED_STRATEGY_INTRO }} {{ pipelines.length || (scene?.pipelines?.length || 0) }} 条流水线的全部定时任务，每条 × 下方每个环境 = 一条定时任务
      </div>

      <div class="scene-tt-env-section">
        <div class="scene-tt-env-head">
          <div class="scene-tt-section-title">🌍 场景环境（统一应用到所有流水线）</div>
          <div class="scene-tt-env-count">已填 <strong id="scene-tt-env-count">{{ envCount }}</strong> 个</div>
        </div>
        <div class="scene-tt-env-row">
          <NInput
            v-model:value="envInput"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="198.51.100.67,198.51.100.56&#10;或一行一个，支持逗号/空格/换行分隔"
            :input-props="{ id: 'scene-tt-env-input' }"
            class="scene-tt-env-input"
          />
          <div class="scene-tt-env-hint">{{ SCENE_TIMED_FOOTER_HINT }}</div>
        </div>
      </div>

      <div class="scene-tt-repo-section">
        <div class="scene-tt-env-head">
          <div class="scene-tt-section-title">🔗 Git 仓库（CRH 保存校验）</div>
          <div class="scene-tt-repo-default">默认值，可修改</div>
        </div>
        <div class="scene-tt-repo-grid">
          <NInput
            v-model:value="repoUrl"
            placeholder="git 仓库 URL（必填，CRH 校验）"
            :input-props="{ id: 'scene-tt-repo-url' }"
          />
          <NInput
            v-model:value="repoBranch"
            placeholder="分支"
            :input-props="{ id: 'scene-tt-repo-branch' }"
          />
        </div>
        <div class="scene-tt-repo-note">{{ SCENE_TIMED_REPO_NOTE }}</div>
      </div>

      <div class="scene-tt-summary">
        <template v-if="hasEnvs">{{ summaryText }}</template>
        <span v-else class="scene-tt-warn">{{ SCENE_TIMED_NO_ENV_TEXT }}</span>
      </div>

      <div v-if="hasEnvs" id="scene-tt-form" class="scene-tt-form">
        <div class="scene-tt-form-intro">
          每个环境可单独配置自己的触发时间；未展开的环境使用默认周期（每 6h @00:00），可逐个展开修改。
        </div>
        <div class="scene-tt-env-accordion">
          <div v-for="(env, idx) in envs" :key="env" class="scene-tt-env-row-card">
            <button
              type="button"
              class="scene-tt-env-head-row"
              :aria-expanded="activeEnvIdx === idx"
              @click="toggleEnv(idx)"
            >
              <span
                class="scene-tt-dot"
                :class="{ 'scene-tt-dot-custom': schedules[env]?.mode === 'custom' }"
              ></span>
              <span class="scene-tt-env-name">{{ env || '(默认)' }}</span>
              <span v-if="isDefaultSchedule(schedules[env])" class="scene-tt-default-tag">(默认)</span>
              <span class="scene-tt-env-summary-text">{{ scheduleSummaryText(schedules[env]) }}</span>
              <span class="scene-tt-chevron">{{ activeEnvIdx === idx ? '▾' : '▸' }}</span>
            </button>

            <div v-if="activeEnvIdx === idx && activeSchedule" class="scene-tt-env-body">
              <div class="scene-tt-mode-toggle">
                <button
                  type="button"
                  class="scene-tt-mode-btn"
                  :class="{ 'is-active': activeSchedule.mode === 'cycle' }"
                  @click="switchMode(idx, 'cycle')"
                >
                  ⏱️ 周期触发
                </button>
                <button
                  type="button"
                  class="scene-tt-mode-btn"
                  :class="{ 'is-active': activeSchedule.mode === 'custom' }"
                  @click="switchMode(idx, 'custom')"
                >
                  🛠️ 自定义
                </button>
              </div>

              <template v-if="activeSchedule.mode === 'cycle'">
                <div class="scene-tt-cycle-box">
                  <div class="scene-tt-cycle-head">
                    <span class="scene-tt-section-title">周期触发设置</span>
                    <span class="scene-tt-hint">环境自动取流水线已配的 env_ips</span>
                  </div>
                  <div class="scene-tt-cycle-grid">
                    <div class="scene-tt-field">
                      <div class="scene-tt-label">触发频率</div>
                      <NSelect
                        id="cycle-hours"
                        :value="activeSchedule.cycleHours"
                        :options="cycleSelectOptions"
                        size="small"
                        @update:value="(v: number) => onCycleHoursChange(idx, v)"
                      />
                      <div id="cycle-hours-hint" class="scene-tt-hint">
                        {{ cycleHintText(activeSchedule) }}
                      </div>
                    </div>
                    <div class="scene-tt-field">
                      <div class="scene-tt-label">起始时间 (HH:MM:SS)</div>
                      <NInput
                        :value="activeSchedule.startTime"
                        size="small"
                        placeholder="00:00:00"
                        :input-props="{ id: 'cycle-start-time' }"
                        @update:value="(v: string) => onCycleStartTimeChange(idx, v)"
                      />
                    </div>
                  </div>
                  <div class="scene-tt-explanation">说明 {{ SCENE_TIMED_CYCLE_DESC }}</div>
                  <div id="cycle-preview" class="scene-tt-preview">
                    <template v-if="activePreview && activePreview.ok">
                      <div class="scene-tt-preview-metrics">
                        <span>本环境触发点 <strong>{{ activePreview.totalTasks }}</strong></span>
                        <span>流水线间隔 <strong>{{ activePreview.pipelineIntervalText }}</strong> 分钟</span>
                        <span>触发密度 <strong>{{ activePreview.densityText }}</strong> / 小时</span>
                      </div>
                      <div class="scene-tt-rail">
                        <div class="scene-tt-rail-track"></div>
                        <span
                          v-for="(dot, di) in activePreview.dots"
                          :key="di"
                          class="scene-tt-rail-dot"
                          :style="{ left: dot.leftPct }"
                          :title="dot.title"
                        ></span>
                      </div>
                      <div class="scene-tt-rail-axis">
                        <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
                      </div>
                    </template>
                    <div v-else-if="activePreview" class="scene-tt-preview-error" role="alert">
                      {{ activePreview.error }}
                    </div>
                  </div>
                </div>
              </template>

              <template v-else>
                <div class="scene-tt-custom-note">
                  为环境 {{ env || '(默认)' }} 配置触发时间。一键生成 / 添加 / 删除 操作只影响此环境。
                </div>
                <div id="quick-generate-area" class="scene-tt-quick">
                  <div class="scene-tt-section-title">快速生成定时任务</div>
                  <div class="scene-tt-quick-grid">
                    <div class="scene-tt-field">
                      <div class="scene-tt-label">触发时间 (逗号分隔)</div>
                      <NInput
                        v-model:value="qgTimes"
                        size="small"
                        placeholder="如：18:00,22:00"
                        :input-props="{ id: 'qg-times' }"
                      />
                    </div>
                    <div class="scene-tt-field">
                      <div class="scene-tt-label">触发日期</div>
                      <div class="scene-tt-quick-days">
                        <NCheckbox
                          v-for="(label, day) in WEEKDAY_LABELS"
                          :key="day"
                          :checked="qgDays.includes(day)"
                          :label="`周${label}`"
                          :data-day="day"
                          @update:checked="(checked: boolean) => toggleQuickDay(day, checked)"
                        />
                      </div>
                    </div>
                  </div>
                  <div class="scene-tt-quick-actions">
                    <NButton
                      id="qg-btn"
                      size="small"
                      type="primary"
                      :disabled="quickTimesCount === 0 || qgDays.length === 0"
                      @click="onEnvQuickGenerate(idx)"
                    >
                      一键生成
                    </NButton>
                    <span id="qg-count-hint" class="scene-tt-hint">{{ quickHint }}</span>
                  </div>
                </div>
                <div id="batch-tt-list" class="scene-tt-task-list">
                  <SceneTimedTaskCard
                    v-for="(task, ti) in activeSchedule.customTasks"
                    :key="taskKey(task, ti)"
                    :task="task"
                    :index="ti"
                    @copy="copyTask(ti)"
                    @remove="removeTask(ti)"
                  />
                  <div v-if="(activeSchedule.customTasks || []).length === 0" class="scene-tt-empty">
                    暂无定时任务，点击下方按钮添加
                  </div>
                </div>
                <NButton size="small" class="scene-tt-add-btn" @click="addTask">+ 添加定时任务</NButton>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="scene-tt-footer">
        <NButton :disabled="submitting" @click="cancel">取消</NButton>
        <NButton
          type="primary"
          :disabled="!hasEnvs || submitting"
          :loading="submitting"
          @click="submit"
        >
          {{ submitting ? '提交中...' : '提交' }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.scene-timed-tasks-modal {
  --stt-gap-8: 8px;
  --stt-gap-10: 10px;
  --stt-fs-12: 12px;
  --stt-radius-8: 8px;
  --stt-radius-10: 10px;
  --stt-radius-50: 50%;
  --stt-fw-600: 600;
}
.scene-tt-body {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-10, 10px);
  max-height: 68vh;
  overflow: auto;
}
.scene-tt-strategy {
  display: flex;
  align-items: center;
  gap: var(--stt-gap-8, 8px);
  padding: 8px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--stt-radius-8, 8px);
  background: var(--bg2);
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  flex-wrap: wrap;
}
.scene-tt-strategy-label {
  padding: 1px 8px;
  border-radius: var(--stt-radius-10);
  background: color-mix(in srgb, var(--c) 18%, transparent);
  color: var(--c);
  font-weight: var(--stt-fw-600);
  flex: none;
}
.scene-tt-env-section,
.scene-tt-repo-section {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-env-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--stt-gap-8, 8px);
  flex-wrap: wrap;
}
.scene-tt-section-title {
  font-size: var(--stt-fs-13, 13px);
  font-weight: var(--stt-fw-600);
  color: var(--t);
}
.scene-tt-env-count,
.scene-tt-repo-default {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
}
.scene-tt-env-count strong {
  color: var(--c);
}
.scene-tt-env-row {
  display: grid;
  grid-template-columns: 1fr 200px;
  gap: var(--stt-gap-8, 8px);
  align-items: stretch;
}
.scene-tt-env-hint {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  display: flex;
  align-items: center;
}
.scene-tt-repo-grid {
  display: grid;
  grid-template-columns: 1fr 160px;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-repo-note {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  line-height: 1.5;
}
.scene-tt-summary {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  padding: 6px 10px;
  border: 1px dashed var(--bd);
  border-radius: var(--stt-radius-8, 8px);
  background: var(--bg2);
}
.scene-tt-warn {
  color: var(--o);
}
.scene-tt-form {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-form-intro {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  padding: 8px 10px;
  border-left: 3px solid var(--c);
  background: var(--bg2);
  border-radius: 0 var(--stt-radius-8, 8px) var(--stt-radius-8, 8px) 0;
}
.scene-tt-env-accordion {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-env-row-card {
  border: 1px solid var(--bd);
  border-radius: var(--stt-radius-8, 8px);
  background: var(--surface-solid);
  overflow: hidden;
}
.scene-tt-env-head-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--stt-gap-8, 8px);
  padding: 10px 12px;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: var(--t);
  font-size: var(--stt-fs-13, 13px);
}
.scene-tt-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--stt-radius-50);
  background: var(--c);
  flex: none;
}
.scene-tt-dot-custom {
  background: var(--primary);
}
.scene-tt-env-name {
  font-family: Consolas, Menlo, monospace;
  color: var(--t);
  font-size: var(--stt-fs-12, 12px);
}
.scene-tt-default-tag {
  font-size: var(--stt-fs-11, 11px);
  color: var(--t2);
  flex: none;
}
.scene-tt-env-summary-text {
  margin-left: auto;
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  flex: none;
}
.scene-tt-chevron {
  color: var(--t2);
  flex: none;
}
.scene-tt-env-body {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--bd);
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-10, 10px);
}
.scene-tt-mode-toggle {
  display: inline-flex;
  gap: 0;
  align-self: flex-start;
  border: 1px solid var(--bd);
  border-radius: var(--stt-radius-8, 8px);
  overflow: hidden;
}
.scene-tt-mode-btn {
  border: none;
  background: transparent;
  color: var(--t2);
  padding: 5px 12px;
  font-size: var(--stt-fs-12, 12px);
  cursor: pointer;
}
.scene-tt-mode-btn.is-active {
  background: var(--c);
  color: var(--surface-solid);
  font-weight: var(--stt-fw-600);
}
.scene-tt-cycle-box,
.scene-tt-quick {
  border: 1px solid var(--bd);
  border-radius: var(--stt-radius-8, 8px);
  padding: 10px;
  background: var(--bg2);
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-cycle-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-cycle-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--stt-gap-10, 10px);
}
.scene-tt-field {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-4, 4px);
  min-width: 0;
}
.scene-tt-label {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
}
.scene-tt-hint {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
}
.scene-tt-explanation {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  line-height: 1.5;
}
.scene-tt-preview {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-preview-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--stt-gap-10, 10px);
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
}
.scene-tt-preview-metrics strong {
  color: var(--c);
}
.scene-tt-preview-error {
  font-size: var(--stt-fs-12, 12px);
  color: var(--r);
}
.scene-tt-rail {
  position: relative;
  height: 26px;
  padding: 0 12px;
}
.scene-tt-rail-track {
  position: absolute;
  left: 12px;
  right: 12px;
  top: 50%;
  height: 2px;
  background: var(--bd);
}
.scene-tt-rail-dot {
  position: absolute;
  top: calc(50% - 4px);
  width: 8px;
  height: 8px;
  border-radius: var(--stt-radius-50);
  background: var(--c);
  transform: translateX(-4px);
}
.scene-tt-rail-axis {
  display: flex;
  justify-content: space-between;
  font-size: var(--stt-fs-11, 11px);
  color: var(--t2);
  font-family: Consolas, Menlo, monospace;
}
.scene-tt-custom-note {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
}
.scene-tt-quick-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--stt-gap-10, 10px);
}
.scene-tt-quick-days {
  display: flex;
  flex-wrap: wrap;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-quick-actions {
  display: flex;
  align-items: center;
  gap: var(--stt-gap-8, 8px);
  flex-wrap: wrap;
}
.scene-tt-task-list {
  display: flex;
  flex-direction: column;
  gap: var(--stt-gap-8, 8px);
}
.scene-tt-empty {
  font-size: var(--stt-fs-12, 12px);
  color: var(--t2);
  padding: 12px;
  text-align: center;
  border: 1px dashed var(--bd);
  border-radius: var(--stt-radius-8, 8px);
}
.scene-tt-add-btn {
  align-self: flex-start;
}
.scene-tt-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--stt-gap-8, 8px);
}
</style>
