<script setup lang="ts">
/**
 * 流水线同步「默认配置」弹窗：迁移自旧 Web_UI/pages/test-suite.js 的 pipelineSync* 逻辑。
 * 负责读取同步配置与 CRH 版本候选、编辑当前工作区产品的版本/路径规则并保存；
 * 由父组件通过 v-model:show 控制显隐，关闭/取消/保存成功后 emit update:show(false)。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { NButton, NCheckbox, NInput, NModal, NSelect, NSpin } from 'naive-ui';
import {
  getCrhProductTree,
  getPipelineSyncConfig,
  getPipelineSyncPathOptions,
  savePipelineSyncConfig,
} from '../../api/pipeline';
import {
  DEFAULT_SYNC_SCOPE,
  buildLoadedConfig,
  errorText,
  isLoadedConfig,
  parsePathOptions,
  pathCacheKey,
  pathCandidates,
  productVersionsFromTree,
  replaceRulePaths,
  resolveSupportedScope,
  responseErrorText,
  rulesOf,
  syncVersions,
  validateNewVersion,
  validateSyncDraft,
  versionOptions,
  type PipelineSyncConfigDraft,
  type PipelineSyncPathOptionCache,
  type PipelineSyncRule,
} from './pipelineConfigModel';

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ (e: 'update:show', value: boolean): void }>();

const visible = computed({
  get: () => props.show,
  set: (value: boolean) => {
    if (!value && saving.value) return;
    emit('update:show', value);
  },
});

const draft = shallowRef<PipelineSyncConfigDraft | null>(null);
const scope = ref<string>(DEFAULT_SYNC_SCOPE);
const productVersions = shallowRef<Record<string, string[]>>({});
const productVersionsError = ref('');
const manualVersions = shallowRef<string[]>([]);
const pathCache = shallowRef<Record<string, PipelineSyncPathOptionCache>>({});
const newVersionInput = ref('');
const loading = ref(false);
const loadError = ref('');
const saving = ref(false);

const pathPending = new Set<string>();
const pathControllers = new Map<string, AbortController>();
let loadSeq = 0;
let loadController: AbortController | null = null;
let saveSeq = 0;

const scopeRules = computed<PipelineSyncRule[]>(() => rulesOf(draft.value?.rules ?? [], scope.value));
const selectedVersions = computed<string[]>(() => scopeRules.value.map((rule) => rule.version));
const versionSelectOptions = computed<Array<{ label: string; value: string }>>(() =>
  versionOptions(
    draft.value?.versionsByProduct ?? {},
    productVersions.value,
    draft.value?.rules ?? [],
    scope.value,
    manualVersions.value,
  ).map((version) => ({ label: version, value: version })),
);

function notify(message: string, type: 'success' | 'error'): void {
  window.showToast?.(message, type);
}

function abortPathRequests(): void {
  for (const controller of pathControllers.values()) controller.abort();
  pathControllers.clear();
  pathPending.clear();
}

function resetState(): void {
  loadSeq += 1;
  saveSeq += 1;
  if (loadController) {
    loadController.abort();
    loadController = null;
  }
  abortPathRequests();
  loading.value = false;
  loadError.value = '';
  saving.value = false;
  draft.value = null;
  scope.value = DEFAULT_SYNC_SCOPE;
  productVersions.value = {};
  productVersionsError.value = '';
  manualVersions.value = [];
  pathCache.value = {};
  newVersionInput.value = '';
}

function setPathCache(key: string, entry: PipelineSyncPathOptionCache): void {
  pathCache.value = { ...pathCache.value, [key]: entry };
}

/** 读取配置与 CRH 版本候选；两者并行，CRH 失败只提示不阻塞弹窗。 */
async function openConfig(): Promise<void> {
  resetState();
  const seq = loadSeq;
  loading.value = true;
  const controller = new AbortController();
  loadController = controller;
  const productCode = window.PlatformProduct?.current() || 'hci';
  try {
    const treeRequest = getCrhProductTree(controller.signal).then(
      (tree) => ({ tree, failure: '' }),
      (error: unknown) => ({ tree: null, failure: errorText(error) }),
    );
    const cfg = await getPipelineSyncConfig(controller.signal);
    if (seq !== loadSeq) return;
    const cfgError = responseErrorText(cfg);
    if (!isLoadedConfig(cfg)) throw new Error(cfgError || '响应格式异常');
    if (cfgError) throw new Error(cfgError);
    const supported = resolveSupportedScope(productCode, cfg.products);
    if (!supported.supported) {
      throw new Error(`当前产品（${productCode}）不支持流水线同步配置`);
    }
    const treeResult = await treeRequest;
    if (seq !== loadSeq) return;
    if (treeResult.failure) {
      productVersionsError.value = treeResult.failure;
    } else {
      const parsedTree = productVersionsFromTree(treeResult.tree);
      productVersions.value = parsedTree.productVersions;
      productVersionsError.value = parsedTree.error;
    }
    const loaded = buildLoadedConfig(cfg, supported.scope, productVersions.value);
    scope.value = loaded.scope;
    draft.value = loaded.draft;
    loading.value = false;
    for (const rule of scopeRules.value) void loadPathOptions(rule.version);
  } catch (error) {
    if (seq !== loadSeq) return;
    loading.value = false;
    loadError.value = `读取同步配置失败：${errorText(error)}`;
    controller.abort();
  } finally {
    if (loadController === controller) loadController = null;
  }
}

