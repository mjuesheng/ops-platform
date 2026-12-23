/**
 * 监控接入标签的状态与行为（原 settings.js 的 loadSettingsMonitorConnection /
 * settingsSaveMonitorConnection / settingsTestMonitorConnection / settingsMonitorSyncNow）。
 *
 * 与旧实现一致：仅 source==='saved' 时把地址回填到输入框；403 时隐藏表单并提示需要管理员权限。
 */
import { computed, reactive, ref } from 'vue';
import {
  getMonitorConfiguration,
  saveMonitorConfiguration,
  syncMonitorEnvironments,
  testMonitorConnection,
  type MonitorConnectionData,
} from '../../api/settings';
import {
  MONITOR_FIELDS,
  formatMonitorSourceText,
  formatMonitorSyncInfo,
  isHttpUrl,
  normalizeProductCode,
  SYNC_PRODUCTS,
} from './settingsModel';
import { errorText, isForbidden } from './settingsFeedback';

export type MonitorFieldKey = 'prometheus_url' | 'console_url';

export interface MonitorFieldState {
  value: string;
  placeholder: string;
  sourceText: string;
}

function isValidHttpUrl(value: string): boolean {
  if (!isHttpUrl(value)) return false;
  try {
    return Boolean(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function useMonitorSettings() {
  const busy = ref(false);
  const fieldsHidden = ref(true);
  const statusText = ref('');
  const statusKind = ref('');
  const retryVisible = ref(false);
  const resultsVisible = ref(false);
  const syncEnabled = ref(true);
  const syncInterval = ref(30);
  const syncProducts = ref<string[]>([]);
  const syncInfo = ref('');
  const testResults = reactive({
    prometheus: { text: '', kind: '' },
    console: { text: '', kind: '' },
  });
  const fields = reactive<Record<MonitorFieldKey, MonitorFieldState>>({
    prometheus_url: { value: '', placeholder: '', sourceText: '' },
    console_url: { value: '', placeholder: '', sourceText: '' },
  });
  const fieldsDisabled = computed(() => busy.value || fieldsHidden.value);

  function setStatus(message: string, kind = ''): void {
    statusText.value = message;
    statusKind.value = kind;
  }

  function edited(): void {
    resultsVisible.value = false;
    setStatus('');
  }

  function applyFields(data: MonitorConnectionData): void {
    const sourceMap = data.source || {};
    const values = data as unknown as Record<string, unknown>;
    for (const field of MONITOR_FIELDS) {
      const key = field.key;
      const source = sourceMap[key] || 'unset';
      const effective = String(values[key] || '');
      const configured = source === 'saved';
      fields[key].value = configured ? effective : '';
      fields[key].placeholder = effective || field.example;
      fields[key].sourceText = formatMonitorSourceText(source, field, effective) || '';
    }
  }

  function applySync(data: MonitorConnectionData): void {
    syncEnabled.value = data.sync_environments !== false;
    syncInterval.value = Number(data.sync_interval_minutes) || 30;
    const chosen = String(data.sync_products || '')
      .split(',')
      .map((item) => normalizeProductCode(item))
      .filter(Boolean);
    syncProducts.value = SYNC_PRODUCTS.filter((item) => chosen.includes(item));
    syncInfo.value = formatMonitorSyncInfo(data.last_sync);
  }

  function collectSync(): { sync_environments: boolean; sync_interval_minutes: number; sync_products: string } | null {
    const minutes = Number(syncInterval.value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      setStatus('自动同步周期请填 1~1440 之间的整数分钟。', 'error');
      return null;
    }
    return {
      sync_environments: syncEnabled.value,
      sync_interval_minutes: minutes,
      sync_products: syncProducts.value.join(','),
    };
  }

  async function load(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    retryVisible.value = false;
    resultsVisible.value = false;
    setStatus('正在加载接入配置…');
    try {
      const data = await getMonitorConfiguration();
      applyFields(data);
      applySync(data);
      fieldsHidden.value = false;
      setStatus('');
    } catch (error) {
      if (isForbidden(error)) {
        fieldsHidden.value = true;
        setStatus('需要平台管理员权限才能管理监控接入配置。', 'error');
      } else {
        setStatus(errorText(error, '监控接入请求失败。'), 'error');
        retryVisible.value = fieldsHidden.value;
      }
    } finally {
      busy.value = false;
    }
  }

  async function save(): Promise<void> {
    if (fieldsHidden.value || busy.value) return;
    const body: Record<string, unknown> = {};
    for (const field of MONITOR_FIELDS) {
      const key = field.key;
      const value = fields[key].value.trim();
      if (value && !isValidHttpUrl(value)) {
        setStatus(`请输入有效的 ${field.label}，以 http:// 或 https:// 开头。`, 'error');
        return;
      }
      body[key] = value;
    }
    const sync = collectSync();
    if (!sync) return;
    Object.assign(body, sync);
    if (busy.value) return;
    busy.value = true;
    retryVisible.value = false;
    resultsVisible.value = false;
    setStatus('正在保存接入配置…');
    try {
      const data = await saveMonitorConfiguration(body);
      applyFields(data);
      applySync(data);
      fieldsHidden.value = false;
      setStatus('配置已保存。', 'success');
    } catch (error) {
      if (isForbidden(error)) {
        fieldsHidden.value = true;
        setStatus('需要平台管理员权限才能管理监控接入配置。', 'error');
      } else {
        setStatus(errorText(error, '监控接入请求失败。'), 'error');
        retryVisible.value = fieldsHidden.value;
      }
    } finally {
      busy.value = false;
    }
  }

  async function test(): Promise<void> {
    if (fieldsHidden.value || busy.value) return;
    busy.value = true;
    retryVisible.value = false;
    resultsVisible.value = false;
    setStatus('正在测试已生效的配置…');
    try {
      const data = await testMonitorConnection();
      const names: Array<'prometheus' | 'console'> = ['prometheus', 'console'];
      for (const name of names) {
        const item = data[name] || {};
        testResults[name].text = `${item.ok ? '通过：' : '失败：'}${item.message || ''}`;
        testResults[name].kind = item.ok ? 'success' : 'error';
      }
      resultsVisible.value = true;
      setStatus('');
    } catch (error) {
      if (isForbidden(error)) {
        fieldsHidden.value = true;
        setStatus('需要平台管理员权限才能管理监控接入配置。', 'error');
      } else {
        setStatus(errorText(error, '监控接入请求失败。'), 'error');
        retryVisible.value = fieldsHidden.value;
      }
    } finally {
      busy.value = false;
    }
  }

  async function syncNow(): Promise<void> {
    if (fieldsHidden.value || busy.value) return;
    const sync = collectSync();
    if (!sync) return;
    if (!sync.sync_products) {
      setStatus('请至少勾选一个参与同步的产品。', 'error');
      return;
    }
    busy.value = true;
    retryVisible.value = false;
    resultsVisible.value = false;
    setStatus('正在同步采集目标…');
    let message = '';
    let kind = '';
    try {
      const data = await syncMonitorEnvironments();
      message = `已同步：环境 ${data.environments || 0} 个 / 节点 ${data.nodes || 0} 个。`;
      kind = 'success';
      try {
        const config = await getMonitorConfiguration();
        applySync(config);
      } catch {
        // 同步成功后刷新配置失败不影响结果提示
      }
    } catch (error) {
      if (isForbidden(error)) {
        fieldsHidden.value = true;
        message = '需要平台管理员权限才能同步采集目标。';
      } else {
        message = errorText(error, '同步失败。');
      }
      kind = 'error';
    } finally {
      busy.value = false;
    }
    setStatus(message, kind);
    retryVisible.value = fieldsHidden.value && kind === 'error';
  }

  return {
    fields,
    fieldsHidden,
    fieldsDisabled,
    busy,
    statusText,
    statusKind,
    retryVisible,
    resultsVisible,
    syncEnabled,
    syncInterval,
    syncProducts,
    syncInfo,
    testResults,
    load,
    save,
    test,
    syncNow,
    edited,
  };
}

export type MonitorSettings = ReturnType<typeof useMonitorSettings>;
