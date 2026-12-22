<script setup lang="ts">
/**
 * 运行时会话的一条消息气泡（含工具调用分组卡片）。
 * 正文：流式期间显示纯文本（逐字前缀）；落定后 md=true，用内置轻量 Markdown 渲染。
 */
import { computed } from 'vue';
import { runtimeMarkdown } from './aiAssistantModel';
import type { RuntimeMessage, RuntimeTool } from './useRuntimeChat';

const props = defineProps<{ msg: RuntimeMessage }>();

const emit = defineEmits<{
  (e: 'toggle-group'): void;
  (e: 'toggle-cmd', tool: RuntimeTool): void;
  (e: 'toggle-out', tool: RuntimeTool): void;
}>();

const mdHtml = computed(() => (props.msg.md ? runtimeMarkdown(props.msg.text) : ''));
const phaseText = computed(() => {
  if (props.msg.phase === 'done') return '回答完毕';
  if (props.msg.phase === 'thinking') return '思考中';
  if (props.msg.phase === 'streaming') return `输出中 ${props.msg.text.length} 字`;
  return '';
});
const foldable = computed(() => props.msg.tools.length > 2);
const toolsHead = computed(() => {
  const tools = props.msg.tools;
  const n = tools.length;
  const running = tools.filter((t) => t.phase !== 'done' && t.phase !== 'error').length;
  const failed = tools.filter((t) => t.phase === 'error').length;
  let text = `${n} 次工具调用`;
  if (running) text += ` · ${running} 个进行中`;
  else if (failed) text += ` · ${failed} 个失败`;
  else {
    const ms = tools.map((t) => t.durMs).filter((v) => v > 0);
    if (ms.length) {
      const lo = Math.min(...ms);
      const hi = Math.max(...ms);
      text += ` · ${lo === hi ? formatDur(hi) : `${formatDur(lo)}~${formatDur(hi)}`}`;
    }
  }
  text += props.msg.toolsOpen ? ' ▴' : ' ▾';
  return text;
});

function formatDur(ms: number): string {
  const s = ms / 1000;
  return s >= 10 ? `${Math.round(s)}s` : `${s.toFixed(1)}s`;
}
</script>

<template>
  <div
    class="rt-msg"
    :class="[msg.role === 'user' ? 'is-user' : 'is-assistant', { 'is-pending': msg.pending }]"
    :data-mid="msg.mid"
    :data-phase="msg.role === 'assistant' && msg.phase ? msg.phase : undefined"
  >
    <div class="rt-msg-head">
      <template v-if="msg.role === 'user'">我</template>
      <template v-else>
        AI<span v-if="msg.phase" class="rt-msg-phase">{{ phaseText }}</span>
      </template>
    </div>

    <div
      v-if="msg.role === 'assistant' && msg.tools.length"
      class="rt-tools"
      :class="{ 'is-open': msg.toolsOpen, 'is-foldable': foldable }"
    >
      <button
        class="rt-tools-head"
        type="button"
        :hidden="msg.tools.length <= 2"
        @click.stop="emit('toggle-group')"
      >
        {{ toolsHead }}
      </button>
      <div class="rt-tools-body">
        <div
          v-for="tool in msg.tools"
          :key="tool.call"
          class="rt-tool"
          :class="{ 'is-done': tool.phase === 'done', 'is-error': tool.phase === 'error' }"
          :data-call="tool.call"
          :data-phase="tool.phase"
          :data-dur="tool.durMs"
        >
          <span class="rt-tool-dot"></span>
          <span class="rt-tool-name">{{ tool.name }}</span>
          <span class="rt-tool-cmd" :class="{ 'is-empty': !tool.headline }" :title="tool.inputText">
            {{ tool.headline || (tool.inputText ? '{…}' : '') }}
          </span>
          <template v-if="tool.isMulti">
            <button
              class="rt-tool-toggle"
              type="button"
              data-cmd="1"
              @click.stop="emit('toggle-cmd', tool)"
            >
              {{ tool.cmdOpen ? '收起' : '展开' }}
            </button>
            <pre class="rt-tool-cmd-full" :hidden="!tool.cmdOpen" @click.stop>{{ tool.inputText }}</pre>
          </template>
          <span class="rt-tool-state" :class="`is-${tool.phase}`">{{ tool.stateText }}</span>
          <template v-if="tool.output.trim() !== ''">
            <button
              class="rt-tool-toggle"
              type="button"
              data-out="1"
              @click.stop="emit('toggle-out', tool)"
            >
              {{ tool.outOpen ? '收起' : '输出' }}
            </button>
            <div class="rt-tool-out" :hidden="!tool.outOpen" @click.stop>{{ tool.output }}</div>
          </template>
        </div>
      </div>
    </div>

    <div v-if="msg.md" class="rt-msg-body is-md" v-html="mdHtml"></div>
    <div v-else class="rt-msg-body">{{ msg.shown }}</div>
  </div>
</template>
