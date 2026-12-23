/**
 * 设置页纯逻辑：定时任务 cron/描述换算、监控接入摘要、凭据展示口径、
 * 环境变量声明与注入展示、能力场景与调试面板状态。
 * 仅供 frontend/src/modules/settings 使用，不访问接口。
 */
import type { CredentialRow, EnvVarRequirement, WorkspaceAgent, WorkspaceSkillItem } from '../../api/settings'

export const TASK_NAME_MAP: Record<string, string> = {
  collect: '日志采集',
  inspect: '自动巡检',
  pipeline_sync: '流水线同步',
  resource_leak: '资源泄露检测',
  env_probe: '环境探活（ACG）',
  issue_sync: '问题同步',
}

export const WEEK_DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export const TASK_KEYS = ['collect', 'inspect', 'pipeline_sync', 'resource_leak', 'env_probe', 'issue_sync']

export const SHENMA_WORKFLOW_WEB_URL = 'https://shenma.sangfor.com.cn/workflow-web'

export const DEFAULT_SYNC_RULES: SyncRule[] = [
  { product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] },
  { product: 'HCI', version: '6.11.3', paths: ['官方/20-性能', '官方/21-稳定性'] },
]

// ---------------- 监控接入 ----------------

export interface MonitorSourceField {
  key: 'prometheus_url' | 'console_url'
  id: string
  environment: string
  example: string
  label: string
}

export const MONITOR_FIELDS: MonitorSourceField[] = [
  {
    key: 'prometheus_url',
    id: 'settings-monitor-prometheus',
    environment: 'OPS_PROMETHEUS_URL',
    example: 'http://prometheus.example.test:9090',
    label: '数据源地址（Prometheus）',
  },
  {
    key: 'console_url',
    id: 'settings-monitor-console',
    environment: 'OPS_ACG_CONSOLE_URL',
    example: 'http://monitor.example.test:8081',
    label: '监控平台地址（ACG console）',
  },
]

export const MONITOR_SOURCE_LABELS: Record<string, string> = {
  saved: '已保存',
  environment: '服务端环境变量',
  file: '服务端配置文件',
  default: '服务端默认',
  unset: '未配置',
}

export const SYNC_PRODUCTS = ['acg', 'hci', 'hosted_cloud']

export const PRODUCT_LABELS: Record<string, string> = { acg: 'ACG', hci: 'HCI&SCP', hosted_cloud: '托管云' }

/** 历史产品编码归一（HCI 与 SCP 合并前的 scp/hci_sec/ske 等）。 */
export function normalizeProductCode(code: string): string {
  const value = code.trim().toLowerCase()
  return ['hci', 'hci_sec', 'scp', 'ske', 'ske_business'].includes(value) ? 'hci' : value
}

export interface MonitorSyncSummary {
  at?: string | null
  actor?: string | null
  environments?: number
  nodes?: number
  remote_clusters?: number
}

export function formatMonitorSourceText(source: string, field: MonitorSourceField, effective: string): string {
  const label = source === 'environment' ? `服务端环境变量 ${field.environment}` : MONITOR_SOURCE_LABELS[source] || MONITOR_SOURCE_LABELS.unset
  return source !== 'saved' && effective ? `当前使用${label}：${effective}` : label
}

