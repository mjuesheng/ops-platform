<script setup lang="ts">
import { NPagination } from 'naive-ui';
const { host } = defineProps<{ host: HTMLElement }>();
// SmartTable replaces this host for each result set, including server-provided totals.
const total = Number(host.dataset.total);
const size = Number(host.dataset.size);
const page = Number(host.dataset.page);
const sizes = (host.dataset.sizes || '').split(',').map(Number).map(value => ({value,label:`${value} 条/页`}));
const update = (type: string, value: number) => host.dispatchEvent(new CustomEvent(type,{detail:value}));
</script>
<template>
  <nav class="list-pagination-controls" aria-label="列表分页">
    <span aria-live="polite">{{ total ? `第 ${(page-1)*size+1}–${Math.min(page*size,total)} 条，共 ${total} 条` : '共 0 条' }}</span>
    <NPagination :page="page" :item-count="total" :page-size="size" :page-sizes="sizes" :page-slot="5"
        size="small" show-size-picker :select-props="{ to: false }"
        @update:page="update('dfx-page',$event)" @update:page-size="update('dfx-page-size',$event)" />
  </nav>
</template>