/** 拉取某个版本的路径候选；失败缓存错误文案，不阻塞其它版本。 */
async function loadPathOptions(version: string): Promise<void> {
  if (!version) return;
  const product = scope.value;
  const key = pathCacheKey(product, version);
  if (pathCache.value[key] || pathPending.has(key)) return;
  const controller = new AbortController();
  pathControllers.set(key, controller);
  pathPending.add(key);
  const seq = loadSeq;
  try {
    const raw = await getPipelineSyncPathOptions(product, version, controller.signal);
    if (seq !== loadSeq) return;
    const parsed = parsePathOptions(raw);
    if (parsed.error) throw new Error(parsed.error);
    setPathCache(key, parsed.cache);
  } catch (error) {
    if (seq !== loadSeq) return;
    setPathCache(key, { paths: [], tree_paths: [], error: errorText(error) });
  } finally {
    if (seq === loadSeq) {
      pathControllers.delete(key);
      pathPending.delete(key);
    }
  }
}

function retryPathOptions(version: string): void {
  const key = pathCacheKey(scope.value, version);
  const next = { ...pathCache.value };
  delete next[key];
  pathCache.value = next;
  void loadPathOptions(version);
}

function pathErrorOf(version: string): string {
  return pathCache.value[pathCacheKey(scope.value, version)]?.error ?? '';
}

function pathSelectOptions(rule: PipelineSyncRule): Array<{ label: string; value: string }> {
  const cached = pathCache.value[pathCacheKey(scope.value, rule.version)];
  return pathCandidates(cached, rule.paths).map((path) => ({ label: path, value: path }));
}

function onEnabledUpdate(value: unknown): void {
  if (!draft.value) return;
  draft.value = { ...draft.value, enabled: Boolean(value) };
}

function onCronUpdate(value: unknown): void {
  if (!draft.value) return;
  draft.value = { ...draft.value, cron: typeof value === 'string' ? value : '' };
}

function onVersionsUpdate(value: unknown): void {
  if (!draft.value) return;
  const versions = Array.isArray(value) ? value.map((item) => String(item)) : [];
  draft.value = { ...draft.value, rules: syncVersions(draft.value.rules, scope.value, versions) };
  for (const rule of scopeRules.value) void loadPathOptions(rule.version);
}

function onPathsUpdate(rule: PipelineSyncRule, value: unknown): void {
  if (!draft.value) return;
  const paths = Array.isArray(value) ? value.map((item) => String(item)) : [];
  draft.value = { ...draft.value, rules: replaceRulePaths(draft.value.rules, rule, paths) };
}

/** 手输新增版本：CRH 目录里还没有的版本也能先配上。 */
function onAddVersion(): void {
  if (!draft.value) return;
  const current = scopeRules.value.map((rule) => rule.version);
  const checked = validateNewVersion(newVersionInput.value, current);
  if (checked.error) {
    notify(checked.error, 'error');
    return;
  }
  newVersionInput.value = '';
  manualVersions.value = Array.from(new Set([...manualVersions.value, checked.version]));
  onVersionsUpdate([...current, checked.version]);
}

