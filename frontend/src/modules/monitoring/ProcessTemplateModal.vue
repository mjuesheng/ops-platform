<script setup lang="ts">
/**
 * 进程模板管理弹窗：迁移自旧 Web_UI/pages/monitor.js 的模板管理逻辑。
 * 负责产品类型/模板/环境加载、进程扫描选勾、模板增删改与 JSON 导出；
 * 由父组件通过 v-model:show 控制显隐，关闭时重置内部状态。
 */
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { NButton, NInput, NModal, useDialog, useMessage } from 'naive-ui';
import {
  deleteProcessTemplate,
  getMonitorList,
  getMonitorProcessesConfig,
  getMonitorProductTypes,
  getProcessTemplates,
  saveProcessTemplate,
} from '../../api/monitor';
import type {
  MonitorEnv,
  MonitorProcessItem,
  ProcessTemplateData,
  ProductTypeOption,
  TemplateMap,
} from '../../api/monitor';
import {
  PRODUCT_NAMES,
  PROCESS_TEMPLATE_VERSIONS,
  shortName,
  templateEntries,
  templateLineText,
  type TemplateEntry,
} from './monitorModel';

interface ScanInfo {
  totalProcesses: number;
  sysCount: number;
  svcCount: number;
}

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ (e: 'update:show', v: boolean): void }>();
const message = useMessage();
const dialog = useDialog();

const visible = computed({
  get: () => props.show,
  set: (value: boolean) => {
    emit('update:show', value);
  },
});

const loading = ref(false);
const loadError = ref('');
const templates = shallowRef<TemplateMap>({});
const envs = shallowRef<MonitorEnv[]>([]);
const productTypes = shallowRef<ProductTypeOption[]>([]);
const expanded = reactive<Record<string, boolean>>({});
const editing = shallowRef<{ product: string; version: string } | null>(null);
const editDescription = ref('');
const editEssential = ref('');
const editOptional = ref('');

const scanEnvSelect = ref('');
const scanEnv = ref('');
const scanLoading = ref(false);
const scanError = ref('');
const scanInfo = shallowRef<ScanInfo | null>(null);
const scanResults = shallowRef<MonitorProcessItem[]>([]);
const scanSearch = ref('');
const scanFilter = ref('');
const selected = reactive(new Set<string>());
const newProduct = ref('hci');
const newVersion = ref('');

let loadSeq = 0;
let toggleSeq = 0;
let scanSeq = 0;
let writeSeq = 0;
let writeBusy = false;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const products = computed<string[]>(() => {
  if (productTypes.value.length > 0) return productTypes.value.map((item) => item.value);
  return Object.keys(templates.value || {});
});

const newProductOptions = computed<Array<{ value: string; label: string }>>(() => {
  if (productTypes.value.length > 0) {
    return productTypes.value.map((item) => ({ value: item.value, label: item.label }));
  }
  return [
    { value: 'hci', label: 'HCI' },
    { value: 'scp', label: 'SCP' },
  ];
});

const filteredProcesses = computed<MonitorProcessItem[]>(() => {
  const search = scanFilter.value.toLowerCase();
  return scanResults.value.filter((proc) => {
    if (proc.isSystem) return false;
    if (!search) return true;
    const fields = [proc.name, proc.shortName, proc.path, proc.group];
    return fields.some((field) => String(field || '').toLowerCase().includes(search));
  });
});

function productLabel(product: string): string {
  if (productTypes.value.length > 0) {
    const found = productTypes.value.find((item) => item.value === product);
    if (found?.label) return found.label;
  }
  return PRODUCT_NAMES[product] || product;
}

function existingVersions(product: string): string[] {
  const group = templates.value[product] || {};
  return Object.keys(group).filter((version) => !group[version]?.error);
}

function sectionData(product: string, version: string): ProcessTemplateData {
  return templates.value[product]?.[version] || {};
}

function sectionNote(product: string, version: string): string {
  const data = sectionData(product, version);
  return typeof data.note === 'string' ? data.note : '';
}

function countItems(product: string, version: string, field: 'essential' | 'optional'): number {
  const list = sectionData(product, version)[field];
  return Array.isArray(list) ? list.length : 0;
}

