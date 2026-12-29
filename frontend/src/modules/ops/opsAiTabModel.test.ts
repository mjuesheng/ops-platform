import { describe, expect, it } from 'vitest';
import type { TestclawFilterOptions, TestclawResultRow } from '../../api/ops';
import {
  buildFilterSelectOptions,
  reportTimeValues,
  selectedFilterValue,
  setReportTimeRange,
  setSelectFilter,
  tableColumnWidth,
  tableReviewChips,
  tableScrollWidth,
  tableStatusMeta,
  visibleColumnDefs,
} from './opsAiTabModel';

function row(patch: Partial<TestclawResultRow>): TestclawResultRow {
  return { id: 1, ...patch };
}

describe('opsAiTabModel 表格适配层', () => {
  it('已审核记录状态色用绿色，其余沿用 statusMeta', () => {
    const confirmed = tableStatusMeta(row({ test_status: 'completed', confirm_status: 'confirmed' }));
    expect(confirmed.label).toBe('已审核');
    expect(confirmed.color).toBe('var(--g)');
    const done = tableStatusMeta(row({ test_status: 'completed', confirm_status: '' }));
    expect(done.label).toBe('巡检完成');
    expect(done.color).toBe('var(--b)');
  });

  it('review_pending 为 null 时不渲染审核 chip（返回 null）', () => {
    expect(tableReviewChips(row({ review_pending: null }))).toBeNull();
    const group = tableReviewChips(row({ review_pending: 2, review_untouched: 2, review_closed: 1 }));
    expect(group).not.toBeNull();
    expect(group?.empty).toBe(false);
    expect(group?.rows[0][0].label).toBe('未处理');
    const tailed = tableReviewChips(row({ review_pending: 1, review_without_item: 3 }));
    expect(tailed?.tail).toContain('3 条为早期数据');
  });

  it('visibleColumnDefs 按 TH_COLUMNS 顺序返回并忽略未知 key', () => {
    const defs = visibleColumnDefs(['actions', 'cluster_ip', 'unknown_key', 'test_status']);
    expect(defs.map((d) => d.key)).toEqual(['test_status', 'cluster_ip', 'actions']);
  });

  it('chip 列加宽，scrollWidth 按可见列累加', () => {
    expect(tableColumnWidth('verdict_counts', 120)).toBe(236);
    expect(tableColumnWidth('review_status', 120)).toBe(204);
    expect(tableColumnWidth('cluster_ip', 130)).toBe(130);
    const width = tableScrollWidth(['cluster_ip', 'verdict_counts']);
    expect(width).toBeGreaterThan(236);
  });

  it('筛选下拉候选保留旧中文 label', () => {
    const options: TestclawFilterOptions = {
      test_status: ['running', 'completed'],
      test_type: ['stability', 'reliability'],
    };
    const status = buildFilterSelectOptions('test_status', options);
    expect(status).toEqual([
      { label: '巡检中', value: 'running' },
      { label: '巡检完成', value: 'completed' },
    ]);
    const types = buildFilterSelectOptions('test_type', options);
    expect(types.map((o) => o.label)).toEqual(['稳定性', '可靠性']);
    const review = buildFilterSelectOptions('review_status', options);
    expect(review.map((o) => o.value)).toEqual(['untouched', 'followup', 'queued', 'processing']);
    expect(review[0].label).toBe('未处理');
    expect(buildFilterSelectOptions('maintainer', null)).toEqual([]);
  });

  it('select 筛选值读写与清除', () => {
    const filters = { cluster_ip: ['10.0.0.1'] };
    expect(selectedFilterValue(filters, 'cluster_ip')).toBe('10.0.0.1');
    expect(selectedFilterValue(filters, 'maintainer')).toBeNull();
    const withStatus = setSelectFilter(filters, 'test_status', 'completed');
    expect(withStatus.test_status).toEqual(['completed']);
    const cleared = setSelectFilter(withStatus, 'test_status', null);
    expect(cleared.test_status).toBeUndefined();
    expect(cleared.cluster_ip).toEqual(['10.0.0.1']);
  });

  it('巡检时间区间读写与清除', () => {
    const filters = setReportTimeRange({}, '2026-01-01', '2026-01-02');
    expect(reportTimeValues(filters)).toEqual({ from: '2026-01-01', to: '2026-01-02' });
    const onlyFrom = setReportTimeRange(filters, '2026-01-03', '');
    expect(reportTimeValues(onlyFrom)).toEqual({ from: '2026-01-03', to: '' });
    const cleared = setReportTimeRange(onlyFrom, '', '');
    expect(cleared.report_time).toBeUndefined();
    const badFilters = { report_time: 'bad' as unknown as { from: string; to: string } };
    expect(reportTimeValues(badFilters)).toEqual({ from: '', to: '' });
  });
});