async function onSave(): Promise<void> {
  if (saving.value) return;
  const validation = validateSyncDraft(draft.value, scope.value);
  if (validation.error || !validation.payload) {
    notify(validation.error || '同步配置校验失败', 'error');
    return;
  }
  const seq = ++saveSeq;
  saving.value = true;
  try {
    const response = await savePipelineSyncConfig({ ...validation.payload });
    if (seq !== saveSeq) return;
    const failure = responseErrorText(response);
    if (failure) throw new Error(failure);
    notify('同步配置已保存，下一次定时同步即按新规则执行', 'success');
    emit('update:show', false);
  } catch (error) {
    if (seq !== saveSeq) return;
    notify(`保存失败：${errorText(error)}`, 'error');
  } finally {
    if (seq === saveSeq) saving.value = false;
  }
}

function open(): void {
  emit('update:show', true);
}

function close(): void {
  if (saving.value) return;
  emit('update:show', false);
}

watch(
  () => props.show,
  (show) => {
    if (show) void openConfig();
    else resetState();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  resetState();
});

defineExpose({ open, close });
</script>

<template>
  <NModal
    v-model:show="visible"
    preset="card"
    title="默认配置"
    :mask-closable="false"
    :closable="!saving"
    :close-on-esc="!saving"
    style="width: 760px; max-width: 95vw"
  >
    <div id="config-modal" class="pc-content">
      <div id="pipeline-sync-config-body">
        <div v-if="loading" class="pc-state">
          <NSpin size="small" />
          <span>正在加载同步配置…</span>
        </div>
        <div v-else-if="loadError" class="pc-state pc-state-error">
          <p class="pc-error-text">{{ loadError }}</p>
          <NButton size="small" @click="openConfig">重试</NButton>
        </div>
        <div v-else-if="draft" class="pc-form">
          <div class="pc-row">
            <span class="pc-label">定时同步</span>
            <NCheckbox
              id="pipeline-sync-enabled"
              :checked="draft.enabled"
              @update:checked="onEnabledUpdate"
            >
              启用
            </NCheckbox>
            <span class="pc-hint">关闭后定时任务不执行，仍可手动点「同步流水线」。</span>
          </div>
          <div class="pc-row">
            <span class="pc-label">执行时间（cron）</span>
            <NInput
              class="pc-cron"
              :value="draft.cron"
              placeholder="0 4 * * *"
              :input-props="{ id: 'pipeline-sync-cron' }"
              @update:value="onCronUpdate"
            />
            <span class="pc-hint">5 段式 cron，按服务器时区执行。</span>
          </div>
          <p class="pc-desc">
            按产品选择要拉取的版本（可多选），每个版本单独配置路径前缀；CRH 流水线 path
            以任一前缀开头才会被拉取。套件类型按路径自动归类：含「稳定性」→ 稳定性，含「可靠性」→
            可靠性，其余 → 性能。路径候选里有流水线的排在前面，CRH
            目录树里暂无流水线的排在后面（选这类路径本轮会拉到 0 条）。
          </p>
          <p v-if="productVersionsError" class="pc-warn">
            版本候选读取 CRH 官方目录失败（{{ productVersionsError }}），当前只显示已同步过的版本。
          </p>
          <div class="pc-card">
            <div class="pc-card-head">
              <strong class="pc-scope">{{ scope }}</strong>
              <span id="sync-version-count" class="pc-count">{{ scopeRules.length }} 个版本</span>
            </div>
            <div class="pc-sub">要拉取的版本</div>
            <div id="sync-version-slot" class="pc-version-select">
              <NSelect
                :value="selectedVersions"
                :options="versionSelectOptions"
                multiple
                filterable
                placeholder="选择要拉取的版本"
                @update:value="onVersionsUpdate"
              />
            </div>
            <div class="pc-add-row">
              <NInput
                class="pc-version-input"
                :value="newVersionInput"
                placeholder="输入新版本号（如 7.0.0）"
                :input-props="{ id: 'sync-version-new' }"
                @update:value="newVersionInput = $event"
                @keydown.enter="onAddVersion"
              />
              <NButton size="small" @click="onAddVersion">添加版本</NButton>
            </div>
            <div id="sync-rules-slot" class="pc-rules">
              <div v-if="scopeRules.length === 0" class="pc-empty">
                还没有选择版本。选好版本后，为每个版本配置路径前缀。
              </div>
              <div v-for="rule in scopeRules" :key="rule.version" class="pc-rule">
                <span class="pc-rule-version">{{ rule.version }}</span>
                <div class="pc-rule-paths">
                  <NSelect
                    :value="rule.paths"
                    :options="pathSelectOptions(rule)"
                    multiple
                    filterable
                    placeholder="路径前缀（可多选）"
                    @update:value="onPathsUpdate(rule, $event)"
                  />
                  <div v-if="pathErrorOf(rule.version)" class="pc-path-error">
                    <span>路径候选读取失败：{{ pathErrorOf(rule.version) }}</span>
                    <NButton size="tiny" @click="retryPathOptions(rule.version)">重试</NButton>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <p class="pc-note">
            只展示当前工作区产品（{{ scope }}）的规则，其他产品的规则保持不变。
          </p>
        </div>
        <p v-else class="pc-state pc-state-error">同步配置尚未加载完成，请关闭后重试。</p>
      </div>
    </div>
    <template #footer>
      <div class="pc-foot">
        <NButton :disabled="loading || saving" @click="close">取消</NButton>
        <NButton
          type="primary"
          :disabled="loading || saving || Boolean(loadError) || !draft"
          :loading="saving"
          @click="onSave"
        >
          保存
        </NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.pc-content {
  --pc-fs-11: 11px;
  --pc-fs-12: 12px;
  --pc-fs-13: 13px;
  --pc-fs-14: 14px;
  --pc-fw-600: 600;
  --pc-radius-6: 6px;
  --pc-radius-10: 10px;
  max-height: 70vh;
  overflow-y: auto;
  padding-right: 4px;
}