function entries(product: string, version: string, field: 'essential' | 'optional'): TemplateEntry[] {
  return templateEntries(sectionData(product, version)[field]);
}

function updatedText(product: string, version: string): string {
  const updatedAt = sectionData(product, version).updatedAt;
  return updatedAt ? new Date(updatedAt).toLocaleDateString('zh-CN') : '';
}

function isExpanded(product: string, version: string): boolean {
  return expanded[`${product}-${version}`] === true;
}

function clearExpanded(): void {
  for (const key of Object.keys(expanded)) delete expanded[key];
}

function clearScan(): void {
  scanSeq += 1;
  scanEnv.value = '';
  scanResults.value = [];
  scanInfo.value = null;
  scanLoading.value = false;
  scanError.value = '';
  scanSearch.value = '';
  scanFilter.value = '';
  selected.clear();
}

function resetState(): void {
  loadSeq += 1;
  toggleSeq += 1;
  scanSeq += 1;
  writeSeq += 1;
  writeBusy = false;
  loading.value = false;
  loadError.value = '';
  templates.value = {};
  envs.value = [];
  clearExpanded();
  editing.value = null;
  editDescription.value = '';
  editEssential.value = '';
  editOptional.value = '';
  scanEnvSelect.value = '';
  scanEnv.value = '';
  scanResults.value = [];
  scanInfo.value = null;
  scanLoading.value = false;
  scanError.value = '';
  scanSearch.value = '';
  scanFilter.value = '';
  selected.clear();
  newProduct.value = 'hci';
  newVersion.value = '';
}

async function loadTemplates(resetScan: boolean): Promise<void> {
  const seq = ++loadSeq;
  editing.value = null;
  loadError.value = '';
  loading.value = true;
  if (resetScan) {
    clearScan();
    scanEnvSelect.value = '';
  }
  if (productTypes.value.length === 0) {
    try {
      const productTypeRes = await getMonitorProductTypes();
      if (seq !== loadSeq) return;
      if (productTypeRes.code === 0 && Array.isArray(productTypeRes.data)) {
        productTypes.value = productTypeRes.data;
      }
    } catch {
      /* 产品类型配置加载失败沿用默认映射（旧行为） */
    }
  }
  try {
    const templateRes = await getProcessTemplates();
    if (seq !== loadSeq) return;
    templates.value = templateRes.code === 0 && templateRes.data ? templateRes.data : {};
    const listRes = await getMonitorList();
    if (seq !== loadSeq) return;
    envs.value = listRes.code === 0 && Array.isArray(listRes.data) ? listRes.data : [];
    const firstProduct = newProductOptions.value[0]?.value;
    if (firstProduct) newProduct.value = firstProduct;
    newVersion.value = '';
    loading.value = false;
  } catch (err) {
    if (seq !== loadSeq) return;
    loadError.value = `加载失败: ${errorText(err)}`;
    loading.value = false;
  }
}

function toggleSection(product: string, version: string): void {
  const key = `${product}-${version}`;
  expanded[key] = !expanded[key];
  const seq = ++toggleSeq;
  void (async () => {
    try {
      const res = await getMonitorList();
      if (seq !== toggleSeq || !props.show) return;
      if (res.code !== 0) {
        const fallback = typeof res.msg === 'string' && res.msg ? res.msg : '刷新环境列表失败，已用缓存展开';
        message.warning(fallback);
      } else {
        envs.value = Array.isArray(res.data) ? res.data : [];
      }
    } catch (err) {
      if (seq !== toggleSeq || !props.show) return;
      message.error(`刷新失败: ${errorText(err)}`);
    }
  })();
}

async function scan(): Promise<void> {
  const envIp = scanEnvSelect.value;
  if (!envIp) {
    message.warning('请先选择环境');
    return;
  }
  const seq = ++scanSeq;
  scanEnv.value = envIp;
  scanLoading.value = true;
  scanError.value = '';
  scanInfo.value = null;
  try {
    const res = await getMonitorProcessesConfig(envIp, { discovery: 1, pageSize: 500 });
    if (seq !== scanSeq) return;
    if (res.code !== 0) {
      scanError.value = `扫描失败: ${res.msg}`;
      scanLoading.value = false;
      return;
    }
    const processes = res.data?.processes || [];
    selected.clear();
    scanResults.value = processes;
    scanInfo.value = {
      totalProcesses: res.data?.totalProcesses ?? 0,
      sysCount: processes.filter((proc) => proc.isSystem).length,
      svcCount: processes.filter((proc) => !proc.isSystem).length,
    };
    scanSearch.value = '';
    scanFilter.value = '';
    scanLoading.value = false;
  } catch (err) {
    if (seq !== scanSeq) return;
    scanError.value = `扫描异常: ${errorText(err)}`;
    scanLoading.value = false;
  }
}

