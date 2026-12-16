/**
 * 责任人详情弹窗（从 PersonnelPage 拆出来的子组件）
 *
 * 拆出来的原因有两个：
 *   1. vue-tsc 在主组件里对 ＜template v-if＞ 嵌套插值的类型收窄有缺陷，
 *      会报 "Property 'xxx' does not exist on type 'ComponentPublicInstance'"
 *   2. 详情弹窗本身是独立的展示单元，拆开后 props 明确、单测更直接
 *
 * 行为与原 detail.js 的 showDetailOwnerDetail 保持一致：
 *   - 四个字段：姓名 / 负责测试套 / 执行中任务 / 已完成轮次
 *   - 列出该责任人名下的测试套，最多 10 条，超出显示"...还有 N 个"
 */
<script setup lang="ts">
import type { OwnerStats, Suite } from './ownerStats';

const props = withDefaults(
  defineProps<{
    open: boolean;
    owner: OwnerStats;
    suites: Suite[];
    /** 最多列几条，超出折叠（原实现是 10） */
    limit?: number;
  }>(),
  { limit: 10 },
);

const emit = defineEmits<{
  close: [];
  openSuites: [name: string];
}>();
</script>

<template>
  <div class="modal personnel-detail" :class="{ on: props.open }" role="dialog" aria-modal="true">
    <div class="modal-content">
      <div class="modal-header">
        <div class="modal-title">责任人详情</div>
        <button type="button" class="modal-close" aria-label="关闭" @click="emit('close')">×</button>
      </div>

      <div class="detail-grid">
        <div class="detail-item"><label>姓名</label><span>{{ props.owner.name }}</span></div>
        <div class="detail-item"><label>负责测试套</label><span>{{ props.owner.suiteCount }}个</span></div>
        <div class="detail-item"><label>执行中任务</label><span>{{ props.owner.runningCount }}个</span></div>
        <div class="detail-item"><label>已完成轮次</label><span>{{ props.owner.completedRounds }}</span></div>
      </div>

      <div class="detail-suites">
        <h4>负责的测试套 ({{ props.suites.length }}个)</h4>
        <div class="suite-list">
          <div v-for="(s, i) in props.suites.slice(0, props.limit)" :key="i" class="suite-row">
            {{ s.name }} - {{ s.status }}
          </div>
          <div v-if="props.suites.length > props.limit" class="suite-more">
            ...还有 {{ props.suites.length - props.limit }} 个
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn-secondary" @click="emit('openSuites', props.owner.name)">
          查看测试套
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal {
  display: none;
}
.modal.on {
  display: block;
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: rgba(0, 0, 0, 0.45);
}
.modal-content {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(560px, 92vw);
  max-height: 80vh;
  overflow: auto;
  padding: 20px;
  border-radius: 10px;
  background: var(--surface-solid, #fff);
}
.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.modal-title {
  font-size: 15px;
  font-weight: 600;
}
.modal-close {
  border: 0;
  background: transparent;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
}
.detail-item label {
  display: block;
  font-size: 12px;
  color: var(--t2, #6b7280);
  margin-bottom: 2px;
}
.detail-suites {
  margin-top: 16px;
}
.detail-suites h4 {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--c, #0ea5e9);
}
.suite-list {
  max-height: 200px;
  overflow-y: auto;
  font-size: 12px;
}
.suite-row {
  padding: 8px;
  border-bottom: 1px solid var(--bd, #e5e7eb);
}
.suite-more {
  padding: 8px;
  color: var(--t2, #6b7280);
}
.modal-footer {
  margin-top: 16px;
  text-align: right;
}
.btn-secondary {
  padding: 6px 16px;
  border: 1px solid var(--bd, #e5e7eb);
  border-radius: 6px;
  background: var(--surface-2, #f9fafb);
  cursor: pointer;
}
</style>
