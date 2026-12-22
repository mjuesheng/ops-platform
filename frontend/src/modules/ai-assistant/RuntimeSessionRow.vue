<script setup lang="ts">
/**
 * 运行时左栏的一条会话行（主会话或子会话）。
 * 批量操作态显示勾选框；父会话被选中时子会话锁定跟随；非批量态 hover 显示删除 ×。
 */
import type { SessionRowInfo } from './useRuntimeChat';

const props = defineProps<{ info: SessionRowInfo }>();

const emit = defineEmits<{
  (e: 'select', cid: string): void;
  (e: 'toggle-children', cid: string): void;
  (e: 'toggle-pick', cid: string, checked: boolean): void;
  (e: 'delete', cid: string): void;
}>();

function onPick(event: Event): void {
  const el = event.target as HTMLInputElement;
  emit('toggle-pick', props.info.cid, el.checked);
}
</script>

<template>
  <div
    class="rt-session-item"
    :class="{ 'is-active': info.active, 'is-child': info.isChild }"
    :data-cid="info.cid"
    @click="emit('select', info.cid)"
  >
    <input
      v-if="info.selectable"
      type="checkbox"
      class="rt-session-pick"
      :checked="info.checked"
      :disabled="info.locked"
      :title="info.locked ? '已随父会话选中' : '选择此会话'"
      :data-cid="info.cid"
      @click.stop
      @change="onPick"
    />
    <button
      v-if="info.hasKids"
      class="rt-session-fold"
      :class="{ 'is-collapsed': !info.isExpanded }"
      :title="info.isExpanded ? '收起子会话' : '展开子会话'"
      :aria-label="info.isExpanded ? '收起' : '展开'"
      @click.stop="emit('toggle-children', info.cid)"
    >
      ▾
    </button>
    <span v-else-if="info.isChild" class="rt-session-spacer"></span>
    <div class="rt-session-text">
      <div class="rt-session-title" :title="info.fullTitle">
        <span v-if="info.isChild" class="rt-session-tag">子会话</span>{{ info.title }}
      </div>
      <div v-if="info.state" class="rt-session-meta" :class="{ 'is-live': info.liveBusy }">
        {{ info.state }}
      </div>
      <div v-if="info.hasKids && !info.isExpanded" class="rt-session-meta rt-session-meta-kids">
        {{ info.kidCount }} 个子会话
      </div>
    </div>
    <button
      v-if="!info.selectable"
      class="rt-session-del"
      title="删除会话"
      @click.stop="emit('delete', info.cid)"
    >
      ×
    </button>
  </div>
</template>