function onScanSearchInput(event: Event): void {
  const target = event.target;
  const value = target instanceof HTMLInputElement ? target.value : '';
  scanSearch.value = value;
  scanFilter.value = value;
}

function applyScanFilter(): void {
  scanFilter.value = scanSearch.value;
}

function scanCheckboxId(name: string): string {
  let encoded: string;
  try {
    encoded = btoa(name).replace(/=/g, '');
  } catch {
    encoded = encodeURIComponent(name).replace(/%/g, '_');
  }
  return `scan-${encoded}`;
}

function onToggleOne(name: string, event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.checked) selected.add(name);
  else selected.delete(name);
}

function selectAllFiltered(): void {
  for (const proc of filteredProcesses.value) selected.add(proc.name);
}

function selectAllSf(): void {
  for (const proc of filteredProcesses.value) {
    if (String(proc.path || '').startsWith('/sf/')) selected.add(proc.name);
  }
}

function deselectAll(): void {
  selected.clear();
}

function scanClear(): void {
  clearScan();
}

function splitLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

async function newFromScan(): Promise<void> {
  const product = newProduct.value;
  const version = newVersion.value;
  if (!version) {
    message.warning('请选择版本');
    return;
  }
  const checked = Array.from(selected);
  if (checked.length === 0) {
    message.warning('请先扫描环境并选择进程');
    return;
  }
  if (writeBusy) return;
  writeBusy = true;
  const seq = ++writeSeq;
  try {
    const res = await saveProcessTemplate(product, version, {
      description: `从 ${scanEnv.value} 扫描创建（${checked.length} 个进程）`,
      essential: checked,
      optional: [],
    });
    if (seq !== writeSeq || !props.show) return;
    if (res.code === 0) {
      message.success('模板创建成功');
      clearScan();
      await loadTemplates(false);
    } else {
      message.error(`创建失败: ${res.msg}`);
    }
  } catch (err) {
    if (seq === writeSeq && props.show) message.error(`创建失败: ${errorText(err)}`);
  } finally {
    if (seq === writeSeq) writeBusy = false;
  }
}

async function newEmpty(): Promise<void> {
  const product = newProduct.value;
  const version = newVersion.value;
  if (!version) {
    message.warning('请选择版本');
    return;
  }
  if (writeBusy) return;
  writeBusy = true;
  const seq = ++writeSeq;
  try {
    const res = await saveProcessTemplate(product, version, {
      description: '',
      essential: [],
      optional: [],
    });
    if (seq !== writeSeq || !props.show) return;
    if (res.code === 0) {
      message.success('模板创建成功');
      await loadTemplates(false);
    } else {
      message.error(`创建失败: ${res.msg}`);
    }
  } catch (err) {
    if (seq === writeSeq && props.show) message.error(`创建失败: ${errorText(err)}`);
  } finally {
    if (seq === writeSeq) writeBusy = false;
  }
}

function startEdit(product: string, version: string): void {
  const data = templates.value[product]?.[version];
  if (!data || data.error) return;
  editing.value = { product, version };
  editDescription.value = typeof data.description === 'string' ? data.description : '';
  editEssential.value = templateLineText(data.essential);
  editOptional.value = templateLineText(data.optional);
}

async function saveEdit(): Promise<void> {
  const current = editing.value;
  if (!current) return;
  if (writeBusy) return;
  writeBusy = true;
  const seq = ++writeSeq;
  try {
    const res = await saveProcessTemplate(current.product, current.version, {
      description: editDescription.value,
      essential: splitLines(editEssential.value),
      optional: splitLines(editOptional.value),
    });
    if (seq !== writeSeq || !props.show) return;
    if (res.code === 0) {
      message.success('保存成功');
      await loadTemplates(false);
    } else {
      message.error(`保存失败: ${res.msg}`);
    }
  } catch (err) {
    if (seq === writeSeq && props.show) message.error(`保存失败: ${errorText(err)}`);
  } finally {
    if (seq === writeSeq) writeBusy = false;
  }
}