export function formatMonitorSyncInfo(last: MonitorSyncSummary | null | undefined): string {
  if (!last || !last.at) return '尚未同步过采集目标。'
  const when = new Date(last.at).toLocaleString('zh-CN', { hour12: false })
  const actor = last.actor === 'scheduler' ? '自动' : last.actor ? '手动' : ''
  return `上次同步：${when}${actor ? `（${actor}）` : ''} · 环境 ${last.environments || 0} 个 · 节点 ${last.nodes || 0} 个 · 监控平台集群 ${last.remote_clusters || 0} 个`
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

// ---------------- 定时任务 ----------------

export type ScheduleMode = 'daily' | 'weekly' | 'interval'
export type IntervalUnit = 'minutes' | 'hours'

export interface SyncRule {
  product: string
  version: string
  paths: string[]
}

export interface ScheduleTaskConfig {
  enabled?: boolean
  cron?: string
  description?: string
  days?: number
  sync_rules?: SyncRule[]
}

export type ScheduleConfig = Record<string, ScheduleTaskConfig>

export interface ScheduleTaskForm {
  name: string
  enabled: boolean
  type: ScheduleMode
  time: string
  weeklyTime: string
  weekDays: number[]
  intervalValue: number
  intervalUnit: IntervalUnit
  days: number
  cron: string
  description: string
  syncRules: SyncRule[]
}

export interface ParsedCron {
  type: ScheduleMode
  time: string
  weeklyTime: string
  weekDays: number[]
  intervalValue: number
  intervalUnit: IntervalUnit
}

export function parseCron(cron: string): ParsedCron {
  const base: ParsedCron = {
    type: 'daily',
    time: '02:00',
    weeklyTime: '02:00',
    weekDays: [],
    intervalValue: 6,
    intervalUnit: 'hours',
  }
  const parts = String(cron || '').split(' ')
  if (parts.length < 5) return base
  const minute = parts[0]
  const hour = parts[1]
  const dayOfWeek = parts[4]
  const timeStr = `${(hour || '2').padStart(2, '0')}:${(minute || '0').padStart(2, '0')}`
  if (minute.startsWith('*/')) {
    return { ...base, type: 'interval', intervalValue: parseInt(minute.slice(2), 10) || 1, intervalUnit: 'minutes' }
  }
  if (hour.startsWith('*/')) {
    return { ...base, type: 'interval', intervalValue: parseInt(hour.slice(2), 10) || 1, intervalUnit: 'hours' }
  }
  if (dayOfWeek !== '*') {
    const weekDays = dayOfWeek.split(',').map((x) => parseInt(x, 10)).filter((n) => !Number.isNaN(n))
    return { ...base, type: 'weekly', weeklyTime: timeStr, weekDays }
  }
  return { ...base, type: 'daily', time: timeStr }
}

export function createScheduleTaskForm(name: string, config: ScheduleTaskConfig | undefined): ScheduleTaskForm {
  const cfg = config || {}
  const parsed = parseCron(cfg.cron || '0 0 * * *')
  return {
    name,
    enabled: cfg.enabled ?? true,
    type: parsed.type,
    time: parsed.time,
    weeklyTime: parsed.weeklyTime,
    weekDays: parsed.weekDays,
    intervalValue: parsed.intervalValue,
    intervalUnit: parsed.intervalUnit,
    days: cfg.days || 7,
    cron: cfg.cron || '0 0 * * *',
    description: cfg.description || '',
    syncRules: Array.isArray(cfg.sync_rules) ? cfg.sync_rules.map(cloneRule) : [],
  }
}

function cloneRule(rule: SyncRule): SyncRule {
  return {
    product: rule.product || '',
    version: rule.version || '',
    paths: Array.isArray(rule.paths) ? rule.paths.slice() : [],
  }
}

export function createScheduleForms(config: ScheduleConfig | null | undefined): ScheduleTaskForm[] {
  const cfg = config || {}
  return TASK_KEYS.map((name) => createScheduleTaskForm(name, cfg[name]))
}

export function buildScheduleCron(form: ScheduleTaskForm): string {
  if (form.type === 'daily') {
    const [hour, minute] = (form.time || '02:00').split(':')
    return `${minute || '0'} ${hour || '2'} * * *`
  }
  if (form.type === 'weekly') {
    const [hour, minute] = (form.weeklyTime || '02:00').split(':')
    const dow = form.weekDays.join(',') || '1'
    return `${minute || '0'} ${hour || '2'} * * ${dow}`
  }
  const value = parseInt(String(form.intervalValue), 10) || 1
  return form.intervalUnit === 'minutes' ? `*/${value} * * * *` : `0 */${value} * * *`
}

export function buildScheduleDesc(form: ScheduleTaskForm): string {
  if (form.type === 'daily') {
    const [hour, minute] = (form.time || '02:00').split(':')
    return `每天 ${hour || '2'}:${minute || '0'} 执行`
  }
  if (form.type === 'weekly') {
    const [hour, minute] = (form.weeklyTime || '02:00').split(':')
    const dayNames = form.weekDays
      .map((i) => WEEK_DAY_NAMES[i])
      .filter((name): name is string => Boolean(name))
    return `每${dayNames.join('、') || '周一'} ${hour || '2'}:${minute || '0'} 执行`
  }
  const value = parseInt(String(form.intervalValue), 10) || 1
  return form.intervalUnit === 'minutes' ? `每 ${value} 分钟执行` : `每 ${value} 小时执行`
}

export function validateSyncRuleDraft(rule: { product?: string; version: string; paths: string }): SyncRule | null {
  if (!rule.version) return null
  const paths = rule.paths
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean)
  return { product: rule.product || 'HCI', version: rule.version, paths }
}

