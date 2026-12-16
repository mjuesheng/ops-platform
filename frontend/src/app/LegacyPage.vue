<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { isLocalTab } from './router';

const route = useRoute();
const host = ref<HTMLElement | null>(null);
let active = '';
function activate() {
  if (!host.value || isLocalTab(route.fullPath)) return;
  if (active) window.legacyConsole.leave(active);
  active = String(route.name);
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(route.query))
    if (value != null) params[key] = String(value);
  window.legacyConsole.mount(active, params, host.value);
}
onMounted(activate);
watch(() => route.fullPath, activate, { flush: 'post' });
onBeforeUnmount(() => {
  if (active) window.legacyConsole.leave(active);
});
</script>
<template>
  <section
    ref="host"
    class="main business-page"
    :aria-label="String(route.meta.title)"
  ></section>
</template>
