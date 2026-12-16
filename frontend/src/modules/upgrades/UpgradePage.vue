<script setup lang="ts">
import { computed, onBeforeUnmount, ref, reactive, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft, Plus, RefreshCw } from 'lucide-vue-next';
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NSelect,
  NSpin,
  NTag,
} from 'naive-ui';
import {
  date,
  size,
  statuses,
  requestId,
  type Overview,
  type Detail,
  type Job,
} from './types';
import AcgUpgradePage from './AcgUpgradePage.vue';
const route = useRoute();
const router = useRouter();
const product = window.PlatformProduct.current() || '';
const acgRef = ref<InstanceType<typeof AcgUpgradePage> | null>(null);
const sections = {
  batches: '升级批次',
  create: '创建批次',
  packages: '升级包',
  records: '升级记录',
  batch: '批次详情',
  log: '执行日志',
  'legacy-log': '历史日志',
} as const;
type Section = keyof typeof sections;
const currentSection = computed<Section>(() => {
  const section = route.query.tab;
  if (typeof section !== 'string' || !Object.hasOwn(sections, section))
    return 'batches';
  if (['batch', 'log', 'legacy-log'].includes(section) && !id.value)
    return 'batches';
  return section as Section;
});
const id = computed(() =>
  typeof route.query.id === 'string' ? route.query.id : '',
);
const view = computed(() => sections[currentSection.value]);
const environmentIp = computed(() =>
  typeof route.query.env === 'string' ? route.query.env : '',
);
const overview = ref<Overview>();
const detail = ref<Detail>(),
  records = ref<Job[]>([]),
  log = ref('');
const page = ref(1),
  activeId = id,
  busy = ref(false),
  message = ref(''),
  reconcileId = ref('');
const fresh = () => ({
  name: '',
  pkg: '',
  password: '',
  dry: false,
  envs: [] as number[],
  version: '',
  file: '',
  url: '',
  saveAs: '',
  segments: 4,
  status: 'succeeded',
  note: '',
});
const form = reactive(fresh());
const admin = computed(() => overview.value?.role === 'admin'),
  write = computed(() => admin.value || overview.value?.role === 'operator');
const stopAllowed = computed(
  () => admin.value || (product === 'acg' && write.value),
);
const tabs = computed<Section[]>(() => [
  'batches',
  'packages',
  'records',
]);
const activeTab = computed(() => {
  if (
    currentSection.value === 'legacy-log' ||
    (currentSection.value === 'log' && route.query.from === 'records')
  )
    return 'records';
  if (['create', 'batch', 'log'].includes(currentSection.value))
    return 'batches';
  return currentSection.value;
});
const packageOptions = computed(() =>
  (overview.value?.catalog || []).map((p) => ({
    label: [p.version, p.filename, p.arch && architecture(p.arch)]
      .filter(Boolean)
      .join(' · '),
    value: p.id,
  })),
);
const environmentSearch = ref('');
const uploadFile = ref<File | null>(null);
const uploadVersion = ref('');
const uploadInput = ref<HTMLInputElement>();
function pickUpload(event: Event) {
  const input = event.target as HTMLInputElement;
  uploadFile.value = input.files?.[0] || null;
}
async function uploadPackage() {
  await perform(async () => {
    const file = uploadFile.value;
    const version = uploadVersion.value.trim();
    if (!file) throw Error('请选择升级包文件');
    if (!version) throw Error('请填写升级包版本');
    const body = new FormData();
    body.append('file', file);
    body.append('version', version);
    const r = await fetch('/api/platform-upgrade/packages/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-platform-product': product },
      body,
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok || json.code !== 0)
      throw Object.assign(new Error(json.msg || json.error || '上传失败'), {
        status: r.status,
      });
    uploadFile.value = null;
    uploadVersion.value = '';
    if (uploadInput.value) uploadInput.value.value = '';
    await refresh();
    message.value = '升级包已上传并登记';
  });
}
const visibleEnvironments = computed(() => {
  const query = environmentSearch.value.trim();
  return (overview.value?.environments || []).filter((e) =>
    e.cluster_ip.includes(query),
  );
});
const selectedEnvironment = computed(() =>
  overview.value?.environments.find(
    (e) => e.cluster_ip === environmentIp.value,
  ),
);
const batchStatus = ref('');
const filteredBatches = computed(() =>
  (overview.value?.batches || []).filter(
    (b) => !batchStatus.value || batchState(b) === batchStatus.value,
  ),
);
function batchState(batch: Overview['batches'][number]) {
  if (Number(batch.attention)) return 'uncertain';
  if (Number(batch.active)) return 'running';
  if (Number(batch.succeeded) === Number(batch.total)) return 'succeeded';
  if (Number(batch.succeeded)) return 'partial';
  if (Number(batch.cancelled) === Number(batch.total)) return 'cancelled';
  return 'failed';
}
const architecture = (arch: string | null | undefined) =>
  arch === 'x86' ? 'x86' : arch === 'arm' ? 'ARM' : '未知';
