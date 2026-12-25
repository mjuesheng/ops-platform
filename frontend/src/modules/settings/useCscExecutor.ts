/**
 * CSC 执行机子页的状态与行为（原 settings.js renderCscSection 的基础配置、
 * checkCscExecutor / renderCscChecks / installCscExecutor / startCscSetupInstall /
 * pollCscSetup / applyCscSetupModel / testCSCConnection / saveCscExecutorConfig）。
 *
 * 基础配置（IP、root 密码、reliability_helper 路径）以 /api/ai/config 的 csc 段为主，
 * cookie（getCSCConfig）作为兜底；保存走独立入口 POST /api/ai/csc/config。
 * 安装会话按 2s 轮询，组件卸载时清理定时器。
 */
import { ref, shallowRef, type Ref } from 'vue';
import {
  applyCscSetupModel,
  checkCsc,
  getCscSetup,
  saveCscConfig,
  startCscSetup,
  testCsc,
} from '../../api/settings';
import type {
  CscCheckResponse,
  CscConfigBody,
  CscSetupSession,
  SettingsAiConfig,
} from '../../api/settings';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';
import { cscSetupWaitingLogin, friendlyCscError, hasWaitingStep } from './settingsModel';

const CSC_SETUP_POLL_MS = 2000;

export interface CscSetupState {
  visible: boolean;
  phase: 'confirm' | 'starting' | 'session' | 'failed';
  failText: string;
  pollStop: string;
  session: CscSetupSession | null;
  model: string;
}

export interface CscCheckState {
  visible: boolean;
  checking: boolean;
  error: string;
  data: CscCheckResponse | null;
  hasPassword: boolean;
}

export interface CscConnectionState {
  text: string;
  tone: string;
}

