/**
 * 通用 Issue 弹窗命令式状态。
 *
 * 职责：保存弹窗草稿与开关状态，供 Vue 页面直接 import、legacy 页面通过 window.openIssueDraft 调用；
 * 真正的表单、Token 弹窗与提交逻辑在 IssueDraftModal.vue 中实现（AppShell 常驻 IssueDraftHost 挂载）。
 * 口径：payload 字段与旧 Web_UI/pages/issue-shared.js 一致（sourceType/failureId/title/description 等）。
 */
import { reactive } from 'vue';

export interface IssueDraftPayload {
  /** 来源类型：failure / log / core_file / banner_alert 等，提交后按类型回写与刷新 */
  sourceType: string;
  /** 失败记录 id 或日志 id（按 sourceType 解释） */
  failureId: string;
  title: string;
  description: string;
  baseUrl: string;
  project: string;
  assignee: string;
  labels: string;
  notifyAssignee: boolean;
  /** true：打开时读取 /api/gitlab/config 覆盖地址/项目/指派人/标签 */
  loadConfig: boolean;
}

function emptyPayload(): IssueDraftPayload {
  return {
    sourceType: 'failure',
    failureId: '',
    title: '',
    description: '',
    baseUrl: '',
    project: '',
    assignee: '',
    labels: '',
    notifyAssignee: false,
    loadConfig: false,
  };
}

export const issueDraftState = reactive<{ show: boolean; payload: IssueDraftPayload }>({
  show: false,
  payload: emptyPayload(),
});

/** 打开通用 Issue 弹窗（未传的字段按空值处理）。 */
export function openIssueDraft(input: Partial<IssueDraftPayload>): void {
  issueDraftState.payload = { ...emptyPayload(), ...input };
  issueDraftState.show = true;
}

/**
 * 旧 issue-shared.js openIssueModal(id, caseName, failureReason) 的等价入口：
 * 标题固定「失败：{caseName}」，描述模板与失败分析页一致，并读取 GitLab 默认配置。
 */
export function openIssueModal(id: number | string, caseName: string, failureReason: string): void {
  openIssueDraft({
    sourceType: 'failure',
    failureId: String(id ?? ''),
    title: `失败：${caseName}`,
    description: `**失败原因：**\n${failureReason}\n\n**环境：**\n待补充\n\n**复现步骤：**\n1. \n\n**期望结果：**\n\n**实际结果：**`,
    loadConfig: true,
  });
}
