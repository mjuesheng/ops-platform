/**
 * 运维模块「提交 Issue」弹窗纯逻辑。
 * 数据来源：旧 Web_UI/pages/ops.js 的 _openLeakIssueModal / submitTestclawIssue / confirmTcIssueSend，
 * 以及 Web_UI/app.html 的 #testclaw-issue-modal / #testclaw-issue-confirm-modal。
 * 口径：rawText 7 节模板、SSH 信息块、确认消息、AI 请求体、队列消息与 SSE 行解析均保持旧行为；
 * 本文件只放纯函数，不读写 DOM / localStorage / 网络。
 */
import type { LeakIssuePayload } from '../../api/monitor';
import type { CscConfig, OpenClawConfig } from '../ai-assistant/aiAssistantModel';

export const SSH_PASSWORD_SUFFIX = 'sangfornetwork';
export const DEFAULT_GITLAB_PROJECT = '00000/dfx-issues';
export const DEFAULT_HCI_VERSION = '无法连接环境获取版本信息';
export const DEFAULT_SCP_VERSION = '不涉及';
export const DEFAULT_DESC_CONTENT = '请描述运维问题...';
export const DEFAULT_ISSUE_AGENT = 'csc_assistant';
export const EMPTY_SSH_PASSWORD = '-';
export const SSE_DONE_PAYLOAD = '{"done":true}';

export interface IssueAgentOption {
  label: string;
  value: string;
}

export const ISSUE_AGENT_OPTIONS: IssueAgentOption[] = [
  { label: 'CSC助手', value: 'csc_assistant' },
  { label: '运维助手', value: 'reliability_helper' },
  { label: '平台内置助手', value: 'platform_builtin' },
];

export function leakTypeLabel(type: string): string {
  return type === 'memory' ? '内存泄露' : '句柄泄露';
}

export function sshPasswordForLeak(password: string): string {
  if (!password) return EMPTY_SSH_PASSWORD;
  return password.replace(/sangfornetwork$/, '') + SSH_PASSWORD_SUFFIX;
}

export interface LeakSshInfo {
  sshUser: string;
  sshPort: string | number;
  password: string;
  username: string;
}

export interface UpgradeAuthInfoLike {
  code?: number;
  sshUser?: string;
  ssh_user?: string;
  sshPort?: number | string;
  ssh_port?: number | string;
  password?: string;
  username?: string;
}

export function defaultLeakSshInfo(): LeakSshInfo {
  return { sshUser: 'root', sshPort: 22, password: '', username: 'admin' };
}

export function readUpgradeAuthInfo(data: UpgradeAuthInfoLike | null | undefined): LeakSshInfo {
  if (!data || data.code !== 0) return defaultLeakSshInfo();
  return {
    sshUser: data.sshUser || data.ssh_user || 'root',
    sshPort: data.sshPort || data.ssh_port || 22,
    password: data.password || '',
    username: data.username || 'admin',
  };
}

export interface SshInfoBlockInput {
  ip: string;
  port: string | number;
  user: string;
  password: string;
}

export function buildSshInfoBlock(info: SshInfoBlockInput): string {
  return `[SSH_INFO]
IP: ${info.ip}
PORT: ${info.port || 22}
USER: ${info.user || 'root'}
PASSWORD: ${info.password || EMPTY_SSH_PASSWORD}
[/SSH_INFO]`;
}

