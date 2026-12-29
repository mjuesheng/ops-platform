<script setup lang="ts">
/**
 * 环境巡检「定时配置」弹窗（迁移自 Web_UI/pages/ops.js 的 #testclaw-env-cron-modal）。
 *
 * 契约：保留旧 DOM 锚点/文案与 .modal.on 显示语义；
 * - open(payload) 回填环境、标题、默认 cron 文案、表单与预览；
 * - 保存成功 emit('saved', { envId, cronKey, cron }) 并关闭弹窗；失败保持打开并 toast；
 * - 纯逻辑（cron 解析/生成/预览/描述/载荷构造）在 ./opsCronModel.ts。
 */
import { computed, ref, watch } from 'vue';
import { NButton } from 'naive-ui';
import { saveTestclawEnvCrons } from '../../api/ops';
import {
  buildCronUpdate,
  cronModalTitle,
  cronToDesc,
  generateTcCronFromUI,
  parseTcCronToUI,
  resetTcCronToGlobal,
  updateTcCronPreview,
  type CronField,
  type CronOpenPayload,
  type CronUIState,
} from './opsCronModel';

defineOptions({ name: 'OpsCronModal' });

const emit = defineEmits<{
  (e: 'saved', payload: { envId: string; cronKey: CronField; cron: string | null }): void;
}>();

const WEEK_DAYS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 0, label: '周日' },
];

const show = ref(false);
const envId = ref('');
const testType = ref('');
const cronKey = ref<CronField>('stability_cron');
const displayIp = ref('');
const defaultCron = ref('');
const isReset = ref(false);
const preview = ref('');
const saving = ref(false);
const form = ref<CronUIState>(parseTcCronToUI(null));

const title = computed(() => cronModalTitle(testType.value));
const defaultDesc = computed(() => cronToDesc(defaultCron.value));

function open(payload: CronOpenPayload): void {
  envId.value = payload.envId;
  testType.value = payload.testType;
  cronKey.value = payload.cronKey;
  displayIp.value = payload.displayIp;
  defaultCron.value = payload.defaultCron;
  isReset.value = false;
  form.value = parseTcCronToUI(payload.cronExpr);
  preview.value = updateTcCronPreview({
    ui: form.value,
    defaultCron: defaultCron.value,
    isReset: false,
  }).text;
  show.value = true;
}

function close(): void {
  show.value = false;
}

function resetToDefault(): void {
  isReset.value = true;
  preview.value = resetTcCronToGlobal(defaultCron.value);
}

function onWeekdayChange(day: number, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  const days = form.value.weeklyDays.filter((item) => item !== day);
  if (checked) days.push(day);
  form.value.weeklyDays = days;
}

// 任一表单字段变化都重新计算预览；处于「恢复默认」态时据此退出（与旧 onchange 等价）
watch(
  form,
  () => {
    const result = updateTcCronPreview({
      ui: form.value,
      defaultCron: defaultCron.value,
      isReset: isReset.value,
    });
    preview.value = result.text;
    isReset.value = result.isReset;
  },
  { deep: true },
);

async function save(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  const cron = isReset.value ? null : generateTcCronFromUI(form.value);
  const currentEnvId = envId.value;
  const currentCronKey = cronKey.value;
  try {
    const data = await saveTestclawEnvCrons([buildCronUpdate(currentEnvId, currentCronKey, cron)]);
    if (data.success) {
      window.showToast?.('定时配置已保存', 'success');
      show.value = false;
      emit('saved', { envId: currentEnvId, cronKey: currentCronKey, cron });
    } else {
      window.showToast?.(`保存失败: ${data.message}`, 'error');
    }
  } catch {
    window.showToast?.('保存失败', 'error');
  } finally {
    saving.value = false;
  }
}

defineExpose({ open, close });
</script>

