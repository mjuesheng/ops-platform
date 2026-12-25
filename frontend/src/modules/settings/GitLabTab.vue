<script setup lang="ts">
/**
 * 系统设置 · GitLab Token 标签（原 settings.js 的 renderGitLabTokensUI + renderCredentialTable）。
 * 凭据保存在服务端，列表不回显明文；已保存条目可查看/重验/换新/删除。
 */
import { computed, h, type VNode } from 'vue';
import { NButton, NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import CredentialVerifyCell from './CredentialVerifyCell.vue';
import CredentialReplaceDialog from './CredentialReplaceDialog.vue';
import { useCredentials } from './useCredentials';
import { credentialScopeView, credentialServiceView, tokenRowKey } from './settingsModel';
import type { CredentialRow } from '../../api/settings';

const PROVIDERS = ['gitlab', 'crh', 'qianliu', 'collect', 'dim', 'other'];

interface TableRow extends CredentialRow {
  _index: number;
  _key: string;
  _serviceText: string;
  _scopeText: string;
}

const cred = useCredentials();
const { rows, loading, loadError, addForm, dialog } = cred;

function onProviderChange(event: Event): void {
  addForm.value.provider = (event.target as HTMLSelectElement).value;
}

function onHostInput(event: Event): void {
  addForm.value.host = (event.target as HTMLInputElement).value;
}

function onLabelInput(event: Event): void {
  addForm.value.label = (event.target as HTMLInputElement).value;
}

function onTokenInput(event: Event): void {
  addForm.value.token = (event.target as HTMLInputElement).value;
}

function onDefaultChange(event: Event): void {
  addForm.value.isDefault = (event.target as HTMLInputElement).checked;
}

function onDialogInput(value: string): void {
  dialog.value.input = value;
}

function toggleDialogShow(): void {
  dialog.value.showInput = !dialog.value.showInput;
}

const TONE_BY_VAR: Record<string, string> = {
  'var(--g)': 'green',
  'var(--t2)': 'muted',
  'var(--y)': 'yellow',
  'var(--r)': 'red',
  'var(--c)': 'green',
};

function toneClass(tone: string): string {
  const name = TONE_BY_VAR[tone] || tone;
  return `cred-tone-${name}`;
}

const tableData = computed<TableRow[]>(() =>
  rows.value.map((row, index) => {
    const service = credentialServiceView(row);
    const scope = credentialScopeView(row);
    return {
      ...row,
      _index: index,
      _key: tokenRowKey(row),
      _serviceText: service.text,
      _scopeText: scope.text,
    };
  }),
);

const columns = computed<DataTableColumns<TableRow>>(() => [
  {
    title: '地址',
    key: 'host',
    minWidth: 140,
    render: (row) => h('span', { class: 'cred-host' }, row.host || '(无地址)'),
  },
  {
    title: '名称',
    key: 'label',
    width: 120,
    render: (row) => h('span', { class: 'cred-label' }, row.label || 'default'),
  },
  {
    title: '服务',
    key: '_serviceText',
    width: 200,
    render: (row) => {
      const view = credentialServiceView(row);
      const children: VNode[] = [];
      view.tags.forEach((tag, i) => {
        if (i > 0) children.push(h('span', { class: 'cred-sep' }, ' · '));
        children.push(h('span', { class: toneClass(tag.tone) }, tag.text));
      });
      return h('span', { class: 'cred-service' }, children);
    },
  },
  {
    title: '权限',
    key: '_scopeText',
    width: 150,
    render: (row) => {
      const view = credentialScopeView(row);
      return h('span', { class: toneClass(view.tone), title: view.title || '' }, view.text);
    },
  },
  {
    title: '验证结论 / 身份',
    key: 'status',
    minWidth: 220,
    render: (row) =>
      h('span', { class: 'gitlab-user', 'data-key': tokenRowKey(row) }, [
        h(CredentialVerifyCell, { entry: cred.verifyCache.value[tokenRowKey(row)] || null }),
      ]),
  },
  {
    title: '操作',
    key: 'actions',
    width: 230,
    render: (row) => {
      if (!row.mine) return h('span', { class: 'cred-action-none' }, '');
      const index = row._index;
      return h('span', { class: 'cred-actions' }, [
        h(NButton, { size: 'small', title: '查看这条已保存的凭据', onClick: () => void cred.openDialog(index, 'view') }, { default: () => '查看' }),
        h(NButton, { size: 'small', title: '用已保存的凭据重新验证一次', onClick: () => void cred.reverify(index) }, { default: () => '重验' }),
        h(NButton, { size: 'small', title: '覆盖这一条为新凭据', onClick: () => void cred.openDialog(index, 'replace') }, { default: () => '换' }),
        h(NButton, { size: 'small', class: 'cred-delete', title: '删除这一条', onClick: () => void cred.remove(index) }, { default: () => '删除' }),
      ]);
    },
  },
]);

const dialogRow = computed<CredentialRow | null>(() => rows.value[dialog.value.index] || null);

defineExpose({ reload: () => cred.load() });
</script>

<template>
  <div class="cred-tab">
    <div class="stat-card cred-card">
      <h3 class="cred-title">凭据管理</h3>
      <p class="cred-intro">
        凭据保存在<strong>服务端</strong>，按 <strong>服务 + 地址</strong> 归档，不会在前端保存。
        同一服务同一地址下可以有多条（例如不同项目），已保存的凭据不再回显，修改时直接输入新值覆盖该名称那一条。
      </p>
      <div class="cred-guide">
        <h4 class="cred-guide-title">以 GitLab 为例，获取 Token：</h4>
        <ol class="cred-guide-list">
          <li>登录 GitLab，点击右上角头像 → 设置（Preferences）→ 访问令牌（Access Tokens）</li>
          <li>添加新令牌，权限勾选 <code>code</code> / <code>api</code>（只读拉库可勾 <code>read_repository</code>）</li>
          <li>复制令牌，粘贴到下面的「凭据」输入框保存</li>
        </ol>
      </div>

      <div class="cred-add">
        <select id="new-cred-provider" class="cred-control cred-provider" aria-label="服务类型" :value="addForm.provider" @change="onProviderChange">
          <option v-for="provider in PROVIDERS" :key="provider" :value="provider">{{ provider }}</option>
        </select>
        <input
          id="new-gitlab-domain"
          class="cred-control cred-domain"
          type="text"
          placeholder="完整地址，必须带协议（如 https://git.sangfor.com 或 http://mq.code.sangfor.org）"
          :value="addForm.host"
          @input="onHostInput"
        >
        <input
          id="new-gitlab-label"
          class="cred-control cred-label-input"
          type="text"
          placeholder="名称（如 日常/某项目，默认 default）"
          :value="addForm.label"
          @input="onLabelInput"
        >
        <input
          id="new-gitlab-token"
          class="cred-control cred-token"
          type="password"
          placeholder="凭据（Token/密码/密钥）"
          :value="addForm.token"
          @input="onTokenInput"
        >
        <label class="cred-check">
          <input id="new-gitlab-default" type="checkbox" :checked="addForm.isDefault" @change="onDefaultChange">
          设为默认
        </label>
        <n-button type="primary" :loading="cred.adding.value" @click="cred.add()">➕ 添加</n-button>
      </div>

      <p v-if="loadError" class="cred-load-error">加载失败：{{ loadError }}</p>
      <p v-else-if="loading && !rows.length" class="cred-loading">加载中…</p>
      <div v-else id="gitlab-tokens-list" class="cred-table-wrap">
        <n-data-table
          :columns="columns"
          :data="tableData"
          :row-key="(row: TableRow) => row._key"
          :bordered="false"
          :pagination="{ pageSize: 20 }"
        />
      </div>
      <div class="cred-footer">
        <n-button :disabled="loading" @click="cred.load()">重新加载</n-button>
      </div>
    </div>

    <CredentialReplaceDialog
      :dialog="dialog"
      :row="dialogRow"
      @close="cred.closeDialog()"
      @update-input="onDialogInput"
      @toggle-show="toggleDialogShow"
      @verify="cred.verifyReplacement()"
      @save="cred.saveReplacement()"
      @copy="cred.copySecret()"
    />
  </div>
</template>

<style scoped>
.cred-tab {
  min-width: 0;
}

.cred-card {
  padding: 24px;
}

.cred-title {
  margin: 0 0 16px;
  font-size: var(--fs-18, 18px);
  color: var(--c);
}

.cred-intro {
  margin: 0 0 16px;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
  line-height: 1.7;
}

.cred-guide {
  margin: 0 0 16px;
  padding: 12px 16px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 10px);
}

