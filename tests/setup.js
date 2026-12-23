// 测试环境全局 mock
jest.mock('../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null, init: jest.fn(), getClusterAuthInfo: jest.fn().mockResolvedValue({}), getClusterNodeIps: jest.fn().mockResolvedValue([]), getClusterInfo: jest.fn().mockResolvedValue({}), getEnvIps: jest.fn().mockResolvedValue([]), isServerInEnvs: jest.fn().mockResolvedValue(true) },
  collect: { loadCollectConfig: jest.fn().mockReturnValue({}), getEnvInfo: jest.fn().mockResolvedValue({ data: { app_cores: [], kernel_cores: [] } }), buildCollectParams: jest.fn().mockReturnValue({}), triggerCollect: jest.fn().mockResolvedValue({ taskId: 'task-123' }), getCollectStatus: jest.fn().mockResolvedValue({ status: 0, process: 0 }), saveCollectConfig: jest.fn() },
  alert: { loadAlertConfig: jest.fn().mockReturnValue({ enabled: false }), DimAlert: jest.fn().mockImplementation(() => ({ searchUserInChannel: jest.fn().mockResolvedValue(null), sendToChannel: jest.fn().mockResolvedValue(), sendToUser: jest.fn().mockResolvedValue() })) }
}));

jest.mock('../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getLocalIp: () => '127.0.0.1',
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  getCollectSchedule: () => ({ enabled: false, cron: '0 2 * * *' }),
  getInspectSchedule: () => ({ enabled: false, cron: '0 3 * * *' }),
  getCrhConfig: () => ({ authorization: '', ipd_token: '' }),
  loadCollectConfig: () => ({}),
  loadInspectConfig: () => ({}),
  loadPipelineConfig: () => ({}),
  loadMonitorConfig: () => ({ node_bin_path: '/usr/local/nodejs/bin/node', resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
  loadResourceLeakConfig: () => ({ resource_leak: { enabled: true, cron: '0 2 * * *', days: 7 } }),
  saveScheduleConfig: () => true,
  clearCollectConfigCache: jest.fn(),
  clearInspectConfigCache: jest.fn(),
  clearMonitorConfigCache: jest.fn(),
  loadGitlabConfig: () => ({ issue_repos: [], gitlab: {} }),
  getDefaultIssueRepo: () => null,
  loadIssueSyncConfig: () => ({ issue_sync: { enabled: false, cron: '0 5 * * *', description: '' } }),
  saveIssueSyncConfig: jest.fn(() => true),
  clearIssueSyncConfigCache: jest.fn(),
  loadTeamConfig: () => ({ team: [], settings_admins: [], responsibility: [] }),
  loadTeamMembersConfig: () => ({ team_members: [] }),
  loadSettingsAdmins: () => [],
  applyIssueSettingsOverrides: jest.fn(),
  clearIssueSettingsOverrides: jest.fn(),
  loadReportConfig: () => ({ report_dir: '/tmp/reports', max_file_size_mb: 5, retention_days: 30 }),
  loadAiConfig: () => ({ openclaw: { base_url: 'http://localhost', hook_token: 'test', default_agent: 'personal' }, agents: {}, quick_actions: [], settings: {} }),
  loadExperienceGitConfig: jest.fn(() => ({ experience_git: {
    repo_url: 'https://example.com/wiki.git', branch: 'release', auth_token: 'test-token',
  } })),
  loadSpecialCheckGitConfig: jest.fn(() => ({ special_check_git: {
    repo_url: 'https://example.com/ops-all-check.git', branch: 'main', remote: 'origin',
    work_dir: '/tmp/ops-platform-special-check-repo',
    items_rel_path: 'references/check-items.json',
    auth_token: 'test-token', auth_token_env: 'OPS_CHECK_GIT_TOKEN',
    timeout_ms: 30000, sync_ttl_seconds: 120,
  } })),
  clearSpecialCheckGitConfigCache: jest.fn(),
  // 测试默认关闭轮询，避免 server.js require 时起定时器
  loadPermissionAutoApproveConfig: jest.fn(() => ({
    enabled: false, interval_ms: 2000, device_ttl_ms: 1800000,
    decision: 'always', request_timeout_ms: 5000,
    conversations_cache_ms: 5000, owned_retention_days: 30,
  })),
  clearPermissionAutoApproveConfigCache: jest.fn(),
  // 测试默认关闭运行时会话清理，避免 server.js require 时起定时器
  loadSessionCleanupConfig: jest.fn(() => ({
    enabled: false, retention_days: 7, interval_ms: 3600000,
    startup_delay_ms: 300000, max_delete_per_run: 200, delete_interval_ms: 0,
    request_timeout_ms: 20000,
  })),
  clearSessionCleanupConfigCache: jest.fn(),
  loadShenmaConfig: () => ({
    base_url: 'https://shenma.example.com',
    workspace_name: 'dfx_env_ops',
    workspace_dir: '/data/ops',
    remote_path_prepend: ['~/.costrict/bin', '/usr/local/nodejs/bin', '/config/.local/nodejs/bin'],
    remote_shell_rc: ['.nvm/nvm.sh', '.asdf/asdf.sh'],
    auth_json_paths: ['/config/.costrict/share/auth.json', '/root/.costrict/share/auth.json'],
    device_json_paths: ['/root/.costrict/share/device_v2.json'],
    devices_api: '/cloud-api/api/devices',
    workspaces_api: '/cloud-api/api/workspaces',
    device_proxy_prefix: '/cloud-api/cloud/device',
    refresh_api: '/oidc-auth/api/v1/plugin/login/token',
    refresh_provider: 'casdoor',
    costrict_header: '1',
    http_timeout_ms: 15000,
    ssh_timeout_ms: 20000,
    codex_recovery_enabled: true,
    codex_recovery_cooldown_ms: 15000,
    codex_recovery_wait_ms: 100,
    codex_recovery_poll_interval_ms: 10,
    refresh_skew_ms: 300000,
    ai_prompt_file: 'config/prompts/experience_draft_v2.md',
    ai_agent: 'Default',
    ai_prompt_timeout_ms: 3000,
    ai_poll_interval_ms: 1,
    ai_poll_max_attempts: 3,
    ai_max_context_chars: 4000,
    // 429 退避重试：测试里保留重试次数但不等待，否则每个用例要卡几十秒
    skill_sync_install_retry: 3,
    skill_sync_retry_backoff_ms: 0,
    sync_skills: ['env-ops'],
    // 预置模板首次建库时声明的环境变量（与 config/index.js 默认值一致）
    required_env_vars: [{
      env_var: 'COLLECT_TOKEN',
      description: '排障平台（troubleshoot.sangfor.com）采集接口的 JWT Token，dfx-collect-log 用',
      type: 'codex_env',
    }]
  }),
  getReportDir: () => '/tmp/reports',
  loadLogConfig: () => ({}),
  loadVmCleanConfig: () => ({ poweroff_wait_timeout_ms: 60000, poweroff_poll_interval_ms: 2000, recyclebin_wait_timeout_ms: 60000, recyclebin_poll_interval_ms: 2000, recyclebin_wait_per_vm_ms: 10000, recyclebin_wait_max_timeout_ms: 3600000 }),
  loadMysqlMonitorConfig: () => ({
    schedule: { enabled: true, cron: '00 05 * * *' },
    remote_dir: '/sf/data/local/ops_mysql',
    script_path: 'scripts/mysql_monitor/proc_watch.py',
    status_log_dir: '/sf/data/local/ops_mysql/report/log',
    hit_log_file: 'proc_watch.jsonl',
    python_bin: 'python3',
    node_concurrency: 6,
    env_concurrency: 3,
    ssh_timeout_ms: 60000,
    check_window_hours: 24,
    start_after_deploy: true,
    scan_interval_seconds: 1,
    systemd: { enabled: true, service_name: 'proc-watch-mysql', restart_sec: 10 }
  }),
  getHardwareDbConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'hardware_db' })
}));