const labelFor = (state: string) => statuses[state] || state;
function colorFor(state: string) {
  if (['completed', 'succeeded'].includes(state)) return 'success';
  if (state === 'failed') return 'error';
  if (['partial', 'awaiting_input', 'interrupted', 'uncertain'].includes(state))
    return 'warning';
  if (['starting', 'running', 'cancelling'].includes(state)) return 'info';
  return 'default';
}
const canStop = (state: string) =>
  ['pending', 'starting', 'running', 'awaiting_input'].includes(state);
const validSubmission = computed(
  () =>
    form.name.trim() &&
    form.envs.length &&
    (form.pkg || (product === 'acg' && form.dry)),
);
let generation = 0;
let timer: number | undefined;
let key = '';
let fingerprint = '';
async function api<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const r = await fetch('/api/platform-upgrade' + path, {
    method,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'x-platform-product': product,
    },
    body: body && JSON.stringify(body),
  });
  const json = await r.json();
  if (!r.ok || json.code !== 0)
    throw Object.assign(new Error(json.msg || json.error || '升级请求失败'), {
      status: r.status,
    });
  return json.data as T;
}
function problem(e: unknown) {
  message.value = e instanceof Error ? e.message : String(e);
}
async function refresh() {
  if (product === 'acg') {
    if (busy.value) return;
    busy.value = true;
    message.value = '';
    try {
      await acgRef.value?.refresh();
    } catch (e) {
      problem(e);
    } finally {
      busy.value = false;
    }
    return;
  }
  const epoch = ++generation;
  clearTimeout(timer);
  busy.value = true;
  message.value = '';
  try {
    if (view.value === '批次详情') {
      const result = await api<Detail>(
        '/batches/' + encodeURIComponent(activeId.value),
      );
      if (epoch !== generation) return;
      detail.value = result;
    } else if (view.value === '执行日志' || view.value === '历史日志') {
      const path = view.value === '执行日志' ? '/targets/' : '/history/';
      const result = await api<{ log: string; status?: string }>(
        path + encodeURIComponent(activeId.value) + '/log',
      );
      if (epoch !== generation) return;
      log.value = result.log;
      if (
        result.status &&
        (canStop(result.status) || result.status === 'cancelling')
      )
        timer = window.setTimeout(refresh, 5000);
    } else {
      const result = await api<Overview>('/overview');
      if (epoch !== generation) return;
      overview.value = result;
      if (
        currentSection.value === 'create' &&
        environmentIp.value &&
        !initializedEnvironment
      ) {
        initializedEnvironment = true;
        if (selectedEnvironment.value)
          form.envs = [selectedEnvironment.value.id];
      }
      if (view.value === '升级记录') {
        const jobs = await api<Job[]>('/records?page=' + page.value);
        if (epoch !== generation) return;
        records.value = jobs;
      }
    }
    if (
      (view.value === '升级批次' &&
        overview.value?.batches.some(
          (b) => Number(b.active) > Number(b.attention || 0),
        )) ||
      (view.value === '批次详情' &&
        detail.value?.targets.some((t) =>
          ['pending', 'starting', 'running', 'cancelling'].includes(t.status),
        ))
    )
      timer = window.setTimeout(refresh, 5000);
  } catch (e) {
    if (epoch === generation) problem(e);
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
function go(
  tab: Section,
  target: string | number = '',
  extra: Record<string, string> = {},
) {
  void router.push({
    name: 'upgrades',
    query: {
      ...(tab === 'batches' ? {} : { tab }),
      ...(target ? { id: String(target) } : {}),
      ...extra,
    },
  });
}
function backFromLog() {
  const batch = route.query.batch;
  if (currentSection.value === 'legacy-log' || route.query.from === 'records')
    go('records');
  else if (typeof batch === 'string' && batch) go('batch', batch);
  else go('batches');
}
let initializedEnvironment = false;
watch(
  () => [currentSection.value, activeId.value, environmentIp.value] as const,
  ([section, , ip], previous) => {
    clearTimeout(timer);
    generation++;
    detail.value = undefined;
    log.value = '';
    busy.value = false;
    reconcileId.value = '';
    page.value = 1;
    records.value = [];
    if (section !== 'create' || previous?.[2] !== ip) form.password = '';
    if (previous?.[2] !== ip || previous?.[0] !== section)
      initializedEnvironment = false;
    if (section === 'create') {
      environmentSearch.value = '';
      if (ip || previous?.[2]) form.envs = [];
    }
    if (product && product !== 'acg' && route.name === 'upgrades') void refresh();
  },
  { immediate: true, flush: 'sync' },
);
onBeforeUnmount(() => {
  generation++;
  clearTimeout(timer);
  form.password = '';
});
async function perform(fn: () => Promise<void>) {
  if (busy.value) return;
  const epoch = ++generation;
  clearTimeout(timer);
  busy.value = true;
  message.value = '';
  try {
    await fn();
  } catch (e) {
    if (epoch === generation) problem(e);
  } finally {
    if (epoch === generation) busy.value = false;
  }
}
function command(path: string, method: string, body?: object, prompt?: string) {
  if (prompt && !confirm(prompt)) return;
  void perform(async () => {
    const epoch = generation;
    await api(path, method, body);
    if (epoch === generation) await refresh();
  });
}
function submit() {
  void perform(async () => {
    const data = {
      name: form.name.trim(),
      package_id: form.pkg || null,
      env_ids: form.envs.slice(),
      dry_run: product === 'acg' && form.dry,
    };
    if (
      !data.name ||
      !data.env_ids.length ||
      (!data.package_id && !data.dry_run)
    )
      throw Error('请填写批次名称，选择目标环境和升级包。');
    if (
      !confirm(
        '向 ' +
          data.env_ids.length +
          ' 个环境提交' +
          (data.dry_run ? '演练' : '正式升级') +
          '？',
      )
    )
      return;
    const value = JSON.stringify(data);
    if (value !== fingerprint) {
      key = requestId();
      fingerprint = value;
    }
    const epoch = generation;
    const result = await api<{ id: string }>('/batches', 'POST', {
      ...data,
      password: form.password,
      request_key: key,
    });
    if (epoch === generation) {
      Object.assign(form, { name: '', envs: [], password: '', dry: false });
      fingerprint = '';
      go('batch', result.id);
    }
  });
}
function precheck() {
  void perform(async () => {
    if (!form.pkg || !form.envs.length) throw Error('请选择目标环境与升级包');
    const output: string[] = [],
      epoch = generation;
    const pkg = form.pkg;
    for (const id of form.envs.slice()) {
      if (epoch !== generation) return;
      try {
        const r = await api<{ cluster_ip: string; host_arch: string }>(
          '/precheck',
          'POST',
          { env_id: id, package_id: pkg },
        );
        output.push(r.cluster_ip + ' · ' + r.host_arch + ' 匹配');
      } catch (e) {
        output.push(
          (overview.value?.environments.find((v) => v.id === id)?.cluster_ip ||
            id) +
            ' · ' +
            (e instanceof Error ? e.message : String(e)),
        );
      }
    }
    if (epoch === generation) message.value = output.join(' / ');
  });
}
const openLegacy = (ip: string) => window.showUpgradeModal(ip);
</script>
<template>
  <article
    id="page-upgrades"
    class="upgrade-page"
    aria-labelledby="upgrade-title"
  >
    <header class="header upgrade-head">
      <div>
        <h1 id="upgrade-title">环境升级</h1>
        <p v-if="product" class="sub">当前产品 · {{ product.toUpperCase() }}</p>
      </div>
      <NButton v-if="product" :loading="busy" @click="refresh">
        <template #icon><RefreshCw :size="14" /></template>刷新
      </NButton>
    </header>
    <AcgUpgradePage v-if="product === 'acg'" ref="acgRef" />
    <template v-else>
    <NAlert v-if="!product" type="info">请先在顶部产品库选择具体产品。</NAlert>
    <NAlert
      v-else-if="message"
      type="info"
      class="upgrade-notice"
      role="status"
      >{{ message }}</NAlert
    >
    <div v-if="busy && !overview" class="upgrade-loading">
      <NSpin size="small" />
    </div>
    <template v-if="product">
      <nav class="upgrade-tabs" aria-label="环境升级栏目">
        <button
          v-for="tab in tabs"
          :key="tab"
          :aria-current="activeTab === tab ? 'page' : undefined"
          @click="go(tab)"
        >
          {{ sections[tab] }}
        </button>
      </nav>
      <template
        v-if="
          overview ||
          currentSection === 'batch' ||
          currentSection === 'log' ||
          currentSection === 'legacy-log'
        "
      >
        <section v-if="view === '升级批次'">
          <div class="upgrade-toolbar">
            <NSelect
              v-model:value="batchStatus"
              :input-props="{ 'aria-label': '批次状态' }"
              :options="[
                { label: '全部状态', value: '' },
                ...[
                  'running',
                  'uncertain',
                  'succeeded',
                  'partial',
                  'failed',
                  'cancelled',
                ].map((status) => ({ label: labelFor(status), value: status })),
              ]"
            />
            <NButton v-if="write" type="primary" @click="go('create')">
              <template #icon><Plus :size="16" /></template>新建批次
            </NButton>
          </div>
          <div class="upgrade-table">
            <table>
              <thead>
                <tr>
                  <th>批次</th>
                  <th>状态</th>
                  <th>提交时间</th>
                  <th>环境</th>
                  <th>成功</th>
                  <th>失败</th>
                  <th>处理中</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="b in filteredBatches" :key="b.id">
                  <td>{{ b.name }}{{ b.dry_run ? ' · 演练' : '' }}</td>
                  <td>
                    <NTag size="small" :type="colorFor(batchState(b))">{{
                      labelFor(batchState(b))
                    }}</NTag>
                  </td>
                  <td>{{ date(b.created_at) }}</td>
                  <td>{{ b.total }}</td>
                  <td>{{ b.succeeded }}</td>
                  <td>{{ b.failed }}</td>
                  <td>{{ b.active }}</td>
                  <td>
                    <NButton size="small" @click="go('batch', b.id)"
                      >查看</NButton
                    >
                  </td>
                </tr>
                <tr v-if="!filteredBatches.length">
                  <td colspan="8">
                    <NEmpty description="暂无符合条件的升级批次" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <section v-if="view === '创建批次'">
          <div class="upgrade-toolbar">
            <h2>创建升级批次</h2>
            <NButton @click="go('batches')"
              ><template #icon><ArrowLeft :size="14" /></template
              >返回批次</NButton
            >
          </div>
          <NAlert v-if="environmentIp && !selectedEnvironment" type="warning">
            当前产品下未找到环境 {{ environmentIp }}，请选择有效目标。
          </NAlert>
          <NButton
            v-if="selectedEnvironment && ['hci', 'scp'].includes(product)"
            @click="openLegacy(selectedEnvironment.cluster_ip)"
          >
            原单环境升级
          </NButton>
          <p v-if="!write">提交批次需要操作员权限。</p>
          <template v-else>
            <div class="upgrade-form">
              <label
                ><span>批次名称</span
                ><NInput v-model:value="form.name" placeholder="输入批次名称"
              /></label>
              <label
                ><span>升级包</span
                ><NSelect
                  v-model:value="form.pkg"
                  filterable
                  placeholder="请选择升级包"
                  :options="packageOptions"
              /></label>
              <label
                ><span>{{
                  product === 'acg' ? '设备确认密码' : '升级登录密码（可选）'
                }}</span>
                <NInput
                  v-model:value="form.password"
                  type="password"
                  :input-props="{ autocomplete: 'off' }"
                />
              </label>
            </div>
            <fieldset>
              <legend>目标环境 · 已选 {{ form.envs.length }} 个</legend>
              <NInput
                v-model:value="environmentSearch"
                placeholder="按集群 IP 搜索"
                clearable
                :input-props="{ 'aria-label': '搜索目标环境' }"
              />
              <div v-if="visibleEnvironments.length" class="upgrade-targets">
                <label v-for="e in visibleEnvironments" :key="e.id"
                  ><input v-model="form.envs" type="checkbox" :value="e.id" />{{
                    e.cluster_ip
                  }}</label
                >
              </div>
              <NEmpty v-else description="没有符合条件的目标环境" />
            </fieldset>
            <div class="pu-actions">
              <template v-if="product === 'acg'"
                ><label
                  ><input
                    v-model="form.dry"
                    type="checkbox"
                  />仅演练进入导入页</label
                ><NButton :disabled="busy" @click="precheck"
                  >核对设备架构</NButton
                ></template
              ><NButton
                type="primary"
                :disabled="busy || !validSubmission"
                @click="submit"
                >提交批次</NButton
              >
            </div></template
          >
        </section>
        <section v-if="view === '升级包'">
          <h3>上传升级包</h3>
          <div v-if="write" class="pu-actions">
            <label>版本<input v-model="uploadVersion" placeholder="如 3.2.0_P" /></label>
            <label>升级包文件
              <input
                ref="uploadInput"
                type="file"
                :accept="product === 'acg' ? '.bin' : '.pkg'"
                @change="pickUpload"
              />
            </label>
            <NButton
              type="primary"
              :disabled="busy || !uploadFile || !uploadVersion.trim()"
              @click="uploadPackage"
              >上传并登记</NButton
            >
          </div>
          <p v-if="uploadFile">{{ uploadFile.name }} {{ size(uploadFile.size) }}</p>
          <h3>已登记的升级包</h3>
          <div class="upgrade-table">
            <table>
              <thead>
                <tr>
                  <th>版本</th>
                  <th>文件</th>
                  <th v-if="product === 'acg'">架构</th>
                  <th>大小</th>
                  <th>SHA-256</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in overview?.catalog" :key="p.id">
                  <td>{{ p.version }}</td>
                  <td>{{ p.filename }}</td>
                  <td v-if="product === 'acg'">{{ architecture(p.arch) }}</td>
                  <td>{{ size(p.size_bytes) }}</td>
                  <td>{{ p.sha256 }}</td>
                  <td>
                    <button
                      v-if="admin"
                      :disabled="busy"
                      @click="
                        command(
                          '/packages/' + p.id,
                          'DELETE',
                          undefined,
                          '停用此升级包？',
                        )
                      "
                    >
                      停用
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <h3>从挂载目录登记（可选）</h3>
          <div v-if="write" class="pu-actions">
            <label>版本<input v-model="form.version" /></label
            ><label>挂载目录中的文件名<input v-model="form.file" /></label
            ><NButton
              :disabled="busy"
              @click="
                command('/packages', 'POST', {
                  version: form.version,
                  filename: form.file,
                })
              "
              >登记升级包</NButton
            >
          </div>
        </section>
        <section v-if="view === '批次详情' && detail">
          <h3>{{ detail.name }}</h3>
          <div class="pu-actions">
            <NButton @click="go('batches')">返回批次</NButton
            ><NButton
              v-if="
                stopAllowed && detail.targets.some((t) => canStop(t.status))
              "
              :disabled="busy"
              @click="
                command(
                  '/batches/' + activeId + '/cancel',
                  'POST',
                  {},
                  '停止此批次的升级作业？',
                )
              "
              >停止批次</NButton
            >
          </div>
          <div class="upgrade-table">
            <table>
              <thead>
                <tr>
                  <th>环境</th>
                  <th>状态</th>
                  <th>执行说明</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in detail.targets" :key="t.id">
                  <td>{{ t.cluster_ip }}</td>
                  <td>
                    <NTag size="small" :type="colorFor(t.status)">{{
                      labelFor(t.status)
                    }}</NTag>
                  </td>
                  <td>{{ t.message }}</td>
                  <td>
                    <NButton
                      size="small"
                      @click="go('log', t.id, { batch: activeId })"
                      >日志</NButton
                    ><button
                      v-if="
                        stopAllowed &&
                        [
                          'pending',
                          'starting',
                          'running',
                          'awaiting_input',
                        ].includes(t.status)
                      "
                      :disabled="busy"
                      @click="
                        command(
                          '/batches/' +
                            activeId +
                            '/targets/' +
                            t.id +
                            '/cancel',
                          'POST',
                          {},
                          '停止选中环境的升级作业？',
                        )
                      "
                    >
                      停止作业</button
                    ><button
                      v-if="t.legacy_id && t.status === 'awaiting_input'"
                      @click="openLegacy(t.cluster_ip)"
                    >
                      原升级窗口</button
                    ><button
                      v-if="admin && t.status === 'uncertain'"
                      @click="
                        reconcileId = t.id;
                        form.note = '';
                      "
                    >
                      核对结果
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="reconcileId" class="pu-actions">
            <label
              >核实状态<select v-model="form.status">
                <option
                  v-for="s in ['succeeded', 'failed', 'cancelled']"
                  :key="s"
                  :value="s"
                >
                  {{ statuses[s] }}
                </option>
              </select></label
            ><label>核对依据<input v-model="form.note" /></label
            ><NButton
              :disabled="busy"
              @click="
                command('/targets/' + reconcileId + '/reconcile', 'POST', {
                  status: form.status,
                  evidence: form.note,
                });
                reconcileId = '';
              "
              >保存核对记录</NButton
            >
          </div>
        </section>
        <section v-if="view === '升级记录'">
          <h3>升级作业记录</h3>
          <div class="upgrade-table">
            <table>
              <thead>
                <tr>
                  <th>环境</th>
                  <th>批次</th>
                  <th>状态</th>
                  <th>更新时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in records" :key="t.id">
                  <td>{{ t.cluster_ip }}</td>
                  <td>{{ t.name }}</td>
                  <td>
                    <NTag size="small" :type="colorFor(t.status)">{{
                      labelFor(t.status)
                    }}</NTag>
                  </td>
                  <td>{{ date(t.updated_at) }}</td>
                  <td>
                    <NButton size="small" @click="go('batch', t.batch_id)"
                      >批次</NButton
                    ><NButton
                      size="small"
                      @click="go('log', t.id, { from: 'records' })"
                      >日志</NButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="pu-actions">
            <span>第 {{ page }} 页</span
            ><button
              v-if="page > 1"
              :disabled="busy"
              @click="
                page--;
                refresh();
              "
            >
              上一页</button
            ><button
              v-if="records.length === 50"
              :disabled="busy"
              @click="
                page++;
                refresh();
              "
            >
              下一页
            </button>
          </div>
          <h3>原平台升级记录</h3>
          <div class="upgrade-table">
            <table>
              <thead>
                <tr>
                  <th>环境</th>
                  <th>包或版本</th>
                  <th>状态</th>
                  <th>开始</th>
                  <th>结束</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="h in overview?.history" :key="h.id">
                  <td>{{ h.cluster_ip }}</td>
                  <td>{{ h.product_version || h.upgrade_file }}</td>
                  <td>
                    <NTag size="small" :type="colorFor(h.status)">{{
                      labelFor(h.status)
                    }}</NTag>
                  </td>
                  <td>{{ date(h.start_time) }}</td>
                  <td>{{ date(h.end_time) }}</td>
                  <td>
                    <NButton size="small" @click="go('legacy-log', h.id)"
                      >历史日志</NButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <section v-if="view === '历史日志' || view === '执行日志'">
          <h3>目标执行日志</h3>
          <NButton @click="backFromLog">返回</NButton>
          <pre>{{ log || '尚无执行输出' }}</pre>
        </section>
      </template>
    </template>
    </template>
  </article>
</template>
<style scoped>
.upgrade-page {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 21px 26px;
}
@media (max-width: 820px) {
  .upgrade-page {
    padding: 14px;
  }
}
.upgrade-head,
.upgrade-toolbar,
.pu-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.upgrade-head,
.upgrade-toolbar {
  justify-content: space-between;
}
.upgrade-head {
  flex: none;
  align-items: center;
  gap: 10px 18px;
  margin: 0 0 24px;
  padding: 0;
  border-bottom: 0;
}
.upgrade-head h1 {
  margin: 0;
}
.upgrade-head p {
  margin-top: 4px;
  line-height: 1.5;
  color: var(--muted);
}
.upgrade-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin: 12px 0 18px;
  border-bottom: 1px solid var(--border);
}
.upgrade-tabs button {
  background: transparent;
  color: var(--muted);
  border: 0;
  border-bottom: 2px solid transparent;
  padding: 9px 13px;
  cursor: pointer;
  font: inherit;
}
.upgrade-tabs button:hover {
  background: var(--hover);
  color: var(--text);
}
.upgrade-tabs button[aria-current] {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 600;
}
.upgrade-toolbar {
  margin-bottom: 12px;
}
.upgrade-toolbar .n-select {
  width: min(160px, 100%);
}
.upgrade-page section > h3 {
  font-size: 15px;
  margin: 14px 0 10px;
}
.upgrade-table {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  margin-bottom: 14px;
}
.upgrade-table table {
  width: 100%;
  min-width: 560px;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
.upgrade-table th,
.upgrade-table td {
  text-align: left;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  overflow-wrap: anywhere;
}
.upgrade-table th {
  background: var(--th-bg);
  color: var(--muted);
  white-space: nowrap;
}
.upgrade-table tr:last-child td {
  border-bottom: 0;
}
.upgrade-table td:last-child {
  white-space: nowrap;
}
.upgrade-table .n-button + .n-button,
.upgrade-table .n-button + button,
.upgrade-table button + button {
  margin-left: 6px;
}
.upgrade-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 12px;
  margin: 12px 0;
}
.upgrade-form label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.upgrade-page fieldset {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px;
  margin: 14px 0;
  min-width: 0;
}
.upgrade-targets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 6px;
  max-height: 42vh;
  overflow: auto;
  margin-top: 10px;
}
.upgrade-targets label {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px;
  border-radius: 4px;
  cursor: pointer;
}
.upgrade-targets label:has(input:checked) {
  color: var(--accent);
  background: var(--active);
}
.pu-actions {
  margin: 12px 0;
}
.pu-actions label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pu-actions input:not([type='checkbox']),
.pu-actions select,
.upgrade-table button:not(.n-button),
.pu-actions button:not(.n-button) {
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text);
}
.upgrade-table button:not(.n-button),
.pu-actions button:not(.n-button) {
  cursor: pointer;
}
.upgrade-page :disabled {
  cursor: not-allowed;
}
.upgrade-notice {
  margin-bottom: 12px;
}
.upgrade-loading {
  padding: 20px;
}
.upgrade-page pre {
  padding: 14px;
  margin-top: 10px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--panel);
  border-radius: var(--radius);
}
</style>
