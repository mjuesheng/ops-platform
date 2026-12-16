<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NEmpty,
  NFormItem,
  NInput,
  NSelect,
  NSpace,
} from 'naive-ui';
import Panel from '../../components/Panel.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import type { Overview } from './types';
const dialog = ref<HTMLDialogElement>(),
  overview = ref<Overview>(),
  envId = ref<number>(),
  remote = ref(''),
  components = ref<string[]>([]);
const message = ref(''),
  working = ref(false),
  last = ref(''),
  product = ref<string | null>(null);
const password = ref('');
let requestedIp: string | undefined;
const environment = computed(() =>
  overview.value?.items.find((e) => e.id === envId.value),
);
const writable = computed(
  () => overview.value?.can_write && !!environment.value && !working.value,
);
const actions: Record<string, string> = {
  onboard: '接入',
  dashboards: '同步看板',
  unlink: '解除绑定',
};
let timer: number | undefined,
  generation = 0;
function reset() {
  ++generation;
  clearTimeout(timer);
  working.value = false;
}
function close() {
  reset();
  password.value = '';
  dialog.value?.close();
}
function open(event: Event) {
  reset();
  requestedIp = (event as CustomEvent<{ clusterIp?: string }>).detail
    ?.clusterIp;
  password.value = '';
  product.value = window.PlatformProduct.current();
  overview.value = undefined;
  envId.value = undefined;
  remote.value = '';
  last.value = '';
  components.value = ['node', 'process'];
  dialog.value?.showModal();
  if (!product.value) {
    message.value = '请先从产品库选择具体产品。';
    return;
  }
  void refresh();
}
async function call(path: string, body?: object) {
  const r = await fetch('/api/platform-monitor' + path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: {
      'x-platform-product': product.value || '',
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw Object.assign(new Error(data.error || '监控平台请求失败'), {
      status: r.status,
    });
  return data;
}
function failure(e: unknown) {
  message.value = e instanceof Error ? e.message : String(e);
}
async function refresh() {
  const version = ++generation;
  clearTimeout(timer);
  if (!product.value) return;
  message.value = '正在读取监控清单…';
  try {
    const data: Overview = await call('');
    if (version !== generation) return;
    overview.value = data;
    if (
      last.value &&
      data.attempts.some((a) => a.id === last.value && a.state !== 'running')
    ) {
      window.dispatchEvent(new Event('dfx-monitor-inventory-changed'));
    }
    message.value = data.connection_error || '';
    if (!environment.value) {
      envId.value = requestedIp
        ? data.items.find((item) => item.cluster_ip === requestedIp)?.id
        : data.items[0]?.id;
      if (requestedIp && !envId.value)
        message.value = '当前产品中找不到指定环境，请重新选择。';
    }
    if (!environment.value?.candidates.some((c) => c.id === remote.value))
      remote.value = '';
    if (data.attempts.some((a) => a.state === 'running'))
      timer = window.setTimeout(refresh, 2500);
  } catch (e) {
    if (version === generation) {
      overview.value = undefined;
      failure(e);
    }
  }
}
async function submit(action: string) {
  const env = environment.value;
  if (!writable.value || !env) return;
  if (action === 'onboard' && !components.value.length) {
    message.value = '请选择采集组件。';
    return;
  }
  const prompts: Record<string, string> = {
    onboard: '确认接入监控或关联已有采集？',
    unlink: '解除本地绑定？远端采集器仍将运行。',
  };
  if (prompts[action] && !confirm(env.cluster_ip + ' · ' + prompts[action]))
    return;
  const version = ++generation;
  clearTimeout(timer);
  working.value = true;
  message.value = '正在提交…';
  try {
    const result = await call('/' + action, {
      env_id: env.id,
      components: components.value,
      remote_id: remote.value || undefined,
      collect_password:
        action === 'onboard' &&
        !env.bound &&
        !env.candidates.length &&
        password.value
          ? password.value
          : undefined,
    });
    if (version !== generation) return;
    password.value = '';
    last.value = result.attempt_id;
    window.dispatchEvent(new Event('dfx-monitor-inventory-changed'));
    working.value = false;
    await refresh();
  } catch (e) {
    if (version === generation) {
      working.value = false;
      failure(e);
    }
  }
}
watch(envId, () => {
  password.value = '';
  remote.value = '';
});
onMounted(() => {
  window.addEventListener('dfx-monitor-open', open);
  window.addEventListener('hashchange', close);
});
onBeforeUnmount(() => {
  close();
  window.removeEventListener('dfx-monitor-open', open);
  window.removeEventListener('hashchange', close);
});
</script>
<template>
  <dialog
    ref="dialog"
    class="monitor-onboarding"
    aria-label="监控平台接入"
    @cancel.prevent="close"
  >
    <Panel title="监控平台接入"
      ><template #action><NButton @click="close">关闭</NButton></template>
      <NAlert v-if="message" role="status" :show-icon="false">{{
        message
      }}</NAlert>
      <div class="filter-bar">
        <NFormItem label="当前产品环境">
          <NSelect
            :to="false"
            filterable
            placeholder="选择环境"
            v-model:value="envId"
            :disabled="working"
            :options="
              (overview?.items || []).map((e) => ({
                label: e.env_key + ' · ' + e.cluster_ip,
                value: e.id,
              }))
            "
          />
        </NFormItem>
        <NFormItem
          v-if="environment?.candidates.length && !environment.bound"
          label="远端集群"
        >
          <NSelect
            :to="false"
            v-model:value="remote"
            :disabled="working"
            :options="[
              { label: '按环境匹配', value: '' },
              ...environment.candidates.map((c) => ({
                label: c.cluster,
                value: c.id,
              })),
            ]"
          />
        </NFormItem>
        <NFormItem label="采集组件">
          <NCheckboxGroup v-model:value="components" :disabled="working">
            <NSpace
              ><NCheckbox value="node" label="主机" /><NCheckbox
                value="process"
                label="进程" /><NCheckbox value="k8s" label="K8s"
            /></NSpace>
          </NCheckboxGroup>
        </NFormItem>
        <NFormItem
          v-if="
            environment && !environment.bound && !environment.candidates.length
          "
          label="采集口令"
        >
          <NInput
            v-model:value="password"
            type="password"
            autocomplete="new-password"
            :maxlength="1024"
            :disabled="working || !overview?.can_write"
            :input-props="{ 'aria-label': '采集口令' }"
            :placeholder="
              environment.configured
                ? '留空使用已配置的口令'
                : '输入此环境的 SSH 采集口令'
            "
          />
        </NFormItem>
      </div>
      <p v-if="environment">
        {{
          [
            environment.bound ? '已绑定' : '未绑定',
            environment.remote_status,
            ...(environment.collectors || []),
            environment.configured ? '采集凭据已配置' : '尚无采集凭据',
          ]
            .filter(Boolean)
            .join(' · ')
        }}
      </p>
      <NEmpty
        v-else-if="overview && !overview.items.length"
        description="当前产品暂无可接入的环境"
      />
      <div class="controls">
        <NButton
          type="primary"
          :disabled="
            !writable ||
            !overview?.upstream_available ||
            !components.length ||
            (!environment?.bound &&
              !environment?.configured &&
              !environment?.candidates.length &&
              !password)
          "
          @click="submit('onboard')"
          >接入或关联</NButton
        >
        <NButton
          :disabled="
            !writable || !environment?.bound || !overview?.upstream_available
          "
          @click="submit('dashboards')"
          >同步模板看板</NButton
        >
        <NButton
          :disabled="!writable || !environment?.bound"
          @click="submit('unlink')"
          >解除绑定</NButton
        ><NButton :disabled="working || !product" @click="refresh"
          >刷新</NButton
        >
      </div>
      <h3>最近接入记录</h3>
      <p v-if="overview && !overview.attempts.length">当前产品暂无接入记录。</p>
      <details
        v-for="a in overview?.attempts"
        :key="a.id"
        :open="a.state === 'running' || a.id === last"
      >
        <summary>
          {{ a.cluster_ip }} · {{ actions[a.operation] }} ·
          <StatusBadge :state="a.state" /> · {{ a.actor }}
          {{ a.updated_at && new Date(a.updated_at).toLocaleString() }}
        </summary>
        <ol>
          <li v-for="(step, i) in a.steps" :key="i">{{ step }}</li>
        </ol>
      </details>
    </Panel>
  </dialog>
</template>
<style scoped>
.monitor-onboarding {
  inset: 0;
  margin: auto;
  width: min(820px, 94vw);
  max-height: 85vh;
  overflow: auto;
  padding: 20px;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
}
.monitor-onboarding::backdrop {
  background: #0008;
}
.monitor-onboarding :deep(.panel-head),
.controls,
.filter-bar {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.monitor-onboarding :deep(.panel-head) {
  justify-content: space-between;
}
.monitor-onboarding p,
.controls,
.filter-bar {
  margin: 12px 0;
}
.filter-bar label,
.filter-bar fieldset {
  padding: 4px;
}
.monitor-onboarding select {
  margin-left: 6px;
}
.monitor-onboarding ol {
  padding-left: 24px;
}
</style>
