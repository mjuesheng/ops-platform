/**
 * 凭据库标签的状态与行为（原 settings.js 的 loadGitLabTokensConfig / fetchCredentials /
 * runVerifyForRow / addGitLabToken / removeGitLabToken / 查看与换新凭据弹窗）。
 */
import { ref } from 'vue';
import {
  deleteCredential,
  getCredentialSecret,
  listCredentials,
  saveCredential,
  verifyCredential,
  type CredentialRow,
} from '../../api/settings';
import {
  isHttpUrl,
  tokenRowKey,
  verifyDisplay,
  type VerifyDisplayInfo,
} from './settingsModel';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

export interface VerifyCacheEntry {
  pending?: boolean;
  display?: VerifyDisplayInfo;
  error?: string;
}

export interface AddCredentialForm {
  provider: string;
  host: string;
  label: string;
  token: string;
  isDefault: boolean;
}

export interface ReplaceDialogState {
  open: boolean;
  mode: 'view' | 'replace';
  index: number;
  secret: string;
  loading: boolean;
  error: string;
  input: string;
  showInput: boolean;
  verifying: boolean;
  resultText: string;
  resultColor: '' | 'green' | 'red';
  saving: boolean;
}

function emptyAddForm(): AddCredentialForm {
  return { provider: 'gitlab', host: '', label: '', token: '', isDefault: false };
}

