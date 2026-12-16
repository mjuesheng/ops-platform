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

watch(value, (r) => {
  if (!r) return;
  emit('change', {
    start: toLocalInput(r[0]),
    end: toLocalInput(r[1]),
    preset: presetOf(r),
  });
});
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
