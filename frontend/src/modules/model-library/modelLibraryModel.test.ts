import { describe, expect, it } from 'vitest';
import {
  defaultSpecId,
  mlCapabilityRows,
  mlFieldMeta,
  mlFmtValue,
  mlGroupsOf,
  mlModelHit,
  mlNum,
  mlSpecHit,
  mlVisibleModels,
  type MlCatalog,
  type MlModel,
} from './modelLibraryModel';

const model: MlModel = {
  key: 'fault',
  title: '故障模型',
  name: 'fault',
  spec_count: 3,
  specs: [
    { id: 'fault/CpuBurn', name: 'CpuBurn', group: 'L1_hardware', search_terms: ['CpuBurn', 'stress-ng'], interfaces: [] },
    { id: 'fault/DiskFull', name: 'DiskFull', group: 'L2_kernel', search_terms: ['DiskFull', 'disk'], interfaces: [] },
    { id: 'fault/NoGroup', name: 'NoGroup', search_terms: [], interfaces: [] },
  ],
};

describe('modelLibraryModel · 基础格式化', () => {
  it('mlNum 千分位', () => {
    expect(mlNum(0)).toBe('0');
    expect(mlNum(null)).toBe('0');
    expect(mlNum(12345)).toBe('12,345');
  });

  it('mlFmtValue 与旧实现一致', () => {
    expect(mlFmtValue(null)).toBe('—');
    expect(mlFmtValue(undefined)).toBe('—');
    expect(mlFmtValue('')).toBe('""');
    expect(mlFmtValue('abc')).toBe('abc');
    expect(mlFmtValue(false)).toBe('false');
    expect(mlFmtValue(0)).toBe('0');
    expect(mlFmtValue([1, 2])).toBe('[1,2]');
    expect(mlFmtValue({ a: 1 })).toBe('{"a":1}');
  });

  it('mlCapabilityRows 按能力/影响/回滚/待办拆行，续行合并', () => {
    expect(mlCapabilityRows('能力: 核对\n影响: 只读\n回滚: 无\n# TODO: 待审核')).toEqual([
      ['能力', '核对'], ['影响', '只读'], ['回滚', '无'], ['待办', '待审核'],
    ]);
    expect(mlCapabilityRows('能力: 第一行\n  第二行\n影响: 只读')).toEqual([
      ['能力', '第一行\n第二行'], ['影响', '只读'],
    ]);
    expect(mlCapabilityRows('说明文字\n第二行')).toEqual([['说明', '说明文字\n第二行']]);
    expect(mlCapabilityRows('')).toEqual([]);
  });

  it('mlFieldMeta 拼接单位/范围/示例', () => {
    expect(mlFieldMeta({ name: 'x', type: 'int' })).toBe('');
    expect(mlFieldMeta({ name: 'x', type: 'int', unit: '分钟', range: '1-60', example: 10 })).toBe('单位 分钟；范围 1-60；示例 10');
    expect(mlFieldMeta({ name: 'x', type: 'str', example: '' })).toBe('');
  });
});

describe('modelLibraryModel · 搜索与分组', () => {
  it('模型名命中时命中其所有类型', () => {
    expect(mlModelHit(model, '故障')).toBe(true);
    expect(mlModelHit(model, 'fault')).toBe(true);
    expect(mlSpecHit(model, model.specs[0], '故障')).toBe(true);
    expect(mlSpecHit(model, model.specs[0], 'stress-ng')).toBe(true);
    expect(mlSpecHit(model, model.specs[0], 'disk')).toBe(false);
  });

  it('mlGroupsOf 保持分组顺序并过滤不匹配类型', () => {
    const all = mlGroupsOf(model, '');
    expect([...all.keys()]).toEqual(['L1_hardware', 'L2_kernel', '未分类']);
    expect(all.get('L1_hardware')?.[0].name).toBe('CpuBurn');
    const disk = mlGroupsOf(model, 'disk');
    expect([...disk.keys()]).toEqual(['L2_kernel']);
    const byModel = mlGroupsOf(model, '故障');
    expect([...byModel.values()].reduce((n, list) => n + list.length, 0)).toBe(3);
  });

  it('mlVisibleModels 支持模型筛选与搜索互斥规则', () => {
    const catalog = {
      summary: { models: 1, specs: 3, interfaces: 0 },
      models: [model],
    } as MlCatalog;
    expect(mlVisibleModels(catalog, '', '').map((m) => m.key)).toEqual(['fault']);
    expect(mlVisibleModels(catalog, 'other', '').map((m) => m.key)).toEqual([]);
    // 搜索时忽略模型筛选
    expect(mlVisibleModels(catalog, 'other', 'disk').map((m) => m.key)).toEqual(['fault']);
    expect(mlVisibleModels(catalog, '', 'nope').map((m) => m.key)).toEqual([]);
  });

  it('defaultSpecId 选第一个有 spec 的模型并跳过 sample/demo 开头', () => {
    const catalog = {
      summary: { models: 2, specs: 3, interfaces: 0 },
      models: [
        { key: 'empty', title: '空', spec_count: 0, specs: [] },
        {
          key: 'fault', title: '故障', spec_count: 2,
          specs: [
            { id: 'fault/sample-1', name: 'sample_one', interfaces: [] },
            { id: 'fault/real', name: 'Real', interfaces: [] },
          ],
        },
      ],
    } as MlCatalog;
    expect(defaultSpecId(catalog)).toBe('fault/real');
    expect(defaultSpecId({ summary: { models: 0, specs: 0, interfaces: 0 }, models: [] })).toBe('');
  });

  it('defaultSpecId 只跳过以 sample/demo 开头的名称，不误伤名字中间含 demo 的类型', () => {
    const catalog = {
      summary: { models: 1, specs: 3, interfaces: 0 },
      models: [
        {
          key: 'fault', title: '故障', spec_count: 3,
          specs: [
            { id: 'fault/DemoCase', name: 'DemoCase', interfaces: [] },
            { id: 'fault/my-demo', name: 'my-demo', interfaces: [] },
            { id: 'fault/sample-1', name: 'sample-1', interfaces: [] },
          ],
        },
      ],
    } as MlCatalog;
    expect(defaultSpecId(catalog)).toBe('fault/my-demo');
  });
});