.cred-guide-title {
  margin: 0 0 6px;
  font-size: var(--fs-13, 13px);
  color: var(--t);
}

.cred-guide-list {
  margin: 0;
  padding-left: 18px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.cred-add {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 16px;
  padding: 14px 16px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 12px);
}

.cred-control {
  padding: 8px 10px;
  background: var(--surface-3);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.cred-provider {
  flex: 0 0 110px;
}

.cred-domain {
  flex: 1 1 300px;
  min-width: 220px;
}

.cred-label-input {
  width: 180px;
}

.cred-token {
  flex: 1 1 200px;
  min-width: 160px;
}

.cred-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
  white-space: nowrap;
}

.cred-load-error {
  margin: 0;
  color: var(--r);
  font-size: var(--fs-13, 13px);
}

.cred-loading {
  margin: 0;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.cred-table-wrap {
  min-width: 0;
}

.cred-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

:deep(.cred-host) {
  color: var(--t);
}

:deep(.cred-label) {
  color: var(--t2);
  white-space: nowrap;
}

:deep(.cred-service) {
  white-space: nowrap;
}

:deep(.cred-sep) {
  color: var(--bd);
}

:deep(.cred-tone-green) {
  color: var(--g);
}

:deep(.cred-tone-muted) {
  color: var(--t2);
}

:deep(.cred-tone-yellow) {
  color: var(--y);
}

:deep(.cred-tone-red) {
  color: var(--r);
}

:deep(.cred-actions) {
  display: inline-flex;
  gap: 4px;
  white-space: nowrap;
}

:deep(.cred-delete) {
  color: var(--r);
}

:deep(.cred-action-none) {
  color: var(--t3);
}
</style>