export const SYNC_RULE_PRODUCT_NAMES: Record<string, string> = { HCI: 'HCI', SCP: 'SCP', ACG: 'ACG' }

// ---------------- 凭据 ----------------

export function maskSecret(secret: string): string {
  const s = String(secret || '')
  if (s.length > 4) return '•'.repeat(Math.min(s.length - 4, 32)) + s.slice(-4)
  return '•'.repeat(s.length)
}

export function tokenRowKey(r: CredentialRow): string {
  return `${r.provider || 'gitlab'}@${r.owner_id || ''}@${r.host}@${r.label || 'default'}`
}

export function isPlainHttpHost(host: string | undefined): boolean {
  return /^http:\/\//i.test(String(host || '').trim())
}

export interface VerifyIdentity {
  name?: string
  username?: string
  email?: string
  provider?: string
}

export interface VerifyDisplayInfo {
  kind: 'ok' | 'note' | 'error'
  label?: string
  note?: string
  error?: string
  message?: string
  name?: string
  who: VerifyIdentity | null
}

export interface CredentialVerifyResult {
  ok?: boolean
  message?: string
  error?: string
  code?: string
  can_write?: boolean | null
  identity?: VerifyIdentity | null
}

export function verifyDisplay(result: CredentialVerifyResult): VerifyDisplayInfo {
  const id = result.identity || null
  const who = id && (id.name || id.username)
    ? { username: id.username, name: id.name, email: id.email, provider: id.provider }
    : null
  if (!result.ok) {
    const msg = result.message || '验证失败'
    return { kind: 'error', error: msg, message: msg, who }
  }
  const code = result.code
  const cw = result.can_write
  if (code === 'IDENTITY_ONLY' || code === 'PUBLIC') {
    let note = code === 'PUBLIC' ? '仓库允许匿名读取，故未额外证明读权限' : '主机未返回可读仓库，未验证 clone 权限'
    if (cw === null && code === 'IDENTITY_ONLY') note += '；写权限要填仓库地址（备注写 repo:<仓库地址>）才能实测'
    return {
      kind: 'note',
      label: code === 'PUBLIC' ? '可连通，仓库公开' : '凭据有效',
      note,
      message: result.message,
      who,
    }
  }
  return { kind: 'ok', label: '凭据可用', message: result.message, who }
}

export function identityText(who: VerifyIdentity | null): string {
  if (!who) return ''
  if (who.name && who.username) return `${who.name}（${who.username}）`
  return who.name || who.username || ''
}

export interface ScopeView {
  text: string
  tone: 'green' | 'muted' | 'yellow' | 'red'
  title?: string
}

export function credentialScopeView(row: CredentialRow): ScopeView {
  if (row.scope === 'write') return { text: '可写', tone: 'green' }
  if (row.scope === 'read') return { text: '只读', tone: 'muted' }
  if (row.write_check === 'not_applicable') {
    return { text: '不涉及', tone: 'muted', title: '该主机只用只读接口校验，不涉及写权限' }
  }
  if (row.write_check === 'repo_permissions') {
    return {
      text: row.checked_at ? '未测（仓库未返回权限）' : '待验证',
      tone: 'muted',
      title: '写权限取自经验库仓库接口返回的 permissions.push（只读检查）',
    }
  }
  return {
    text: row.checked_at ? '未测（缺仓库）' : '待验证',
    tone: 'muted',
    title: '写权限需按具体仓库实测，备注里写 repo:<仓库地址> 即可',
  }
}

export interface ServiceView {
  text: string
  tags: { text: string; tone: string }[]
}

