/**
 * AI 巡检 · 时间范围选择器
 *
 * 把 legacy 表单里「预设下拉 + 两个 datetime-local」换成一个 naive-ui
 * 的 datetimerange 选择器（左侧预设、双月日历、确定），
 * 与「监控中心」用的同一个组件、同一套预设，外观统一。
 *
 * 与 legacy 的契约（只走字符串，不传 DOM）：
 *   入参（data-*）：start / end = 'YYYY-MM-DDTHH:mm'，preset = 预设 key
 *   出参（emit）：change { start, end, preset }
 * legacy 侧监听即可，不需要理解 naive-ui 的毫秒时间戳。
 *
 * 时间计算的纯逻辑在 ./timeRange.ts，单独可测。
 */
<script setup lang="ts">
import { NDatePicker } from 'naive-ui';
import { ref, watch } from 'vue';
import {
  buildShortcuts,
  initialRange,
  presetOf,
  toLocalInput,
} from './timeRange';

const props = withDefaults(
  defineProps<{
    start?: string;
    end?: string;
    preset?: string;
  }>(),
  { start: '', end: '', preset: 'last24h' },
);

const emit = defineEmits<{
  (e: 'change', v: { start: string; end: string; preset: string }): void;
}>();

const shortcuts = buildShortcuts();

// naive-ui 的 datetimerange 用毫秒时间戳数组
const value = ref<[number, number]>(initialRange(props.start, props.end, props.preset));

let syncingFromProps = false;

watch(value, (r) => {
  if (!r) return;
  if (syncingFromProps) {
    syncingFromProps = false;
    return;
  }
  emit('change', {
    start: toLocalInput(r[0]),
    end: toLocalInput(r[1]),
    preset: presetOf(r),
  });
});

// 宿主异步写入 data-start/end/preset 时同步内部区间，但不回发 change
watch(
  () => [props.start, props.end, props.preset] as const,
  ([start, end, preset]) => {
    const next = initialRange(start, end, preset);
    if (value.value[0] === next[0] && value.value[1] === next[1]) return;
    syncingFromProps = true;
    value.value = next;
  },
);
</script>

<template>
  <NDatePicker
    v-model:value="value"
    type="datetimerange"
    size="small"
    :shortcuts="shortcuts"
    :clearable="false"
    :actions="['confirm']"
    start-placeholder="开始时间"
    end-placeholder="结束时间"
    style="width: 300px"
  />
</template>
