/**
 * 定时任务标签的状态与行为（原 settings.js 的 loadSettingsScheduleConfig /
 * renderScheduleConfigUI / saveSettingsScheduleConfig 以及流水线同步范围编辑）。
 */
import { ref } from 'vue';
import {
  getCrhProductTree,
  getScheduleConfig,
  saveScheduleConfig,
  type CrhProduct,
  type ScheduleConfig,
  type ScheduleTaskEntry,
} from '../../api/settings';
import {
  DEFAULT_SYNC_RULES,
  TASK_KEYS,
  buildScheduleCron,
  buildScheduleDesc,
  createScheduleForms,
  parseCron,
  type ScheduleMode,
  type ScheduleTaskForm,
  type SyncRule,
} from './settingsModel';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

export interface SyncRuleRow {
  key: number;
  readonly: boolean;
  product: string;
  version: string;
  pathsText: string;
}

export function normalizeIntervalValue(unit: string, value: unknown): number {
  const raw = parseInt(String(value), 10);
  const parsed = Number.isFinite(raw) ? raw : 6;
  return unit === 'minutes' ? Math.min(59, Math.max(2, parsed)) : Math.min(23, Math.max(1, parsed));
}

export function normalizeLeakDays(value: unknown): number {
  const raw = parseInt(String(value), 10);
  const parsed = Number.isFinite(raw) ? raw : 7;
  return Math.min(90, Math.max(1, parsed));
}

let nextRuleKey = 1;

function ruleRowOf(rule: SyncRule, readonly: boolean): SyncRuleRow {
  return {
    key: nextRuleKey++,
    readonly,
    product: rule.product || 'HCI',
    version: rule.version || '',
    pathsText: (rule.paths || []).join(', '),
  };
}

export function defaultRuleRows(): SyncRuleRow[] {
  return DEFAULT_SYNC_RULES.map((rule) => ruleRowOf(rule, true));
}

export function useScheduleSettings() {
  const fb = useSettingsFeedback();
  const forms = ref<ScheduleTaskForm[]>([]);
  const rules = ref<SyncRuleRow[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  const saving = ref(false);
  const addingRule = ref(false);
  const productTree = ref<CrhProduct[] | null>(null);
  const loadError = ref('');

  function findForm(name: string): ScheduleTaskForm | undefined {
    return forms.value.find((item) => item.name === name);
  }

  function normalizedIntervalForm(form: ScheduleTaskForm): ScheduleTaskForm {
    if (form.type !== 'interval') return form;
    const intervalValue = normalizeIntervalValue(form.intervalUnit, form.intervalValue);
    return intervalValue === form.intervalValue ? form : { ...form, intervalValue };
  }

  function cronOf(form: ScheduleTaskForm): string {
    return buildScheduleCron(normalizedIntervalForm(form));
  }

  function descOf(form: ScheduleTaskForm): string {
    return buildScheduleDesc(normalizedIntervalForm(form));
  }

  function setWeekDay(form: ScheduleTaskForm, day: number, checked: boolean): void {
    const next = new Set(form.weekDays);
    if (checked) next.add(day);
    else next.delete(day);
    form.weekDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => next.has(d));
  }

  function setType(form: ScheduleTaskForm, type: ScheduleMode): void {
    form.type = type;
  }

  function collectRules(): SyncRule[] | null {
    const result: SyncRule[] = [];
    for (const row of rules.value) {
      if (!row.version) {
        fb.notify('请为新增的同步规则选择版本，或删除该行', 'warning');
        return null;
      }
      const paths = row.pathsText
        ? row.pathsText.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
        : [];
      result.push({ product: row.product || 'HCI', version: row.version, paths });
    }
    return result;
  }

  function applyConfig(config: ScheduleConfig): void {
    forms.value = createScheduleForms(config).map((form) => {
      if (form.type === 'interval') {
        form.intervalValue = normalizeIntervalValue(form.intervalUnit, form.intervalValue);
      }
      if (form.name === 'resource_leak') form.days = normalizeLeakDays(form.days);
      return form;
    });
    const stored = config.pipeline_sync?.sync_rules;
    rules.value = Array.isArray(stored) ? stored.map((rule) => ruleRowOf(rule, true)) : defaultRuleRows();
  }

  async function load(): Promise<void> {
    if (loading.value) return;
    loading.value = true;
    loadError.value = '';
    try {
      const result = await getScheduleConfig();
      const data = result.data || {};
      applyConfig(data);
      loaded.value = true;
    } catch (error) {
      loadError.value = errorText(error, '加载定时配置失败');
      fb.notify(`加载定时配置失败: ${loadError.value}`, 'error');
    } finally {
      loading.value = false;
    }
  }

  async function save(): Promise<void> {
    if (!loaded.value || saving.value) return;
    const config: Record<string, ScheduleTaskEntry & { days?: number; sync_rules?: SyncRule[] }> = {};
    for (const name of TASK_KEYS) {
      const form = findForm(name);
      if (!form) continue;
      const entry: ScheduleTaskEntry = {
        enabled: form.enabled,
        cron: cronOf(form),
        description: descOf(form),
      };
      if (name === 'resource_leak') entry.days = normalizeLeakDays(form.days);
      if (name === 'pipeline_sync') {
        const collected = collectRules();
        if (!collected) return;
        entry.sync_rules = collected;
      }
      config[name] = entry;
    }
    saving.value = true;
    try {
      const result = await saveScheduleConfig(config as ScheduleConfig);
      if (result.success) {
        fb.notify('定时任务配置已保存', 'success');
      } else {
        fb.notify(`保存失败: ${result.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      fb.notify(`请求失败: ${errorText(error)}`, 'error');
    } finally {
      saving.value = false;
    }
  }

  async function loadProductTree(): Promise<void> {
    try {
      const result = await getCrhProductTree();
      if (result.code === 0 && result.data) productTree.value = result.data;
    } catch (error) {
      console.warn('[Settings] 加载CRH产品目录失败:', errorText(error));
    }
  }

  function versionsOf(productName: string): string[] {
    const product = (productTree.value || []).find((item) => item.name === productName);
    return product?.versions || [];
  }

  async function addRule(): Promise<void> {
    if (addingRule.value) return;
    addingRule.value = true;
    try {
      if (!productTree.value) await loadProductTree();
      const products = productTree.value || [];
      const firstProduct = products[0]?.name || '';
      rules.value.push({
        key: nextRuleKey++,
        readonly: false,
        product: firstProduct,
        version: '',
        pathsText: '',
      });
    } finally {
      addingRule.value = false;
    }
  }

  function removeRule(key: number): void {
    rules.value = rules.value.filter((row) => row.key !== key);
  }

  function setRuleProduct(row: SyncRuleRow, product: string): void {
    row.product = product;
    row.version = '';
  }

  return {
    forms,
    rules,
    loaded,
    loading,
    loadError,
    saving,
    addingRule,
    productTree,
    cronOf,
    descOf,
    setWeekDay,
    setType,
    load,
    save,
    reset: load,
    addRule,
    removeRule,
    setRuleProduct,
    versionsOf,
    parseCron,
  };
}