export function credentialServiceView(row: CredentialRow): ServiceView {
  const tags: { text: string; tone: string }[] = [{ text: row.provider || 'gitlab', tone: 'var(--c)' }]
  tags.push(row.mine ? { text: '个人', tone: 'var(--t2)' } : { text: '共享', tone: 'var(--y)' })
  if (row.is_default) tags.push({ text: '默认', tone: 'var(--g)' })
  if (isPlainHttpHost(row.host)) tags.push({ text: '明文传输', tone: 'var(--y)' })
  if (row.enabled === false) tags.push({ text: '已停用', tone: 'var(--r)' })
  return { text: tags.map((t) => t.text).join(' · '), tags }
}

export function credentialOptionKey(row: { provider?: string; host?: string; label?: string }): string {
  return `${row.provider || 'gitlab'}|${row.host || ''}|${row.label || ''}`
}

export function validateCredentialHost(provider: string, host: string): string | null {
  if (provider === 'gitlab' && !host) return '请输入地址'
  if (host && !isHttpUrl(host)) return `地址要带协议前缀，例如 https://${host.replace(/^\/+/, '')}`
  return null
}

export interface CredentialPayload {
  provider: string
  host: string
  secret: string
  label: string
  scope: string
  secret_type: string
  is_default: boolean
  shared: boolean
}

export function buildCredentialPayload(input: {
  provider?: string
  host?: string
  secret: string
  label?: string
  scope?: string
  secretType?: string
  isDefault?: boolean
  shared?: boolean
}): CredentialPayload {
  return {
    provider: input.provider || 'gitlab',
    host: input.host || '',
    secret: input.secret,
    label: input.label || 'default',
    scope: input.scope || 'read',
    secret_type: input.secretType || 'token',
    is_default: !!input.isDefault,
    shared: !!input.shared,
  }
}

// ---------------- 工作区 / 环境变量 ----------------

export interface PlatformFieldOption {
  value: string
  label: string
}

export const PLATFORM_FIELDS: PlatformFieldOption[] = [
  { value: 'employee_name', label: '姓名' },
  { value: 'employee_id', label: '工号' },
  { value: 'employee_email', label: '邮箱' },
  { value: 'employee_group', label: '所属组' },
]

export interface EnvTypeInfo {
  value: string
  label: string
  title: string
  target?: string
}

export const ENV_INJECT_TYPES: EnvTypeInfo[] = [
  {
    value: 'codex_env',
    label: 'codex 环境变量',
    title: '写进 codex 的 [shell_environment_policy.set]，codex 拉起技能子进程时施加。需重启 codex（不影响 daemon）。',
    target: '~/.codex/config.toml 的 [shell_environment_policy.set]',
  },
  {
    value: 'file',
    label: '凭据文件',
    title: '写成一个文件（权限 600），技能按约定路径读取。写文件即生效，不用重启。需要指定路径。',
  },
  {
    value: 'git_config',
    label: 'git 凭据',
    title: '写 ~/.git-credentials 并确保 credential.helper=store，执行机上的 git clone/push 自动带凭据。不用重启。',
    target: '~/.git-credentials',
  },
  {
    value: 'system_env',
    label: '系统环境变量',
    title: '写 /etc/profile.d，对新的登录 shell 生效。⚠ codex 继承的是 daemon 环境，必须重启 daemon 才生效，会中断该机器所有会话。',
    target: '/etc/profile.d/dfx-ops-console-env.sh',
  },
]

export interface EnvSourceOption {
  value: string
  label: string
  title: string
}

export const ENV_SOURCES: EnvSourceOption[] = [
  { value: 'credential', label: '凭据', title: '使用者各自选一条凭据，平台从凭据库取 secret 写进去' },
  { value: 'platform', label: '平台提供', title: '由平台按 aTrust 登录态直接给值，无需配置凭据' },
]

export interface EnvRequirement {
  env_var: string
  description: string
  type: string
  source?: string
  platform?: string
  path?: string
}

export function envTypeInfo(type: string, types?: Record<string, { label?: string; target?: string }> | null): EnvTypeInfo {
  const known = ENV_INJECT_TYPES.find((x) => x.value === type)
  const remote = types && types[type]
  return {
    value: type,
    label: remote?.label || known?.label || type,
    title: known?.title || '',
    target: remote?.target || known?.target,
  }
}