export function formatLeakTimeRange(
  payload: Pick<LeakIssuePayload, 'days' | 'fromTs' | 'toTs'>,
): string {
  const fallback = `${payload.days}天检测周期`;
  try {
    if (payload.fromTs && payload.toTs) {
      const format = (iso: string): string =>
        new Date(iso).toLocaleString('zh-CN', { hour12: false });
      return `${format(payload.fromTs)} ~ ${format(payload.toTs)}`;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

export function gitlabTokenUrlCandidates(gitlabUrl: string): string[] {
  if (!gitlabUrl.includes('mq.')) return [gitlabUrl];
  return [gitlabUrl, gitlabUrl.replace(/^https?:\/\/mq\./, 'http://')];
}

export interface EnvVersionResult {
  hciVersion: string;
  scpVersion: string;
}

export interface IssueEnvVersionLike {
  code?: number;
  data?: { hci_version?: string; scp_version?: string };
}

export function readEnvVersion(data: IssueEnvVersionLike | null | undefined): EnvVersionResult {
  const fallback: EnvVersionResult = {
    hciVersion: DEFAULT_HCI_VERSION,
    scpVersion: DEFAULT_SCP_VERSION,
  };
  if (!data || data.code !== 0 || !data.data) return fallback;
  return {
    hciVersion: data.data.hci_version || '不涉及',
    scpVersion: data.data.scp_version || '不涉及',
  };
}

export interface LeakRawTextInput {
  clusterIp: string;
  nodeIp: string;
  days: number;
  processName: string;
  type: string;
  rValue: number;
  analysis: string;
  grafanaUrl: string;
  hciVersion: string;
  scpVersion: string;
  timeRangeStr: string;
  sshInfoBlock: string;
}

export function buildLeakRawText(input: LeakRawTextInput): string {
  const { clusterIp, nodeIp, days, processName, type, rValue, analysis, grafanaUrl, hciVersion, scpVersion, timeRangeStr, sshInfoBlock } = input;
  const typeLabel = leakTypeLabel(type);
  return [
    `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：`,
    `否`,
    ``,
    `## 2、环境信息与日志链接（必填）：`,
    `### 2.1、HCI版本信息`,
    hciVersion,
    ``,
    `### 2.2、SCP版本信息`,
    scpVersion,
    ``,
    `### 2.3、环境IP信息或排障日志链接`,
    `集群IP：${clusterIp}`,
    `节点IP：${nodeIp}`,
    ``,
    sshInfoBlock,
    ``,
    `## 3、问题时间（必填）：`,
    timeRangeStr,
    ``,
    `## 4、相关数据（必填）：`,
    `### 4.1 监控数据`,
    `进程：${processName}`,
    `检测周期：${days}天`,
    `泄露判定值 r：${rValue}`,
    ``,
    `### 4.2 监控链接`,
    grafanaUrl,
    ``,
    `## 5、问题现象（必填）：`,
    `${processName}进程疑似${typeLabel}，${days}天内${analysis || '内存/句柄持续增长'}`,
    ``,
    `## 6、期望现象（必填）：`,
    `无资源泄漏趋势`,
    ``,
    `## 7、附件`,
    `请附上 Grafana 趋势截图`,
  ].join('\n');
}

export interface LeakFormValues {
  envIp: string;
  gitlabUrl: string;
  gitlabToken: string;
  gitlabProject: string;
  frontendUser: string;
  frontendPass: string;
  sshUser: string;
  sshPass: string;
  sshPort: string;
  desc: string;
  rawData: string;
}

export interface BuildLeakFormInput {
  payload: LeakIssuePayload;
  sshInfo: LeakSshInfo;
  gitlabUrl: string;
  gitlabProject: string;
  savedToken: string;
  hciVersion: string;
  scpVersion: string;
}

export function buildLeakFormValues(input: BuildLeakFormInput): LeakFormValues {
  const { payload, sshInfo } = input;
  const frontPass = sshInfo.password || '';
  const sshUser = sshInfo.sshUser || 'root';
  const sshPort = String(sshInfo.sshPort || 22);
  const sshInfoBlock = buildSshInfoBlock({
    ip: payload.clusterIp,
    port: sshInfo.sshPort || 22,
    user: sshUser,
    password: sshPasswordForLeak(frontPass),
  });
  const rawText = buildLeakRawText({
    clusterIp: payload.clusterIp,
    nodeIp: payload.nodeIp,
    days: payload.days,
    processName: payload.process,
    type: payload.type,
    rValue: payload.rValue,
    analysis: payload.analysis,
    grafanaUrl: payload.grafanaUrl,
    hciVersion: input.hciVersion,
    scpVersion: input.scpVersion,
    timeRangeStr: formatLeakTimeRange(payload),
    sshInfoBlock,
  });
  return {
    envIp: payload.clusterIp,
    gitlabUrl: input.gitlabUrl,
    gitlabToken: input.savedToken,
    gitlabProject: input.gitlabProject,
    frontendUser: sshInfo.username || '',
    frontendPass: frontPass,
    sshUser,
    sshPass: frontPass + SSH_PASSWORD_SUFFIX,
    sshPort,
    desc: rawText,
    rawData: rawText,
  };
}

export interface IssueConfirmMessageInput {
  envIp: string;
  gitlabProject: string;
  frontendUser: string;
  frontendPass: string;
  sshUser: string;
  sshPass: string;
  sshPort: string;
  gitlabToken: string;
  descContent: string;
  sshInfoBlock: string;
}

export function buildIssueConfirmMessage(input: IssueConfirmMessageInput): string {
  const { envIp, gitlabProject, frontendUser, frontendPass, sshUser, sshPass, sshPort, gitlabToken, descContent, sshInfoBlock } = input;
  return `请帮我按照以下信息创建issue，非必要情况不需要向我确认：

环境IP: ${envIp}
前台用户: ${frontendUser || '-'}
前台密码: '${frontendPass || '-'}'
后台用户: ${sshUser || '-'}
后台密码: '${sshPass || '-'}'
SSH端口: ${sshPort || 22}
Issue项目地址: ${gitlabProject}
访问令牌: ${gitlabToken || '-'}
详情信息:
${descContent}

【重要】在生成 issue 描述时，"### 2.3、环境IP信息或排障日志链接" 这一节除了列出环境IP，必须紧接着附上以下 SSH 信息块（保持原样，不要改格式）：

${sshInfoBlock}

即 2.3 节的内容应为：
${envIp}

${sshInfoBlock}`;
}

export function issueAgentLabel(agentId: string): string {
  if (agentId === 'csc_assistant') return 'CSC助手';
  if (agentId === 'reliability_helper') return '运维助手';
  if (agentId === 'platform_builtin') return '平台内置助手';
  return agentId;
}

export type IssueChatBody = {
  message: string;
  stream: boolean;
  agent_id?: string;
  backend?: string;
  cloud_ip?: string;
  cloud_password?: string;
  plugin_path?: string;
  base_url?: string;
  hook_token?: string;
};

export interface IssueChatConfig {
  cscConfig: CscConfig | null;
  openClawConfig: OpenClawConfig | null;
}

export type IssueChatBodyResult =
  | { ok: true; body: IssueChatBody }
  | { ok: false; message: string };

export function buildIssueChatBody(
  agentId: string,
  message: string,
  config: IssueChatConfig,
): IssueChatBodyResult {
  const body: IssueChatBody = { message, stream: true };
  if (agentId === 'csc_assistant') {
    const csc = config.cscConfig;
    if (!csc?.cloudIp || !csc?.password || !csc?.pluginPath) {
      return { ok: false, message: '请先在设置页面配置 CSC 信息（cloud_ip / password / plugin_path）' };
    }
    return {
      ok: true,
      body: {
        ...body,
        agent_id: 'csc_assistant',
        backend: 'csc',
        cloud_ip: csc.cloudIp,
        cloud_password: csc.password,
        plugin_path: csc.pluginPath,
      },
    };
  }
  if (agentId === 'platform_builtin') {
    return { ok: true, body: { ...body, backend: 'local_csc' } };
  }
  const baseUrl = config.openClawConfig?.baseUrl;
  const hookToken = config.openClawConfig?.hookToken;
  if (!baseUrl || !hookToken) {
    return { ok: false, message: '请先在设置页面配置 OpenClaw 服务地址和认证 Token' };
  }
  return {
    ok: true,
    body: { ...body, agent_id: agentId, base_url: baseUrl, hook_token: hookToken },
  };
}

export interface TcQueueMessage {
  role: 'user';
  content: string;
  time: number;
}

export interface TcQueueEntry {
  agentId: string;
  msgId: string;
  messages: TcQueueMessage[];
}

export function buildTcQueueEntry(agentId: string, message: string, now: number): TcQueueEntry {
  return {
    agentId,
    msgId: `tc_${now}`,
    messages: [{ role: 'user', content: message, time: now }],
  };
}

export function appendTcQueue(raw: string | null, entry: TcQueueEntry): string {
  let queue: TcQueueEntry[] = [];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) queue = parsed as TcQueueEntry[];
    } catch {
      queue = [];
    }
  }
  return JSON.stringify([...queue, entry]);
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  time: string;
}

export function buildChatHistoryMessages(
  message: string,
  assistantContent: string,
  time: string,
): ChatHistoryMessage[] {
  return [
    { role: 'user', content: message, time },
    { role: 'assistant', content: assistantContent, time },
  ];
}

export function appendChatHistory(raw: string | null, messages: ChatHistoryMessage[]): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '[]');
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return JSON.stringify(parsed.concat(messages));
}

export function extractSseContent(line: string): string {
  if (!line.startsWith('data: ')) return '';
  const data = line.slice(6);
  if (data === SSE_DONE_PAYLOAD) return '';
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed === 'object' && parsed !== null) {
      const content = (parsed as { content?: unknown }).content;
      if (typeof content === 'string') return content;
    }
  } catch {
    return '';
  }
  return '';
}

export interface SseChunkSplit {
  lines: string[];
  rest: string;
}

export function splitSseLines(buffer: string): SseChunkSplit {
  const lines = buffer.split('\n');
  const rest = lines.pop() || '';
  return { lines, rest };
}
