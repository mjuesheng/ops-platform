/**
 * SmartTable 的 Vue 适配层（自定义元素 dfx-smart-table 的渲染器）
 *
 * 【为什么是"托管"而不是"自己渲染"】
 *
 * `Web_UI/common/smart-table.js` 是 1102 行、43 个方法的 class，21 个页面在用。
 * 页面不只调它的 6 个方法，还**直接读写它的字段**：
 *   table.columnFilters[key] = [v]      （environments.js:138、ops.js:119/651/680）
 *   table.sortDirection = 'desc'        （pipeline-inspection.js:187）
 *   table._currentPageRows / _serverTotal / serverSide （test-suite.js 等）
 * 并且服务端分页页面依赖 `_triggerServerLoad()` **自己**把 {data,total} 落地，
 * 参数名是 `limit` 不是 `pageSize`。
 *
 * 曾试过让这层"自己用 Vue 渲染"（SmartTableHost.vue），结果是字段全拿不到、
 * 服务端分页空表、filterBarHtml/复选框列/展开行全丢 —— 净倒退，已回退。
 * 纯 Vue 表格是**逐页迁移**的目标，必须配合页面改造，不能靠换这层实现一步到位。
 *
 * 【本层职责】
 *   1. 把 host.options 交给真实 class（配置里有 127 处函数，没法序列化，只能传对象）
 *   2. 补一次 render()（构造函数不渲染）
 *   3. 把真实实例挂回 host.table，页面照旧调用
 *
 * 【时序：页面是异步才把 options 写上来的】
 * 典型流程：组件 onMounted → 取数（await）→ 写 el.options → 调 el.dfxRefresh()。
 * 也就是说本组件首次挂载时 options 还是空的。此时**不能报错**，要静默等待，
 * 否则用户会看到一句"表格容器 #dfx-smart-table-xxxx 不存在"的假故障。
 */
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

interface LegacyTableInstance {
  setData(rows: unknown[]): void;
  setDataServer(rows: unknown[], total: number): void;
  setSourceData(rows: unknown[]): void;
  render(): void;
  containerId?: string;
  [k: string]: unknown;
}
interface LegacyTableCtor {
  new (options: Record<string, unknown>): LegacyTableInstance;
}

const props = defineProps<{ host: HTMLElement }>();

/**
 * 容器 id 唯一性靠 Math.random。
 * 不能用模块级自增计数器：script setup 里声明的变量每实例初始化，计数器永远从 0 开始，
 * 看着像个保证，其实没用。
 */
const hostId = `dfx-smart-table-${Math.random().toString(36).slice(2, 10)}`;

const table = shallowRef<LegacyTableInstance | null>(null);
const error = ref('');

/** 等待配置的超时计时器（页面异步取数完成后会调 dfxRefresh） */
let waitTimer: ReturnType<typeof setTimeout> | null = null;
const WAIT_MS = 8000;

function getCtor(): LegacyTableCtor | null {
  return ((window as unknown as { SmartTable?: LegacyTableCtor }).SmartTable) || null;
}

function getHostOptions(): Record<string, unknown> {
  return ((props.host as unknown as { options?: Record<string, unknown> }).options) || {};
}

/** 配置是否就绪：至少要给了列定义，否则渲染出来也是空的，不该算"可以渲染了" */
function optionsReady(): boolean {
  const o = getHostOptions();
  return Array.isArray(o.columns) && o.columns.length > 0;
}

/** 容器 id：优先用 options 指定的（页面 CSS 与既有查询可能依赖它） */
function resolveContainerId(): string {
  const given = getHostOptions().containerId;
  if (typeof given === 'string' && given) return given;
  // 兜底 id 必须落到真实 DOM 上，否则 legacy render() 找不到容器
  if (!props.host.id) props.host.id = hostId;
  return props.host.id;
}

function clearWait() {
  if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
}

/**
 * 配置还没写好：静默等待页面的 dfxRefresh()。
 * 超过 WAIT_MS 仍没有配置，才提示——这才是真的"页面忘了配"。
 */
function waitForOptions() {
  error.value = '';
  if (waitTimer) return;
  waitTimer = setTimeout(() => {
    waitTimer = null;
    if (!optionsReady() && !table.value) {
      error.value = '表格配置未就绪：页面没有给 dfx-smart-table 设置 options.columns';
    }
  }, WAIT_MS);
}

function rebuild() {
  const Ctor = getCtor();
  if (!Ctor) {
    error.value = 'SmartTable 未加载：请确认 common/smart-table.js 已在本页引入';
    return;
  }

  // 页面还在异步取数，options 尚未写入 —— 静默等，不报假错
  if (!optionsReady()) {
    table.value = null;
    (props.host as unknown as { table?: LegacyTableInstance | null }).table = null;
    waitForOptions();
    return;
  }

  clearWait();
  const containerId = resolveContainerId();

  try {
    error.value = '';
    const instance = new Ctor({ ...getHostOptions(), containerId });
    // 构造函数不渲染，必须显式调一次
    instance.render();

    // 找不到容器时原 class 会静默 return，这里补一道校验，
    // 避免"页面以为表格正常、其实是空的"。用同一个 containerId，别重新算。
    if (!document.getElementById(containerId)) {
      throw new Error(`表格容器 #${containerId} 不存在，无法渲染`);
    }

    // 渲染成功后再暴露实例，失败时 host.table 保持 null
    table.value = instance;
    // 页面通过 el.table 访问真实实例（含 columnFilters / _serverTotal 等字段）
    (props.host as unknown as { table?: LegacyTableInstance }).table = instance;
  } catch (e) {
    // render 抛错不能逃出 onMounted（会留下一个已炸掉但看起来正常的实例）
    table.value = null;
    (props.host as unknown as { table?: LegacyTableInstance | null }).table = null;
    error.value = `表格渲染失败：${(e as Error).message}`;
    console.error('[SmartTable] rebuild failed:', e);
  }
}

onMounted(() => {
  (props.host as unknown as { dfxRefresh?: () => void }).dfxRefresh = rebuild;
  rebuild();
});

onBeforeUnmount(() => {
  clearWait();
  table.value = null;
  const h = props.host as unknown as { table?: LegacyTableInstance | null; dfxRefresh?: () => void };
  if (!h) return;
  h.table = null;
  if (h.dfxRefresh === rebuild) delete h.dfxRefresh;
});
</script>

<template>
  <div class="dfx-smart-table">
    <p v-if="error" class="dfx-smart-table__error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
/*
 * 这个 div 只是外壳，不承载表格；真正的表格渲染在 options.containerId
 * 指向的元素里（页面自己的容器，带页面自己的布局 CSS）。这里不设尺寸。
 */
.dfx-smart-table__error {
  margin: 0 0 8px;
  padding: 8px 12px;
  border: 1px solid var(--r, #ef4444);
  border-radius: 6px;
  color: var(--r, #ef4444);
  font-size: 12px;
}
</style>