export function envTypeLabel(type: string | undefined, types?: Record<string, { label?: string }> | null): string {
  const t = type || 'codex_env'
  return envTypeInfo(t, types).label
}

export function envTypeTarget(type: string | undefined, req: EnvRequirement, types?: Record<string, { target?: string }> | null): string {
  const t = type || 'codex_env'
  if (t === 'file') return req.path || '模板指定的路径'
  return envTypeInfo(t, types).target || '—'
}

export function envTypeDangerous(type: string | undefined): boolean {
  return (type || 'codex_env') === 'system_env'
}

export function envTypeTitle(type: string | undefined): string {
  return envTypeInfo(type || 'codex_env').title
}

export function platformFieldLabel(value: string | undefined): string {
  return PLATFORM_FIELDS.find((f) => f.value === value)?.label || value || '?'
}

export const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export function normalizeEnvRows(rows: EnvRequirement[]): EnvRequirement[] {
  return rows
    .map((r) => {
      const out: EnvRequirement = {
        env_var: (r.env_var || '').trim(),
        description: (r.description || '').trim(),
        type: r.type || 'codex_env',
      }
      if (r.source === 'platform') {
        out.source = 'platform'
        out.platform = (r.platform || '').trim()
      }
      if (out.type === 'file') out.path = (r.path || '').trim()
      return out
    })
    .filter((v) => v.env_var || v.description)
}

export function invalidEnvVar(rows: EnvRequirement[]): EnvRequirement | undefined {
  return rows.find((m) => !ENV_VAR_NAME_RE.test(m.env_var))
}

export function buildEnvBindings(
  required: EnvRequirement[],
  selected: Record<string, string>,
): { bindings: { env_var: string; provider: string; host: string; label: string }[]; incomplete: string[]; total: number } {
  const bindings: { env_var: string; provider: string; host: string; label: string }[] = []
  const incomplete: string[] = []
  let total = 0
  for (const req of required) {
    if (req.source === 'platform') continue
    total += 1
    const key = selected[req.env_var] || ''
    if (!key) {
      incomplete.push(req.env_var)
      continue
    }
    const [provider, host, label] = key.split('|')
    bindings.push({ env_var: req.env_var, provider: provider || 'gitlab', host: host || '', label: label || '' })
  }
  return { bindings, incomplete, total }
}

export function countBoundEnv(required: EnvRequirement[], bindings: { env_var?: string; host?: string }[]): number {
  return required.filter((req) => req.source === 'platform'
    || bindings.some((b) => b && b.env_var === req.env_var && b.host)).length
}

export function credentialHostsFromRequirements(required: EnvRequirement[]): string[] {
  const hosts = new Set<string>()
  for (const r of required) {
    if (r.source === 'platform') continue
    const m = (r.description || '').match(/https?:\/\/[\w.-]+/)
    if (m) hosts.add(m[0])
  }
  return Array.from(hosts)
}

export interface InjectEntry {
  env_var: string
  ok?: boolean
  literal?: boolean
  state?: string
  code?: string
  message?: string
  value?: string
  shared?: boolean
}

export interface KnowledgeInjectStatus {
  code?: string
  message?: string
  injected?: boolean
  present?: string[]
  entries?: InjectEntry[]
  types?: Record<string, { label?: string; target?: string }>
}

export interface KnowledgeCellView {
  text: string
  tone: string
  title: string
}

export function knowledgeStateView(e: InjectEntry | undefined): KnowledgeCellView {
  if (!e) return { text: '—', tone: 'var(--t3)', title: '' }
  const state = e.state || (e.ok ? 'live' : 'absent')
  let label = '待注入'
  let tone = 'var(--y)'
  let tip = e.message || e.code || ''
  if (e.code === 'NO_BINDING') {
    label = '未选凭据'
    tone = 'var(--y)'
  } else if (e.code === 'NO_CREDENTIAL') {
    label = '凭据不可用'
    tone = 'var(--r)'
  } else if (state === 'live') {
    label = '✓ 已注入'
    tone = 'var(--g)'
    if (e.shared) tip = '用的是平台共享凭据'
  } else if (state === 'written_not_live') {
    label = '⚠ 已写入未生效'
    tone = 'var(--y)'
  } else if (
    state === 'written_but_broken'
    || state === 'written_but_stale'
    || e.code === 'GIT_HELPER_CONFLICT'
    || e.code === 'FOREIGN_FILE'
    || e.code === 'FOREIGN_TABLE'
    || e.code === 'CONTENT_MISMATCH'
    || e.code === 'BAD_PERM'
    || e.code === 'WRITE_FAILED'
    || e.code === 'VERIFY_FAILED'
  ) {
    label = '✗ 注入失败'
    tone = 'var(--r)'
  } else if (e.literal) {
    tip = tip || '平台已算出值（取自你的 aTrust 登录态），尚未写入执行机；点「重新注入」即可'
  }
  return { text: label, tone, title: tip }
}