jest.mock('../Service/export_service/hardware_db', () => ({
  pool: null,
  init: jest.fn(),
  getClusterAuthInfo: jest.fn().mockResolvedValue({ password: 'test123', productType: 'hci', nodeIp: '10.0.0.1', ssh_user: 'root' }),
  getClusterNodeIps: jest.fn().mockResolvedValue(['10.0.0.2']),
  getClusterInfo: jest.fn().mockResolvedValue({}),
  getEnvIps: jest.fn().mockResolvedValue([]),
  isServerInEnvs: jest.fn().mockResolvedValue(true),
  updateClusterPurpose: jest.fn().mockResolvedValue(true),
  listEnvRecords: jest.fn().mockResolvedValue([]),
  listNodeRecords: jest.fn().mockResolvedValue([]),
  getSingleNodeManageIp: jest.fn().mockResolvedValue(null)
}));

jest.mock('../Service/utils/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })
}));

jest.mock('../Service/export_service/openclaw', () => ({
  init: jest.fn(),
  chat: jest.fn().mockResolvedValue({ content: 'test response' }),
  getAgents: jest.fn().mockReturnValue([]),
  getConfig: jest.fn().mockReturnValue(null),
  updateConfig: jest.fn().mockReturnValue(true)
}));

jest.mock('../Service/export_service/csc', () => ({
  chat: jest.fn().mockResolvedValue({ success: true, content: 'test csc response' }),
  testConnection: jest.fn().mockResolvedValue({ ok: true, output: 'test response' })
}));

