/**
 * 监控中心域接口（/api/platform-monitor）。
 *
 * 看板接口只按 HTTP 状态判错，错误文案取 error || 默认文案（看板为「监控查询失败」，
 * 接入清单为「读取接入清单失败」，接入弹窗为「监控平台请求失败」），与迁移前一致。
 */
import { apiJson, fieldText } from './client';
import type {
  AlertHistoryItem,
  AlertRuleUpdate,
  AlertRulesResponse,
  HostDashboard,
  MonitorAlert,
  Overview,
} from '../modules/monitoring/types';

export const MONITOR_API = '/api/platform-monitor';

function statusValidate(fallback: string) {
  return (body: unknown, ok: boolean): string | null => {
    if (ok) return null;
    return fieldText(body, ['error']) || fallback;
  };
}

export function getMonitorOverview(signal: AbortSignal): Promise<Overview> {
  return apiJson<Overview>(MONITOR_API, { signal, validate: statusValidate('监控查询失败') });
}

export function getMonitorAlerts(
  signal: AbortSignal,
  timeoutMs = 0,
): Promise<MonitorAlert[]> {
  return apiJson<MonitorAlert[]>(`${MONITOR_API}/alerts`, {
    signal,
    timeoutMs,
    validate: statusValidate('监控查询失败'),
  });
}

export function getMonitorAlertHistory(
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<AlertHistoryItem[]> {
  const query = new URLSearchParams({ start: String(start), end: String(end) });
  return apiJson<AlertHistoryItem[]>(`${MONITOR_API}/alerts/history?${query.toString()}`, {
    signal,
    validate: statusValidate('监控查询失败'),
  });
}

export function ackMonitorAlert(
  key: string,
): Promise<{ key: string; acked: boolean; acked_by: string; acked_at: string }> {
  return apiJson<{ key: string; acked: boolean; acked_by: string; acked_at: string }>(
    `${MONITOR_API}/alerts/ack`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { key },
      validate: statusValidate('告警确认失败'),
    },
  );
}

export function getMonitorAlertRules(signal: AbortSignal): Promise<AlertRulesResponse> {
  return apiJson<AlertRulesResponse>(`${MONITOR_API}/alert-rules`, {
    signal,
    validate: statusValidate('读取告警规则失败'),
  });
}

export function saveMonitorAlertRules(
  rules: AlertRuleUpdate[],
): Promise<AlertRulesResponse> {
  return apiJson<AlertRulesResponse>(`${MONITOR_API}/alert-rules`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: { rules },
    validate: statusValidate('告警规则保存失败'),
  });
}

export function getMonitorHostDashboard(
  envId: string | number | null,
  start: string,
  end: string,
  signal: AbortSignal,
): Promise<HostDashboard> {
  const query = new URLSearchParams({ start, end });
  return apiJson<HostDashboard>(`${MONITOR_API}/host-dashboard/${envId}?${query.toString()}`, {
    signal,
    validate: statusValidate('监控查询失败'),
  });
}

export function getMonitorInventory(product: string, signal: AbortSignal): Promise<Overview> {
  return apiJson<Overview>(MONITOR_API, {
    headers: { 'x-platform-product': product },
    signal,
    validate: statusValidate('读取接入清单失败'),
  });
}

/** 接入弹窗：无 body 为 GET，有 body 为 POST（保持旧 call 的行为）。 */
function monitorOnboardingCall<T>(
  product: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  return apiJson<T>(`${MONITOR_API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-platform-product': product,
      'Content-Type': 'application/json',
    },
    body,
    validate: statusValidate('监控平台请求失败'),
  });
}

export function getMonitorOnboardingOverview(product: string): Promise<Overview> {
  return monitorOnboardingCall<Overview>(product, '');
}

export function submitMonitorOnboarding(
  product: string,
  action: string,
  body: Record<string, unknown>,
): Promise<{ attempt_id: string }> {
  return monitorOnboardingCall<{ attempt_id: string }>(product, `/${action}`, body);
}
