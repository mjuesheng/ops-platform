<script setup lang="ts">
/**
 * AI 巡检提示词模板弹窗（迁移自 Web_UI/pages/ops.js 的 #inspection-prompt-modal）。
 *
 * 契约：保留旧 DOM 锚点/文案与 .modal.on 显示语义；
 * - open(envIp) 重置到「公共模板」tab、清空环境自定义与预览，并发加载公共模板与环境自定义提示词；
 * - 保存/预览/清空/无环境提示的接口路径、字段与 toast 文案与旧源码逐字一致；
 * - 环境加载按请求序号防竞态（后开覆盖前开），卸载后过期响应不回写状态。
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { NButton } from 'naive-ui';
import {
  getInspectionPromptEnv,
  getInspectionPromptTemplate,
  previewInspectionPrompt,
  saveInspectionPromptEnv,
  saveInspectionPromptTemplate,
} from '../../api/ops';
import { promptEnvLabel, type PromptTab } from './opsPromptModel';

defineOptions({ name: 'OpsPromptModal' });

const show = ref(false);
const envIp = ref('');
const activeTab = ref<PromptTab>('common');
const commonTemplate = ref('');
const envPrompt = ref('');
const previewText = ref('');
const previewVisible = ref(false);

let commonLoadSeq = 0;
let envLoadSeq = 0;

const envLabel = computed(() => promptEnvLabel(envIp.value));

function switchPromptTab(tab: PromptTab): void {
  activeTab.value = tab;
}

async function loadPromptCommon(): Promise<void> {
  const seq = ++commonLoadSeq;
  try {
    const data = await getInspectionPromptTemplate();
    if (seq !== commonLoadSeq) return;
    if (data.success) {
      commonTemplate.value = data.data?.template || '';
    } else {
      window.showToast?.(`读取公共模板失败: ${data.message}`, 'error');
    }
  } catch {
    if (seq !== commonLoadSeq) return;
    window.showToast?.('读取公共模板失败', 'error');
  }
}

async function loadPromptEnv(): Promise<void> {
  if (!envIp.value) return;
  const seq = ++envLoadSeq;
  try {
    const data = await getInspectionPromptEnv(envIp.value);
    if (seq !== envLoadSeq) return;
    if (data.success) {
      envPrompt.value = data.data?.custom_prompt || '';
    } else {
      window.showToast?.(`读取环境提示词失败: ${data.message}`, 'error');
    }
  } catch {
    if (seq !== envLoadSeq) return;
    window.showToast?.('读取环境提示词失败', 'error');
  }
}

function open(ip: string): void {
  envIp.value = ip || '';
  activeTab.value = 'common';
  envPrompt.value = '';
  previewText.value = '';
  previewVisible.value = false;
  show.value = true;
  void loadPromptCommon();
  if (envIp.value) void loadPromptEnv();
}

function close(): void {
  show.value = false;
}

async function savePromptCommon(): Promise<void> {
  try {
    const data = await saveInspectionPromptTemplate(commonTemplate.value);
    if (data.success) {
      window.showToast?.('公共模板已保存', 'success');
    } else {
      window.showToast?.(`保存失败: ${data.message}`, 'error');
    }
  } catch {
    window.showToast?.('保存失败', 'error');
  }
}

async function savePromptEnv(): Promise<void> {
  if (!envIp.value) {
    window.showToast?.('未指定环境', 'error');
    return;
  }
  try {
    const data = await saveInspectionPromptEnv(envIp.value, envPrompt.value);
    if (data.success) {
      window.showToast?.('环境提示词已保存', 'success');
    } else {
      window.showToast?.(`保存失败: ${data.message}`, 'error');
    }
  } catch {
    window.showToast?.('保存失败', 'error');
  }
}

function clearPromptEnv(): void {
  envPrompt.value = '';
}

async function previewPrompt(customPrompt: string | null): Promise<void> {
  if (!envIp.value) {
    window.showToast?.('预览需指定环境（公共模板预览请打开某个环境的提示词配置）', 'info');
    return;
  }
  try {
    const data = await previewInspectionPrompt(envIp.value, customPrompt);
    if (data.success) {
      previewText.value = data.data?.prompt ?? '';
      previewVisible.value = true;
    } else {
      window.showToast?.(`预览失败: ${data.message}`, 'error');
    }
  } catch {
    window.showToast?.('预览失败', 'error');
  }
}

async function previewPromptCommon(): Promise<void> {
  await previewPrompt(null);
}

async function previewPromptEnv(): Promise<void> {
  if (!envIp.value) {
    window.showToast?.('未指定环境', 'error');
    return;
  }
  await previewPrompt(envPrompt.value);
}

onBeforeUnmount(() => {
  commonLoadSeq += 1;
  envLoadSeq += 1;
});

defineExpose({ open, close });
</script>

<template>
  <div class="ops-modal prompt-modal" :class="{ on: show }" id="inspection-prompt-modal" role="dialog" aria-modal="true">
    <div class="ops-modal-content prompt-content">
      <div class="ops-modal-header">
        <div class="ops-modal-title" id="prompt-modal-title">AI 巡检提示词模板</div>
        <NButton data-kind="default" data-label="关闭" size="small" @click="close">关闭</NButton>
      </div>
      <div class="ops-modal-body prompt-body">
        <div class="prompt-toolbar">
          <div class="prompt-tabs">
            <NButton
              id="prompt-tab-common"
              class="prompt-tab"
              :type="activeTab === 'common' ? 'primary' : 'default'"
              @click="switchPromptTab('common')"
            >
              公共模板
            </NButton>
            <NButton
              id="prompt-tab-env"
              class="prompt-tab"
              :type="activeTab === 'env' ? 'primary' : 'default'"
              @click="switchPromptTab('env')"
            >
              环境自定义
            </NButton>
          </div>
          <span id="prompt-env-label" class="prompt-env-label">{{ envLabel }}</span>
        </div>

        <div v-show="activeTab === 'common'" id="prompt-common-panel">
          <div class="prompt-hint" v-pre>
            所有环境共享此模板，多环境时按环境重复展开。支持占位符：<code>{{index}}</code> <code>{{env_ip}}</code> <code>{{product_type}}</code> <code>{{type_label}}</code> <code>{{test_type}}</code> <code>{{user}}</code> <code>{{password}}</code> <code>{{ssh_user}}</code> <code>{{full_password}}</code> <code>{{test_suite}}</code> <code>{{time_range}}</code>。
            环境自定义里写 <code>{{&gt; common_template}}</code> 可先内联公共模板再追加自定义内容。
          </div>
          <textarea
            id="prompt-common-textarea"
            v-model="commonTemplate"
            rows="12"
            class="prompt-textarea"
          ></textarea>
          <div class="prompt-actions">
            <NButton class="prompt-action-primary" type="primary" @click="savePromptCommon">保存公共模板</NButton>
            <NButton class="prompt-action" @click="previewPromptCommon">预览渲染</NButton>
          </div>
        </div>

        <div v-show="activeTab === 'env'" id="prompt-env-panel">
          <div class="prompt-hint" v-pre>
            留空 = 用公共模板；含 <code>{{&gt; common_template}}</code> = 先内联公共模板再追加；其它内容 = 整体覆盖（支持占位符 <code>{{env_ip}}</code> <code>{{product_type}}</code> <code>{{test_type}}</code> <code>{{user}}</code> <code>{{password}}</code> <code>{{ssh_user}}</code> <code>{{full_password}}</code> <code>{{time_range}}</code> <code>{{test_suite}}</code>）。
          </div>
          <textarea
            id="prompt-env-textarea"
            v-model="envPrompt"
            rows="12"
            placeholder="留空使用公共模板"
            class="prompt-textarea"
          ></textarea>
          <div class="prompt-actions">
            <NButton class="prompt-action-primary" type="primary" @click="savePromptEnv">保存环境自定义</NButton>
            <NButton class="prompt-action" @click="previewPromptEnv">预览渲染</NButton>
            <NButton class="prompt-action prompt-action-clear" @click="clearPromptEnv">清空（恢复公共）</NButton>
          </div>
        </div>

        <div v-show="previewVisible" id="prompt-preview-wrap" class="prompt-preview-wrap">
          <div class="prompt-preview-title">渲染预览：</div>
          <pre id="prompt-preview-pre" class="prompt-preview-pre">{{ previewText }}</pre>
        </div>
      </div>
      <div class="ops-modal-footer prompt-footer">
        <NButton class="prompt-action-close" @click="close">关闭</NButton>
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

.prompt-modal {
  --prompt-fs-12: 12px;
  --prompt-fs-13: 13px;
  --prompt-radius-6: 6px;
}

.prompt-content {
  max-width: 780px;
}

.prompt-body {
  padding: 20px;
  max-height: 70vh;
  overflow-y: auto;
}

.prompt-toolbar {
  margin-bottom: 14px;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
}

.prompt-tabs {
  display: flex;
  gap: 8px;
}

.prompt-env-label {
  margin-left: auto;
  color: var(--t2);
  font-size: var(--prompt-fs-12);
}

.prompt-hint {
  margin-bottom: 8px;
  color: var(--t2);
  font-size: var(--prompt-fs-12);
}

.prompt-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--prompt-radius-6);
  color: var(--t);
  font-size: var(--prompt-fs-13);
  font-family: monospace;
  white-space: pre;
}

.prompt-actions {
  margin-top: 8px;
  display: flex;
  gap: 8px;
  align-items: center;
}

.prompt-preview-wrap {
  margin-top: 14px;
}

.prompt-preview-title {
  margin-bottom: 6px;
  color: var(--t2);
  font-size: var(--prompt-fs-12);
}

.prompt-preview-pre {
  padding: 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--prompt-radius-6);
  color: var(--t);
  font-size: var(--prompt-fs-12);
  font-family: monospace;
  white-space: pre-wrap;
  max-height: 240px;
  overflow-y: auto;
}
</style>