function cancelEdit(): void {
  writeSeq += 1;
  writeBusy = false;
  void loadTemplates(false);
}

function exportTemplate(product: string, version: string): void {
  const data = templates.value[product]?.[version];
  if (!data || data.error) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `process_template_${product}_${version}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function doDelete(product: string, version: string): Promise<void> {
  if (writeBusy) return;
  writeBusy = true;
  const seq = ++writeSeq;
  try {
    const res = await deleteProcessTemplate(product, version);
    if (seq !== writeSeq || !props.show) return;
    if (res.code === 0) {
      message.success('已删除');
      await loadTemplates(false);
    } else {
      message.error(`删除失败: ${res.msg}`);
    }
  } catch (err) {
    if (seq === writeSeq && props.show) message.error(`删除失败: ${errorText(err)}`);
  } finally {
    if (seq === writeSeq) writeBusy = false;
  }
}

function deleteTemplate(product: string, version: string): void {
  dialog.warning({
    content: `确定要删除 ${product.toUpperCase()} ${version} 模板吗？`,
    positiveText: '确定',
    negativeText: '取消',
    onPositiveClick: () => {
      void doDelete(product, version);
    },
  });
}

watch(
  () => props.show,
  (show) => {
    if (show) void loadTemplates(true);
    else resetState();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  loadSeq += 1;
  toggleSeq += 1;
  scanSeq += 1;
  writeSeq += 1;
  writeBusy = false;
});
</script>

<template>
  <NModal
    v-model:show="visible"
    preset="card"
    title="进程模板管理"
    style="width: 1000px; max-width: 95vw"
  >
    <div id="template-modal-content" class="tmpl-modal-content">
      <div v-if="loading" class="tmpl-loading">加载中...</div>
      <div v-else-if="loadError" class="tmpl-error">{{ loadError }}</div>
      <div v-else-if="editing" class="tmpl-edit">
        <div class="tmpl-edit-title">
          编辑 {{ editing.product.toUpperCase() }} {{ editing.version }}
        </div>
        <div class="tmpl-field">
          <label class="tmpl-field-label" for="tmpl-edit-desc">描述</label>
          <NInput
            v-model:value="editDescription"
            :input-props="{ id: 'tmpl-edit-desc' }"
          />
        </div>
        <div class="tmpl-field">
          <label class="tmpl-field-label" for="tmpl-edit-essential">核心进程（一行一个）</label>
          <textarea
            id="tmpl-edit-essential"
            v-model="editEssential"
            class="tmpl-edit-textarea"
          ></textarea>
        </div>
        <div class="tmpl-field">
          <label class="tmpl-field-label" for="tmpl-edit-optional">可选进程（一行一个）</label>
          <textarea
            id="tmpl-edit-optional"
            v-model="editOptional"
            class="tmpl-edit-textarea"
          ></textarea>
        </div>
        <div class="tmpl-edit-actions">
          <NButton type="primary" size="small" @click="saveEdit">保存</NButton>
          <NButton size="small" @click="cancelEdit">取消</NButton>
        </div>
      </div>
      <template v-else>
        <div class="tmpl-scan-bar">
          <select id="tmpl-env-select" v-model="scanEnvSelect" class="tmpl-env-select">
            <option value="">选择已监控的环境（扫描进程）</option>
            <option
              v-for="env in envs"
              :key="env.cluster_ip ?? ''"
              :value="env.cluster_ip"
            >
              {{ env.cluster_ip }} - {{ env.product || '未知' }}
            </option>
          </select>
          <NButton @click="scan">扫描进程</NButton>
          <NButton @click="scanClear">清除结果</NButton>
        </div>
        <div id="tmpl-scan-results" class="tmpl-scan-results">
          <div v-if="scanLoading" class="tmpl-scan-state">扫描中，请稍候...</div>
          <div v-else-if="scanError" class="tmpl-scan-state tmpl-scan-error">{{ scanError }}</div>
          <div v-else-if="scanInfo" class="tmpl-scan-box">
            <div class="tmpl-scan-summary">
              <span class="tmpl-scan-ok">✓ 扫描完成</span>
              <span class="tmpl-scan-count">
                共 {{ scanInfo.totalProcesses }} 个进程，服务进程 {{ scanInfo.svcCount }} 个
              </span>
              <span v-if="scanInfo.sysCount > 0" class="tmpl-scan-count tmpl-scan-sys">
                （已过滤 {{ scanInfo.sysCount }} 个系统进程）
              </span>
            </div>
            <div class="tmpl-scan-search-row">
              <input
                id="tmpl-scan-search"
                class="filter-input tmpl-scan-search"
                type="text"
                placeholder="搜索进程..."
                :value="scanSearch"
                @input="onScanSearchInput"
                @keydown.enter="applyScanFilter"
              />
              <NButton size="small" @click="applyScanFilter">过滤</NButton>
            </div>
            <div id="tmpl-scan-list" class="tmpl-scan-list">
              <div v-if="filteredProcesses.length === 0" class="tmpl-empty">无结果</div>
              <template v-else>
                <div class="tmpl-scan-actions">
                  <NButton size="small" @click="selectAllFiltered">
                    ☑ 全选 ({{ filteredProcesses.length }})
                  </NButton>
                  <NButton size="small" @click="selectAllSf">☑ 全选 /sf/</NButton>
                  <NButton size="small" @click="deselectAll">☐ 取消全选</NButton>
                  <span class="tmpl-scan-selected">已选 {{ selected.size }} 个</span>
                </div>
                <div v-for="proc in filteredProcesses" :key="proc.name" class="tmpl-proc-row">
                  <input
                    :id="scanCheckboxId(proc.name)"
                    class="tmpl-scan-cb"
                    type="checkbox"
                    :value="proc.name"
                    :checked="selected.has(proc.name)"
                    @change="onToggleOne(proc.name, $event)"
                  />
                  <label :for="scanCheckboxId(proc.name)" class="pname">{{ proc.name }}</label>
                  <span class="pnote">
                    {{ proc.nodeCount }} 节点 · {{ (proc.cmdline ?? '').substring(0, 60) }}...
                  </span>
                </div>
              </template>
            </div>
          </div>
        </div>

        <div v-for="product in products" :key="product" class="tmpl-group">
          <div class="tmpl-group-title">{{ productLabel(product) }}</div>
          <div v-if="existingVersions(product).length === 0" class="tmpl-empty">
            暂无模板（下方添加）
          </div>
          <template v-else>
            <div
              v-for="version in existingVersions(product)"
              :key="version"
              class="tmpl-section"
            >
              <div
                class="tmpl-header"
                :class="{ open: isExpanded(product, version) }"
                @click="toggleSection(product, version)"
              >
                <div class="tmpl-header-left">
                  <span class="tmpl-arrow">{{ isExpanded(product, version) ? '▼' : '▶' }}</span>
                  <span class="tmpl-title">{{ product.toUpperCase() }} {{ version }}</span>
                  <span v-if="sectionNote(product, version)" class="tmpl-section-note">
                    {{ sectionNote(product, version) }}
                  </span>
                </div>
                <div class="tmpl-header-right">
                  <span class="tmpl-badge essential">
                    核心 {{ countItems(product, version, 'essential') }}
                  </span>
                  <span class="tmpl-badge optional">
                    可选 {{ countItems(product, version, 'optional') }}
                  </span>
                  <span class="tmpl-updated">{{ updatedText(product, version) }}</span>
                </div>
              </div>
              <div v-if="isExpanded(product, version)" class="tmpl-body">
                <div v-if="sectionData(product, version).description" class="tmpl-desc">
                  {{ sectionData(product, version).description }}
                </div>
                <div class="tmpl-proc-block">
                  <div class="tmpl-proc-label essential">核心进程</div>
                  <div class="tmpl-proc-list">
                    <template v-if="entries(product, version, 'essential').length > 0">
                      <span
                        v-for="item in entries(product, version, 'essential')"
                        :key="item.name"
                        class="tmpl-proc"
                        :class="product"
                      >
                        {{ shortName(item.name) }}<span v-if="item.note" class="note">({{ item.note }})</span>
                      </span>
                    </template>
                    <span v-else class="tmpl-empty">-</span>
                  </div>
                </div>
                <div>
                  <div class="tmpl-proc-label optional">可选进程</div>
                  <div class="tmpl-proc-list">
                    <template v-if="entries(product, version, 'optional').length > 0">
                      <span
                        v-for="item in entries(product, version, 'optional')"
                        :key="item.name"
                        class="tmpl-proc"
                        :class="product"
                      >
                        {{ shortName(item.name) }}<span v-if="item.note" class="note">({{ item.note }})</span>
                      </span>
                    </template>
                    <span v-else class="tmpl-empty">-</span>
                  </div>
                </div>
                <div class="tmpl-actions">
                  <NButton size="small" @click="exportTemplate(product, version)">导出 JSON</NButton>
                  <NButton size="small" @click="startEdit(product, version)">编辑</NButton>
                  <NButton size="small" type="error" ghost @click="deleteTemplate(product, version)">
                    删除
                  </NButton>
                </div>
              </div>
            </div>
          </template>
        </div>

        <div class="tmpl-add">
          <div class="tmpl-add-title">+ 添加新模板版本</div>
          <div class="tmpl-add-row">
            <select
              id="tmpl-new-product"
              v-model="newProduct"
              class="tmpl-env-select tmpl-new-select"
            >
              <option v-for="opt in newProductOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
            <select
              id="tmpl-new-version"
              v-model="newVersion"
              class="tmpl-env-select tmpl-new-select"
            >
              <option value="">选择版本</option>
              <option
                v-for="version in PROCESS_TEMPLATE_VERSIONS"
                :key="version"
                :value="version"
              >
                {{ version }}
              </option>
            </select>
            <NButton @click="newFromScan">从扫描结果创建</NButton>
            <NButton @click="newEmpty">创建空模板</NButton>
          </div>
        </div>
      </template>
    </div>
  </NModal>
</template>

<style scoped>
.tmpl-modal-content {
  --tm-fs-10: 10px;
  --tm-fs-11: 11px;
  --tm-fs-12: 12px;
  --tm-fs-13: 13px;
  --tm-fs-14: 14px;
  --tm-fw-600: 600;
  --tm-radius-4: 4px;
  --tm-radius-6: 6px;
  --tm-radius-8: 8px;
  max-height: 70vh;
  overflow-y: auto;
}

.tmpl-loading {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}

.tmpl-error {
  padding: 40px;
  text-align: center;
  color: var(--r);
}

.tmpl-scan-bar {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 12px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tm-radius-8);
  margin-bottom: 12px;
}

.tmpl-env-select {
  flex: 1;
  min-width: 0;
  background: var(--bg);
  border: 1px solid var(--bd);
  color: var(--t);
  padding: 6px 10px;
  border-radius: var(--tm-radius-6);
  font-size: var(--tm-fs-13);
}

.tmpl-new-select {
  flex: none;
  width: 140px;
}

.tmpl-scan-results {
  margin-bottom: 16px;
}

.tmpl-scan-state {
  padding: 8px;
  color: var(--t2);
  font-size: var(--tm-fs-12);
}

.tmpl-scan-error {
  color: var(--r);
}

.tmpl-scan-box {
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tm-radius-8);
  padding: 12px;
}

.tmpl-scan-summary {
  margin-bottom: 8px;
}

.tmpl-scan-ok {
  color: var(--g);
}

.tmpl-scan-count {
  color: var(--t2);
  font-size: var(--tm-fs-12);
  margin-left: 12px;
}

.tmpl-scan-sys {
  margin-left: 8px;
}

.tmpl-scan-search-row {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}

.tmpl-scan-search {
  flex: 1;
  min-width: 0;
  background: var(--bg);
  border: 1px solid var(--bd);
  border-radius: var(--tm-radius-6);
  color: var(--t);
  padding: 6px 10px;
  font-size: var(--tm-fs-13);
  outline: none;
}

.tmpl-scan-search:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tmpl-scan-list {
  max-height: 300px;
  overflow-y: auto;
}

.tmpl-scan-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.tmpl-scan-selected {
  color: var(--t2);
  font-size: var(--tm-fs-12);
  margin-left: 8px;
}

.tmpl-proc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--tm-radius-4);
}

.tmpl-proc-row:hover {
  background: var(--hover-bg);
}

.tmpl-scan-cb {
  margin: 0;
}

.pname {
  font-family: monospace;
  font-size: var(--tm-fs-12);
  flex: 1;
}

.pnote {
  color: var(--t2);
  font-size: var(--tm-fs-11);
}

.tmpl-group {
  margin-bottom: 16px;
}

.tmpl-group-title {
  font-weight: var(--tm-fw-600);
  font-size: var(--tm-fs-14);
  margin-bottom: 8px;
  color: var(--c);
}

.tmpl-section {
  margin-bottom: 8px;
}

.tmpl-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tm-radius-8) var(--tm-radius-8) 0 0;
  cursor: pointer;
}

.tmpl-header-left {
  display: flex;
  align-items: center;
}

.tmpl-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tmpl-arrow {
  color: var(--t2);
  margin-right: 8px;
}

.tmpl-title {
  font-weight: var(--tm-fw-600);
  font-size: var(--tm-fs-14);
}

.tmpl-section-note {
  color: var(--t2);
  font-size: var(--tm-fs-11);
  margin-left: 8px;
}

.tmpl-badge {
  font-size: var(--tm-fs-10);
  padding: 1px 6px;
  border-radius: var(--tm-radius-8);
  margin-left: 8px;
}

.tmpl-badge.essential {
  background: color-mix(in srgb, var(--r) 15%, transparent);
  color: var(--r);
}

.tmpl-badge.optional {
  background: color-mix(in srgb, var(--g) 15%, transparent);
  color: var(--g);
}

.tmpl-updated {
  color: var(--t2);
  font-size: var(--tm-fs-11);
}

.tmpl-body {
  padding: 16px;
  border: 1px solid var(--bd);
  border-top: 0;
  border-radius: 0 0 var(--tm-radius-8) var(--tm-radius-8);
  background: var(--surface-3);
}

.tmpl-desc {
  color: var(--t2);
  font-size: var(--tm-fs-12);
  margin: 8px 0;
}

.tmpl-proc-block {
  margin-bottom: 12px;
}

.tmpl-proc-label {
  font-size: var(--tm-fs-11);
  margin-bottom: 4px;
}

.tmpl-proc-label.essential {
  color: var(--r);
}

.tmpl-proc-label.optional {
  color: var(--g);
}

.tmpl-proc-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tmpl-proc {
  font-family: monospace;
  font-size: var(--tm-fs-11);
  padding: 4px 8px;
  border-radius: var(--tm-radius-4);
  background: var(--hover-bg-2);
  border: 1px solid var(--bd);
}

.tmpl-proc .note {
  color: var(--t2);
  font-size: var(--tm-fs-10);
  margin-left: 6px;
}

.tmpl-empty {
  color: var(--t2);
  font-size: var(--tm-fs-12);
  text-align: center;
  padding: 8px;
}

.tmpl-actions {
  margin-top: 12px;
  display: flex;
  gap: 8px;
}

.tmpl-add {
  border: 1px dashed var(--bd);
  border-radius: var(--tm-radius-8);
  padding: 16px;
  margin-top: 8px;
}

.tmpl-add-title {
  font-weight: var(--tm-fw-600);
  margin-bottom: 12px;
}

.tmpl-add-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.tmpl-edit {
  padding: 16px;
}

.tmpl-edit-title {
  font-weight: var(--tm-fw-600);
  margin-bottom: 16px;
}

.tmpl-field {
  margin-bottom: 12px;
}

.tmpl-field-label {
  display: block;
  margin-bottom: 4px;
  font-size: var(--tm-fs-12);
}

.tmpl-edit-textarea {
  width: 100%;
  height: 150px;
  font-family: monospace;
  font-size: var(--tm-fs-12);
  background: var(--bg);
  border: 1px solid var(--bd);
  border-radius: var(--tm-radius-6);
  color: var(--t);
  padding: 6px 10px;
  outline: none;
  box-sizing: border-box;
}

.tmpl-edit-textarea:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tmpl-edit-actions {
  display: flex;
  gap: 8px;
}
</style>
