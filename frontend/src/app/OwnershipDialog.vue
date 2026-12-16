<script setup lang="ts">
import { ref } from 'vue';
import { NButton } from 'naive-ui';
import { useConsole } from '../stores/console';
interface Row {
  id: number;
  env_key: string;
  cluster_ip: string | null;
  platform_product_code: string | null;
  draft: string;
}
const store = useConsole(),
  dialog = ref<HTMLDialogElement>(),
  rows = ref<Row[]>([]),
  status = ref(''),
  busy = ref(false);
async function api(path: string, method = 'GET', data?: object) {
  const r = await fetch('/api/platform-products' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  const body = await r.json();
  if (!r.ok) {
    throw Error(body.error || '请求失败');
  }
  return body;
}
async function action(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  status.value = '';
  try {
    await fn();
  } catch (e) {
    status.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function load() {
  const { items } = await api('/assignments');
  rows.value = items.map((r: Row) => ({
    ...r,
    draft: r.platform_product_code || '',
  }));
}
function open() {
  dialog.value?.showModal();
  rows.value = [];
  void action(load);
}
function save(row: Row) {
  return action(async () => {
    const { code } = await api('/assignments/' + row.id, 'PUT', {
      code: row.draft || null,
      previous: row.platform_product_code,
    });
    row.platform_product_code = code;
    status.value = '已保存 ' + row.env_key + ' 的产品归属';
  });
}
function sync() {
  return action(async () => {
    const result = await api('/sync', 'POST', {});
    await load();
    status.value =
      '已归属 ' +
      result.assigned +
      ' 个环境，剩余 ' +
      result.remaining +
      ' 个待核对。';
  });
}
defineExpose({ open });
</script>
<template>
  <dialog
    ref="dialog"
    id="platform-ownership"
    aria-labelledby="ownership-title"
  >
    <div class="platform-dialog-head">
      <h2 id="ownership-title">环境产品归属</h2>
      <NButton size="small" @click="dialog?.close()">关闭</NButton>
    </div>
    <div class="platform-dialog-actions">
      <NButton :disabled="busy" @click="sync">从硬件库同步未归属环境</NButton>
    </div>
    <p role="status">{{ busy ? '正在处理…' : status }}</p>
    <table>
      <thead>
        <tr>
          <th>环境标识</th>
          <th>集群 IP</th>
          <th>产品</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <td>{{ row.env_key }}</td>
          <td>{{ row.cluster_ip || '—' }}</td>
          <td>
            <select
              v-model="row.draft"
              :aria-label="'环境 ' + row.env_key + ' 的产品'"
            >
              <option value="">未归属</option>
              <option
                v-for="p in store.products.filter((p) => p.id)"
                :key="p.id"
                :value="p.id"
              >
                {{ p.name }}
              </option>
            </select>
          </td>
          <td>
            <NButton size="small" :disabled="busy" @click="save(row)"
              >保存归属</NButton
            >
          </td>
        </tr>
      </tbody>
    </table>
  </dialog>
</template>
