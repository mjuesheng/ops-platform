<script setup lang="ts">
/**
 * 验证结论单元格：按缓存状态渲染「未验证 / 验证中… / ✓ / ✗」与身份、备注。
 * 状态口径来自 settingsModel.verifyDisplay，与旧 verifyHtml 一致。
 */
import { computed } from 'vue';
import { identityText } from './settingsModel';
import type { VerifyCacheEntry } from './useCredentials';

const props = defineProps<{ entry?: VerifyCacheEntry | null }>();

const whoText = computed(() => identityText(props.entry?.display?.who || null));
const kind = computed(() => {
  if (!props.entry) return 'none';
  if (props.entry.pending) return 'pending';
  if (props.entry.error) return 'error';
  return props.entry.display?.kind || 'none';
});
</script>

<template>
  <span class="verify-cell">
    <template v-if="kind === 'none'">未验证</template>
    <template v-else-if="kind === 'pending'">验证中…</template>
    <template v-else-if="kind === 'error'">✗ {{ entry?.error || entry?.display?.error || '验证失败' }}</template>
    <template v-else-if="kind === 'note'">
      <span class="verify-ok">✓ {{ entry?.display?.label || '' }}</span>
      <span v-if="whoText" class="verify-who">{{ whoText }}</span>
      <span class="verify-note">{{ entry?.display?.note }}</span>
    </template>
    <template v-else>
      <span class="verify-ok">✓ {{ entry?.display?.name || '凭据可用' }}</span>
      <span v-if="whoText" class="verify-who">{{ whoText }}</span>
    </template>
  </span>
</template>

<style scoped>
.verify-cell {
  color: var(--t2);
}

.verify-ok {
  color: var(--g);
}

.verify-who {
  color: var(--t);
  margin-left: 8px;
}

.verify-note {
  color: var(--t2);
}
</style>
