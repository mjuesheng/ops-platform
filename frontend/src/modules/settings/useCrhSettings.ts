/**
 * CRH Token 标签的状态与行为（原 settings.js 的 loadSettingsCrhConfig / renderCrhConfigUI /
 * saveSettingsCrhConfig / saveSyncFailureToCrh / validateCrhToken）。
 * 令牌保存在 cookie（nav.js 的 getCrhToken / getCrhAuth），系统设置走 /api/system-settings。
 */
import { ref } from 'vue';
import { getSystemSettings, saveSystemSettings, validateCrhToken } from '../../api/settings';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

export function useCrhSettings() {
  const fb = useSettingsFeedback();
  const ipdToken = ref('');
  const auth = ref('');
  const showIpd = ref(false);
  const showAuth = ref(false);
  const syncFailureToCrh = ref(false);
  const savingToggle = ref(false);
  const result = ref<{ visible: boolean; text: string; kind: '' | 'info' | 'ok' | 'error' }>({
    visible: false,
    text: '',
    kind: '',
  });
  const validating = ref(false);

  async function load(): Promise<void> {
    ipdToken.value = window.getCrhToken?.() || '';
    auth.value = window.getCrhAuth?.() || '';
    try {
      const data = await getSystemSettings();
      const settings = data.data || {};
      syncFailureToCrh.value =
        settings.sync_failure_to_crh === 'true' || settings.sync_failure_to_crh === '1';
    } catch (error) {
      fb.notify(`读取系统设置失败: ${errorText(error)}`, 'error');
    }
  }

  function save(): void {
    const ipd = ipdToken.value.trim();
    const a = auth.value.trim();
    window.saveCrhToken?.(ipd);
    window.saveCrhAuth?.(a);
    ipdToken.value = ipd;
    auth.value = a;
    fb.notify(ipd || a ? 'CRH 令牌已保存' : 'CRH 令牌已清除', 'success');
  }

  function clear(): void {
    window.clearCrhToken?.();
    window.clearCrhAuth?.();
    ipdToken.value = '';
    auth.value = '';
    fb.notify('CRH 令牌已清除', 'success');
  }

  async function toggleSyncFailure(): Promise<void> {
    if (savingToggle.value) return;
    const next = !syncFailureToCrh.value;
    savingToggle.value = true;
    try {
      const resultData = await saveSystemSettings({ sync_failure_to_crh: next ? 'true' : 'false' });
      if (resultData.success !== true) throw new Error(resultData.error || '保存失败');
      syncFailureToCrh.value = next;
      fb.notify(`失败原因分类同步已${next ? '开启' : '关闭'}`, 'success');
    } catch (error) {
      fb.notify(`保存失败: ${errorText(error)}`, 'error');
    } finally {
      savingToggle.value = false;
    }
  }

  async function validate(): Promise<void> {
    const ipd = ipdToken.value.trim();
    const a = auth.value.trim();
    if (!ipd || !a) {
      fb.notify('请同时填写 CRH 令牌和 IPD 令牌', 'error');
      return;
    }
    result.value = { visible: true, text: '验证中...', kind: 'info' };
    validating.value = true;
    try {
      const data = await validateCrhToken(ipd, a);
      if (data.code === 0 && data.data?.valid) {
        result.value = { visible: true, text: '✅ 连接成功！两个令牌均有效。', kind: 'ok' };
      } else {
        const errMsg = data.data?.message || data.error || '验证失败';
        result.value = { visible: true, text: `❌ 验证失败：${errMsg}`, kind: 'error' };
      }
    } catch {
      result.value = { visible: true, text: '❌ 请求失败，请检查服务是否运行', kind: 'error' };
    } finally {
      validating.value = false;
    }
  }

  return {
    ipdToken,
    auth,
    showIpd,
    showAuth,
    syncFailureToCrh,
    savingToggle,
    result,
    validating,
    load,
    save,
    clear,
    toggleSyncFailure,
    validate,
  };
}
