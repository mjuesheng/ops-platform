<script setup lang="ts">
/**
 * 资源详情弹窗：概览、完整 JSON 原始文档（按 _id 反查 CRH 资源池）、复制与 Mongo 后台链接、
 * CLUSTER 资源关联 NODE 列表。逻辑与旧 showResourceDetailModal / renderResourceDetailNodes 对齐。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton } from 'naive-ui';
import { Copy, ExternalLink } from 'lucide-vue-next';
import EnvDialog from './EnvDialog.vue';
import { fetchResourcePoolList } from '../../api/environments';

const props = defineProps<{
  open: boolean;
  resource: Record<string, unknown> | null;
}>();

const emit = defineEmits<{ close: [] }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const SECRET_KEYS = new Set(['password', 'ssh_password', 'token', 'secret', 'apikey']);

function maskSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    const secret =
      SECRET_KEYS.has(normalized)
      || normalized.endsWith('_password')
      || normalized.endsWith('_token')
      || normalized.endsWith('_secret');
    if (secret) {
      out[key] = item === '' || item === null || item === undefined ? item : '***';
    } else {
      out[key] = maskSecrets(item);
    }
  }
  return out;
}

function formatJson(value: unknown): string {
  return JSON.stringify(maskSecrets(value), null, 2);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toast(message: string, type: 'success' | 'error' | 'info' = 'info') {
  const win = window as unknown as { showToast?: (m: string, t?: string) => void };
  if (typeof win.showToast === 'function') win.showToast(message, type);
}

const resource = computed<Record<string, unknown>>(() => (isRecord(props.resource) ? props.resource : {}));

const descriptor = computed<Record<string, unknown>>(() => {
  const res = resource.value;
  if (isRecord(res.descriptor)) return res.descriptor;
  if (isRecord(res.remote_descriptor)) return res.remote_descriptor;
  return {};
});

function idText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  if (isRecord(raw)) {
    const oid = raw.$oid;
    if (typeof oid === 'string') return oid;
    const fn = raw.toString;
    if (typeof fn === 'function') {
      const text = String((fn as () => unknown).call(raw));
      return text === '[object Object]' ? '' : text;
    }
  }
  return '';
}

const idStr = computed(() => idText(resource.value._id || resource.value.remote_id || ''));

const host = computed(() => {
  const res = resource.value;
  const value = res.cluster_ip || res.host || descriptor.value.cluster_ip || '';
  return typeof value === 'string' ? value : String(value);
});

const category = computed(() => {
  const res = resource.value;
  if (typeof res.category === 'string' && res.category) return res.category;
  const fromDescriptor = descriptor.value.category;
  if (typeof fromDescriptor === 'string' && fromDescriptor) return fromDescriptor;
  return res.remote_id ? 'CLUSTER' : '';
});

const isCluster = computed(
  () => category.value === 'CLUSTER' || (!!resource.value.remote_id && !resource.value.category),
);

const nodeUuids = computed<string[]>(() => {
  if (!isCluster.value) return [];
  const raw = descriptor.value.nodes;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw.map((item) => (typeof item === 'string' ? item : String(item)));
});

const mongoUrl = computed(() => (idStr.value
  ? `http://198.51.100.60:27018/db/resource_controller_ruby/resource/${encodeURIComponent(`"${idStr.value}"`)}`
  : ''));

const jsonText = ref('');
const jsonLoading = ref(false);
const nodeMap = ref<Record<string, Record<string, unknown>>>({});
const nodesLoading = ref(false);
const nodesError = ref('');
let generation = 0;

interface NodeRow {
  uuid: string;
  found: boolean;
  ip: string;
  statusLabel: string;
  tone: 'using' | 'idle' | 'other';
}

function nodeRow(uuid: string): NodeRow {
  const node = nodeMap.value[uuid];
  if (!node) {
    return { uuid, found: false, ip: '', statusLabel: '', tone: 'other' };
  }
  const desc = isRecord(node.descriptor) ? node.descriptor : {};
  const rawIp = desc.cluster_ip ?? desc.ip ?? desc.host ?? desc.manage_ip;
  const status = typeof node.status === 'string' && node.status ? node.status : '-';
  const tone: NodeRow['tone'] = status === 'using' ? 'using' : status === 'idle' ? 'idle' : 'other';
  const statusLabel = tone === 'using' ? '使用中' : tone === 'idle' ? '空闲' : status;
  return {
    uuid,
    found: true,
    ip: typeof rawIp === 'string' && rawIp ? rawIp : '-',
    statusLabel,
    tone,
  };
}

const nodeRows = computed<NodeRow[]>(() => nodeUuids.value.map((uuid) => nodeRow(uuid)));

const fallbackJson = computed(() => formatJson(resource.value));

function resetState() {
  generation += 1;
  jsonText.value = '';
  jsonLoading.value = false;
  nodeMap.value = {};
  nodesLoading.value = false;
  nodesError.value = '';
}

async function loadJson(token: number) {
  const id = idStr.value;
  if (!id) {
    jsonText.value = `// 当前资源未注册到 CRH，无原始文档可拉取\n\n${fallbackJson.value}`;
    return;
  }
  jsonLoading.value = true;
  try {
    const resp = await fetchResourcePoolList({ _id: id });
    if (token !== generation) return;
    const list = Array.isArray(resp?.data) ? resp.data : [];
    if (list.length === 0) {
      jsonText.value = `// 未在 CRH 资源池中查到 _id=${id} 的原始文档\n\n// 传入对象：\n${fallbackJson.value}`;
    } else {
      jsonText.value = formatJson(list[0]);
    }
  } catch (error) {
    if (token !== generation) return;
    jsonText.value = `// 拉取原始文档失败：${errorText(error)}\n\n// 传入对象：\n${fallbackJson.value}`;
  } finally {
    if (token === generation) jsonLoading.value = false;
  }
}

async function loadNodes(token: number) {
  const uuids = nodeUuids.value;
  if (!uuids.length) return;
  nodesLoading.value = true;
  nodesError.value = '';
  try {
    const resp = await fetchResourcePoolList({ _id: { $in: uuids } });
    if (token !== generation) return;
    const list = Array.isArray(resp?.data) ? resp.data : [];
    const map: Record<string, Record<string, unknown>> = {};
    for (const item of list) {
      if (!isRecord(item)) continue;
      const key = typeof item._id === 'string' ? item._id : String(item._id ?? '');
      if (key) map[key] = item;
    }
    nodeMap.value = map;
  } catch (error) {
    if (token !== generation) return;
    nodesError.value = `节点资源查询失败: ${errorText(error)}`;
  } finally {
    if (token === generation) nodesLoading.value = false;
  }
}

function load() {
  resetState();
  const token = generation;
  void loadJson(token);
  void loadNodes(token);
}

async function copyJson() {
  const text = jsonText.value;
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制 JSON 到剪贴板', 'success');
  } catch {
    let ok = false;
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      try {
        helper.select();
        ok = document.execCommand('copy');
      } finally {
        document.body.removeChild(helper);
      }
    } catch {
      ok = false;
    }
    toast(ok ? '已复制' : '复制失败，请手动选择后复制', ok ? 'success' : 'error');
  }
}

watch(
  () => [props.open, props.resource] as const,
  ([open]) => {
    if (open) load();
    else resetState();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  generation += 1;
});
</script>

<template>
  <EnvDialog
    :open="open"
    title="资源详情"
    width="min(780px, calc(100vw - 32px))"
    @close="emit('close')"
  >
    <div class="rp-detail">
      <div class="rp-detail-grid">
        <div class="rp-detail-label">资源 ID</div>
        <div class="rp-mono rp-break">{{ idStr || '-' }}</div>
        <div class="rp-detail-label">集群 IP</div>
        <div class="rp-mono">{{ host || '-' }}</div>
        <div class="rp-detail-label">Category</div>
        <div>
          <span class="rp-chip">{{ category || '-' }}</span>
        </div>
      </div>

      <div class="rp-section">
        <div class="rp-section-head">
          <div class="rp-section-title">
            完整 JSON 数据
            <span v-if="jsonLoading" class="rp-loading">加载中…</span>
          </div>
          <div class="rp-actions">
            <NButton size="small" @click="copyJson">
              <template #icon><Copy :size="14" /></template>
              复制
            </NButton>
            <a
              v-if="mongoUrl"
              :href="mongoUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="rp-mongo-link"
            >
              <ExternalLink :size="14" />
              <span>↗ 在 Mongo 后台编辑</span>
            </a>
          </div>
        </div>
        <div class="rp-hint">敏感字段（password / ssh_password / token 等）已脱敏显示</div>
        <pre class="rp-json" data-testid="rp-json">{{ jsonText }}</pre>
      </div>

      <div v-if="nodeUuids.length" class="rp-nodes">
        <div class="rp-section-head">
          <div class="rp-section-title">
            🔗 关联节点资源（{{ nodeUuids.length }}）
            <span v-if="nodesLoading" class="rp-loading">加载中…</span>
          </div>
          <div class="rp-hint">UUID 来自 cluster.descriptor.nodes[]，反查 NODE 资源表</div>
        </div>
        <div v-if="nodesError" class="rp-error">{{ nodesError }}</div>
        <div v-else class="rp-node-list">
          <div
            v-for="(row, idx) in nodeRows"
            :key="row.uuid"
            :class="['rp-node-row', row.found ? 'rp-node-ok' : 'rp-node-bad']"
          >
            <span v-if="row.found" class="rp-node-mark rp-mark-ok">✓ {{ idx + 1 }}</span>
            <span v-else class="rp-node-mark rp-mark-bad">❌ {{ idx + 1 }}</span>
            <div class="rp-node-main">
              <div
                :class="['rp-mono', 'rp-break', 'rp-node-uuid', row.found ? 'rp-node-uuid-ok' : 'rp-node-uuid-bad']"
              >{{ row.uuid }}</div>
              <template v-if="row.found">
                <div class="rp-node-ip">
                  节点 IP
                  <span class="rp-mono rp-node-ip-value">{{ row.ip }}</span>
                </div>
              </template>
              <template v-else>
                <div class="rp-node-ip">节点 IP <span class="rp-node-ip-value">未知</span></div>
                <div class="rp-node-missing">此节点 UUID 在资源池中不存在（NODE 资源未注册或已被删除）</div>
              </template>
            </div>
            <span v-if="!row.found" class="rp-node-status rp-status-bad">悬空</span>
            <span
              v-else
              :class="[
                'rp-node-status',
                row.tone === 'using' ? 'rp-status-using' : row.tone === 'idle' ? 'rp-status-idle' : 'rp-status-other',
              ]"
            >{{ row.statusLabel }}</span>
          </div>
        </div>
      </div>

      <div class="rp-tip">
        💡 此 JSON 即「更新」按钮里展示字段的原始数据（CRH 资源池 API 返回的完整 resource 对象，含
        <code class="rp-code">_id / status / update_time / create_time / user / category / user_limit / descriptor / mutex / mode / for_ci</code>
        等字段）。
        <template v-if="mongoUrl">
          点击「在 Mongo 后台编辑」可在新标签页打开 mongo 后台
          <code class="rp-code">resource_controller_ruby.resource</code>
          集合中此资源的编辑页。
        </template>
        <template v-else>当前资源未注册到 CRH，无法生成跳转链接。</template>
      </div>
    </div>
  </EnvDialog>
</template>

<style scoped>
.rp-detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.rp-detail-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 16px;
  padding: 14px 16px;
  background: var(--bg);
  border: 1px solid var(--bd);
  border-radius: var(--radius, 10px);
  font-size: var(--fs-13, 13px);
}
.rp-detail-label {
  color: var(--t2);
}
.rp-mono {
  font-family: ui-monospace, 'SF Mono', monospace;
  color: var(--t);
}
.rp-break {
  word-break: break-all;
}
.rp-chip {
  display: inline-block;
  padding: 2px 8px;
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-2);
  color: var(--c);
  font-weight: var(--fw-semibold, 600);
}
.rp-section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.rp-section-title {
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
}
.rp-loading {
  color: var(--t2);
  font-weight: var(--fw-normal, 400);
  margin-left: 8px;
}
.rp-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}
.rp-mongo-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--c);
  font-size: var(--fs-12, 12px);
  text-decoration: none;
}
.rp-json {
  width: 100%;
  height: 380px;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--bg);
  color: var(--t);
  font-family: ui-monospace, 'SF Mono', monospace;
  font-size: var(--fs-115, 11.5px);
  line-height: 1.5;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
.rp-hint {
  font-size: var(--fs-115, 11.5px);
  color: var(--t2);
}
.rp-error {
  padding: 10px;
  color: var(--r);
  font-size: var(--fs-12, 12px);
}
.rp-node-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rp-node-row {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 8px 12px;
  align-items: center;
  padding: 8px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--bg);
}
.rp-node-bad {
  border-color: var(--r);
}
.rp-node-mark {
  font-weight: var(--fw-semibold, 600);
}
.rp-mark-ok {
  color: var(--g);
}
.rp-mark-bad {
  color: var(--r);
}
.rp-node-uuid {
  font-size: var(--fs-115, 11.5px);
}
.rp-node-uuid-ok {
  color: var(--t2);
}
.rp-node-uuid-bad {
  color: var(--r);
}
.rp-node-ip {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 2px;
}
.rp-node-ip-value {
  color: var(--t);
  font-family: ui-monospace, 'SF Mono', monospace;
}
.rp-node-missing {
  font-size: var(--fs-11, 11px);
  color: var(--r);
  margin-top: 2px;
}
.rp-node-status {
  padding: 2px 8px;
  border-radius: var(--radius-xs, 6px);
  background: var(--surface-2);
  font-size: var(--fs-11, 11px);
  font-weight: var(--fw-semibold, 600);
}
.rp-status-using {
  color: var(--g);
}
.rp-status-idle {
  color: var(--y);
}
.rp-status-other {
  color: var(--t2);
}
.rp-status-bad {
  background: var(--r);
  color: var(--on-primary, #fff);
}
.rp-tip {
  font-size: var(--fs-115, 11.5px);
  color: var(--t2);
  line-height: 1.55;
}
.rp-code {
  font-family: ui-monospace, 'SF Mono', monospace;
  color: var(--c);
}
</style>