export function useCredentials() {
  const fb = useSettingsFeedback();
  const rows = ref<CredentialRow[]>([]);
  const loading = ref(false);
  const loadError = ref('');
  const verifyCache = ref<Record<string, VerifyCacheEntry>>({});
  const addForm = ref<AddCredentialForm>(emptyAddForm());
  const adding = ref(false);
  const dialog = ref<ReplaceDialogState>({
    open: false,
    mode: 'view',
    index: -1,
    secret: '',
    loading: false,
    error: '',
    input: '',
    showInput: false,
    verifying: false,
    resultText: '',
    resultColor: '',
    saving: false,
  });

  function verifyOf(row: CredentialRow): VerifyCacheEntry | undefined {
    return verifyCache.value[tokenRowKey(row)];
  }

  function setVerify(key: string, entry: VerifyCacheEntry): void {
    verifyCache.value = { ...verifyCache.value, [key]: entry };
  }

  async function runVerifyForRow(row: CredentialRow, opts: { cacheOnly?: boolean } = {}): Promise<void> {
    const key = tokenRowKey(row);
    if (opts.cacheOnly) {
      if (row.check_error) {
        setVerify(key, { display: verifyDisplay({ ok: false, message: row.check_error }) });
      } else if (row.checked_at) {
        setVerify(key, { display: { kind: 'ok', name: '凭据可用（本地缓存）', who: null } });
      }
      return;
    }
    setVerify(key, { pending: true });
    try {
      const result = await verifyCredential({
        provider: row.provider || 'gitlab',
        host: row.host,
        label: row.label || 'default',
      });
      if (result.success === false) {
        throw new Error(result.message || result.error || '验证失败');
      }
      setVerify(key, { display: verifyDisplay(result) });
      row.check_error = result.ok ? null : (result.message || '验证失败');
      row.checked_at = new Date().toISOString();
      if (result.write_check) row.write_check = result.write_check;
      if (typeof result.can_write === 'boolean') row.scope = result.can_write ? 'write' : 'read';
    } catch (error) {
      setVerify(key, { error: errorText(error, '验证失败') });
    }
  }

  async function validateSavedToken(row: CredentialRow): Promise<void> {
    await runVerifyForRow(row, { cacheOnly: !row.check_error });
  }

  async function load(): Promise<void> {
    if (loading.value) return;
    loading.value = true;
    loadError.value = '';
    try {
      const result = await listCredentials();
      if (result.success === false) throw new Error(result.error || '加载失败');
      rows.value = result.credentials || [];
      verifyCache.value = {};
      for (const row of rows.value) setVerify(tokenRowKey(row), {});
      rows.value.filter((r) => r.mine && r.verifiable).forEach((row) => {
        void validateSavedToken(row);
      });
    } catch (error) {
      loadError.value = errorText(error, '加载失败');
    } finally {
      loading.value = false;
    }
  }

  async function reverify(index: number): Promise<void> {
    const row = rows.value[index];
    if (!row) return;
    await runVerifyForRow(row);
  }

  async function add(): Promise<void> {
    if (adding.value) return;
    const form = addForm.value;
    const provider = form.provider || 'gitlab';
    const host = form.host.trim();
    const label = form.label.trim() || 'default';
    const secret = form.token.trim();
    if (provider === 'gitlab' && !host) {
      fb.notify('请输入地址', 'error');
      return;
    }
    if (host && !isHttpUrl(host)) {
      fb.notify(`地址要带协议前缀，例如 https://${host.replace(/^\/+/, '')}`, 'error');
      return;
    }
    if (!secret) {
      fb.notify('请输入凭据内容', 'error');
      return;
    }
    adding.value = true;
    try {
      await saveCredential({
        provider,
        host,
        secret,
        label,
        scope: 'read',
        secret_type: 'token',
        is_default: form.isDefault,
        shared: false,
      });
      fb.notify(`已保存：${provider} / ${host || '(无地址)'} / ${label}`, 'success');
      addForm.value = emptyAddForm();
      await load();
    } catch (error) {
      fb.notify(`保存失败: ${errorText(error)}`, 'error');
    } finally {
      adding.value = false;
    }
  }

  async function remove(index: number): Promise<void> {
    const row = rows.value[index];
    if (!row) return;
    const shared = !row.mine;
    const what = `${row.provider || 'gitlab'} / ${row.host || '(无地址)'} / ${row.label || 'default'}${shared ? '（共享）' : ''}`;
    if (!(await fb.confirm(`确定删除凭据 ${what}？`, { title: '删除凭据', positiveText: '删除', danger: true }))) return;
    try {
      const result = await deleteCredential({
        provider: row.provider || 'gitlab',
        host: row.host || '',
        label: row.label || 'default',
        shared: shared ? '1' : undefined,
      });
      if (result.success === false) throw new Error(result.message || result.error || '删除失败');
      fb.notify('已删除', 'success');
      await load();
    } catch (error) {
      fb.notify(`删除失败: ${errorText(error)}`, 'error');
    }
  }

  let secretSeq = 0;

  async function openDialog(index: number, mode: 'view' | 'replace'): Promise<void> {
    const row = rows.value[index];
    if (!row) return;
    secretSeq++;
    dialog.value = {
      open: true,
      mode,
      index,
      secret: '',
      loading: false,
      error: '',
      input: '',
      showInput: false,
      verifying: false,
      resultText: '',
      resultColor: '',
      saving: false,
    };
    if (mode === 'view') await loadSecret(index);
  }

  function closeDialog(): void {
    secretSeq++;
    dialog.value.open = false;
    dialog.value.secret = '';
    dialog.value.loading = false;
  }

  async function loadSecret(index: number): Promise<void> {
    const row = rows.value[index];
    if (!row) return;
    const seq = ++secretSeq;
    const reqIndex = dialog.value.index;
    dialog.value.loading = true;
    dialog.value.error = '';
    try {
      const result = await getCredentialSecret({
        provider: row.provider || 'gitlab',
        host: row.host || '',
        label: row.label || 'default',
      });
      if (seq !== secretSeq || reqIndex !== dialog.value.index) return;
      if (result.success === false) throw new Error(result.message || result.error || '取不到凭据');
      dialog.value.secret = String(result.secret || '');
    } catch (error) {
      if (seq !== secretSeq || reqIndex !== dialog.value.index) return;
      dialog.value.error = errorText(error, '取不到凭据');
    } finally {
      if (seq === secretSeq) dialog.value.loading = false;
    }
  }

  async function verifyReplacement(): Promise<void> {
    const index = dialog.value.index;
    const row = rows.value[index];
    if (!row) return;
    const token = dialog.value.input.trim();
    if (!token) {
      dialog.value.resultText = '请先填入新凭据';
      dialog.value.resultColor = 'red';
      return;
    }
    dialog.value.resultText = '验证中…';
    dialog.value.resultColor = '';
    dialog.value.verifying = true;
    try {
      const result = await verifyCredential({
        provider: row.provider || 'gitlab',
        host: row.host,
        secret: token,
      });
      if (result.success !== false && result.ok) {
        dialog.value.resultText = `✓ ${verifyDisplay(result).label || '可用'}`;
        dialog.value.resultColor = 'green';
      } else {
        dialog.value.resultText = `✗ ${result.message || result.error || '验证失败'}`;
        dialog.value.resultColor = 'red';
      }
    } catch (error) {
      dialog.value.resultText = `✗ ${errorText(error, '验证失败')}`;
      dialog.value.resultColor = 'red';
    } finally {
      dialog.value.verifying = false;
    }
  }

  async function saveReplacement(): Promise<void> {
    const index = dialog.value.index;
    const row = rows.value[index];
    if (!row) return;
    const token = dialog.value.input.trim();
    if (!token) {
      fb.notify('请先填入新凭据', 'error');
      return;
    }
    dialog.value.saving = true;
    try {
      await saveCredential({
        provider: row.provider || 'gitlab',
        host: row.host,
        secret: token,
        label: row.label || 'default',
        scope: row.scope || 'read',
        secret_type: row.secret_type || 'token',
        is_default: !!row.is_default,
        shared: !row.mine,
      });
      closeDialog();
      fb.notify('已更新，正在重新验证…', 'success');
      await load();
      await reverify(index);
    } catch (error) {
      fb.notify(`保存失败：${errorText(error)}`, 'error');
    } finally {
      dialog.value.saving = false;
    }
  }

  async function copySecret(): Promise<void> {
    const secret = dialog.value.secret;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(secret);
        fb.notify('凭据已复制到剪贴板', 'success');
        return;
      }
      legacyCopy(secret);
    } catch {
      legacyCopy(secret);
    }
  }

  function legacyCopy(secret: string): void {
    const area = document.createElement('textarea');
    area.value = secret;
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    try {
      const ok = document.execCommand('copy');
      if (ok) fb.notify('凭据已复制到剪贴板', 'success');
      else fb.notify('复制失败，请手动复制', 'error');
    } catch {
      fb.notify('复制失败，请手动复制', 'error');
    } finally {
      area.remove();
    }
  }

  return {
    rows,
    loading,
    loadError,
    verifyCache,
    addForm,
    adding,
    dialog,
    verifyOf,
    load,
    reverify,
    add,
    remove,
    openDialog,
    closeDialog,
    verifyReplacement,
    saveReplacement,
    copySecret,
  };
}

export type CredentialsState = ReturnType<typeof useCredentials>;
