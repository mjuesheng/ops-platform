/**
 * 监控平台接入清单面板：读取 /api/platform-monitor，展示每个环境的采集/绑定状态；
 * 由 LegacyWidgets 的 dfx-monitor-inventory 挂载，接口见 api/monitoring.ts。
 */
<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { NAlert, NButton, NEmpty, NSpin, NTable, NTag } from 'naive-ui';
import { getMonitorInventory } from '../../api/monitoring';
import type { Overview } from './types';
const data = ref<Overview>();
const error = ref('');
const loading = ref(false);
const product = window.PlatformProduct.current();
let timer: number | undefined;
let request: AbortController | undefined;
async function refresh() {
  if (!product) return;
  clearTimeout(timer);
  request?.abort();
  const controller = (request = new AbortController());
  loading.value = true;
  error.value = '';
  try {
    const body = await getMonitorInventory(product, controller.signal);
    if (!controller.signal.aborted) {
      data.value = body;
      if (data.value?.attempts.some((a) => a.state === 'running'))
        timer = window.setTimeout(refresh, 2500);
    }
  } catch (e) {
    if (!controller.signal.aborted) {
      data.value = undefined;
      error.value = e instanceof Error ? e.message : '读取接入清单失败';
    }
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}
function open(clusterIp: string) {
  window.dispatchEvent(
    new CustomEvent('dfx-monitor-open', { detail: { clusterIp } }),
  );
}
onMounted(() => {
  void refresh();
  window.addEventListener('dfx-monitor-inventory-changed', refresh);
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  request?.abort();
  window.removeEventListener('dfx-monitor-inventory-changed', refresh);
});
</script>
<template>
  <section class="monitor-inventory" aria-label="平台接入清单">
    <NEmpty v-if="!product" description="选择具体产品后可查看接入环境" />
    <template v-else>
      <div class="inventory-head">
        <h3>平台接入清单</h3>
        <NButton size="small" :loading="loading" @click="refresh"
          >刷新清单</NButton
        >
      </div>
      <NAlert v-if="error || data?.connection_error" type="warning">{{
        error || data?.connection_error
      }}</NAlert>
      <NSpin v-if="loading && !data" size="small" />
      <NTable v-else-if="data?.items.length" striped size="small">
        <thead>
          <tr>
            <th>环境</th>
            <th>集群 IP</th>
            <th>采集状态</th>
            <th>远端状态</th>
            <th>采集组件</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="env in data.items" :key="env.id">
            <td>{{ env.env_key }}</td>
            <td>{{ env.cluster_ip }}</td>
            <td>
              <!-- 与监控看板同一判据（monitored = 已登记采集节点），不再只看绑定手续 -->
              <NTag size="small" :type="env.monitored ? 'success' : 'default'">{{
                env.monitored ? '已采集' : '未采集'
              }}</NTag>
            </td>
            <td>{{ env.remote_status || '—' }}</td>
            <td>{{ env.collectors.join('、') || '—' }}</td>
            <td>
              <NButton size="small" @click="open(env.cluster_ip)">{{
                env.bound ? '查看接入' : '接入监控'
              }}</NButton>
            </td>
          </tr>
        </tbody>
      </NTable>
      <NEmpty v-else-if="data" description="当前产品暂无环境" />
    </template>
  </section>
</template>
<style scoped>
.monitor-inventory {
  overflow-x: auto;
  padding: 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.inventory-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}
.monitor-inventory th {
  white-space: nowrap;
}
</style>