.pc-state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 32px 0;
  justify-content: center;
  color: var(--t2);
  font-size: var(--pc-fs-13);
}

.pc-state-error {
  flex-direction: column;
  color: var(--r);
}

.pc-error-text {
  margin: 0;
  font-size: var(--pc-fs-13);
  color: var(--r);
}

.pc-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pc-row {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}

.pc-label {
  min-width: 96px;
  color: var(--t2);
  font-size: var(--pc-fs-13);
}

.pc-hint {
  color: var(--t3);
  font-size: var(--pc-fs-12);
}

.pc-cron {
  width: 200px;
}

.pc-desc {
  margin: 0;
  color: var(--t2);
  font-size: var(--pc-fs-12);
}

.pc-warn {
  margin: 0;
  color: var(--y);
  font-size: var(--pc-fs-12);
}

.pc-card {
  padding: 12px 14px;
  background: var(--surface-2);
  border-radius: var(--pc-radius-10);
}

.pc-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.pc-scope {
  font-size: var(--pc-fs-14);
  font-weight: var(--pc-fw-600);
  color: var(--t);
}

.pc-count {
  color: var(--t3);
  font-size: var(--pc-fs-12);
}

.pc-sub {
  color: var(--t2);
  font-size: var(--pc-fs-12);
  margin-bottom: 6px;
}

.pc-version-select {
  width: 100%;
}

.pc-add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.pc-version-input {
  width: 220px;
}

.pc-rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.pc-empty {
  color: var(--t3);
  font-size: var(--pc-fs-12);
}

.pc-rule {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  flex-wrap: wrap;
}

.pc-rule-version {
  min-width: 88px;
  padding: 4px 10px;
  background: var(--surface-3);
  border-radius: var(--pc-radius-6);
  color: var(--t);
  font-size: var(--pc-fs-12);
  text-align: center;
}

.pc-rule-paths {
  flex: 1;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pc-path-error {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--r);
  font-size: var(--pc-fs-11);
}

.pc-note {
  margin: 0;
  color: var(--t3);
  font-size: var(--pc-fs-12);
}

.pc-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
