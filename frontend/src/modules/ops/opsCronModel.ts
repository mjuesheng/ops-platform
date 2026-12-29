/**
 * 环境巡检「定时配置」弹窗纯逻辑（移植自 Web_UI/pages/ops.js:2010–2228）。
 *
 * 职责：cron 表达式与表单 UI 状态互转、cron 文案描述、预览文案、更新载荷构造、标题映射。
 * 口径：
 * - 5 段式 cron 按「分 时 日 月 周」解析；6 段式（含秒）丢弃秒段，取第 2~6 段；
 * - 周字段 0=周日 … 6=周六，多日逗号分隔，星号表示每天；
 * - 周期执行：分钟档分字段为「星号斜杠 n」，小时档时字段为「星号斜杠 n」且分字段为 0；
 * - 表单状态里 time 同时服务「每天定时」与「每周定时」的时间输入（切换类型保留已选时间）。
 */
export type CronField =
  | 'stability_cron'
  | 'reliability_cron'
  | 'csc_stability_cron'
  | 'csc_reliability_cron'
  | 'csc_codex_stability_cron'
  | 'csc_codex_reliability_cron';

export type CronUIType = 'daily' | 'weekly' | 'interval';

export type CronIntervalUnit = 'minutes' | 'hours';

export interface CronUIState {
  type: CronUIType;
  time: string;
  weeklyDays: number[];
  intervalVal: number;
  intervalUnit: CronIntervalUnit;
}

export interface CronOpenPayload {
  envId: string;
  displayIp: string;
  testType: string;
  cronKey: CronField;
  defaultCron: string;
  cronExpr: string | null;
}

export interface CronPreviewInput {
  ui: CronUIState;
  defaultCron: string;
  isReset: boolean;
}

export interface CronPreviewResult {
  text: string;
  isReset: boolean;
}

export interface CronUpdate {
  env_key?: string;
  env_ip?: string;
  [key: string]: string | null | undefined;
}

/** 周日在前（0=周日），与旧源码 TC_WEEK_DAY_NAMES 一致。 */
export const TC_WEEK_DAY_NAMES: readonly string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const CRON_FIELD_OF: Record<string, CronField> = {
  stab: 'stability_cron',
  reli: 'reliability_cron',
  'csc-stab': 'csc_stability_cron',
  'csc-reli': 'csc_reliability_cron',
  'csc-codex-stab': 'csc_codex_stability_cron',
  'csc-codex-reli': 'csc_codex_reliability_cron',
};

const CRON_TITLE_MAP: Record<string, string> = {
  stab: '稳定性巡检 定时配置',
  reli: '可靠性巡检 定时配置',
  'csc-stab': 'CSC稳定性巡检 定时配置',
  'csc-reli': 'CSC可靠性巡检 定时配置',
};

function defaultCronUI(): CronUIState {
  return { type: 'daily', time: '03:00', weeklyDays: [], intervalVal: 6, intervalUnit: 'minutes' };
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 拆出 5 段 cron 的分/时/周字段；不足 5 段返回 null，6 段及以上丢弃秒段。 */
function splitCron(cronExpr: string): { min: string; hour: string; dow: string } | null {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length < 5) return null;
  const cron5 = parts.length > 5 ? parts.slice(1, 6) : parts.slice(0, 5);
  const [min, hour, , , dow] = cron5;
  return { min, hour, dow };
}

function formatTime(hour: string, min: string): string {
  return `${pad2(parseInt(hour, 10) || 0)}:${pad2(parseInt(min, 10) || 0)}`;
}

