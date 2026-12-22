export {};
import type { LeakIssuePayload } from './api/monitor';
import type { PendingJump } from './modules/ai-assistant/aiAssistantModel';
declare global {
  interface Window {
    __OPS_BASE__?: string;
    PlatformProduct: {
      current(): string | null;
      select(value: string): void;
      catalog(): Promise<Response>;
      authenticate(): Promise<void>;
    };
    ConsoleRouter: {
      go(page: string, params?: Record<string, string> | null): void;
      replaceTab(hash: string): void;
    };
    legacyConsole: {
      names: string[];
      mount(
        page: string,
        params: Record<string, string>,
        host: HTMLElement,
      ): void;
      leave(page: string): void;
      checkUser(): Promise<void>;
    };
    showUpgradeModal(ip: string, forced?: boolean): void;
    toggleUserMenu(): void;
    logout(): Promise<void>;
    goBackToPreviousPage?: () => void;
    showToast?: (message: string, type?: string) => void;
    formatMessageContent?: (content: string, opts?: { allowRelativeLinks?: boolean }) => string;
    marked?: { setOptions?: (opts: Record<string, unknown>) => void; parse: (text: string) => string };
    aiProductStorageKey?: (key: string) => string;
    clientIP?: string;
    aichatCurrentCid?: string | null;
    aichatSelectSession?: (cid: string) => void | Promise<void>;
    _aichatPending?: PendingJump | null;
    switchKbTab?: (name: string) => void;
    kbRefresh?: () => unknown;
    destroyProductLibraryPage?: () => void;
    elOpenAiSession?: (selection?: string) => void;
    elOpenAiSessionForSelection?: () => void;
    PlatformUpgrade?: { open(clusterIp?: string): void };
    PlatformMonitor?: { open(clusterIp?: string): void };
    getPageParams?: (pageName?: string) => Record<string, string> | undefined;
    showDetailEnvDetail?: (envIp: string) => void;
    showNodeHardware?: (esn: string, view?: { content?: HTMLElement | null }) => void;
    openImportModal?: () => void;
    openCollectModal?: () => void;
    loadEnvData?: () => Promise<void>;
    refreshEnvironmentsPage?: () => void;
    initEnvironmentsPage?: () => void;
    destroyEnvironmentsPage?: () => void;
    goMonitorProcesses?: (clusterIp: string, isEdit?: boolean) => void;
    _leakCache?: Record<string, { total?: number }>;
    _leakIssuePayloads?: Record<string, LeakIssuePayload>;
    _openLeakIssueModal?: (payload: LeakIssuePayload) => void;
    nicModelLabel?: (nic: Record<string, unknown> | null | undefined) => string;
    detailAllData?: { envs?: unknown[] } & Record<string, unknown>;
    initTestSuitePage?: () => void;
    destroyTestSuitePage?: () => void;
    switchPipelineWorkspace?: (workspace: string) => void;
    testSuiteSwitchTab?: (tab: string) => Promise<void>;
    refreshTestSuite?: () => Promise<void>;
    syncPipelines?: () => Promise<void>;
    syncAllBuilds?: () => Promise<void>;
    openConfigModal?: () => void;
    closeConfigModal?: () => void;
    closeDetailModal?: () => void;
    closeBatchEditModal?: () => void;
    exitBatchMode?: () => void;
    jumpToSuiteListByEnv?: (envIp: string) => void;
    filterSuiteByEnv?: (envIp: string) => void;
    loadTestSuiteData?: () => void;
    loadTestSuiteSuiteData?: (page?: number, forceRefresh?: boolean) => void;
    testSuiteSuiteAllData?: unknown[];
    closeClassifyModal?: () => void;
    openBatchClassifyModal?: () => void | Promise<void>;
    closeBatchClassifyModal?: () => void;
    switchPage?: (page: string, params?: Record<string, string> | null) => void;
    openIssueModal?: (id: number | string, caseName: string, failureReason: string) => void;
    submitIssue?: () => void;
    loadGitLabConfig?: () => Promise<void>;
    showTokenModal?: (baseUrl: string) => void;
  }
}