jest.mock('../Service/export_service/run_inspection', () => ({
  executeInspection: jest.fn().mockResolvedValue({ success: true, stats: {} }),
  updateInspectionResult: jest.fn().mockResolvedValue()
}));

jest.mock('../Service/api_server/modules/targets', () => ({
  writeNodeTarget: jest.fn().mockResolvedValue(),
  writeProcessTarget: jest.fn().mockResolvedValue(),
  deleteTarget: jest.fn().mockResolvedValue(),
  reloadPrometheus: jest.fn().mockResolvedValue(),
  getCapacity: jest.fn().mockResolvedValue({ used: 5, max: 20, remaining: 15, currentSeries: 40000, avgSeriesPerEnv: 8000 }),
  getPrometheusResourceUsage: jest.fn().mockResolvedValue({ cpuPercent: 15, memoryMB: 512, memoryGB: 0.5 })
}));

jest.mock('../Service/api_server/modules/installer', () => ({
  installNodeExporter: jest.fn().mockResolvedValue({ success: true }),
  installProcessExporter: jest.fn().mockResolvedValue({ success: true }),
  uninstallExporter: jest.fn().mockResolvedValue({ success: true }),
  listRunningProcesses: jest.fn().mockResolvedValue({ success: true, processes: [{ name: 'vmman', cmdline: '/sf/bin/vmman', full_cmdline: '/sf/bin/vmman -d' }] })
}));

jest.mock('../Service/api_server/modules/resource_leak', () => ({
  init: jest.fn().mockReturnValue({
    getLatestResult: jest.fn().mockResolvedValue(null),
    getAllLatestResults: jest.fn().mockResolvedValue([]),
    runLeakDetection: jest.fn().mockResolvedValue({}),
    isLeakRunning: jest.fn().mockResolvedValue(false),
    getClusterNodeIps: jest.fn().mockResolvedValue([]),
    getNodeProcessCount: jest.fn().mockResolvedValue(0),
    getExcludedProcesses: jest.fn().mockResolvedValue([]),
    addExcludedProcess: jest.fn().mockResolvedValue(true),
    removeExcludedProcess: jest.fn().mockResolvedValue(true),
    clearExcludedProcesses: jest.fn().mockResolvedValue(true),
    getAllPrometheusProcesses: jest.fn().mockResolvedValue([])
  })
}));