<template>
  <div class="ops-modal cron-modal" :class="{ on: show }" id="testclaw-env-cron-modal" role="dialog" aria-modal="true">
    <div class="ops-modal-content cron-content">
      <div class="ops-modal-header">
        <div class="ops-modal-title" id="tc-cron-modal-title">{{ title }}</div>
        <NButton data-kind="default" data-label="关闭" size="small" @click="close">关闭</NButton>
      </div>
      <div class="ops-modal-body cron-body">
        <div class="cron-env-line">
          环境：<span id="tc-cron-env-ip" class="cron-env-ip">{{ displayIp }}</span>
          <span class="cron-default">默认：<span id="tc-cron-global-desc" class="cron-default-desc">{{ defaultDesc }}</span></span>
        </div>

        <div class="cron-row">
          <div class="cron-field">
            <span class="cron-label">执行方式</span>
            <select id="tc-cron-type-select" v-model="form.type" class="cron-input cron-select">
              <option value="daily">每天定时</option>
              <option value="weekly">每周定时</option>
              <option value="interval">周期执行</option>
            </select>
          </div>

          <div v-show="form.type === 'daily'" id="tc-cron-daily-wrap" class="cron-field">
            <span class="cron-label">执行时间</span>
            <input id="tc-cron-time" v-model="form.time" type="time" class="cron-input" />
          </div>

          <div v-show="form.type === 'weekly'" id="tc-cron-weekly-wrap" class="cron-field">
            <span class="cron-label">执行时间</span>
            <input id="tc-cron-weekly-time" v-model="form.time" type="time" class="cron-input" />
            <div class="cron-weekdays">
              <label v-for="day in WEEK_DAYS" :key="day.value" class="cron-weekday">
                <input
                  type="checkbox"
                  :value="day.value"
                  :checked="form.weeklyDays.includes(day.value)"
                  @change="onWeekdayChange(day.value, $event)"
                />
                {{ day.label }}
              </label>
            </div>
          </div>

          <div v-show="form.type === 'interval'" id="tc-cron-interval-wrap" class="cron-field">
            <span class="cron-label">执行周期</span>
            <div class="cron-interval-row">
              <input
                id="tc-cron-interval-val"
                v-model.number="form.intervalVal"
                type="number"
                min="1"
                class="cron-input cron-interval-val"
              />
              <select id="tc-cron-interval-unit" v-model="form.intervalUnit" class="cron-input cron-select">
                <option value="minutes">分钟</option>
                <option value="hours">小时</option>
              </select>
            </div>
          </div>
        </div>

        <div id="tc-cron-preview" class="cron-preview">{{ preview }}</div>
      </div>
      <div class="ops-modal-footer cron-footer">
        <NButton class="cron-action-reset" @click="resetToDefault">恢复默认</NButton>
        <div class="cron-footer-actions">
          <NButton class="cron-action-cancel" @click="close">取消</NButton>
          <NButton
            id="tc-cron-save-btn"
            class="cron-action-save"
            type="primary"
            :disabled="saving"
            @click="save"
          >
            {{ saving ? '保存中...' : '保存' }}
          </NButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ops-modal {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 1000;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.ops-modal.on {
  display: flex;
}

.ops-modal-content {
  width: 95%;
  max-width: 800px;
  max-height: 85vh;
  padding: var(--console-dialog-gutter, 24px);
  overflow: auto;
  color: var(--t);
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--platform-radius, var(--radius));
  box-shadow: 0 12px 36px var(--shadow);
}

.ops-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 20px;
}

.ops-modal-title {
  color: var(--t1);
  font-size: var(--fs-16, 16px);
  font-weight: var(--fw-600, 600);
  line-height: 1.4;
}

.ops-modal-body {
  max-height: 65vh;
  margin-bottom: 20px;
  overflow-y: auto;
}

.ops-modal-footer {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}

.cron-modal {
  --cron-fs-12: 12px;
  --cron-fs-13: 13px;
  --cron-fw-600: 600;
  --cron-radius-5: 5px;
  --cron-radius-6: 6px;
  --cron-radius-8: 8px;
}

.cron-content {
  max-width: 540px;
}

.cron-body {
  padding: 20px;
}

.cron-env-line {
  margin-bottom: 14px;
  color: var(--t2);
  font-size: var(--cron-fs-13);
}

.cron-env-ip {
  color: var(--c);
  font-weight: var(--cron-fw-600);
}

.cron-default {
  margin-left: 16px;
  color: var(--t2);
  font-size: var(--cron-fs-12);
}

.cron-default-desc {
  color: var(--t);
}

.cron-row {
  display: flex;
  gap: 16px;
  align-items: flex-end;
  margin-bottom: 14px;
  flex-wrap: wrap;
}

.cron-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cron-label {
  font-size: var(--cron-fs-12);
  color: var(--t2);
}

.cron-input {
  padding: 6px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--cron-radius-6);
  color: var(--t);
  font-size: var(--cron-fs-13);
}

.cron-select {
  min-width: 110px;
}

.cron-weekdays {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.cron-weekday {
  cursor: pointer;
  font-size: var(--cron-fs-12);
  color: var(--t2);
  padding: 4px 8px;
  background: var(--surface-2);
  border-radius: var(--cron-radius-5);
}

.cron-interval-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.cron-interval-val {
  width: 70px;
}

.cron-preview {
  padding: 10px 14px;
  background: var(--surface-2);
  border-radius: var(--cron-radius-8);
  font-size: var(--cron-fs-13);
  color: var(--c);
}

.cron-footer {
  display: flex;
  justify-content: space-between;
}

.cron-footer-actions {
  display: flex;
  gap: 8px;
}
</style>
