/**
 * 流水线共享详情弹窗状态。
 *
 * 职责：让 PipelineSuiteList（内部详情/批量改环境弹窗）与 PipelineManagement（NModal 宿主）共享同一个
 * `#detail-modal` 弹窗状态（迁移自旧 Web_UI/pages/test-suite.js 的 showEnvPipelineDetail 等逻辑）。
 * 约定：bodyHtml 为旧实现生成的可信 HTML 片段，由宿主通过 v-html 渲染；
 * 关闭由调用方显式调用 closePipelineDetailModal() 或宿主 @update:show(false) 触发。
 */
import { shallowReactive } from 'vue';

export interface PipelineDetailModalState {
  show: boolean;
  title: string;
  bodyHtml: string;
}

export const pipelineDetailModal: PipelineDetailModalState = shallowReactive<PipelineDetailModalState>({
  show: false,
  title: '',
  bodyHtml: '',
});

export function openPipelineDetailModal(title: string, bodyHtml: string): void {
  pipelineDetailModal.title = title;
  pipelineDetailModal.bodyHtml = bodyHtml;
  pipelineDetailModal.show = true;
}

export function closePipelineDetailModal(): void {
  pipelineDetailModal.show = false;
}