/** cron 表达式 → 表单 UI 状态；空值/不足 5 段回落默认「每天 03:00」。 */
export function parseTcCronToUI(cronExpr: string | null | undefined): CronUIState {
  const base = defaultCronUI();
  if (!cronExpr) return base;
  const fields = splitCron(cronExpr);
  if (!fields) return base;
  const { min, hour, dow } = fields;
  if (min.startsWith('*/')) {
    return {
      ...base,
      type: 'interval',
      intervalVal: parseInt(min.substring(2), 10) || 1,
      intervalUnit: 'minutes',
    };
  }
  if (hour.startsWith('*/')) {
    return {
      ...base,
      type: 'interval',
      intervalVal: parseInt(hour.substring(2), 10) || 1,
      intervalUnit: 'hours',
    };
  }
  const time = formatTime(hour, min);
  if (dow && dow !== '*') {
    const weeklyDays = dow
      .split(',')
      .map((day) => parseInt(day.trim(), 10))
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
    return { ...base, type: 'weekly', time, weeklyDays };
  }
  return { ...base, type: 'daily', time };
}

/** 表单 UI 状态 → cron 表达式（每天/每周缺省时间 03:00，未选周几时周字段为星号）。 */
export function generateTcCronFromUI(ui: CronUIState): string {
  if (ui.type === 'interval') {
    const val = parseInt(String(ui.intervalVal), 10) || 1;
    return ui.intervalUnit === 'hours' ? `0 */${val} * * *` : `*/${val} * * * *`;
  }
  const time = ui.time || '03:00';
  const [hour, min] = time.split(':');
  if (ui.type === 'weekly') {
    const days = [...ui.weeklyDays].sort((a, b) => a - b);
    const dow = days.length > 0 ? days.join(',') : '*';
    return `${min} ${hour} * * ${dow}`;
  }
  return `${min} ${hour} * * *`;
}

/** 恢复默认时的预览文案。 */
export function resetTcCronToGlobal(defaultCron: string): string {
  return `使用默认: ${defaultCron} -> ${cronToDesc(defaultCron)}`;
}

/**
 * 计算预览文案与「恢复默认」标记：
 * - 处于恢复默认态且来自重置动作时，保持默认文案与标记；
 * - 其它情况（含用户改动表单后）退出恢复默认态，按当前表单生成 cron 文案。
 */
export function updateTcCronPreview(state: CronPreviewInput, fromReset = false): CronPreviewResult {
  if (fromReset && state.isReset) {
    return { text: resetTcCronToGlobal(state.defaultCron), isReset: true };
  }
  const cron = generateTcCronFromUI(state.ui);
  return { text: `cron: ${cron} -> ${cronToDesc(cron)}`, isReset: false };
}

/** cron 表达式 → 中文描述（空值「未启动」，不足 5 段原样返回）。 */
export function cronToDesc(cronExpr: string | null | undefined): string {
  if (!cronExpr) return '未启动';
  const fields = splitCron(cronExpr);
  if (!fields) return cronExpr;
  const { min, hour, dow } = fields;
  const time = formatTime(hour, min);
  if (min.startsWith('*/')) return `每 ${min.substring(2)} 分钟执行`;
  if (hour.startsWith('*/')) return `每 ${hour.substring(2)} 小时整点执行`;
  if (dow !== '*') {
    const days = dow
      .split(',')
      .map((day) => TC_WEEK_DAY_NAMES[parseInt(day, 10)] || day)
      .join('、');
    return `每周 ${days} ${time} 执行`;
  }
  return `每天 ${time} 执行`;
}

/** 巡检类型 → cron 字段名（旧源码 openTestclawEnvCronModal 映射与兜底）。 */
export function cronFieldOf(testType: string): CronField {
  return CRON_FIELD_OF[testType] ?? 'reliability_cron';
}

/** 巡检类型 → 弹窗标题（旧源码 titleMap，无专门标题回落「定时配置」）。 */
export function cronModalTitle(testType: string): string {
  return CRON_TITLE_MAP[testType] || '定时配置';
}

/** 构造 PATCH /api/testclaw/env-crons 的单条更新：集群/单节点用 env_key，IP 用 env_ip。 */
export function buildCronUpdate(envId: string, cronKey: CronField, cron: string | null): CronUpdate {
  const isEnvKey = envId.startsWith('cluster-') || envId.startsWith('single-');
  return isEnvKey ? { env_key: envId, [cronKey]: cron } : { env_ip: envId, [cronKey]: cron };
}
