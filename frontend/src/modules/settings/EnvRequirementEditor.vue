<script setup lang="ts">
/**
 * 环境变量需求声明编辑器（原 settings.js 的 renderEnvMapEditor / envMapRowHtml / readEnvMapEditor）。
 * 用于「公共模板 → 模板配置」和「新建工作区模板」。空列表时自动补一个空行，空行保存时会被过滤。
 */
import { onMounted, watch } from 'vue';
import { NButton, NInput, NSelect } from 'naive-ui';
import { ENV_INJECT_TYPES, ENV_SOURCES, PLATFORM_FIELDS, type EnvRequirement } from './settingsModel';

const rows = defineModel<EnvRequirement[]>('rows', { required: true });

function emptyRow(): EnvRequirement {
  return { env_var: '', description: '', type: 'codex_env', source: 'credential', platform: '', path: '' };
}

function ensureRow(): void {
  if (!rows.value.length) rows.value = [emptyRow()];
}

function addRow(): void {
  rows.value = [...rows.value, emptyRow()];
}

function removeRow(index: number): void {
  const next = rows.value.filter((_, i) => i !== index);
  rows.value = next.length ? next : [emptyRow()];
  ensureRow();
}

function onTypeChange(row: EnvRequirement, value: string): void {
  row.type = value || 'codex_env';
}

function onSourceChange(row: EnvRequirement, value: string): void {
  row.source = value || 'credential';
}

const keyStore = new WeakMap<EnvRequirement, number>();
let seq = 0;

function keyOf(row: EnvRequirement): number {
  let key = keyStore.get(row);
  if (key === undefined) {
    seq += 1;
    key = seq;
    keyStore.set(row, key);
  }
  return key;
}

onMounted(ensureRow);
watch(() => rows.value.length, () => ensureRow());
</script>

<template>
  <div class="wa-envmap">
    <div class="wa-envmap-rows">
      <div
        v-for="(row, index) in rows"
        :key="keyOf(row)"
        class="wa-envmap-row"
      >
        <n-input
          v-model:value="row.env_var"
          class="wa-envmap-env_var"
          size="small"
          placeholder="OPS_WIKI_TOKEN"
        />
        <n-select
          class="wa-envmap-source"
          size="small"
          :value="row.source || 'credential'"
          :options="ENV_SOURCES.map((s) => ({ label: s.label, value: s.value }))"
          title="值从哪来：凭据库里取，还是平台按登录态给"
          @update:value="(v: string) => onSourceChange(row, v)"
        />
        <n-select
          v-if="row.source === 'platform'"
          class="wa-envmap-platform"
          size="small"
          :value="row.platform || ''"
          :options="PLATFORM_FIELDS.map((f) => ({ label: f.label, value: f.value }))"
          title="取平台的哪个字段（与后端白名单一致）"
          @update:value="(v: string) => (row.platform = v)"
        />
        <n-select
          class="wa-envmap-type"
          size="small"
          :value="row.type || 'codex_env'"
          :options="ENV_INJECT_TYPES.map((t) => ({ label: t.label, value: t.value }))"
          title="注入方式：决定这个变量以什么形式落到执行机"
          @update:value="(v: string) => onTypeChange(row, v)"
        />
        <n-input
          v-model:value="row.description"
          class="wa-envmap-desc"
          size="small"
          placeholder="用途说明（可选），如 经验库访问 token"
        />
        <n-input
          v-if="row.type === 'file'"
          v-model:value="row.path"
          class="wa-envmap-path"
          size="small"
          placeholder="绝对路径，如 /root/.ops-experience/token"
        />
        <n-button
          size="tiny"
          quaternary
          class="wa-envmap-remove"
          aria-label="删除这个变量声明"
          title="删除这个变量声明"
          @click="removeRow(index)"
        >
          ×
        </n-button>
        <n-button
          v-if="index === rows.length - 1"
          size="tiny"
          quaternary
          class="wa-envmap-add"
          aria-label="再加一个变量"
          title="再加一个变量"
          @click="addRow"
        >
          +
        </n-button>
        <span v-else class="wa-envmap-spacer" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.wa-envmap-rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wa-envmap-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.wa-envmap-env_var {
  width: 180px;
  flex: 0 0 auto;
  font-family: var(--mono, monospace);
}

.wa-envmap-source {
  width: 92px;
  flex: 0 0 auto;
}

.wa-envmap-platform {
  width: 112px;
  flex: 0 0 auto;
}

.wa-envmap-type {
  width: 104px;
  flex: 0 0 auto;
}

.wa-envmap-desc {
  flex: 1 1 140px;
  min-width: 140px;
}

.wa-envmap-path {
  flex: 0 0 100%;
}

.wa-envmap-remove,
.wa-envmap-add {
  flex: 0 0 auto;
  padding: 0;
  width: 24px;
  height: 24px;
  font-size: var(--fs-16, 16px);
}

.wa-envmap-add {
  color: var(--c);
}

.wa-envmap-spacer {
  width: 24px;
  flex: 0 0 auto;
}
</style>