export function useCscExecutor(
  aiConfigData: Ref<SettingsAiConfig | null>,
  reloadAgents: () => Promise<void>,
) {
  const fb = useSettingsFeedback();
  const cloudIp = ref('');
  const cloudPassword = ref('');
  const showPassword = ref(false);
  const pluginDir = ref('');
  const saving = ref(false);
  const checking = ref(false);

  const checkState = shallowRef<CscCheckState>({
    visible: false,
    checking: false,
    error: '',
    data: null,
    hasPassword: false,
  });

  const setup = ref<CscSetupState>({
    visible: false,
    phase: 'confirm',
    failText: '',
    pollStop: '',
    session: null,
    model: '',
  });

  const connection = ref<CscConnectionState>({ text: '未测试', tone: 'var(--t2)' });
  const serverTip = ref<{ visible: boolean; text: string }>({ visible: false, text: '' });
  const testing = ref(false);
  const applyingModel = ref(false);

  let timer: ReturnType<typeof setInterval> | null = null;
  let setupPwd = '';
  let disposed = false;
  let pollSeq = 0;
  let pollInFlight = false;

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    pollSeq++;
  }

  /** 用已加载的 AI 配置与 cookie 回填基础配置（等价旧 renderCscSection 的初始值）。 */
  function applyFromConfig(): void {
    const csc = aiConfigData.value?.csc || {};
    const cookie = window.getCSCConfig?.() || {};
    cloudIp.value = csc.cloud_ip || cookie.cloudIp || '';
    cloudPassword.value = csc.cloud_password || cookie.password || '';
    showPassword.value = false;
    pluginDir.value = csc.plugin_dir || cookie.pluginPath || '/config/.openclaw/reliability_helper';
  }

  async function saveExecutor(): Promise<void> {
    if (saving.value) return;
    const ip = cloudIp.value.trim();
    const password = cloudPassword.value.trim();
    const dir = pluginDir.value.trim();
    if (!ip) {
      fb.notify('请填写执行机 IP', 'warning');
      return;
    }
    const body: CscConfigBody = { cloud_ip: ip, cloud_password: password, plugin_dir: dir };
    saving.value = true;
    try {
      const result = await saveCscConfig(body);
      if (result.success) {
        if (password) window.saveCSCConfig?.(ip, password, dir || '');
        fb.notify('执行机配置已保存', 'success');
        // 保存会顺带重新绑定预置工作区，刷新卡片状态
        await reloadAgents();
      } else {
        fb.notify(`保存失败：${result.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      fb.notify(`请求失败：${errorText(error)}`, 'error');
    } finally {
      saving.value = false;
    }
  }

  async function runCheck(): Promise<void> {
    if (checking.value) return;
    const ip = cloudIp.value.trim();
    const password = cloudPassword.value.trim();
    if (!ip) {
      fb.notify('请先填写执行机 IP', 'warning');
      return;
    }
    checkState.value = { visible: true, checking: true, error: '', data: null, hasPassword: Boolean(password) };
    checking.value = true;
    try {
      const data = await checkCsc({ cloud_ip: ip, cloud_password: password });
      checkState.value = {
        visible: true,
        checking: false,
        error: '',
        data,
        hasPassword: Boolean(password),
      };
    } catch (error) {
      checkState.value = {
        visible: true,
        checking: false,
        error: `检查失败：${errorText(error)}`,
        data: null,
        hasPassword: Boolean(password),
      };
    } finally {
      checking.value = false;
    }
  }

  async function install(): Promise<boolean> {
    const ip = cloudIp.value.trim();
    const password = cloudPassword.value.trim();
    if (!ip) {
      fb.notify('请先填写执行机 IP', 'warning');
      return false;
    }
    if (!password) {
      fb.notify('请先填写 root 密码（本机已保存密码时可留空）', 'warning');
      return false;
    }
    const tip = `将在 ${ip} 上安装 cs-bridge 与 codex、切换默认 agent。\n\n`
      + '装完后会让你从该机器支持的模型里选一个作为默认模型。\n'
      + '过程中会重启 csc cloud，若需登录会在面板里给出链接。是否继续？';
    if (!(await fb.confirm(tip, { title: '安装 cs-bridge + codex', positiveText: '开始安装' }))) return false;
    stopTimer();
    setup.value = {
      visible: true,
      phase: 'confirm',
      failText: '',
      pollStop: '',
      session: null,
      model: '',
    };
    return true;
  }

  function cancelSetup(): void {
    stopTimer();
    setup.value = {
      visible: false,
      phase: 'confirm',
      failText: '',
      pollStop: '',
      session: null,
      model: '',
    };
  }

  async function startSetupInstall(): Promise<void> {
    const ip = cloudIp.value.trim();
    const password = cloudPassword.value.trim();
    stopTimer();
    setup.value = {
      visible: true,
      phase: 'starting',
      failText: '',
      pollStop: '',
      session: null,
      model: '',
    };
    try {
      const result = await startCscSetup({ cloud_ip: ip, cloud_password: password });
      if (disposed) return;
      if (!result.ok || !result.session) {
        setup.value = {
          visible: true,
          phase: 'failed',
          failText: `启动失败：${result.error || 'HTTP 500'}`,
          pollStop: '',
          session: null,
          model: '',
        };
        return;
      }
      setupPwd = password;
      const session = result.session;
      setup.value = {
        visible: true,
        phase: 'session',
        failText: '',
        pollStop: '',
        session,
        model: session.current_model || '',
      };
      const sid = String(session.id);
      stopTimer();
      timer = setInterval(() => {
        void pollSetup(sid);
      }, CSC_SETUP_POLL_MS);
    } catch (error) {
      if (disposed) return;
      setup.value = {
        visible: true,
        phase: 'failed',
        failText: `启动失败：${errorText(error)}`,
        pollStop: '',
        session: null,
        model: '',
      };
    }
  }

  async function pollSetup(sid: string): Promise<void> {
    if (disposed || pollInFlight) return;
    pollInFlight = true;
    const seq = ++pollSeq;
    try {
      const result = await getCscSetup(sid);
      if (disposed || seq !== pollSeq) return;
      if (!result.ok || !result.session) {
        stopTimer();
        setup.value = {
          ...setup.value,
          pollStop: `轮询已停止：${result.error || 'HTTP 500'}（会话已失效，请重新点击「⬇ 安装 cs-bridge + codex」，已完成的步骤会自动跳过）`,
        };
        return;
      }
      const session = result.session;
      setup.value = {
        ...setup.value,
        phase: 'session',
        session,
        model: setup.value.model || session.current_model || '',
      };
      if (session.done || hasWaitingStep(session, 'waiting_model')) {
        stopTimer();
      }
      if (session.done) {
        fb.notify(
          session.error ? `安装未完成：${session.error}` : '安装完成',
          session.error ? 'error' : 'success',
        );
      }
    } catch (error) {
      if (disposed || seq !== pollSeq) return;
      // 网络抖动时下一轮再试；会话失效（404 / 会话不存在）则停止轮询并说明原因
      const message = errorText(error, '');
      if (/会话|404/.test(message)) {
        stopTimer();
        setup.value = {
          ...setup.value,
          pollStop: `轮询已停止：${message}（会话已失效，请重新点击「⬇ 安装 cs-bridge + codex」，已完成的步骤会自动跳过）`,
        };
      }
    } finally {
      pollInFlight = false;
    }
  }

  async function applyModel(): Promise<void> {
    if (applyingModel.value) return;
    const state = setup.value;
    const session = state.session;
    const model = state.model.trim();
    if (!session) return;
    if (!model) {
      fb.notify('请选择模型', 'warning');
      return;
    }
    applyingModel.value = true;
    try {
      const result = await applyCscSetupModel(String(session.id), {
        model,
        cloud_password: setupPwd,
      });
      if (disposed || String(setup.value.session?.id) !== String(session.id)) return;
      if (!result.ok || !result.session) {
        fb.notify(`设置模型失败：${result.error || 'HTTP 500'}`, 'error');
        return;
      }
      const next = result.session;
      setup.value = {
        ...setup.value,
        phase: 'session',
        session: next,
        model: next.current_model || model,
      };
      const step = (next.steps || []).find((x) => x.id === 'model_switch');
      fb.notify(step && step.state === 'ok' ? (step.detail || '模型已设置') : '模型已设置', 'success');
    } catch (error) {
      fb.notify(`设置模型失败：${errorText(error)}`, 'error');
    } finally {
      applyingModel.value = false;
    }
  }

  async function testConnection(): Promise<void> {
    if (testing.value) return;
    const ip = cloudIp.value.trim();
    const password = cloudPassword.value.trim();
    const path = pluginDir.value.trim();
    if (!ip || !password) {
      fb.notify('请先在「CSC 执行机基础配置」里填写 IP 和后台密码', 'warning');
      return;
    }
    if (!path) {
      fb.notify('请先填写 reliability_helper 存放路径', 'warning');
      return;
    }
    connection.value = { text: '测试中...', tone: 'var(--y)' };
    testing.value = true;
    try {
      const result = await testCsc({ cloud_ip: ip, cloud_password: password, plugin_path: path });
      if (result.ok) {
        connection.value = { text: '✅ 连接成功，csc 执行正常', tone: 'var(--g)' };
        serverTip.value = { visible: false, text: '' };
      } else if (result.serverNotRunning) {
        connection.value = { text: '', tone: 'var(--y)' };
        serverTip.value = { visible: true, text: result.output || '' };
      } else {
        connection.value = { text: '⚠️ csc 执行失败', tone: 'var(--y)' };
        serverTip.value = { visible: true, text: result.output || '' };
      }
    } catch (error) {
      const msg = errorText(error, '未知错误');
      connection.value = { text: `❌ ${friendlyCscError(msg)}`, tone: 'var(--r)' };
    } finally {
      testing.value = false;
    }
  }

  function dispose(): void {
    disposed = true;
    stopTimer();
  }

  return {
    cloudIp,
    cloudPassword,
    showPassword,
    pluginDir,
    saving,
    checking,
    checkState,
    setup,
    connection,
    serverTip,
    testing,
    applyingModel,
    applyFromConfig,
    saveExecutor,
    runCheck,
    install,
    cancelSetup,
    startSetupInstall,
    applyModel,
    testConnection,
    dispose,
  };
}

/** 供组件判断安装面板当前是否等待登录（与旧 cscSetupWaitingLogin 一致）。 */
export function setupWaitingLogin(session: CscSetupSession | null): boolean {
  return cscSetupWaitingLogin(session);
}