export function knowledgeVerdictView(k: KnowledgeInjectStatus): KnowledgeCellView {
  const list = k.entries || []
  if (!list.length) return { text: '— 未声明变量', tone: 'var(--t3)', title: k.message || '' }
  const needBind = list.filter((e) => !e.literal)
  const unbound = needBind.filter((e) => !e.ok)
  let view: KnowledgeCellView
  if (unbound.length) {
    view = { text: `待绑定（${unbound.length}/${needBind.length} 个还没备好凭据）`, tone: 'var(--y)', title: '' }
  } else if (k.injected) {
    const missing = list.filter((e) => !e.literal && !(k.present || []).includes(e.env_var))
    view = missing.length
      ? { text: `⚠ 部分注入（${missing.length} 个未进配置）`, tone: 'var(--y)', title: '' }
      : { text: '✅ 已注入', tone: 'var(--g)', title: '' }
  } else {
    const liveCount = list.filter((e) => e.state === 'live').length
    view = liveCount
      ? { text: `⚠ 部分生效（${liveCount}/${list.length} 已写入执行机）`, tone: 'var(--y)', title: '' }
      : { text: '✗ 未注入', tone: 'var(--r)', title: '' }
  }
  view.title = k.message || ''
  return view
}

export function knowledgeSourceView(e: InjectEntry | undefined): KnowledgeCellView {
  if (!e) return { text: '平台提供（无值）', tone: 'var(--y)', title: '' }
  if (e.value) return { text: e.value, tone: 'var(--g)', title: '平台按 aTrust 登录态直接提供' }
  if (e.code === 'EMPTY_LITERAL') return { text: '平台取不到值', tone: 'var(--r)', title: '' }
  return { text: '平台提供（无值）', tone: 'var(--y)', title: '' }
}

// ---------------- 工作区条目 / 场景 ----------------

export function workspaceItemList(w: WorkspaceAgent): WorkspaceSkillItem[] {
  if (Array.isArray(w.items) && w.items.length) return w.items
  return (w.skills || []).map((slug) => ({ slug, type: 'skill', tags: [] }))
}

export function normalizeScopeTags(tags: unknown): string[] {
  return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim())) : []
}

export function workspaceAllTags(w: WorkspaceAgent): string[] {
  const out: string[] = []
  for (const it of workspaceItemList(w)) {
    const tags = Array.isArray(it.tags) ? it.tags : []
    for (const tag of tags) {
      if (typeof tag === 'string' && tag.trim() && !out.includes(tag)) out.push(tag)
    }
  }
  return out
}

export function workspaceScopeChips(w: WorkspaceAgent, selected: string[]): string[] {
  const base = workspaceAllTags(w)
  const out = base.slice()
  for (const t of selected) {
    if (!out.includes(t)) out.push(t)
  }
  return out
}

export function scopeQuery(tags: string[]): string {
  return tags.length ? `tags=${encodeURIComponent(tags.join(','))}` : ''
}

export function unknownProductTags(tags: string[], known: string[]): string[] {
  if (!known.length) return []
  const set = new Set(known.map((k) => k.toLowerCase()))
  return tags.filter((t) => !set.has(String(t).toLowerCase()))
}

export function splitTagsText(value: string): string[] {
  return value.split(/[,，]/).map((x) => x.trim()).filter(Boolean)
}

export function itemKindLabel(type: string | undefined): string {
  return type === 'plugin' ? '插件' : '技能'
}

