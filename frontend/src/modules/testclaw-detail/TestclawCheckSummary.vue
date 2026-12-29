<!--
  异常详情弹窗左侧：专项检查摘要卡。
  迁移自旧页 `tcRenderCheckSummary(item, raw)`；只读展示检查结论、节点状态、
  事实项与检查命令。样式类沿用旧页 `.tc-check-*` / `.tc-node*`（由 pages.css 提供）。
-->
<script setup lang="ts">
import { computed } from 'vue';
import { tcFactText, tcNodeFirstLine } from './testclawDetailModel';
import { asRec, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
  raw: TcRec;
}>();

interface CheckNodeView {
  key: string;
  ip: string;
  passed: boolean;
  excerpt: string;
  output: string;
}

const ck = computed<TcRec>(() => asRec(props.raw.raw_check || props.raw));

const nodes = computed<CheckNodeView[]>(() => {
  const list = Array.isArray(ck.value.nodes) ? ck.value.nodes : [];
  return list.map((n, i) => {
    const rec = asRec(n);
    const ip = rec.node ? String(rec.node) : '-';
    const passed = !n || rec.passed !== false;
    return {
      key: `${ip}#${i}`,
      ip,
      passed,
      excerpt: passed ? '' : tcNodeFirstLine(n),
      output: String(rec.error || rec.output || '无输出'),
    };
  });
});

const failedCount = computed<number>(() => nodes.value.filter((n) => !n.passed).length);

const stateBad = computed<boolean>(
  () =>
    ck.value.all_passed === false ||
    props.raw.status_text === '失败' ||
    failedCount.value > 0,
);

const meta = computed<string>(() => {
  const parts: string[] = [];
  if (nodes.value.length) parts.push(`${failedCount.value}/${nodes.value.length} 节点未通过`);
  if (Number(props.raw.occurrence_count) > 1) {
    parts.push(`发生 ${String(props.raw.occurrence_count)} 次`);
  }
  const when = asRec(props.raw.time_range);
  if (when.first || when.last) {
    const fmt = (t: unknown): string => String(t || '').replace(/^\d{4}-/, '');
    parts.push(
      fmt(when.first) === fmt(when.last)
        ? fmt(when.first)
        : `${fmt(when.first)} → ${fmt(when.last)}`,
    );
  } else if (ck.value.check_time) {
    parts.push(String(ck.value.check_time));
  }
  return parts.join(' · ');
});

const facts = computed<{ key: string; label: string; value: string }[]>(() => {
  const pairs: [string, unknown][] = [
    ['环境类型', ck.value['环境类型']],
    ['测试类型', ck.value['测试类型']],
    ['工具依赖', ck.value['工具依赖']],
    ['通过条件', ck.value['通过条件']],
  ];
  return pairs
    .map(([label, v]) => ({ key: label, label, value: tcFactText(v) }))
    .filter((f) => f.value);
});

const cmd = computed<string>(() => String(ck.value['执行指令'] || '').trim());

const desc = computed<string>(() =>
  nodes.value.length ? '' : String(props.item.description || '').trim(),
);

const showSeq = computed<boolean>(() => {
  const seq = ck.value['序号'];
  return seq !== undefined && seq !== null && seq !== '';
});

const name = computed<string>(() => asStr(ck.value['名称']) || '专项检查');
const seqText = computed<string>(() => asStr(ck.value['序号']));
</script>

<template>
  <div class="tc-check-summary">
    <div class="tc-check-head">
      <span class="tc-check-state" :class="stateBad ? 'is-bad' : 'is-ok'">
        {{ stateBad ? '失败' : '通过' }}
      </span>
      <span class="tc-check-name">{{ name }}</span>
      <span v-if="showSeq" class="tc-check-seq">#{{ seqText }}</span>
    </div>
    <div v-if="meta" class="tc-check-meta">{{ meta }}</div>
    <div v-if="facts.length" class="tc-check-facts">
      <span v-for="f in facts" :key="f.key"><i>{{ f.label }}</i> {{ f.value }}</span>
    </div>
    <div v-if="nodes.length" class="tc-check-nodes">
      <div class="tc-check-nodes-h">节点（{{ nodes.length }}）</div>
      <template v-for="n in nodes" :key="n.key">
        <div v-if="n.passed" class="tc-node-ok">✅ {{ n.ip }} 通过</div>
        <details v-else class="tc-node">
          <summary>
            <span class="tc-node-state">❌</span><span class="tc-node-ip">{{ n.ip }}</span>
            <span class="tc-node-excerpt">{{ n.excerpt }}</span>
            <span class="tc-node-more">展开</span>
          </summary>
          <pre>{{ n.output }}</pre>
        </details>
      </template>
    </div>
    <details v-if="cmd" class="tc-check-cmd">
      <summary>检查命令</summary>
      <pre>{{ cmd }}</pre>
    </details>
    <details v-if="desc" class="tc-check-cmd">
      <summary>异常描述（{{ desc.length }} 字）</summary>
      <pre>{{ desc }}</pre>
    </details>
  </div>
</template>
