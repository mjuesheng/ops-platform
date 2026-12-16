export {};
declare global {
  interface Window {
    API_BASE?: string;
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
    showUpgradeModal(ip: string): void;
    toggleUserMenu(): void;
    logout(): Promise<void>;
  }
}