export function isWorkspaceOwner(w: WorkspaceAgent, me: string | null): boolean {
  return Boolean(me) && (String(w.owner_id || '') === String(me) || String(w.created_by || '') === String(me))
}

// ---------------- 调试模式 / 自动更新 ----------------

export const WA_DEBUG_UI_KEY = 'wa_debug_ui'

export interface DebugUiState {
  open: boolean
  branch: string
}

export function readDebugUi(storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): DebugUiState {
  if (!storage) return { open: false, branch: '' }
  try {
    const o = JSON.parse(storage.getItem(WA_DEBUG_UI_KEY) || 'null') as { open?: boolean; branch?: string } | null
    return {
      open: !!(o && o.open),
      branch: o && typeof o.branch === 'string' ? o.branch : '',
    }
  } catch (err) {
    return { open: false, branch: '' }
  }
}

export function writeDebugUi(patch: Partial<DebugUiState>, storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): DebugUiState {
  const next = { ...readDebugUi(storage), ...patch }
  if (storage) {
    try {
      storage.setItem(WA_DEBUG_UI_KEY, JSON.stringify(next))
    } catch (err) {
      // 本地存储不可用（隐私模式 / 配额满）时忽略
    }
  }
  return next
}

export function autoStatusInfo(status: string | undefined): { text: string; tone: string } {
  const map: Record<string, [string, string]> = {
    ok: ['成功', 'var(--g)'],
    failed: ['失败', 'var(--r)'],
    running: ['进行中', 'var(--c)'],
    skipped_debug: ['跳过（调试中）', 'var(--y)'],
    skipped_debug_unknown: ['跳过（无法确认调试状态）', 'var(--y)'],
    skipped_no_credential: ['跳过（无 SSH 凭据）', 'var(--y)'],
  }
  const hit = status ? map[status] : undefined
  return hit ? { text: hit[0], tone: hit[1] } : { text: status || '还没跑过', tone: 'var(--t3)' }
}

export function repairStepLabel(step: string): string {
  const map: Record<string, string> = {
    upgrade: '升级 cs-cloud',
    config_agent: '纠正默认 agent',
    restart_agent: '重启 codex',
    restart_daemon: '重启 daemon',
  }
  return map[step] || step
}

export function autoUpdateSummary(rt: WorkspaceAgent['my_runtime']): { enabled: boolean; paused: boolean; interval: number; label: string } {
  if (!rt) return { enabled: false, paused: false, interval: 12, label: '关' }
  const enabled = !!rt.auto_update_enabled
  const interval = rt.auto_update_interval_hours ? Number(rt.auto_update_interval_hours) : 12
  const paused = enabled && rt.auto_update_last_status === 'skipped_debug'
  return { enabled, paused, interval, label: !enabled ? '关' : (paused ? '暂停（调试中）' : `开 · ${interval}h`) }
}

// ---------------- CSC 安装会话 ----------------

export interface CscSetupStep {
  id?: string
  title?: string
  detail?: string
  state?: string
}

export interface CscSetupSession {
  id: string | number
  host?: string
  done?: boolean
  error?: string | null
  login_state?: string
  login_url?: string
  login_log?: string
  manual_action?: string
  models?: string[]
  current_model?: string
  steps?: CscSetupStep[]
}

export function cscSetupWaitingLogin(s: CscSetupSession | null | undefined): boolean {
  if (!s) return false
  return s.login_state === 'pending' && !s.done
}

export function hasWaitingStep(s: CscSetupSession, state: string): boolean {
  return (s.steps || []).some((x) => x.state === state)
}

export function cscStepIcon(state: string | undefined): string {
  return ({
    pending: '⚪',
    running: '⏳',
    waiting_login: '👉',
    waiting_model: '👉',
    ok: '✅',
    skipped: '⏭',
    failed: '❌',
  } as Record<string, string>)[state || ''] || '⚪'
}

export function cscStepTone(state: string | undefined): string {
  if (state === 'failed') return 'var(--r)'
  if (state === 'ok') return 'var(--g)'
  if (state === 'waiting_login' || state === 'waiting_model') return 'var(--y)'
  return 'var(--t3)'
}

export function cscModelOptionText(m: string, current: string | undefined): string {
  return m === current ? `${m}（当前）` : m
}

