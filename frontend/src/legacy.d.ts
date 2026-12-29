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
    formatDateTime?: (value: unknown, fallback?: string) => string;
    currentUser?: { userid?: string; name?: string; username?: string } | null;
    getOpenClawConfig?: () => { baseUrl?: string; hookToken?: string };
    saveOpenClawConfig?: (baseUrl: string, hookToken: string) => void;
    getCSCConfig?: () => { cloudIp?: string; password?: string; pluginPath?: string };
    saveCSCConfig?: (cloudIp: string, password: string, pluginPath?: string) => void;
    getOpenClawQuickActions?: () => { icon?: string; label?: string; prompt?: string }[];
    saveOpenClawQuickActions?: (actions: { icon?: string; label?: string; prompt?: string }[]) => void;
    getCrhToken?: () => string;
    saveCrhToken?: (token: string) => void;
    clearCrhToken?: () => void;
    getCrhAuth?: () => string;
    saveCrhAuth?: (auth: string) => void;
    clearCrhAuth?: () => void;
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
    openImportModal?: () => void;
    openCollectModal?: () => void;
    openCollectLogsListModal?: () => void;
    thSessionUrl?: (threadId: string) => string;
    loadEnvData?: () => Promise<void>;
    refreshEnvironmentsPage?: () => void;
    initEnvironmentsPage?: () => void;
    destroyEnvironmentsPage?: () => void;
    goMonitorProcesses?: (clusterIp: string, isEdit?: boolean) => void;
    _leakCache?: Record<string, { total?: number }>;
    _openLeakIssueModal?: (payload: LeakIssuePayload) => void;
    nicModelLabel?: (nic: Record<string, unknown> | null | undefined) => string;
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
    openIssueDraft?: (input: Partial<import('./modules/issues/issueDraft').IssueDraftPayload>) => void;
    openBatchOpsModal?: () => void;
    closeBatchOpsModal?: () => void;
    filterLogDetailLogs?: () => void;
    loadTestclawDetailInfo?: () => void | Promise<void>;
    confirmTestclawDetail?: () => void | Promise<void>;
    tcRerunInspection?: () => void;
    tcOpenAiSession?: () => void;
    tcToggleEnvDetails?: () => void;
    openAnomalyDetailModal?: (anomalyId: string | number) => void | Promise<void>;
    tcOpenBatchFromUrl?: () => void;
  }
}
