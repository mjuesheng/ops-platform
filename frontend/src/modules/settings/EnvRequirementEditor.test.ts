import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import EnvRequirementEditor from './EnvRequirementEditor.vue';
import type { EnvRequirement } from './settingsModel';

function makeRow(envVar: string): EnvRequirement {
  return { env_var: envVar, description: '', type: 'codex_env', source: 'credential', platform: '', path: '' };
}

describe('EnvRequirementEditor · 空行兜底', () => {
  it('挂载时 rows 为空自动补一个空行', async () => {
    const rows = ref<EnvRequirement[]>([]);
    const Parent = defineComponent({
      setup() {
        return () => h(EnvRequirementEditor, {
          rows: rows.value,
          'onUpdate:rows': (next: EnvRequirement[]) => { rows.value = next; },
        });
      },
    });
    const wrapper = mount(Parent, {
      global: { stubs: { NInput: true, NSelect: true, NButton: true } },
    });
    await nextTick();
    await nextTick();
    expect(rows.value).toHaveLength(1);
    expect(rows.value[0].env_var).toBe('');
    wrapper.unmount();
  });

  it('外部把 rows 清空后重新补回空行', async () => {
    const rows = ref<EnvRequirement[]>([makeRow('A'), makeRow('B')]);
    const Parent = defineComponent({
      setup() {
        return () => h(EnvRequirementEditor, {
          rows: rows.value,
          'onUpdate:rows': (next: EnvRequirement[]) => { rows.value = next; },
        });
      },
    });
    const wrapper = mount(Parent, {
      global: { stubs: { NInput: true, NSelect: true, NButton: true } },
    });
    await nextTick();
    expect(rows.value).toHaveLength(2);
    rows.value = [];
    await nextTick();
    await nextTick();
    expect(rows.value).toHaveLength(1);
    expect(wrapper.findAll('.wa-envmap-row')).toHaveLength(1);
    wrapper.unmount();
  });
});