export function cscSetupStatusText(s: CscSetupSession): string {
  if (hasWaitingStep(s, 'waiting_model')) return '待选择模型'
  return s.done ? '已结束' : '进行中'
}

export interface CscCheckItem {
  ok?: boolean
  label?: string
  version?: string
  latest_version?: string
  up_to_date?: boolean
  consistent?: boolean
  elapsed_ms?: number
  path?: string
  detail?: string
  candidates?: { version?: string; path: string }[]
}

export interface CscChecksResponse {
  checks?: Record<string, CscCheckItem>
}

export function cscCheckTag(path: string): string {
  if (path.indexOf('/.codex/packages/') >= 0) return 'daemon 实际运行'
  if (path === '/usr/local/bin/codex') return '软链'
  if (path.indexOf('/.costrict/bin/') >= 0) return '平台升级写入'
  return '其他落点'
}

export function cscCheckMark(key: string, item: CscCheckItem | undefined): { mark: string; color: string } {
  const c = item || {}
  const warn = key === 'codex' && !!c.ok && c.consistent === false
  if (!c.ok) return { mark: '✗', color: 'var(--r)' }
  if (warn) return { mark: '⚠', color: 'var(--y)' }
  return { mark: '✓', color: 'var(--g)' }
}

export function friendlyCscError(errMsg: string): string {
  if (errMsg.includes('authentication')) return 'SSH 认证失败，请检查密码'
  if (errMsg.includes('ENOTFOUND') || errMsg.includes('ECONNREFUSED')) return '无法连接目标 IP，请检查云端 IP 地址'
  if (errMsg.includes('timed out') || errMsg.includes('ETIMEDOUT')) return '连接超时，请检查 IP 是否可达'
  return errMsg
}

// ---------------- 设置页 tab 路由 ----------------

export type SettingsTab = 'schedule' | 'gitlab' | 'crh' | 'monitor' | 'ai'

export const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: 'schedule', label: '定时任务' },
  { id: 'gitlab', label: 'GitLab Token' },
  { id: 'crh', label: 'CRH Token' },
  { id: 'monitor', label: '监控接入' },
  { id: 'ai', label: 'AI配置' },
]

export function isSettingsTab(value: string | null | undefined): value is SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === value)
}

export function settingsTabHash(tab: SettingsTab): string {
  return `#settings?tab=${encodeURIComponent(tab)}`
}

export function settingsOpenTabUrl(origin: string, pathname: string, tab: string): string {
  return `${origin}${pathname}#settings?tab=${encodeURIComponent(tab)}`
}

export function readTabFromHash(hash: string): string {
  const idx = String(hash || '').indexOf('?')
  if (idx < 0) return ''
  return new URLSearchParams(hash.slice(idx + 1)).get('tab') || ''
}

export function workspaceEnvRequirement(raw: unknown): EnvRequirement | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<EnvRequirement>
  return {
    env_var: String(r.env_var || ''),
    description: String(r.description || ''),
    type: String(r.type || 'codex_env'),
    source: r.source === 'platform' ? 'platform' : undefined,
    platform: r.platform ? String(r.platform) : undefined,
    path: r.path ? String(r.path) : undefined,
  }
}

export function normalisedRequirement(req: EnvVarRequirement | EnvRequirement): EnvRequirement {
  if (typeof req === 'string') return { env_var: req, description: '', type: 'codex_env' }
  return {
    env_var: req.env_var || '',
    description: req.description || '',
    type: req.type || 'codex_env',
    source: req.source === 'platform' ? 'platform' : undefined,
    platform: req.platform || undefined,
    path: req.path || undefined,
  }
}

export function settingsTabFromPage(params: Record<string, string> | undefined | null): SettingsTab | null {
  const raw = params && typeof params.tab === 'string' ? params.tab : ''
  return isSettingsTab(raw) ? raw : null
}

export function settingsTabFromHash(hash: string): SettingsTab | null {
  const raw = readTabFromHash(hash)
  return isSettingsTab(raw) ? raw : null
}

export function emptySyncRule(): SyncRule {
  return { product: 'HCI', version: '', paths: [] }
}

export function rulePathsText(rule: SyncRule): string {
  const joined = (rule.paths || []).join(', ')
  return joined || '(无目录)'
}
